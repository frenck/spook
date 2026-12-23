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

node --test test/activation/activate.test.cjs test/activation/host-report.test.mjs \
  test/activation/studio/rollback.test.mjs test/activation/studio/route.test.mjs
npx --no-install playwright install chromium --only-shell
node test/activation/localized-layout.mjs
node test/activation/panel-zoom.mjs

# All Web checks on one runner share the same local port.
check_host() {
  local host=$1
  shift
  timeout --kill-after=30s 5m xvfb-run -a npm run test:desktop -- "$@"
  timeout --kill-after=30s 5m xvfb-run -a bash test/activation/connected.sh \
    "$host" test/activation/desktop.mjs
  timeout --kill-after=30s 5m xvfb-run -a bash test/activation/connected.sh "$host" configuration
  npm run test:web -- "$@"
  npm run test:sign-in -- "$@"
  bash test/activation/connected.sh "$host" test/activation/web/edit.mjs
}
for host in "${hosts[@]}"; do
  if [[ "$host" == minimum ]]; then
    check_host "$host" --minimum
  else
    check_host "$host"
  fi
done

# Locale loading uses the stable package once, including on release runners.
if [[ "${1-all}" == minimum ]]; then exit 0; fi

timeout --kill-after=30s 5m xvfb-run -a node test/activation/locales.mjs
timeout --kill-after=10s 2m node test/activation/web/locales.mjs
timeout --kill-after=10s 5m npm run test:lost-connection
timeout --kill-after=10s 2m node test/activation/web/practice.mjs

# Studio uses its own pinned build, independent of the desktop version.
export SPOOK_CODE_SERVER_ROOT="${RUNNER_TEMP:?}/code-server"
archive="$RUNNER_TEMP/code-server.tar.gz"
curl -fsSL --retry 3 -o "$archive" \
  https://github.com/coder/code-server/releases/download/v4.146.0/code-server-4.146.0-linux-amd64.tar.gz
echo "cf7e82ca5fe1df664d43a43d900c3c9710f8f3403a5e8d0e18f6a12d10d7401b  $archive" | sha256sum --check
mkdir -p "$SPOOK_CODE_SERVER_ROOT"
tar -xzf "$archive" --strip-components=1 -C "$SPOOK_CODE_SERVER_ROOT"
# Exercise the TextMate injection with the actual host grammar and engine.
VSCODE_YAML_SYNTAXES="$SPOOK_CODE_SERVER_ROOT/lib/vscode/extensions/yaml/syntaxes" \
  NODE_PATH="$SPOOK_CODE_SERVER_ROOT/lib/vscode/node_modules" \
  node --test test/syntaxes/jinja.test.ts
node test/activation/studio/mcp.mjs
npm run test:debug
# Exercise the upgrade from the last integration without editor commands.
# legacy.mjs checks the release digest before extracting anything.
export SPOOK_LEGACY_ZIP="$RUNNER_TEMP/spook-6.1.0.zip"
curl --proto '=https' -fsSL --retry 3 --max-time 90 \
  https://github.com/frenck/spook/releases/download/v6.1.0/spook.zip \
  -o "$SPOOK_LEGACY_ZIP"
npm run test:studio
