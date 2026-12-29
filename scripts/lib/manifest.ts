// scripts/lib/manifest.ts
// Shared loader for plugin manifests (format v1 and v2) and their optional
// catalog companions. Used by build-jsonld.ts and build-prototools.ts.

import { readdir, readFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { parse as parseTOML } from 'smol-toml'
import YAML from 'yaml'

export type Raw = Record<string, unknown>

export type LoadedPlugin = { id: string; file: string; raw: Raw; companion?: Raw }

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

type VersionList = { versions: string[]; aliases: Record<string, string> }

const PLUGIN_EXTENSIONS = new Set(['.toml', '.json', '.yaml', '.yml'])

export const isObject = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const toObject = (value: unknown): Raw => (isObject(value) ? value : {})

const toObjects = (value: unknown): Raw[] => (Array.isArray(value) ? value.filter(isObject) : [])

export const get = <T = unknown>(obj: Raw, ...keys: string[]): T | undefined => {
  for (const key of keys) {
    if (key in obj) return obj[key] as T
  }

  return undefined
}

export const parsePluginFile = (file: string, text: string): Raw => {
  const extension = extname(file).toLowerCase()

  switch (extension) {
    case '.toml':
      return parseTOML(text) as Raw
    case '.json':
      return JSON.parse(text) as Raw
    case '.yaml':
    case '.yml':
      return YAML.parse(text) as Raw
    default:
      throw new Error(`Unsupported plugin format: ${file}`)
  }
}

const readCompanion = async (path: string): Promise<Raw | undefined> =>
  (await Bun.file(path).exists()) ? (parseTOML(await readFile(path, 'utf8')) as Raw) : undefined

export const loadPlugins = async (pluginsDir: string, catalogDir: string): Promise<LoadedPlugin[]> => {
  const files = (await readdir(pluginsDir)).filter(file => PLUGIN_EXTENSIONS.has(extname(file).toLowerCase()))
    .sort()

  return Promise.all(files.map(async file => {
    const id = basename(file, extname(file))
    const raw = parsePluginFile(file, await readFile(join(pluginsDir, file), 'utf8'))
    const companion = await readCompanion(join(catalogDir, `${id}.toml`))
    return { id, file, raw, companion }
  }))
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

const isRangeOverride = (override: Raw): boolean =>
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
const signatureOf = (version: string, matches: Map<number, Set<string>>): number[] =>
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

const parseVersionsOutput = (stdout: string): VersionList => {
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

// Asks proto which versions exist, optionally only those a range matches.
// Runs in the smoke directory, where the plugin is registered.
const listVersions = async (id: string, smokeDir: string, range?: string): Promise<VersionList> => {
  const command = ['proto', 'versions', id, ...(range === undefined ? [] : [range]), '--json']
  const child = Bun.spawn(command, {
    cwd: smokeDir,
    env: { ...process.env, PROTO_TRUSTED_PATHS: process.env.PROTO_TRUSTED_PATHS ?? smokeDir },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])

  if (exitCode !== 0) throw new Error(`\`${command.join(' ')}\` exited with ${exitCode}\n${stderr}`)

  try {
    return parseVersionsOutput(stdout)
  } catch {
    throw new Error(`\`${command.join(' ')}\` did not print JSON\n${stdout}\n${stderr}`)
  }
}

const companionTests = (companion: Raw | undefined): Array<{ version: string; exes?: string[] }> =>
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

const mergeTests = (
  tests: SmokeTest[],
): SmokeTest[] => [
  ...tests.reduce((byVersion, test) =>
    byVersion.set(test.version, {
      version: test.version,
      exes: [...new Set([...(byVersion.get(test.version)?.exes ?? []), ...test.exes])],
    }), new Map<string, SmokeTest>()).values(),
]

// The versions to smoke-install for one plugin, and the executables each must
// ship. See "Test discovery" in doc/new-plugin-instructions.md.
export const discoverTests = async (plugin: LoadedPlugin, smokeDir: string): Promise<SmokeTest[]> => {
  const { id, raw, companion } = plugin
  const overrides = isV2(raw) ? toObjects(raw.overrides) : []
  const extras = companionTests(companion)

  if (overrides.length === 0) {
    const derived = isV2(raw) ? expectedExes(raw, []) : []
    return mergeTests([
      { version: 'latest', exes: [] },
      ...extras.map(test => ({ version: test.version, exes: test.exes ?? derived })),
    ])
  }

  const everything = await listVersions(id, smokeDir)
  const matches = new Map<number, Set<string>>()

  for (const [index, override] of overrides.entries()) {
    if (!isRangeOverride(override)) continue
    matches.set(index, new Set((await listVersions(id, smokeDir, String(override.range))).versions))
  }

  return mergeTests([
    ...pickTests(raw, everything.versions, matches),
    ...extras.map(test => {
      const version = everything.aliases[test.version] ?? test.version
      return { version, exes: test.exes ?? expectedExes(raw, signatureOf(version, matches)) }
    }),
  ])
}
