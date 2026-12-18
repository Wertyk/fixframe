#!/bin/sh
set -eu

dir=$(mktemp -d ./openui-build.XXXXXX)
trap 'rm -rf "$dir"' EXIT
openui --no-telemetry generate src/presentation/openui/library.tsx \
  --prompt-options promptOptions --out "$dir/prompt.txt"
# Drop generic OpenUI advice that conflicts with component-only children
# and read-only tools. Preserve the reference and tool-name checks.
sed -e "s| Always include defined variables in their parent's children/items array\\.$||" \
  -e 's|Sub-components can be inline or referenced; prefer references for better streaming.|Use named references for all children.|' \
  -e '/^Use these with Query() for read operations or Mutation()/d' \
  -e '/^CRITICAL: Use ONLY the tools/s/ If the user asks .*use realistic mock data.*$//' \
  "$dir/prompt.txt" > "$dir/filtered.txt"
mv "$dir/filtered.txt" "$dir/prompt.txt"
biome format --write "$dir/prompt.spec.json"

if [ "${1:-}" = --check ]; then
  for file in prompt.txt prompt.spec.json; do
    if ! cmp "$dir/$file" "src/generated/$file"; then
      echo "Outdated src/generated/$file. Run pnpm generate." >&2
      exit 1
    fi
  done
else
  mkdir -p src/generated
  mv "$dir/prompt.txt" "$dir/prompt.spec.json" src/generated/
  echo "Updated src/generated/prompt.txt and src/generated/prompt.spec.json"
fi
