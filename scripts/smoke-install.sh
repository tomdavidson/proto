#!/usr/bin/env bash
# Usage:
#   ./scripts/smoke-install.sh                # install every plugin
#   ./scripts/smoke-install.sh taplo gh       # install only these plugins
#   TARGETS="taplo gh" ./scripts/smoke-install.sh
#
# Expects to run from the repo root with bun and proto on PATH.
set -euo pipefail

# proto ignores [plugins] in a config it does not trust. CI trusts every
# config, a local run has to trust the smoke directory explicitly.
export PROTO_TRUSTED_PATHS=/tmp/proto-smoke

bun run scripts/build-prototools.ts "$@"
mkdir -p /tmp/proto-smoke
cp .prototools.test /tmp/proto-smoke/.prototools
cd /tmp/proto-smoke
cat .prototools
proto install -y
proto status --json
