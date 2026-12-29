#!/usr/bin/env bun
// scripts/build-jsonld.ts

import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { type LoadedPlugin, loadPlugins, normalize } from './lib/manifest'

type Plugin = {
  id: string
  name: string
  description: string
  pluginType: string
  url: string
  pluginFile: string
  schemaUrl: string
  projectUrl?: string
  platforms: string[]
  versionSource: string
  hasPackages: boolean
  addCommand: string
  formatVersion: string
  minProtoVersion?: string
}

const DEFAULT_OSES = ['Linux', 'macOS', 'Windows']

const OS_MAP: Record<string, string> = {
  linux: 'Linux',
  macos: 'macOS',
  windows: 'Windows',
  unix: 'Unix',
  freebsd: 'FreeBSD',
  openbsd: 'OpenBSD',
  netbsd: 'NetBSD',
  dragonfly: 'DragonFly BSD',
  solaris: 'Solaris',
  illumos: 'illumos',
  aix: 'AIX',
  android: 'Android',
}

// Drops undefined fields, so optional entry fields are omitted, not null.
const clean = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const OS_ORDER = [
  'Linux',
  'macOS',
  'Windows',
  'Android',
  'Unix',
  'FreeBSD',
  'OpenBSD',
  'NetBSD',
  'DragonFly BSD',
  'illumos',
  'Solaris',
  'AIX',
]

const toPlatforms = (keys: string[]) =>
  keys.map(key => OS_MAP[key] ?? key).sort((a, b) => {
    const ai = OS_ORDER.indexOf(a)
    const bi = OS_ORDER.indexOf(b)
    return (ai === -1 ? Number.MAX_SAFE_INTEGER : ai) - (bi === -1 ? Number.MAX_SAFE_INTEGER : bi) ||
      a.localeCompare(b)
  })

const toPlugin = (baseUrl: string, schemaUrls: Record<string, string>) => (loaded: LoadedPlugin): Plugin => {
  const { id, file } = loaded
  const fileUrl = `${baseUrl}/${file}`
  const fields = normalize(loaded.raw, loaded.companion)

  if (fields.name === '') throw new Error(`${id}: plugin has no name (${file})`)
  if (fields.description === '') throw new Error(`${id}: plugin has no description (${file})`)

  return {
    id,
    name: fields.name,
    description: fields.description,
    pluginType: fields.pluginType,
    url: fileUrl,
    pluginFile: fileUrl,
    schemaUrl: schemaUrls[fields.formatVersion],
    projectUrl: fields.projectUrl,
    platforms: toPlatforms(fields.platforms),
    versionSource: fields.versionSource,
    hasPackages: fields.hasPackages,
    addCommand: `proto plugin add ${id} "${fileUrl}"\nproto install --pin -c local ${id} latest`,
    formatVersion: fields.formatVersion,
    minProtoVersion: fields.minProtoVersion,
  }
}

const toPluginEntry = (repoUrl: string) => (plugin: Plugin) =>
  clean({
    '@type': 'proto:PluginEntry',
    '@id': `${plugin.url}#${plugin.id}`,
    identifier: plugin.id,
    name: plugin.name,
    description: plugin.description,
    pluginType: plugin.pluginType,
    url: plugin.url,
    downloadUrl: plugin.url,
    pluginFile: plugin.pluginFile,
    conformsTo: plugin.schemaUrl,
    codeRepository: repoUrl,
    projectUrl: plugin.projectUrl,
    operatingSystem: plugin.platforms.length ? plugin.platforms : DEFAULT_OSES,
    versionSource: plugin.versionSource,
    hasPackages: plugin.hasPackages,
    addCommand: plugin.addCommand,
    formatVersion: plugin.formatVersion,
    minProtoVersion: plugin.minProtoVersion,
  })

const toCatalog = (
  baseUrl: string,
  repoUrl: string,
  schemaUrl: string,
  contextUrl: string,
  vocabUrl: string,
  plugins: Plugin[],
) =>
  clean({
    '@context': ['https://schema.org', contextUrl],
    '@type': 'proto:PluginCatalog',
    '@id': `${baseUrl}/plugins.jsonld`,
    name: 'proto plugins',
    description: 'non-wasm plugins for proto',
    url: baseUrl,
    codeRepository: repoUrl,
    conformsTo: schemaUrl,
    isBasedOn: vocabUrl,
    dateModified: new Date().toISOString(),
    plugins: plugins.map(toPluginEntry(repoUrl)),
  })

const root = resolve(import.meta.dir, '..')
const pluginsDir = join(root, 'plugins')
const catalogDir = join(root, 'catalog')
const outDir = join(root, 'site')

const baseUrl = (process.env.BASE_URL ?? 'https://tomdavidson.github.io/proto').replace(/\/+$/, '')
const repoUrl = (process.env.REPO_URL ?? 'https://github.com/tomdavidson/proto').replace(/\/+$/, '')

const schemaUrl = `${baseUrl}/schema/proto-plugin.schema.json`
const schemaUrls = { '1': schemaUrl, '2': `${baseUrl}/schema/proto-plugin-v2.schema.json` }
const contextUrl = `${baseUrl}/schema/context.jsonld`
const vocabUrl = `${baseUrl}/schema/vocab.jsonld`

const plugins = (await loadPlugins(pluginsDir, catalogDir)).map(toPlugin(baseUrl, schemaUrls))

await mkdir(outDir, { recursive: true })
await writeFile(
  join(outDir, 'plugins.jsonld'),
  JSON.stringify(toCatalog(baseUrl, repoUrl, schemaUrl, contextUrl, vocabUrl, plugins), null, 2) + '\n',
)

console.log(`built ${plugins.length} plugins → ${outDir}/plugins.jsonld`)
