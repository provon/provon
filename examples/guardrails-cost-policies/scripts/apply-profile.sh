#!/bin/sh
set -eu

script_dir=$(CDPATH= cd "$(dirname "$0")" && pwd)
example_dir=$(CDPATH= cd "$script_dir/.." && pwd)
profile=$example_dir/guardrails.json

if ! command -v provon >/dev/null 2>&1; then
  printf 'provon CLI is required. Install it or run it from the repository build.\n' >&2
  exit 1
fi

printf 'Replacing the project guardrail profile with %s\n' "$profile" >&2
printf 'Export the current profile first if you need to restore it.\n' >&2

provon gateway guardrails update --file "$profile"
provon gateway guardrails get
