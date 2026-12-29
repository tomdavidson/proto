#!/usr/bin/env bash
# Usage:
#   ./scripts/schema-check.sh                          # check all plugins
#   ./scripts/schema-check.sh taplo                    # check one plugin
#   ./scripts/schema-check.sh taplo gh                 # check multiple plugins
#   ./scripts/schema-check.sh $CHANGED                 # from an env var
#   bash scripts/schema-check.sh ${{ steps.targets.outputs.ids }}  # from CI step output
#
# Every plugin file is checked against the format v2 schema, so a file without
# format = "2" fails. catalog/<id>.toml is checked too when it exists.
#
# Expects to run from the repo root with taplo and jsonschema on PATH.
set -euo pipefail

PLUGIN_SCHEMA="schema/proto-plugin.schema.json"
COMPANION_SCHEMA="schema/catalog-companion.schema.json"

check_toml() {
  local schema="$1" file="$2" output
  if output=$(taplo check --schema "file://$(pwd)/$schema" "$file" 2>&1); then
    echo "  OK: $file ($schema)"
  else
    printf '%s\n' "$output"
    echo "  FAIL: $file ($schema)"
    return 1
  fi
}

if [ $# -gt 0 ]; then
  targets=$(printf '%s\n' "$@")
else
  targets=$(for p in plugins/*; do
    [ -f "$p" ] || continue
    name="${p##*/}"
    printf '%s\n' "${name%.*}"
  done)
fi

files=()
companions=()
while IFS= read -r id; do
  [ -z "$id" ] && continue
  for ext in toml json yaml yml; do
    [ -f "plugins/$id.$ext" ] && files+=("plugins/$id.$ext")
  done
  [ -f "catalog/$id.toml" ] && companions+=("catalog/$id.toml")
done <<< "$targets"

if [ ${#files[@]} -eq 0 ]; then
  if [ $# -gt 0 ]; then
    echo "--- schema check: no plugin file matched: $* ---"
    exit 1
  fi
  echo "--- schema check: no targets ---"
  exit 0
fi

echo "--- schema check: ${#files[@]} file(s) ---"

failed=0
for f in "${files[@]}"; do
  case "$f" in
    *.toml)
      check_toml "$PLUGIN_SCHEMA" "$f" || failed=1
      ;;
    *.json | *.yaml | *.yml)
      if jsonschema -d 2020 "$PLUGIN_SCHEMA" -i "$f"; then
        echo "  OK: $f ($PLUGIN_SCHEMA)"
      else
        echo "  FAIL: $f ($PLUGIN_SCHEMA)"
        failed=1
      fi
      ;;
  esac
done

for f in ${companions[@]+"${companions[@]}"}; do
  check_toml "$COMPANION_SCHEMA" "$f" || failed=1
done

exit "$failed"
