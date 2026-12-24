#!/usr/bin/env bash
# Runs every Luau spec at once, on the compiler in this repo.
cd "$(dirname "$0")/.." || exit 1
fail=0; pids=(); logs=$(mktemp -d)
for spec in systems/luau/*/tests/*.spec.luau; do
  node systems/typescript/luau-js/run.mjs "$spec" >"$logs/$(basename "$spec")" 2>&1 & pids+=($!)
done
for p in "${pids[@]}"; do wait "$p" || fail=1; done
for f in "$logs"/*; do echo "== $(basename "$f")"; cat "$f"; done
rm -r "$logs"; exit $fail
