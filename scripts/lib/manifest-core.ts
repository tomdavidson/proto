// scripts/lib/manifest-core.ts
// The pure half of the shared loader: what a parsed manifest means, with no
// file, network or proto access and no third-party imports, so `bun test` can
// load it. scripts/lib/manifest.ts re-exports everything here.

export type Raw = Record<string, unknown>

export type SmokeTest = { version: string; exes: string[] }

// A manifest reduced to the fields the catalog publishes, whatever its format.
export type NormalizedPlugin = {
  name: string
  description: string
  pluginType: string
  projectUrl?: string
  versionSource: string
  platforms: string[]
  hasPackages: boolean
  formatVersion: '1' | '2'
  minProtoVersion?: string
}

export type VersionList = { versions: string[]; aliases: Record<string, string> }

export const isObject = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const toObject = (value: unknown): Raw => (isObject(value) ? value : {})

export const toObjects = (value: unknown): Raw[] => (Array.isArray(value) ? value.filter(isObject) : [])

export const get = <T = unknown>(obj: Raw, ...keys: string[]): T | undefined => {
  for (const key of keys) {
    if (key in obj) return obj[key] as T
  }

  return undefined
}

export const isV2 = (raw: Raw): boolean => String(raw.format) === '2'

const findPrimaryExe = (exes: Raw): Raw | undefined =>
  Object.values(exes).filter(isObject).find(exe => exe.primary === true)

// The no-bin flag of the primary executable. A library plugin sets it, since
// its primary file is a script to source, not something to run.
export const primaryNoBin = (raw: Raw): boolean => {
  if (isV2(raw)) {
    const primary = findPrimaryExe(toObject(toObject(raw.locate).exes))
    return primary?.no_bin === true
  }

  const install = toObject(raw.install)
  const primary = findPrimaryExe(toObject(install.exes)) ?? toObject(install.primary)
  return get(primary, 'no-bin', 'noBin') === true
}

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

const normalizeV1 = (raw: Raw) => {
  const resolveBlock = toObject(raw.resolve)

  return {
    name: toText(raw.name),
    description: toText(raw.description),
    type: raw.type,
    projectUrl: toText(get(resolveBlock, 'git-url', 'gitUrl')),
    versionSource: get(resolveBlock, 'git-url', 'gitUrl') ?
      'proto:git' :
      get(resolveBlock, 'manifest-url', 'manifestUrl') ?
      'proto:manifest' :
      get(resolveBlock, 'versions') ?
      'proto:static' :
      'proto:unknown',
    platforms: Object.keys(toObject(raw.platform)),
    hasPackages: isObject(raw.packages),
  }
}

const normalizeV2 = (raw: Raw) => {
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
  const fields = isV2(raw) ? normalizeV2(raw) : normalizeV1(raw)

  return {
    name: toText(overrides.name) ?? fields.name ?? '',
    description: toText(overrides.description) ?? fields.description ?? '',
    pluginType: normalizePluginType(overrides.type ?? fields.type ?? 'cli'),
    projectUrl: toText(overrides.project_url) ?? fields.projectUrl,
    versionSource: fields.versionSource,
    platforms: fields.platforms,
    hasPackages: fields.hasPackages,
    formatVersion: isV2(raw) ? '2' : '1',
    minProtoVersion: isV2(raw) ? V2_MIN_PROTO_VERSION : undefined,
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

export const companionTests = (companion: Raw | undefined): Array<{ version: string; exes?: string[] }> =>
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
