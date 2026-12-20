#!/usr/bin/env bash
# The pull request and release jobs exercise the same packages on Ubuntu.
set -euo pipefail

cd "$(dirname "$0")/../.."
node --test test/activation/activate.test.cjs
timeout --kill-after=30s 5m xvfb-run -a npm run test:desktop
timeout --kill-after=30s 5m xvfb-run -a npm run test:desktop -- --minimum
timeout --kill-after=30s 5m xvfb-run -a npm run test:desktop:home
timeout --kill-after=30s 5m xvfb-run -a npm run test:desktop:home -- --minimum
npx --no-install playwright install chromium --only-shell

# These tests share the local VS Code Web port.
npm run test:web
npm run test:web -- --minimum
npm run test:sign-in
npm run test:home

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
