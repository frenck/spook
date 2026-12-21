#!/usr/bin/env bash
# Test the published companions without reading or changing a user profile.
set -euo pipefail

cd "$(dirname "$0")/../../.."
: "${SPOOK_CODE_SERVER_ROOT:?Set the path to the standalone code-server directory}"
root=$(mktemp -d "${TMPDIR:-/tmp}/spook-companions.XXXXXXXX")
trap 'rm -rf "$root"' EXIT
extensions=()
case "$*" in
  "") registry=open-vsx ;;
  --studio-7.2.0) registry=marketplace ;;
  *) echo "Usage: pinned.sh [--studio-7.2.0]" >&2; exit 2 ;;
esac

companion() {
  local publisher=$1 name=$2 version=$3 digest=$4
  local archive="$publisher.$name-$version.vsix"
  local url="https://open-vsx.org/api/$publisher/$name/$version/file/$archive"
  if [[ "$registry" == marketplace ]]; then
    url="https://marketplace.visualstudio.com/_apis/public/gallery/publishers/$publisher/vsextensions/$name/$version/vspackage"
  fi
  curl -fsSL --compressed --proto '=https' --retry 3 --max-time 120 \
    "$url" \
    -o "$root/$archive"
  (cd "$root" && printf '%s  %s\n' "$digest" "$archive" | sha256sum -c -)
  unzip -qq "$root/$archive" 'extension/*' -d "$root/$name"
  extensions+=("$root/$name/extension")
}

if [[ "$registry" == marketplace ]]; then
  # hassio-addons/app-vscode v7.2.0, with Spook replacing Config Helper.
  companion emilast LogFileHighlighter 3.5.2 144d12fdbfa3d23c62db9a8ee1d77864042e0cd07e052af57006878a6513bf0c
  companion lukas-tr materialdesignicons-intellisense 4.1.0 8716d4d9f75736bde5a59610a05eb75d038519b267a8222647c5cd4d7507df12
  companion oderwat indent-rainbow 8.3.1 74e89cc9ad01dacae24dc0d2742ca1b69d0c731e5be9351a14a55bd185378d47
  companion redhat vscode-yaml 1.24.0 0668758312a7fa6beda259ca5a6849d90c5d519df6415edbe246c135e06d7168
  companion esbenp prettier-vscode 12.4.0 46d22a567b35ebe5bdffd7280457742cd67e65d7e1b250bb775ab2be86479a42
  companion usernamehw errorlens 3.28.0 edebbbcbd211d6ec52159d08a650e2785b778966dc99dc1fd6501c5eaf92e02f
  companion ESPHome esphome-vscode 2026.4.0 e81909fb3bacae3644cf45dbf66ae91f1571caee9803095b1719bdcd0bc87fe6
else
  companion redhat vscode-yaml 2.0.0 4bba62ccda962b720dcb0829e85cf4109c94e86653dcd39fd7500c3687ad8c60
  companion esbenp prettier-vscode 12.4.0 fb730ea4306d09cdc0a3aaa9e9baae28058cc97a4fbfce8b056b377a0639a9fe
  companion usernamehw errorlens 3.30.0 b236000f50998b992289b2d354dcbd4fc99b64c75850eebcbb986f7a210c34f4
  companion ESPHome esphome-vscode 2025.7.0 1f133fb292b32efc9fb838b804804253ecfd7030f8874599e2ab40a8886420bb
fi
# The fixture also exercises a user-installed icon theme in both profiles.
registry=open-vsx
companion PKief material-icon-theme 5.41.0 80dde1f393b9be78f372eab9056ade2333c675dee3f48d43d1dbd081236a97d2

SPOOK_TEST_YAML_EXTENSION="$root/vscode-yaml/extension" npm run test:web
uv run --project .. --frozen --with home-assistant-frontend==20261125.5 \
  --with rf-protocols==4.3.0 npm run test:coexistence -- --managed "$@" "${extensions[@]}"
