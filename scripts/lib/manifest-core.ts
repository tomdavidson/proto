// scripts/lib/manifest-core.ts
// The pure half of the shared loader: what a parsed manifest means, with no
// file, network or proto access and no third-party imports, so `bun test` can
// load it. Every function here expects a format v2 manifest. scripts/lib/manifest.ts re-exports everything here.

export type Raw = Record<string, unknown>

export type SmokeTest = { version: string; exes: string[] }

// A manifest reduced to the fields the catalog publishes.
export type NormalizedPlugin = {
  name: string
  description: string
  pluginType: string
  projectUrl?: string
  versionSource: string
  platforms: string[]
  hasPackages: boolean
  formatVersion: '2'
  minProtoVersion: string
}

export type VersionList = { versions: string[]; aliases: Record<string, string> }

export const isObject = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const toObject = (value: unknown): Raw => (isObject(value) ? value : {})

export const toObjects = (value: unknown): Raw[] => (Array.isArray(value) ? value.filter(isObject) : [])

export const isV2 = (raw: Raw): boolean => String(raw.format) === '2'

// The catalog only takes format v2. A file without `format = "2"` is format v1,
// which nothing here can read, so it is refused by name instead of being
// published with empty fields.
export const requireV2 = (file: string, raw: Raw): Raw => {
  if (isV2(raw)) return raw

  throw new Error(`${file}: not a format v2 plugin file. Set format = "2" (format v1 is not supported).`)
}

const findPrimaryExe = (exes: Raw): Raw | undefined =>
  Object.values(exes).filter(isObject).find(exe => exe.primary === true)

// The no-bin flag of the primary executable. A library plugin sets it, since
// its primary file is a script to source, not something to run.
export const primaryNoBin = (raw: Raw): boolean =>
  findPrimaryExe(toObject(toObject(raw.locate).exes))?.no_bin === true

// --- catalog fields ---------------------------------------------------------

// Format v2 manifests need this proto release or later.
const V2_MIN_PROTO_VERSION = '0.63.0'

const toText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined

export const normalizePluginType = (value: unknown): string => {
  switch (value) {
    case 'cli':
    case 'command-line':
      return 'proto:cli'
    case 'language':
      return 'proto:language'
    case 'dependency-manager':
    case 'package-manager':
      return 'proto:dependency-manager'
    case 'version-manager':
      return 'proto:version-manager'
    default:
      throw new Error(`Unknown plugin type: ${JSON.stringify(value)}`)
  }
}

const unique = <T>(values: T[]): T[] => [...new Set(values)]

const readCatalogFields = (raw: Raw) => {
  const plugin = toObject(raw.plugin)
  const metadata = toObject(raw.metadata)
  const resolveBlock = toObject(raw.resolve)
  const locate = toObject(raw.locate)

  return {
    name: toText(metadata.name),
    description: toText(plugin.description),
    type: metadata.type,
    projectUrl: toText(plugin.repository_url) ?? toText(resolveBlock.git_url),
    versionSource: resolveBlock.git_url ?
      'proto:git' :
      resolveBlock.index_url ?
      'proto:manifest' :
      toObject(raw.source).versions ?
      'proto:static' :
      'proto:unknown',
    platforms: unique([
      ...Object.keys(toObject(raw.platform)),
      ...toObjects(raw.overrides).flatMap(override => Object.keys(toObject(override.platform))),
    ]),
    hasPackages: 'globals_lookup_dirs' in locate || 'globals_prefix' in locate,
  }
}

// Precedence: companion, then plugin file, then defaults. An empty name or
// description is left for the caller to reject, since it knows the plugin id.
export const normalize = (raw: Raw, companion?: Raw): NormalizedPlugin => {
  const overrides = toObject(companion)
  const fields = readCatalogFields(raw)

  return {
    name: toText(overrides.name) ?? fields.name ?? '',
    description: toText(overrides.description) ?? fields.description ?? '',
    pluginType: normalizePluginType(overrides.type ?? fields.type ?? 'command-line'),
    projectUrl: toText(overrides.project_url) ?? fields.projectUrl,
    versionSource: fields.versionSource,
    platforms: fields.platforms,
    hasPackages: fields.hasPackages,
    formatVersion: '2',
    minProtoVersion: V2_MIN_PROTO_VERSION,
  }
}

// --- test discovery -------------------------------------------------------

const isPreRelease = (version: string): boolean => /^\d+\.\d+\.\d+-/.test(version)

export const isRangeOverride = (override: Raw): boolean =>
  typeof override.range === 'string' && override.range !== '' && override.range !== 'canary'

// The paths the manifest declares for one effective config: the base
// `locate.exes`, replaced as a whole by each matching override that has one.
export const expectedExes = (raw: Raw, matching: number[]): string[] => {
  const overrides = toObjects(raw.overrides)
  const table = matching.reduce<Raw>((exes, index) => {
    const overridden = toObject(overrides[index]?.locate).exes
    return isObject(overridden) ? overridden : exes
  }, toObject(toObject(raw.locate).exes))

  return Object.values(table).filter(isObject).map(exe => exe.exe_path).filter((path): path is string =>
    typeof path === 'string' && path !== '' && !path.includes('{')
  )
}

// The signature of a version: the indexes of the overrides whose range matches it.
export const signatureOf = (version: string, matches: Map<number, Set<string>>): number[] =>
  [...matches.entries()].filter(([, versions]) => versions.has(version)).map(([index]) => index).sort((
    a,
    b,
  ) => a - b)

// One test per distinct override combination: the newest version in each group.
export const pickTests = (raw: Raw, all: string[], matches: Map<number, Set<string>>): SmokeTest[] => {
  const newestBySignature = all.filter(version => !isPreRelease(version)).reduce((groups, version) => {
    const key = signatureOf(version, matches).join(',')
    const current = groups.get(key)
    return current !== undefined && Bun.semver.order(current, version) >= 0 ?
      groups :
      groups.set(key, version)
  }, new Map<string, string>())

  return [...newestBySignature.values()].sort(Bun.semver.order).map(version => ({
    version,
    exes: expectedExes(raw, signatureOf(version, matches)),
  }))
}

export const parseVersionsOutput = (stdout: string): VersionList => {
  const parse = (text: string): Raw => {
    try {
      return toObject(JSON.parse(text))
    } catch {
      // proto can print WARN lines ahead of the JSON
      return toObject(JSON.parse(text.slice(Math.max(text.indexOf('{'), 0))))
    }
  }

  const output = parse(stdout)
  const aliases = { ...toObject(output.remote_aliases), ...toObject(output.local_aliases) }

  return {
    versions: toObjects(output.versions).map(entry => entry.version).filter((version): version is string =>
      typeof version === 'string'
    ),
    aliases: Object.fromEntries(
      Object.entries(aliases).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    ),
  }
}

export type CompanionTest = { version: string; exes?: string[] }

export const companionTests = (companion: Raw | undefined): CompanionTest[] =>
  toObjects(companion?.tests).flatMap(test =>
    typeof test.version === 'string' && test.version !== '' ?
      [{
        version: test.version,
        exes: Array.isArray(test.exes) ?
          test.exes.filter((path): path is string => typeof path === 'string') :
          undefined,
      }] :
      []
  )

export const mergeTests = (
  tests: SmokeTest[],
): SmokeTest[] => [
  ...tests.reduce((byVersion, test) =>
    byVersion.set(test.version, {
      version: test.version,
      exes: [...new Set([...(byVersion.get(test.version)?.exes ?? []), ...test.exes])],
    }), new Map<string, SmokeTest>()).values(),
]

// The tests for a manifest without overrides: `latest`, plus the versions the
// companion file asks for. Each checks every executable the manifest declares,
// unless the companion test lists its own.
export const testsWithoutOverrides = (raw: Raw, extras: CompanionTest[]): SmokeTest[] => {
  const derived = expectedExes(raw, [])

  return mergeTests([
    { version: 'latest', exes: derived },
    ...extras.map(test => ({ version: test.version, exes: test.exes ?? derived })),
  ])
}
