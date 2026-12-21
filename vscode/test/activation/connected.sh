#!/usr/bin/env bash
# Pair each VS Code host with an explicit Home Assistant version. The other
# Studio and protocol checks continue to exercise the repository lock.
set -euo pipefail

cd "$(dirname "$0")/../.."
host=${1:-}
case "$host" in
  minimum)
    core=$(unzip -p dist/spook.vsix extension/dist/contract.json |
      python3 -c 'import json, sys; print(json.load(sys.stdin)["homeassistant_min"])')
    frontend=20261125.5
    ;;
  stable)
    core=2026.12.3
    frontend=20261125.7
    ;;
  *) echo "Expected stable or minimum" >&2; exit 2 ;;
esac
shift
if [[ $# != 1 ]]; then echo "Expected exactly one editor test" >&2; exit 2; fi
case "${1:-}" in
  test/activation/desktop.mjs) editor=Desktop; set -- "$1" --connected ;;
  configuration) editor="Remote configuration"; set -- test/activation/desktop.mjs --configuration ;;
  test/activation/web/edit.mjs) editor=Web; set -- "$1" ;;
  *) echo "Expected a connected editor test" >&2; exit 2 ;;
esac
if [[ "$host" == minimum ]]; then set -- "$@" --minimum; fi
[[ "$core" =~ ^[0-9]{4}\.[0-9]+\.[0-9]+$ ]] || exit 1
runtime=(uv run --project .. --frozen --with "homeassistant==$core"
  --with "home-assistant-frontend==$frontend" --with rf-protocols==4.3.0)

# Fail when a version bump leaves the frontend pin behind.
"${runtime[@]}" python - "$core" "$frontend" <<'PY'
import json
from pathlib import Path
import sys
import homeassistant
from homeassistant.const import __version__

manifest = Path(homeassistant.__file__).parent / "components/frontend/manifest.json"
if __version__ != sys.argv[1] or (
    "home-assistant-frontend==" + sys.argv[2]
    not in json.loads(manifest.read_text())["requirements"]
):
    raise SystemExit("Check the Home Assistant and frontend pins in connected.sh")
PY
"${runtime[@]}" node "$@"
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  printf -- '- Connected tests passed on Home Assistant %s with frontend %s (%s)\n' \
    "$core" "$frontend" "$editor" >> "$GITHUB_STEP_SUMMARY"
fi
