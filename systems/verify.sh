#!/usr/bin/env bash
# Tests every system in this repo, side by side, and prints one line for each.
#
#   bash systems/verify.sh          everything this machine has the tools for
#   bash systems/verify.sh rust go  only these
#
# Build files go to a temporary folder, so the repo stays clean. Exits with 1 if anything
# failed, and then prints that test's whole output.
set -u
cd "$(dirname "$0")" || exit 1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
here=$PWD
tmp=$work
# Windows programs need C:/ paths.
command -v cygpath >/dev/null && { here=$(cygpath -m "$here"); tmp=$(cygpath -m "$tmp"); }

names=(luau lua typescript rust cpp java csharp python sql go glsl)
declare -A needs=(
  [luau]=node [lua]=lua [typescript]=node [rust]=cargo [cpp]=g++ [java]=javac
  [csharp]=dotnet [python]=python [sql]=node [go]=go [glsl]=glslangValidator
)
# Windows ships a "python" that only opens the Store, so ask each one to actually run.
for p in python3 python py; do "$p" -c "" >/dev/null 2>&1 && { needs[python]=$p; break; }; done

run_luau()       { bash run-luau.sh; }
run_lua()        { cd lua/dungeon && lua test.lua; }
run_typescript() { node --no-warnings typescript/luau-js/tests/test.mjs; }
run_rust()       { cd rust/rollback && CARGO_TARGET_DIR="$tmp/rust" cargo test --quiet -- --nocapture; }
run_cpp()        { g++ -std=c++20 -O2 -DSOFTBODY_TEST cpp/softbody/softbody.cpp -o "$tmp/softbody" && "$tmp/softbody"; }
run_java()       { javac -d "$tmp/java" java/lantern/Lantern.java && java -cp "$tmp/java" Lantern test; }
run_csharp()     { cp -r csharp/goap "$tmp/goap" && dotnet run -c Release --project "$tmp/goap" -- test; }
run_python()     { "${needs[python]}" -B python/erosion/test_erosion.py; }
run_sql()        { node --no-warnings sql/telemetry/run.mjs; }
run_go()         { cd go/matchmaker && go vet ./... && go test -race -v ./...; }
run_glsl()       { glslangValidator -S frag glsl-hlsl/storm/storm.frag; }

picked=("${@:-${names[@]}}")
[ $# -eq 0 ] && picked=("${names[@]}")
declare -A pids
for name in "${picked[@]}"; do
  if ! declare -F "run_$name" >/dev/null; then echo "there's no system called $name"; exit 2; fi
  command -v "${needs[$name]}" >/dev/null 2>&1 || continue
  ( began=$EPOCHREALTIME; "run_$name" >"$work/$name.log" 2>&1; code=$?
    printf '%d.%d' $(( (${EPOCHREALTIME/./} - ${began/./}) / 1000000 )) $(( (${EPOCHREALTIME/./} - ${began/./}) / 100000 % 10 )) >"$work/$name.time"
    exit $code ) &
  pids[$name]=$!
done
failed=()
for name in "${picked[@]}"; do
  if [ -z "${pids[$name]:-}" ]; then printf '%-11s skipped, no %s here\n' "$name" "${needs[$name]}"; continue; fi
  if wait "${pids[$name]}"; then printf '%-11s ok      %5s s\n' "$name" "$(cat "$work/$name.time")"
  else printf '%-11s FAILED\n' "$name"; failed+=("$name"); fi
done
for name in ${failed[@]+"${failed[@]}"}; do printf '\n---- %s ----\n' "$name"; cat "$work/$name.log"; done
if [ -n "${VERBOSE:-}" ]; then for f in "$work"/*.log; do printf '\n---- %s ----\n' "$(basename "$f" .log)"; cat "$f"; done; fi
[ ${#failed[@]} -eq 0 ]
