#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="Cifra.app"
BUILD_DIR="$ROOT/build-macos"
APP_BUNDLE="$BUILD_DIR/$APP_NAME"
INSTALL_DEST="/Applications/$APP_NAME"
SKIP_INSTALL="${CIFRA_SKIP_INSTALL:-0}"

echo "1) Building Cifra production frontend..."
cd "$ROOT"
APP_VERSION=$(node -e "const p=require('./package.json'); process.stdout.write(p.version || '1.0.0')")
APP_BUILD=$(node -e "const [a,b,c]=(require('./package.json').version||'1.0.0').split('.').map(n=>parseInt(n,10)||0); process.stdout.write(String(a*10000+b*100+c))")
echo "   Version: v${APP_VERSION} (build ${APP_BUILD})"
npm run build

echo "2) Creating macOS .app bundle structure..."
rm -rf "$APP_BUNDLE"
mkdir -p "$APP_BUNDLE/Contents/MacOS"
mkdir -p "$APP_BUNDLE/Contents/Resources/web"

echo "3) Compiling native macOS Swift binary..."
swiftc -O \
  -framework AppKit \
  -framework WebKit \
  "$ROOT/macos/CifraApp.swift" \
  -o "$APP_BUNDLE/Contents/MacOS/Cifra"

echo "4) Writing Info.plist & copying icon + frontend + audio tools..."
cat > "$APP_BUNDLE/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>pt_BR</string>
  <key>CFBundleExecutable</key>
  <string>Cifra</string>
  <key>CFBundleIconFile</key>
  <string>icon</string>
  <key>CFBundleIdentifier</key>
  <string>com.danielzivko.cifra</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Cifra</string>
  <key>CFBundleDisplayName</key>
  <string>Cifra</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${APP_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${APP_BUILD}</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
PLIST

cp "$ROOT/src-tauri/icons/icon.icns" "$APP_BUNDLE/Contents/Resources/icon.icns"
cp -R "$ROOT/dist/." "$APP_BUNDLE/Contents/Resources/web/"

# Bundle ffmpeg & yt-dlp right inside Cifra.app so YouTube MP3 cache works 100% standalone!
if [ -x "$ROOT/node_modules/ffmpeg-static/ffmpeg" ]; then
  cp "$ROOT/node_modules/ffmpeg-static/ffmpeg" "$APP_BUNDLE/Contents/Resources/ffmpeg"
  chmod +x "$APP_BUNDLE/Contents/Resources/ffmpeg"
fi

if [ -x "$HOME/.local/share/youtube-mp3/yt-dlp" ]; then
  cp "$HOME/.local/share/youtube-mp3/yt-dlp" "$APP_BUNDLE/Contents/Resources/yt-dlp"
  chmod +x "$APP_BUNDLE/Contents/Resources/yt-dlp"
fi

echo "5) Ad-hoc signing Cifra.app..."
codesign --force --deep --sign - "$APP_BUNDLE"

if [ "$SKIP_INSTALL" != "1" ]; then
  echo "6) Installing to $INSTALL_DEST..."
  rm -rf "$INSTALL_DEST"
  cp -R "$APP_BUNDLE" "$INSTALL_DEST"

  echo "Installed successfully:"
  ls -ld "$INSTALL_DEST"
  du -sh "$INSTALL_DEST"
else
  echo "6) Skipping /Applications install (CIFRA_SKIP_INSTALL=1). Bundle ready at $APP_BUNDLE"
  du -sh "$APP_BUNDLE"
fi
