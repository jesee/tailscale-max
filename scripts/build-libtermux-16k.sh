#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

export ANDROID_HOME="${ANDROID_HOME:-/home/baby/Android/Sdk}"
export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-${ANDROID_HOME}/ndk/27.2.12479018}"

TOOLCHAIN="${ANDROID_NDK_HOME}/toolchains/llvm/prebuilt/linux-x86_64/bin"
SRC="${SCRIPT_DIR}/termux_jni.c"
OUT_ROOT="${REPO_ROOT}/android/app/src/main/jniLibs"

build_abi() {
  local abi="$1"
  local cc="$2"
  local out_dir="${OUT_ROOT}/${abi}"
  mkdir -p "${out_dir}"
  "${TOOLCHAIN}/${cc}" \
    -shared -fPIC -O2 -s \
    -Wl,-z,max-page-size=16384 \
    -Wl,-z,common-page-size=16384 \
    -o "${out_dir}/libtermux.so" \
    "${SRC}"
  echo "Built ${out_dir}/libtermux.so"
  "${TOOLCHAIN}/llvm-readelf" -l "${out_dir}/libtermux.so" | grep LOAD
}

build_abi "arm64-v8a"   "aarch64-linux-android26-clang"
build_abi "armeabi-v7a" "armv7a-linux-androideabi26-clang"
build_abi "x86_64"      "x86_64-linux-android26-clang"
build_abi "x86"         "i686-linux-android26-clang"
