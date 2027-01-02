#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
output="${MACOS_OUTPUT_DIR:-$PWD}"
mkdir -p "$output"
app="$work/build/Build/Products/Release/NASDrive.app"
extension="$app/Contents/PlugIns/DriveFiles.appex"
version="${MACOS_VERSION:-1.0.0}"
build="${MACOS_BUILD_NUMBER:-1}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$build" =~ ^[0-9]+$ ]] || exit 2
xcodebuild -project macos/NASDriveMac.xcodeproj -scheme NASDrive \
  -configuration Release -derivedDataPath "$work/build" \
  CODE_SIGNING_ALLOWED=NO 'ARCHS=arm64 x86_64' ONLY_ACTIVE_ARCH=NO \
  MARKETING_VERSION="$version" CURRENT_PROJECT_VERSION="$build" build
test -x "$app/Contents/MacOS/NASDrive"
test -x "$extension/Contents/MacOS/DriveFiles"
for binary in "$app/Contents/MacOS/NASDrive" "$extension/Contents/MacOS/DriveFiles"; do
  architectures=" $(lipo -archs "$binary") "
  [[ "$architectures" == *" arm64 "* && "$architectures" == *" x86_64 "* ]]
done
if [[ "${MACOS_SIGN:-0}" != 1 ]]; then
  ditto -c -k --keepParent "$app" "$output/NASDrive-macOS-unsigned.zip"
  exit 0
fi
: "${APPLE_TEAM_ID:?}" "${MACOS_SIGNING_IDENTITY:?}" "${MACOS_APP_PROFILE:?}" "${MACOS_EXTENSION_PROFILE:?}"
: "${APPLE_API_KEY_PATH:?}" "${APPLE_API_KEY_ID:?}" "${APPLE_API_ISSUER_ID:?}"
[[ "$APPLE_TEAM_ID" =~ ^[A-Z0-9]{10}$ ]]
[[ "$MACOS_SIGNING_IDENTITY" == "Developer ID Application:"* ]]
test -r "$APPLE_API_KEY_PATH"
group=group.de.tobisk.NASDrive.Mac
keychain="$APPLE_TEAM_ID.de.tobisk.NASDrive.Mac"
for bundle in "$extension" "$app"; do
  profile="$MACOS_APP_PROFILE"
  if [[ "$bundle" == "$extension" ]]; then profile="$MACOS_EXTENSION_PROFILE"; fi
  id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$bundle/Contents/Info.plist")
  security cms -D -i "$profile" > "$work/profile.plist"
  python3 - "$work/profile.plist" "$id" "$APPLE_TEAM_ID" "$group" "$keychain" <<'PY'
import plistlib,sys,datetime
path,identifier,team,group,keychain=sys.argv[1:]
with open(path,'rb') as f: profile=plistlib.load(f)
allowed=profile['Entitlements']
assert profile['ExpirationDate'] > datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
assert team in profile['TeamIdentifier']
assert allowed['com.apple.application-identifier'] == team+'.'+identifier
assert group in allowed['com.apple.security.application-groups']
assert any(k==keychain or (k.endswith('*') and keychain.startswith(k[:-1])) for k in allowed['keychain-access-groups'])
PY
  cp "$profile" "$bundle/Contents/embedded.provisionprofile"
  /usr/libexec/PlistBuddy -c "Set :DriveKeychain $keychain" "$bundle/Contents/Info.plist"
  python3 - "$work/entitlements.plist" "$group" "$keychain" <<'PYCODE'
import plistlib,sys
with open('macos/Drive.entitlements','rb') as f: entitlements=plistlib.load(f)
entitlements['com.apple.security.application-groups']=[sys.argv[2]]
entitlements['keychain-access-groups']=[sys.argv[3]]
with open(sys.argv[1],'wb') as f: plistlib.dump(entitlements,f)
PYCODE
  /usr/libexec/PlistBuddy -c "Add :com.apple.application-identifier string $APPLE_TEAM_ID.$id" "$work/entitlements.plist"
  /usr/libexec/PlistBuddy -c "Add :com.apple.developer.team-identifier string $APPLE_TEAM_ID" "$work/entitlements.plist"
  codesign --force --timestamp --options runtime --sign "$MACOS_SIGNING_IDENTITY" \
    --entitlements "$work/entitlements.plist" "$bundle"
done
codesign --verify --deep --strict --verbose=2 "$app"
ditto -c -k --keepParent "$app" "$work/notary.zip"
xcrun notarytool submit "$work/notary.zip" --wait --key "$APPLE_API_KEY_PATH" \
  --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER_ID" --output-format json > "$work/notary.json"
python3 - "$work/notary.json" <<'PY'
import json,sys
report=json.load(open(sys.argv[1]))
print("Notarization",report["id"],report["status"])
if report["status"]!="Accepted":sys.exit(1)
PY
xcrun stapler staple "$app"
xcrun stapler validate "$app"
spctl --assess --type execute --verbose=2 "$app"
ditto -c -k --keepParent "$app" "$output/NASDrive-macOS.zip"
