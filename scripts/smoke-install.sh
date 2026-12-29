#!/usr/bin/env bash
# Usage:
#   ./scripts/smoke-install.sh                # install every plugin
#   ./scripts/smoke-install.sh taplo gh       # install only these plugins
#   TARGETS="taplo gh" ./scripts/smoke-install.sh
#
# Builds the smoke plan (scripts/build-prototools.ts), then installs every
# version in it. A v2 plugin with overrides gets one version per distinct
# override combination, everything else gets `latest`.
#
# Installs go into a throwaway proto home inside the smoke directory, emptied
# on every run. A version already present in ~/.proto (a CI cache, an earlier
# run) would be reported as installed without its download being tried.
#
# Expects to run from the repo root with bun and proto on PATH.
set -euo pipefail

export SMOKE_DIR="${SMOKE_DIR:-/tmp/proto-smoke}"

# proto ignores [plugins] in a config it does not trust. CI trusts every
# config, a local run has to trust the smoke directory explicitly.
export PROTO_TRUSTED_PATHS="$SMOKE_DIR"

bun run scripts/build-prototools.ts "$@"

cd "$SMOKE_DIR"
cat .prototools

# Set only now: bun above is a shim that needs the real proto home.
export PROTO_HOME="$SMOKE_DIR/.smoke-proto-home"
rm -rf "$PROTO_HOME"

failed=0
while IFS=$'\t' read -r -u 3 id version _; do
  [ -z "$id" ] && continue
  echo "--- install $id $version ---"
  if ! proto install "$id" "$version"; then
    echo "  FAIL: proto install $id $version"
    failed=1
  fi
done 3< .smoke-plan.tsv

exit "$failed"
