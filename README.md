# proto-plugins

TOML plugin schemas for [proto](https://moonrepo.dev/proto), a next-generation toolchain manager by moonrepo.

Browse the catalog at **[tomdavidson.github.io/proto](https://tomdavidson.github.io/proto)**.

## Usage

Add a plugin to your `.prototools`:

```shell
proto plugin add <id> "https://tomdavidson.github.io/proto/<id>.toml"
```

Then install:

```shell
proto install <id>
```

See the [proto non-WASM plugin docs](https://moonrepo.dev/docs/proto/non-wasm-plugin) for the schema reference. Every plugin here uses format v2, which needs proto 0.63 or later.

## Development

Plugins live in `plugins/*.toml`, in format v2. To add one, follow [doc/new-plugin-instructions.md](doc/new-plugin-instructions.md).

The CI workflow (`.github/workflows/ci.yml`) does this:

1. On every pull request and push, it runs the unit specs, then schema-checks, installs and smoke-tests the plugins that changed.
2. On push to `main`, it builds a `plugins.jsonld` catalog and deploys it alongside the TOML files and `index.html` to GitHub Pages.

Scripts (run with [Bun](https://bun.sh)):

- `scripts/build-prototools.ts` generates the smoke-test `.prototools.test` file and the smoke plan.
- `scripts/build-jsonld.ts` produces the JSON-LD catalog consumed by the web frontend.
- `scripts/smoke-install.sh` and `scripts/smoke-test.sh` install the planned versions into a throwaway proto home and check their executables.
- `bun test` runs the specs for `scripts/lib/manifest-core.ts`.

## License

See [LICENSE](LICENSE).
