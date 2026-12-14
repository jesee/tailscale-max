#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
GO_DIR="${REPO_ROOT}/go"
AAR_OUT_DIR="${REPO_ROOT}/modules/tsmax-core/android/libs"
AAR_OUT_PATH="${AAR_OUT_DIR}/tsmaxcore.aar"

export ANDROID_HOME="${ANDROID_HOME:-/home/baby/Android/Sdk}"
export ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-/home/baby/Android/Sdk}"
export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-${ANDROID_HOME}/ndk/27.2.12479018}"
export GOTOOLCHAIN="${GOTOOLCHAIN:-go1.27.5}"
export GOPROXY="${GOPROXY:-https://goproxy.cn,https://proxy.golang.org,direct}"

GOPATH_BIN="$(go env GOPATH)/bin"
export PATH="${PATH}:${GOPATH_BIN}"

if ! command -v gomobile >/dev/null 2>&1; then
  echo "ERROR: gomobile not found in PATH (${PATH}). Install with: go install golang.org/x/mobile/cmd/gomobile@latest" >&2
  exit 1
fi

if ! command -v gobind >/dev/null 2>&1; then
  echo "ERROR: gobind not found in PATH (${PATH}). Install with: go install golang.org/x/mobile/cmd/gobind@latest" >&2
  exit 1
fi

if [ ! -d "${ANDROID_NDK_HOME}" ]; then
  echo "ERROR: ANDROID_NDK_HOME does not exist: ${ANDROID_NDK_HOME}" >&2
  exit 1
fi

if [ ! -f "${GO_DIR}/go.mod" ]; then
  echo "ERROR: Go module not found at ${GO_DIR}/go.mod" >&2
  exit 1
fi

mkdir -p "${AAR_OUT_DIR}"

echo "Building unified Go core AAR -> ${AAR_OUT_PATH}"
echo "  ANDROID_HOME=${ANDROID_HOME}"
echo "  ANDROID_NDK_HOME=${ANDROID_NDK_HOME}"
echo "  gomobile=$(command -v gomobile)"
echo "  gobind=$(command -v gobind)"

(
  cd "${GO_DIR}"
  gomobile bind \
    -target=android \
    -androidapi=26 \
    -tags ts_omit_cachenetmap \
    -ldflags="-linkmode=external -extldflags=-Wl,-z,max-page-size=16384" \
    -o "${AAR_OUT_PATH}" \
    ./libtailscale ./tsmaxcore
)

if [ ! -f "${AAR_OUT_PATH}" ]; then
  echo "ERROR: Expected AAR was not created at ${AAR_OUT_PATH}" >&2
  exit 1
fi

# Verify AAR contents: classes.jar must contain libtailscale and tsmaxcore classes,
# and jni/ must contain libgojni.so.
TMP_VERIFY_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_VERIFY_DIR}"' EXIT

unzip -q -o "${AAR_OUT_PATH}" -d "${TMP_VERIFY_DIR}"

if [ ! -f "${TMP_VERIFY_DIR}/classes.jar" ]; then
  echo "ERROR: classes.jar missing inside ${AAR_OUT_PATH}" >&2
  exit 1
fi

CLASSES_LIST="$(unzip -Z1 "${TMP_VERIFY_DIR}/classes.jar")"
if ! echo "${CLASSES_LIST}" | grep -q '^libtailscale/'; then
  echo "ERROR: libtailscale classes missing in ${AAR_OUT_PATH}" >&2
  exit 1
fi
if ! echo "${CLASSES_LIST}" | grep -q '^tsmaxcore/'; then
  echo "ERROR: tsmaxcore classes missing in ${AAR_OUT_PATH}" >&2
  exit 1
fi

JNI_LIBS="$(find "${TMP_VERIFY_DIR}/jni" -name 'libgojni.so' 2>/dev/null || true)"
if [ -z "${JNI_LIBS}" ]; then
  echo "ERROR: libgojni.so missing inside ${AAR_OUT_PATH}" >&2
  exit 1
fi

echo "Verified ${AAR_OUT_PATH}:"
echo "  libtailscale classes: $(echo "${CLASSES_LIST}" | grep -c '^libtailscale/')"
echo "  tsmaxcore classes:    $(echo "${CLASSES_LIST}" | grep -c '^tsmaxcore/')"
echo "  JNI libraries:"
echo "${JNI_LIBS}" | sed "s|${TMP_VERIFY_DIR}/|    |"
