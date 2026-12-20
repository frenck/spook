#!/usr/bin/env bash
# Test the published Open VSX builds without reading or changing a user profile.
set -euo pipefail

cd "$(dirname "$0")/../../.."
: "${SPOOK_CODE_SERVER_ROOT:?Set the path to the standalone code-server directory}"
root=$(mktemp -d "${TMPDIR:-/tmp}/spook-companions.XXXXXXXX")
trap 'rm -rf "$root"' EXIT
extensions=()

companion() {
  local publisher=$1 name=$2 version=$3 digest=$4
  local archive="$publisher.$name-$version.vsix"
  curl -fsSL --proto '=https' --retry 3 --max-time 120 \
    "https://open-vsx.org/api/$publisher/$name/$version/file/$archive" \
    -o "$root/$archive"
  (cd "$root" && printf '%s  %s\n' "$digest" "$archive" | sha256sum -c -)
  unzip -qq "$root/$archive" 'extension/*' -d "$root/$name"
  extensions+=("$root/$name/extension")
}

companion redhat vscode-yaml 2.0.0 4bba62ccda962b720dcb0829e85cf4109c94e86653dcd39fd7500c3687ad8c60
companion esbenp prettier-vscode 12.4.0 fb730ea4306d09cdc0a3aaa9e9baae28058cc97a4fbfce8b056b377a0639a9fe
companion PKief material-icon-theme 5.41.0 80dde1f393b9be78f372eab9056ade2333c675dee3f48d43d1dbd081236a97d2
companion usernamehw errorlens 3.30.0 b236000f50998b992289b2d354dcbd4fc99b64c75850eebcbb986f7a210c34f4
companion ESPHome esphome-vscode 2025.7.0 1f133fb292b32efc9fb838b804804253ecfd7030f8874599e2ab40a8886420bb

SPOOK_TEST_YAML_EXTENSION="$root/vscode-yaml/extension" npm run test:web
uv run --project .. --frozen --with home-assistant-frontend==20261125.5 \
  --with rf-protocols==4.3.0 npm run test:coexistence -- --managed "${extensions[@]}"
