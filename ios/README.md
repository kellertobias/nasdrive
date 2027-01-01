# NASDrive for iPhone and iPad

Open [NASDrive.xcodeproj](NASDrive.xcodeproj) and select the NASDrive scheme. The minimum system version is 18. The project includes the app and the DriveFiles replicated File Provider. It uses Apple frameworks with no third-party app dependencies. To regenerate the project after adding source files, run `xcodegen generate` inside this directory. Keep project settings in [project.yml](project.yml).

## Server setup

Deploy the matching Rust server **and** web build together. Back up the database and data directory first. Migrations 013 through 020 add the photo catalogue, account preferences and automatic import records. The server removes successful imports from the reserved `_import` folder after verifying the library copy. Failed files remain there. Mount the data directory separately from all browsable roots. The proxy must serve the instance at an HTTPS origin with a device-trusted certificate. Forward the normal auth and API paths, WebDAV methods and headers, including Destination, Overwrite, If-None-Match and X-NASDrive-Version. A path prefix or a proxy that redirects API calls to its own login page is unsupported. Use a filesystem that supports hard links for exclusive uploads and Unix symlinks for albums.

Enter the server origin, including a nonstandard port if needed. Confirm the eight-character code in the system browser. The browser uses the configured local or OIDC login. Session storage preserves a SHA-256 challenge through the OIDC redirect. Consent transfers the browser's login state and invalidates that browser session. Only a one-use code goes through the app URL scheme. Exchange requires the original random verifier within 90 seconds. Route approval and exchange to the same server process. A process restart cancels pending approvals.

Completed sessions use the existing server session database, local password invalidation, SSO permission checks and session expiry. The device stores the cookie in the shared app-group Keychain. Settings lets you sign in again after expiry. Only one account is active at a time. Signing out removes offline copies and the Files domain. If disconnected, server logout cannot be confirmed until the session expires. Finish pending Files edits before removing the account.

## Using the app

- **Files** lists shares, searches the current directory and previews files with Quick Look. Touch and hold for copy, move, rename, delete and offline actions. Use + to create a folder or upload files. Delete is permanent.
- **Apple Files** exposes the account under Browse. If needed, enable NASDrive in Browse → Edit. Files manages downloaded copies and syncs edits. The provider compares snapshots of folders visited in Files when the app signals a refresh. It uses path identifiers, so remote renames appear as removal and creation. Concurrent operations from another protocol are not transactional. File versions compare byte length and millisecond mtime, which cannot detect changes preserving both values.
- **Offline** contains separate read-only copies refreshed on activation, manual sync and background opportunities. If a remote file disappears or permissions change, a previously downloaded copy can remain until removed. Swipe to remove it. Sync timing depends on iOS, network and session validity.
- **Web** opens the server UI in an ephemeral WebKit view for advanced browsing, search, archive and preview tools, sharing, gallery, profile and administration. Availability depends on server permissions and WebKit. It is not a native reimplementation of every screen. Test popups, passkeys, large transfers and external links on the target device.
- **Pictures** uses the library selected in Settings. Administrators can select one shared library or personal libraries in users’ home folders. Users with sharing permission can create links to an original or a live album. Use + to create an album, import from Photos, Files or a share folder, or drop in pictures. Tap an image to browse, swipe between photos, or open the original. Long press or use Select to edit tags, favorites and album membership. Search by date, original filename or tag. In **Filter by type**, uncheck the types to hide and choose **Save as default** to use that view across devices. **Use default** restores it after temporary changes.
- In Settings, enable **Back up photos** on each device that should upload its accessible originals, including existing images. Videos and Live Photo motion are optional. Motion is stored separately. iCloud-only assets can require a network download. Disabling backup or deleting from the camera roll leaves server originals in place. Edits to previously backed-up assets and Apple Photos albums do not sync. Backup progress is local to the account, device and share.
- See [Photo library](../docs/photos.md) for storage, metadata, import tests, backup and recovery.


## Verification

Run from the repository root with full Xcode selected. A fresh simulator avoids touching an existing NASDrive account.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
(cd web && npm run build && npm test)
cargo test --locked --workspace
cargo build --locked
python3 scripts/test-ios.py
xcrun simctl list devices available
# Set DRIVE_SIMULATOR to the desired simulator UUID.
xcrun simctl bootstatus "$DRIVE_SIMULATOR" -b
DRIVE_SIMULATOR="$DRIVE_SIMULATOR" python3 scripts/test-ios.py
```

The Python harness creates an isolated loopback server and random local setup account. It checks session transfer, replay rejection, persistence across restart, tags, symlinks and logout. Supplying a simulator also exercises the Swift client, shared Keychain, File Provider URL resolution and coordinated file read, offline refresh, stale-write handling and image import. Only the test target accepts the loopback test URL. This does not exercise the browser UI or an external identity provider.

See [App Store handoff](AppStore.md) before distribution.
