#!/usr/bin/env bash
# Usage:
#   ./scripts/smoke-test.sh                  # test every row of the plan
#   ./scripts/smoke-test.sh taplo            # test one plugin
#   ./scripts/smoke-test.sh taplo gh         # test multiple plugins
#   TARGETS="taplo gh" ./scripts/smoke-test.sh   # via env var (CI-friendly)
#
# Reads .smoke-plan.tsv from the working directory, so run it in the smoke
# directory (/tmp/proto-smoke) after scripts/smoke-install.sh. Rows are tab
# separated: id, version, primary_no_bin, exes (comma separated, may be empty).
#
# Uses the proto home that smoke-install.sh filled, and trusts the generated
# config in the working directory, as smoke-install.sh does.
#
# Expects proto on PATH.
set -euo pipefail

PLAN=".smoke-plan.tsv"

fail() {
  echo "  FAIL: $*"
  exit 1
}

[ -f "$PLAN" ] || fail "no $PLAN in $(pwd), run scripts/smoke-install.sh first"

export PROTO_TRUSTED_PATHS="$PWD"
export PROTO_HOME="$PWD/.smoke-proto-home"

[ -d "$PROTO_HOME" ] || fail "no $PROTO_HOME, run scripts/smoke-install.sh first"

# Arg priority: positional args > TARGETS env var > every row
if [ $# -gt 0 ]; then
  targets="$*"
else
  targets="${TARGETS:-}"
fi

is_target() {
  [ -z "$(printf '%s' "$targets" | tr -d '[:space:]')" ] && return 0
  local target
  for target in $targets; do
    [ "$target" = "$1" ] && return 0
  done
  return 1
}

tested=0
while IFS=$'\t' read -r -u 3 id version primary_no_bin exes; do
  [ -z "$id" ] && continue
  is_target "$id" || continue

  echo "--- $id $version ---"

  bin=$(proto bin "$id" "$version") ||
    fail "proto bin exited non-zero"

  store="$PROTO_HOME/tools/$id/"
  [[ $bin == "$store"* ]] ||
    fail "resolved outside $store: $bin"

  [ -f "$bin" ] || fail "file missing at $bin"
  if [ "$primary_no_bin" != "true" ]; then
    [ -x "$bin" ] || fail "not executable at $bin"
  fi

  echo "  OK: $bin"

  # The tool directory is the path up to and including the version segment.
  rest="${bin#"$store"}"
  tool_dir="$store${rest%%/*}"

  IFS=',' read -r -a expected <<< "$exes"
  for exe in "${expected[@]}"; do
    [ -z "$exe" ] && continue
    [ -e "$tool_dir/$exe" ] || fail "declared executable missing at $tool_dir/$exe"
    echo "  OK: $tool_dir/$exe"
  done

  tested=$((tested + 1))
done 3< "$PLAN"

if [ "$tested" -eq 0 ] && [ -n "$(printf '%s' "$targets" | tr -d '[:space:]')" ]; then
  fail "no plan row matched: $(printf '%s' "$targets" | tr '\n' ' ')"
fi

echo "--- smoke test: $tested test(s) passed ---"
