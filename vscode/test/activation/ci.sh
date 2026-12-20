#!/usr/bin/env bash
# The pull request and release jobs exercise the same packages on Ubuntu.
set -euo pipefail

cd "$(dirname "$0")/../.."
# Pull requests build once and run both versions here. Release jobs download
# the same verified pair on separate runners, one for each host version.
case "${1-all}" in
  all) hosts=(stable minimum) ;;
  stable|minimum) hosts=("$1") ;;
  *) echo "Expected stable, minimum or all" >&2; exit 2 ;;
esac

node --test test/activation/activate.test.cjs test/activation/host-report.test.mjs
npx --no-install playwright install chromium --only-shell

# All Web checks on one runner share the same local port.
for host in "${hosts[@]}"; do
  args=(--)
  if [[ "$host" == minimum ]]; then args=(-- --minimum); fi
  timeout --kill-after=30s 5m xvfb-run -a npm run test:desktop "${args[@]}"
  timeout --kill-after=30s 5m xvfb-run -a npm run test:desktop:home "${args[@]}"
  npm run test:web "${args[@]}"
  npm run test:sign-in "${args[@]}"
  npm run test:home "${args[@]}"
done

# Studio uses its own pinned build, independent of the desktop version.
if [[ "${1-all}" == minimum ]]; then exit 0; fi

export SPOOK_CODE_SERVER_ROOT="${RUNNER_TEMP:?}/code-server"
archive="$RUNNER_TEMP/code-server.tar.gz"
curl -fsSL --retry 3 -o "$archive" \
  https://github.com/coder/code-server/releases/download/v4.146.0/code-server-4.146.0-linux-amd64.tar.gz
echo "cf7e82ca5fe1df664d43a43d900c3c9710f8f3403a5e8d0e18f6a12d10d7401b  $archive" | sha256sum --check
mkdir -p "$SPOOK_CODE_SERVER_ROOT"
tar -xzf "$archive" --strip-components=1 -C "$SPOOK_CODE_SERVER_ROOT"
node test/activation/studio/mcp.mjs
npm run test:debug
npm run test:studio
