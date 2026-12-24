#!/usr/bin/env bash
set -euo pipefail

SDK="${ANDROID_HOME:-$HOME/android-sdk}"
BT="$SDK/build-tools/35.0.0"
PLATFORM="$SDK/platforms/android-35/android.jar"
NDK="$SDK/ndk/27.2.12479018"

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/android"
WORK="/tmp/localgen-apk-stage"
rm -rf "$WORK"
mkdir -p "$WORK/compiled_res" "$WORK/gen" "$WORK/classes" "$WORK/dex" "$WORK/apk_stage/lib/arm64-v8a"

# 1. Sync shared UI into Android assets/www
rm -rf "$ANDROID_DIR/src/main/assets/www"
cp -r "$ROOT_DIR/shared-ui" "$ANDROID_DIR/src/main/assets/www"

# 2. Compile resources with aapt2
"$BT/aapt2" compile --dir "$ANDROID_DIR/src/main/res" -o "$WORK/res.zip"
"$BT/aapt2" link \
  -I "$PLATFORM" \
  --manifest "$ANDROID_DIR/src/main/AndroidManifest.xml" \
  -A "$ANDROID_DIR/src/main/assets" \
  --java "$WORK/gen" \
  -o "$WORK/unaligned.apk" \
  "$WORK/res.zip"

# 3. Compile Java sources
javac --release 11 -classpath "$PLATFORM" -d "$WORK/classes" \
  "$WORK/gen/com/comikzero/localgen/R.java" \
  "$ANDROID_DIR/src/main/java/com/comikzero/localgen/LocalHttpServer.java" \
  "$ANDROID_DIR/src/main/java/com/comikzero/localgen/MainActivity.java"

# 4. Dex with d8
"$BT/d8" --min-api 28 --lib "$PLATFORM" --output "$WORK/dex" $(find "$WORK/classes" -name '*.class')

# 5. Add classes.dex and arm64-v8a native libs (libsd_server.so + libomp.so) into APK
cp "$WORK/dex/classes.dex" "$WORK/apk_stage/classes.dex"
cp /tmp/libsd_server.so "$WORK/apk_stage/lib/arm64-v8a/libsd_server.so"
cp "$NDK/toolchains/llvm/prebuilt/linux-x86_64/lib/clang/18/lib/linux/aarch64/libomp.so" "$WORK/apk_stage/lib/arm64-v8a/libomp.so"
chmod 755 "$WORK/apk_stage/lib/arm64-v8a/libsd_server.so" "$WORK/apk_stage/lib/arm64-v8a/libomp.so"

(cd "$WORK/apk_stage" && zip -q -u "$WORK/unaligned.apk" classes.dex && zip -q -0 -u "$WORK/unaligned.apk" lib/arm64-v8a/libsd_server.so lib/arm64-v8a/libomp.so)

# 6. Zipalign (4-byte / 16KB page-aligned for Android 15+)
"$BT/zipalign" -f -p 4 "$WORK/unaligned.apk" "$WORK/aligned.apk"

# 7. Sign APK with release/debug keystore
KEYSTORE="/tmp/localgen-release.jks"
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -v -keystore "$KEYSTORE" -alias localgen \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass localgen123 -keypass localgen123 \
    -dname "CN=LocalGen Studio, O=ComikZero, L=Melbourne, C=AU" >/dev/null 2>&1
fi

OUT_APK="$ROOT_DIR/releases/LocalGenStudio-Android-arm64.apk"
"$BT/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias localgen \
  --ks-pass pass:localgen123 \
  --key-pass pass:localgen123 \
  --out "$OUT_APK" \
  "$WORK/aligned.apk"

echo "Built signed APK: $OUT_APK"
ls -lh "$OUT_APK"
