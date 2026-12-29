// scripts/lib/manifest.ts
// Shared loader for plugin manifests (format v1 and v2) and their optional
// catalog companions. Used by build-jsonld.ts and build-prototools.ts.
//
// This file reads files and calls proto. What a manifest means once parsed is
// in manifest-core.ts, which is re-exported here.

import { readdir, readFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { parse as parseTOML } from 'smol-toml'
import YAML from 'yaml'
import {
  companionTests,
  expectedExes,
  isRangeOverride,
  isV2,
  mergeTests,
  parseVersionsOutput,
  pickTests,
  type Raw,
  signatureOf,
  type SmokeTest,
  toObjects,
  type VersionList,
} from './manifest-core'

export * from './manifest-core'

export type LoadedPlugin = { id: string; file: string; raw: Raw; companion?: Raw }

const PLUGIN_EXTENSIONS = new Set(['.toml', '.json', '.yaml', '.yml'])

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
