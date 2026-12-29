// scripts/lib/manifest-core.spec.ts
// Specs for the pure half of the shared loader. Nothing here calls proto, reads
// the plugins directory or needs a package. Run with `bun test`.

import { describe, expect, test } from 'bun:test'
import {
  companionTests,
  expectedExes,
  isV2,
  mergeTests,
  normalize,
  normalizePluginType,
  parseVersionsOutput,
  pickTests,
  primaryNoBin,
  type Raw,
  requireV2,
  testsWithoutOverrides,
} from './manifest-core.ts'

// Fixtures are written as TOML, the way plugin files are. Bun's own parser is
// used so the specs need nothing installed.
const toml = (text: string): Raw => Bun.TOML.parse(text) as Raw

const matchesOf = (entries: Record<number, string[]>): Map<number, Set<string>> =>
  new Map(Object.entries(entries).map(([index, versions]) => [Number(index), new Set(versions)]))

const tool = toml(`
format = "2"

[plugin]
description = "A tool"
repository_url = "https://github.com/acme/tool"

[metadata]
name = "Tool"
type = "command-line"

[resolve]
git_url = "https://github.com/acme/tool.git"

[platform.linux]
download_name = "tool-linux.tar.gz"

[locate.exes.tool]
exe_path = "tool"
primary = true

[locate.exes.tool-keygen]
exe_path = "tool-keygen"

[[overrides]]
range = "<2"

[overrides.platform.windows]
download_name = "tool.exe"

[overrides.locate.exes.tool]
exe_path = "bin/tool"
primary = true

[[overrides]]
range = ">=3"

[overrides.platform.linux]
download_name = "tool-{version}-linux.tar.gz"
`)

describe('isV2', () => {
  test('a manifest without a format key is not v2', () => {
    expect(isV2({ name: 'Tool', type: 'cli' })).toBe(false)
  })

  test('format "2" is v2', () => {
    expect(isV2(tool)).toBe(true)
  })

  test('a numeric format, as JSON and YAML allow, is v2', () => {
    expect(isV2({ format: 2 })).toBe(true)
  })

  test('any other format is not v2', () => {
    expect(isV2({ format: '1' })).toBe(false)
    expect(isV2({ format: '3' })).toBe(false)
  })
})

describe('requireV2', () => {
  test('returns a format v2 manifest unchanged', () => {
    expect(requireV2('tool.toml', tool)).toBe(tool)
  })

  test('refuses a format v1 manifest and names the file', () => {
    const v1 = toml(`
name = "Tool"
type = "cli"
description = "A v1 tool"

[resolve]
git-url = "https://github.com/acme/tool"
`)

    expect(() => requireV2('tool.toml', v1)).toThrow('tool.toml: not a format v2 plugin file')
  })

  test('refuses a format it does not know', () => {
    expect(() => requireV2('tool.toml', { format: '3' })).toThrow('not a format v2 plugin file')
  })
})

describe('primaryNoBin', () => {
  test('is false when a manifest declares no executables', () => {
    expect(primaryNoBin({ format: '2' })).toBe(false)
  })

  test('is false for a primary that gets a bin', () => {
    expect(primaryNoBin(tool)).toBe(false)
  })

  test('is true for a library whose primary sets no_bin', () => {
    const library = toml(`
format = "2"

[locate.exes.lib]
exe_path = "load.bash"
primary = true
no_bin = true
no_shim = true
`)

    expect(primaryNoBin(library)).toBe(true)
  })

  test('ignores no_bin on an executable that is not the primary', () => {
    const tool = toml(`
format = "2"

[locate.exes.tool]
exe_path = "tool"
primary = true

[locate.exes.extra]
exe_path = "extra"
no_bin = true
`)

    expect(primaryNoBin(tool)).toBe(false)
  })
})

describe('expectedExes', () => {
  test('lists the base executables when no override matches', () => {
    expect(expectedExes(tool, [])).toEqual(['tool', 'tool-keygen'])
  })

  test('a matching override with locate.exes replaces the whole table', () => {
    expect(expectedExes(tool, [0])).toEqual(['bin/tool'])
  })

  test('a matching override without locate.exes keeps the base table', () => {
    expect(expectedExes(tool, [1])).toEqual(['tool', 'tool-keygen'])
  })

  test('the last matching override with locate.exes wins', () => {
    const raw = {
      format: '2',
      locate: { exes: { tool: { exe_path: 'tool' } } },
      overrides: [{ range: '<3', locate: { exes: { tool: { exe_path: 'first' } } } }, {
        range: '<2',
        locate: { exes: { tool: { exe_path: 'second' } } },
      }],
    }

    expect(expectedExes(raw, [0, 1])).toEqual(['second'])
  })

  test('leaves out paths that are empty, missing or still hold a token', () => {
    const raw = {
      format: '2',
      locate: {
        exes: {
          plain: { exe_path: 'bin/plain' },
          templated: { exe_path: 'tool-{version}/tool' },
          empty: { exe_path: '' },
          pathless: { primary: true },
        },
      },
    }

    expect(expectedExes(raw, [])).toEqual(['bin/plain'])
  })

  test('is empty for a manifest that declares no executables', () => {
    expect(expectedExes({ format: '2' }, [])).toEqual([])
    expect(expectedExes({ format: '2' }, [4])).toEqual([])
  })
})

describe('pickTests', () => {
  const all = ['1.0.0', '1.5.0', '2.0.0', '2.9.0', '3.0.0', '3.1.0']
  const matches = matchesOf({ 0: ['1.0.0', '1.5.0'], 1: ['3.0.0', '3.1.0'] })

  test('picks the newest version of each override combination, oldest first', () => {
    expect(pickTests(tool, all, matches)).toEqual([{ version: '1.5.0', exes: ['bin/tool'] }, {
      version: '2.9.0',
      exes: ['tool', 'tool-keygen'],
    }, { version: '3.1.0', exes: ['tool', 'tool-keygen'] }])
  })

  test('does not depend on the order proto lists versions in', () => {
    expect(pickTests(tool, [...all].reverse(), matches)).toEqual(pickTests(tool, all, matches))
  })

  test('compares versions as semver, not as text', () => {
    const picked = pickTests(tool, ['1.9.0', '1.10.0'], matchesOf({ 0: ['1.9.0', '1.10.0'] }))

    expect(picked.map(test => test.version)).toEqual(['1.10.0'])
  })

  test('never picks a pre-release', () => {
    const picked = pickTests(tool, ['3.1.0', '3.2.0-rc.1'], matchesOf({ 1: ['3.1.0', '3.2.0-rc.1'] }))

    expect(picked.map(test => test.version)).toEqual(['3.1.0'])
  })

  test('versions matched by two overrides form their own group', () => {
    const overlapping = matchesOf({ 0: ['1.0.0', '1.5.0'], 1: ['1.5.0', '3.0.0'] })
    const picked = pickTests(tool, ['1.0.0', '1.5.0', '3.0.0'], overlapping)

    expect(picked.map(test => test.version)).toEqual(['1.0.0', '1.5.0', '3.0.0'])
  })

  test('with no range matches there is one test, on the newest version', () => {
    expect(pickTests(tool, all, new Map())).toEqual([{ version: '3.1.0', exes: ['tool', 'tool-keygen'] }])
  })

  test('is empty when proto lists no versions', () => {
    expect(pickTests(tool, [], matches)).toEqual([])
  })
})

describe('normalizePluginType', () => {
  test('maps both spellings a companion file may use to the same catalog type', () => {
    expect(normalizePluginType('cli')).toBe('proto:cli')
    expect(normalizePluginType('command-line')).toBe('proto:cli')
    expect(normalizePluginType('dependency-manager')).toBe('proto:dependency-manager')
    expect(normalizePluginType('package-manager')).toBe('proto:dependency-manager')
  })

  test('maps the remaining types', () => {
    expect(normalizePluginType('language')).toBe('proto:language')
    expect(normalizePluginType('version-manager')).toBe('proto:version-manager')
  })

  test('rejects a type proto does not know', () => {
    expect(() => normalizePluginType('library')).toThrow('Unknown plugin type: "library"')
    expect(() => normalizePluginType(undefined)).toThrow('Unknown plugin type')
  })
})

describe('normalize', () => {
  test('reads the catalog fields of a manifest', () => {
    expect(normalize(tool)).toEqual({
      name: 'Tool',
      description: 'A tool',
      pluginType: 'proto:cli',
      projectUrl: 'https://github.com/acme/tool',
      versionSource: 'proto:git',
      platforms: ['linux', 'windows'],
      hasPackages: false,
      formatVersion: '2',
      minProtoVersion: '0.63.0',
    })
  })

  test('a manifest without a repository URL falls back to the git URL', () => {
    const raw = { format: '2', resolve: { git_url: 'https://github.com/acme/tool' } }

    expect(normalize(raw).projectUrl).toBe('https://github.com/acme/tool')
  })

  test('counts a platform that only an override declares, once', () => {
    const raw = {
      format: '2',
      platform: { linux: {} },
      overrides: [{ platform: { linux: {}, macos: {} } }, { platform: { macos: {}, windows: {} } }],
    }

    expect(normalize(raw).platforms).toEqual(['linux', 'macos', 'windows'])
  })

  test('names where versions come from', () => {
    expect(normalize({ format: '2', resolve: { git_url: 'https://github.com/acme/tool' } }).versionSource)
      .toBe('proto:git')
    expect(normalize({ format: '2', resolve: { index_url: 'https://example.com/v.json' } }).versionSource)
      .toBe('proto:manifest')
    expect(normalize({ format: '2', source: { versions: ['1.0.0'] } }).versionSource).toBe('proto:static')
    expect(normalize({ format: '2' }).versionSource).toBe('proto:unknown')
  })

  test('reports packages when the manifest has globals settings', () => {
    expect(normalize({ format: '2' }).hasPackages).toBe(false)
    expect(normalize({ format: '2', locate: { globals_prefix: 'tool-' } }).hasPackages).toBe(true)
    expect(normalize({ format: '2', locate: { globals_lookup_dirs: ['$HOME/.tool/bin'] } }).hasPackages).toBe(
      true,
    )
  })

  test('the companion file wins over the manifest', () => {
    const companion = {
      name: 'Tool Pro',
      description: 'From the companion',
      type: 'language',
      project_url: 'https://tool.example.com',
    }

    expect(normalize(tool, companion)).toMatchObject({
      name: 'Tool Pro',
      description: 'From the companion',
      pluginType: 'proto:language',
      projectUrl: 'https://tool.example.com',
    })
  })

  test('an empty companion value does not hide the manifest value', () => {
    expect(normalize(tool, { name: '  ', description: '' })).toMatchObject({
      name: 'Tool',
      description: 'A tool',
    })
  })

  test('a companion cannot change where versions come from or the platforms', () => {
    const companion = { version_source: 'proto:static', platforms: ['solaris'] }

    expect(normalize(tool, companion)).toMatchObject({
      versionSource: 'proto:git',
      platforms: ['linux', 'windows'],
    })
  })

  test('a missing name or description is left empty for the caller to reject', () => {
    expect(normalize({ format: '2' })).toMatchObject({ name: '', description: '' })
    expect(normalize({ format: '2', metadata: { name: ' ' } })).toMatchObject({ name: '', description: '' })
  })

  test('a manifest without a type is a command-line tool', () => {
    expect(normalize({ format: '2' }).pluginType).toBe('proto:cli')
  })

  test('rejects a type proto does not know, from either file', () => {
    expect(() => normalize({ format: '2', metadata: { type: 'library' } })).toThrow('Unknown plugin type')
    expect(() => normalize(tool, { type: 'library' })).toThrow('Unknown plugin type')
  })
})

describe('parseVersionsOutput', () => {
  const output = JSON.stringify({
    versions: [{ version: '1.0.0' }, { version: '1.1.0' }, { released: '2024-01-01' }],
    remote_aliases: { latest: '1.1.0', stable: '1.0.0' },
    local_aliases: { stable: '1.1.0' },
  })

  test('reads the versions and aliases proto prints', () => {
    expect(parseVersionsOutput(output)).toEqual({
      versions: ['1.0.0', '1.1.0'],
      aliases: { latest: '1.1.0', stable: '1.1.0' },
    })
  })

  test('skips warning lines proto prints ahead of the JSON', () => {
    const noisy = `[WARN] proto:plugin Something is deprecated\n${output}`

    expect(parseVersionsOutput(noisy)).toEqual(parseVersionsOutput(output))
  })

  test('is empty when proto reports nothing', () => {
    expect(parseVersionsOutput('{}')).toEqual({ versions: [], aliases: {} })
  })

  test('throws on output that holds no JSON, for the caller to report', () => {
    expect(() => parseVersionsOutput('proto: command not found')).toThrow()
  })
})

describe('companionTests', () => {
  test('is empty without a companion file or a tests list', () => {
    expect(companionTests(undefined)).toEqual([])
    expect(companionTests({ name: 'Tool' })).toEqual([])
  })

  test('reads each [[tests]] entry, with its executables when it lists them', () => {
    const companion = toml(`
[[tests]]
version = "1.2.3"

[[tests]]
version = "latest"
exes = ["tool", "tool-keygen"]
`)

    expect(companionTests(companion)).toEqual([{ version: '1.2.3', exes: undefined }, {
      version: 'latest',
      exes: ['tool', 'tool-keygen'],
    }])
  })

  test('drops an entry that names no version', () => {
    expect(companionTests({ tests: [{ exes: ['tool'] }, { version: '' }, 'latest'] })).toEqual([])
  })
})

describe('mergeTests', () => {
  test('keeps one test per version, in first-seen order', () => {
    const merged = mergeTests([{ version: 'latest', exes: [] }, { version: '1.0.0', exes: ['tool'] }, {
      version: 'latest',
      exes: ['tool'],
    }])

    expect(merged).toEqual([{ version: 'latest', exes: ['tool'] }, { version: '1.0.0', exes: ['tool'] }])
  })

  test('joins the executables of a repeated version without duplicates', () => {
    const merged = mergeTests([{ version: '1.0.0', exes: ['tool', 'tool-keygen'] }, {
      version: '1.0.0',
      exes: ['tool-keygen', 'tool-inspect'],
    }])

    expect(merged).toEqual([{ version: '1.0.0', exes: ['tool', 'tool-keygen', 'tool-inspect'] }])
  })
})

describe('testsWithoutOverrides', () => {
  const twoExes = toml(`
[locate.exes.tool]
exe_path = "bin/tool"
primary = true

[locate.exes.tool-keygen]
exe_path = "bin/tool-keygen"
`)

  test('the latest test checks every declared executable, not only the primary', () => {
    expect(testsWithoutOverrides(twoExes, [])).toEqual([{
      version: 'latest',
      exes: ['bin/tool', 'bin/tool-keygen'],
    }])
  })

  test('a manifest that declares no executables gets a latest test with nothing extra to check', () => {
    expect(testsWithoutOverrides({}, [])).toEqual([{ version: 'latest', exes: [] }])
  })

  test('a companion test without its own list checks the declared executables', () => {
    expect(testsWithoutOverrides(twoExes, [{ version: '1.0.0' }])).toEqual([{
      version: 'latest',
      exes: ['bin/tool', 'bin/tool-keygen'],
    }, { version: '1.0.0', exes: ['bin/tool', 'bin/tool-keygen'] }])
  })

  test('a companion test that lists executables checks exactly those', () => {
    expect(testsWithoutOverrides(twoExes, [{ version: '1.0.0', exes: ['bin/tool'] }])).toEqual([{
      version: 'latest',
      exes: ['bin/tool', 'bin/tool-keygen'],
    }, { version: '1.0.0', exes: ['bin/tool'] }])
  })
})
