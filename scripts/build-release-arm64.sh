#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_VERSION="$(node -p "require('${REPO_ROOT}/package.json').version")"

APK_DIR="${REPO_ROOT}/android/app/build/outputs/apk/release"
BASE_APK="${APK_DIR}/app-release.apk"
VERSIONED_APK="${APK_DIR}/tsmax-v${APP_VERSION}-arm64-release.apk"

(
  cd "${REPO_ROOT}/android"
  ./gradlew :app:assembleRelease \
    -PreactNativeArchitectures=arm64-v8a \
    -PtsmaxAbiFilters=arm64-v8a
)

if [ ! -f "${BASE_APK}" ]; then
  echo "ERROR: Expected APK not found at ${BASE_APK}" >&2
  exit 1
fi

cp -f "${BASE_APK}" "${VERSIONED_APK}"
echo "Built versioned Release APK:"
echo "  ${VERSIONED_APK}"
ls -lh "${VERSIONED_APK}"
