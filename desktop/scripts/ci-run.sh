#!/usr/bin/env bash
# Runs a command. If it fails, what it said about the failure also becomes a
# note on the workflow run, readable without opening the whole log.
#   ci-run.sh TITLE COMMAND [ARGUMENT...]
title=$1; shift
log=$(mktemp)
"$@" 2>&1 | tee "$log"
code=${PIPESTATUS[0]}
if [ "$code" -ne 0 ]; then
  note() { sed -e 's/\x1b\[[0-9;]*m//g' -e 's/%/%25/g' | tr -d '\r' | head -c 3800 | awk '{printf "%s%%0A", $0}'; }
  echo "::error title=$title, what failed::$(grep -aE '^(FAILED|ERROR|E  )|error(\[|:)|panicked|^FAIL|installers \||✖|Error:|panicked|Not passed|does not|: No such' "$log" | head -50 | note)"
  echo "::error title=$title, the end::$(tail -n 45 "$log" | note)"
fi
exit "$code"
