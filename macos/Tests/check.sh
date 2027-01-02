#!/bin/bash
set -eu
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
sed '/^@main$/d' macos/App/NASDrive.swift > "$work/NASDrive.swift"
xcrun swiftc -swift-version 5 -parse-as-library -target "$(uname -m)-apple-macos14.0" \
  ios/Shared/Drive.swift macos/FinderMapping.swift "$work/NASDrive.swift" \
  macos/App/ApplePhotos.swift macos/App/Pictures.swift macos/App/Preferences.swift \
  macos/App/FolderSync.swift macos/Tests/CacheChecks.swift -o "$work/check"
"$work/check"
