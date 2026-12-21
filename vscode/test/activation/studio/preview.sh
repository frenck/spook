#!/usr/bin/env bash
# Prepare the local app, then test its built-in extension outside the image.
set -euo pipefail

cd "$(dirname "$0")/../../../.."
: "${SPOOK_CODE_SERVER_ROOT:?Set the path to the standalone code-server directory}"
tag=${1:?Supply the packaged release tag}
output=${2:?Supply a new absolute directory for the app}
[[ "$output" == /* ]] || { echo "Use an absolute app path" >&2; exit 1; }
archive=$(mktemp)
defaults=$(mktemp)
trap 'rm -f "$archive" "$defaults"' EXIT
commit=$(uv run --frozen python -c 'from script.editor_preview import STUDIO; print(STUDIO)')
curl --proto '=https' -fsSL --retry 3 --max-time 120 \
  "https://codeload.github.com/hassio-addons/app-vscode/tar.gz/$commit" -o "$archive"
uv run --frozen python -m script.editor_preview "$tag" "$archive" "$output"
tar -xOzf "$archive" "app-vscode-$commit/vscode/rootfs/root/.code-server/settings.json" > "$defaults"
cd vscode
# Always verify the matching pair. A trusted previous ZIP adds a separate
# extension-first rehearsal with a fresh home and profile.
preview() {
  uv run --project .. --frozen --with home-assistant-frontend==20261125.5 \
    --with rf-protocols==4.3.0 node test/activation/studio/preview.mjs "$output" "$defaults" "$@"
}
preview
if [[ -n "${SPOOK_PREVIOUS_ZIP:-}" ]]; then
  preview "$SPOOK_PREVIOUS_ZIP"
fi
