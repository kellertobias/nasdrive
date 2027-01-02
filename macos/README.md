# NASDrive for macOS

Open `NASDriveMac.xcodeproj` and select the NASDrive scheme. The target is macOS 14 or newer. The Mac app and Finder extension share the iOS networking and File Provider sources. The server must include the Apple Photos metadata action.

## Sign in

Enter your self-hosted HTTPS origin, including a port if needed. Compare the eight-character code, approve in your browser and return to the app. The server handles local login or SSO. The app stores the session in the shared Keychain. Sign out before switching accounts.

## Pictures

Open Pictures to browse the timeline, albums, favorites and hidden items. Search by date, filename, tags, detected subjects or person names. The app caches the catalogue and downloads thumbnails at 320 pixels and previews at 1280 or 1920 pixels wide. The server preserves the aspect ratio. Recent originals use the capture date and a configurable window, initially 30 days. Set zero for on-demand originals. The cache is managed by macOS and may be evicted. Transfers shows progress. Settings lets you change the sizes or refresh the cache.

In Settings, choose **Import from Apple Photos**. Confirm the destination and allow library access. The importer reads available originals, alternate photos, videos and Live Photo paired videos, including cloud downloads. It transfers creation times, coordinates, favorites and regular album membership. NASDrive uses content hashes to reuse existing originals. Albums with identical names combine. Imports can update existing capture times and locations. Failed resources remain in Apple Photos.

PhotoKit exposes assets and collections, but does not provide the Photos People database, family accounts or face names. NASDrive detects faces independently. The importer uses the system Photos library. For older iPhoto libraries, open or migrate them in Apple Photos first. Smart albums, adjustments and folder hierarchies are outside the import.

## Finder and local folders

In Settings, add all shares to Finder as one location. To use separate locations, open a remote folder in Files and choose **Add to Finder**. Finder downloads on demand and manages offline retention through **Keep Downloaded** and **Remove Download**. These are managed locations. Removing a location can remove local copies. Finish pending transfers first.

For a separate local directory, right-click a writable remote folder in Files and choose **Sync with local folder**. Select a dedicated directory. This uses full copies on both sides and checks periodically while NASDrive is open. It skips hidden files and symlinks. When both sides change, both versions stay in place and the conflict count appears in Transfers. Deletions are restored from the surviving side. Disconnect the mapping before deleting files locally. Avoid overlapping mappings or concurrent edits while syncing.

## Build and signing

Run `bash macos/Tests/check.sh` and build the Release scheme in Xcode. Use XcodeGen with `macos/project.yml` to regenerate the project.

The GitHub workflow builds a universal app and embedded extension for version tags. By default it attaches **NASDrive-macOS-unsigned.zip** as a build artifact. Enable the repository variable `MACOS_SIGN=1` for signed, notarized releases. Configure these GitHub Actions secrets first.

- `APPLE_TEAM_ID`, `MACOS_SIGNING_IDENTITY` with the full Developer ID Application name, `MACOS_CERTIFICATE_BASE64` with its PKCS#12 bundle and `MACOS_CERTIFICATE_PASSWORD`.
- `MACOS_APP_PROFILE_BASE64` and `MACOS_EXTENSION_PROFILE_BASE64` with Developer ID provisioning profiles for `de.tobisk.NASDrive.Mac` and `de.tobisk.NASDrive.Mac.Files`. Both require `group.de.tobisk.NASDrive.Mac` and the team-prefixed shared Keychain group.
- `APPLE_API_KEY_BASE64` with the App Store Connect private key, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER_ID`.

The signed job verifies profiles, signs the extension before the app, submits for notarization and validates the stapled ticket before publishing **NASDrive-macOS.zip**. For local builds run `bash macos/release.sh`. With `MACOS_SIGN=1`, use the installed signing identity and paths in `MACOS_APP_PROFILE`, `MACOS_EXTENSION_PROFILE` and `APPLE_API_KEY_PATH` instead of encoded files. To distribute, select a developer team, provision both bundle identifiers with their shared App Group and Keychain access group, sign the extension and app, then notarize and staple the distribution. Test browser approval, Photos permissions, Finder registration, offline downloads, reconnects and conflicting edits on a signed installation before distributing it.
