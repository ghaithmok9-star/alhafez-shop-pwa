#!/usr/bin/env bash
set -euo pipefail

# سكريبت بناء تطبيق Android APK يعمل بدون إنترنت بالكامل (محل كهربائيات - وكيل الحافظ)
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/android"
BUILD_DIR="$ANDROID_DIR/build"
SDK_DIR="${ANDROID_HOME:-/opt/android-sdk}"
BUILD_TOOLS="$SDK_DIR/build-tools/35.0.0"
PLATFORM_JAR="$SDK_DIR/platforms/android-34/android.jar"
KEYSTORE="${KEYSTORE_PATH:-$HOME/.android/alhafez-release.keystore}"
OUT_APK="$ROOT_DIR/alhafez-shop-v1.0.apk"

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR"/{compiled_res,gen,classes,dex,assets/www}
mkdir -p "$ANDROID_DIR/res/mipmap-xxxhdpi" "$ANDROID_DIR/res/mipmap-xxhdpi"

# نسخ أيقونات التطبيق
cp "$ROOT_DIR/icons/icon-512.png" "$ANDROID_DIR/res/mipmap-xxxhdpi/ic_launcher.png"
cp "$ROOT_DIR/icons/icon-192.png" "$ANDROID_DIR/res/mipmap-xxhdpi/ic_launcher.png"

# نسخ ملفات تطبيق الويب (PWA) بالكامل داخل assets/www
cp "$ROOT_DIR/index.html" "$ROOT_DIR/manifest.json" "$ROOT_DIR/service-worker.js" "$ROOT_DIR/firebase-applet-config.json" "$BUILD_DIR/assets/www/"
cp -r "$ROOT_DIR/css" "$ROOT_DIR/js" "$ROOT_DIR/icons" "$BUILD_DIR/assets/www/"

# 1. تجميع موارد أندرويد (aapt2 compile & link)
"$BUILD_TOOLS/aapt2" compile --dir "$ANDROID_DIR/res" -o "$BUILD_DIR/compiled_res/res.zip"
"$BUILD_TOOLS/aapt2" link \
  -I "$PLATFORM_JAR" \
  --manifest "$ANDROID_DIR/AndroidManifest.xml" \
  -A "$BUILD_DIR/assets" \
  --java "$BUILD_DIR/gen" \
  -o "$BUILD_DIR/unsigned.apk" \
  "$BUILD_DIR/compiled_res/res.zip"

# 2. ترجمة كود Java
javac -source 8 -target 8 \
  -Xlint:-options \
  -cp "$PLATFORM_JAR" \
  -d "$BUILD_DIR/classes" \
  "$BUILD_DIR/gen/com/alhafez/shop/R.java" \
  "$ANDROID_DIR/src/com/alhafez/shop/LocalFileProvider.java" \
  "$ANDROID_DIR/src/com/alhafez/shop/MainActivity.java"

# 3. تحويل إلى classes.dex عبر d8
"$BUILD_TOOLS/d8" \
  --min-api 24 \
  --lib "$PLATFORM_JAR" \
  --output "$BUILD_DIR/dex" \
  $(find "$BUILD_DIR/classes" -name "*.class")

# 4. دمج classes.dex داخل الـ APK
(cd "$BUILD_DIR/dex" && zip -q "$BUILD_DIR/unsigned.apk" classes.dex)

# 5. محاذاة الـ APK عبر zipalign
"$BUILD_TOOLS/zipalign" -f -p 4 "$BUILD_DIR/unsigned.apk" "$BUILD_DIR/aligned.apk"

# 6. إنشاء مفتاح توقيع إن لم يكن موجوداً وتوقيع الـ APK
if [ ! -f "$KEYSTORE" ]; then
  mkdir -p "$(dirname "$KEYSTORE")"
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -storepass alhafez2026 \
    -keypass alhafez2026 \
    -alias alhafez \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -dname "CN=AlHafez Electronics Shop, OU=Sales, O=AlHafez Agent, L=Syria, C=SY"
fi

"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias alhafez \
  --ks-pass pass:alhafez2026 \
  --key-pass pass:alhafez2026 \
  --out "$OUT_APK" \
  "$BUILD_DIR/aligned.apk"

# 7. التحقق من صحة التوقيع
"$BUILD_TOOLS/apksigner" verify --print-certs "$OUT_APK"
ls -lh "$OUT_APK"
echo "✅ APK built & verified successfully: $OUT_APK"
