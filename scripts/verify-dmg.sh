#!/bin/bash
# CI 和 Release 都检查实际上传的镜像。只允许一个产物，避免漏检。
set -euo pipefail
[[ $# == 1 && -s "$1" ]] || { echo 'Expected exactly one DMG' >&2; exit 1; }
dmg=$1
if [[ "${HAS_APPLE_CERT:?}" == true ]]; then
  codesign --verify --strict --verbose=2 "$dmg"
  xcrun stapler validate "$dmg"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"
else
  echo '::warning::ad hoc 本地签名，未公证，Gatekeeper 可能阻止首次启动。'
fi
hdiutil verify "$dmg"
mount=$(mktemp -d)
pid=
cleanup() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
  hdiutil detach "$mount" || hdiutil detach -force "$mount"
}
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$dmg"
trap cleanup EXIT
app="$mount/Mo.app"
codesign --verify --deep --strict --verbose=2 "$app"
if [[ "$HAS_APPLE_CERT" == true ]]; then
  codesign -dv --verbose=4 "$app" 2>&1 | grep '^Authority=Developer ID Application:'
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose=2 "$app"
fi
plist="$app/Contents/Info.plist"
[[ "$(plutil -extract CFBundleIdentifier raw "$plist")" == com.markeditor.desktop ]]
[[ "$(plutil -extract CFBundleShortVersionString raw "$plist")" == "$(node -p 'require("./package.json").version')" ]]
[[ "$(plutil -extract CFBundleDocumentTypes.0.CFBundleTypeExtensions.0 raw "$plist")" == md ]]
exe="$app/Contents/MacOS/$(plutil -extract CFBundleExecutable raw "$plist")"
test -x "$exe"
lipo -verify_arch "$(uname -m)" "$exe"
# 直接运行挂载件，避免 Launch Services 复用机器上的其他 Mo 实例。
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
"$exe" &
pid=$!
sleep 5
kill -0 "$pid"
