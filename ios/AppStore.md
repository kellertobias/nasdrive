# App Store handoff

## Build and signing

1. Set the intended Apple Developer team and confirm ownership of the app ID, extension ID and shared app group. The defaults are `de.tobisk.NASDrive`, `de.tobisk.NASDrive.Files` and `group.de.tobisk.NASDrive`. Change DRIVE_ID in project.yml and regenerate if necessary. Both targets must share the same group. The group also grants Keychain access. Keep identifiers stable after release.
2. Use the same team for both targets and configure distribution signing. Confirm the bundle IDs, version and build in the archive. Increment CURRENT_PROJECT_VERSION for a subsequent upload.
3. Choose NASDrive and Any iOS Device, then Product → Archive in Xcode. Use Organizer to validate the signed archive, distribute to App Store Connect and test via TestFlight. An archive built with CODE_SIGNING_ALLOWED=NO is only a build check.
4. Create the matching App Store Connect record. Provide a support URL, a published [privacy policy](Privacy.md), contact details, age rating, screenshots, app privacy answers, encryption/export answers and a review account. Verify the privacy manifest against the final binary and the actual server and SSO arrangements. Review [Apple’s guidelines](https://developer.apple.com/app-store/review/guidelines/) and [required reason declarations](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitypereasons).
5. Use a dedicated, reachable HTTPS review instance with sample files, a writable photos root and a non-admin login. Provide its URL and credentials in the review form only. Keep the instance available throughout review. Never share access to personal storage.

## Release checks on physical devices

- Run clean install and upgrade on iPhone and iPad. Check rotation, split view, VoiceOver, Dynamic Type and the local network prompt.
- Exercise local login, MFA, SSO with group changes, cancelled and expired pairing, browser return, reauthentication and sign-out. Verify an untrusted server certificate is rejected.
- In Apple Files, enable the location, keep an item downloaded, edit offline, reconnect and verify server content. Test conflicts, remote moves, permission revocation, provider restart and large folders. Confirm queued edits finish before sign-out.
- Pin a file in NASDrive, relaunch in airplane mode, verify the preview and then refresh after a remote edit.
- Exercise photo permission denial and limited access, HEIC and JPEG, MP4 and Live Photo motion, duplicate imports, interrupted backup, lock screen, low storage and background processing. Confirm album removal preserves originals and disabled backup sends no new photos.
- Check authenticated Web views for all enabled server features, especially public sharing, gallery, downloads, uploads and admin navigation. Capture final screenshots using sample content.

## Suggested listing

**Name** NASDrive

**Subtitle** Files and photos on your NAS

**Description**

Connect your iPhone or iPad to your own NASDrive server. Browse shares in Apple Files, preview documents and save selected files for offline reading. Use your server’s existing sign-in, including single sign-on.

Choose a share for photos, import pictures and organize them with albums and tags. Choose whether to back up your photos and videos automatically. Your server keeps the originals when you delete them from your phone.

Requires a compatible NASDrive server over HTTPS. Background transfers depend on iOS scheduling and network access.

**Review notes**

Enter the server address supplied with the review credentials. Compare the code, sign in and approve the device. Open Files → Browse → Edit and enable NASDrive. In NASDrive, touch and hold a file to keep an offline copy. In Pictures, choose the sample share and import a still image. Use + to create an album and hold the image to add it. Automatic backup is off by default. The Web tab provides the server’s advanced tools.
