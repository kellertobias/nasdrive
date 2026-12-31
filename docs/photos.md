# Photo library

## Start a library

1. On the web, open **Photos** from the account menu or go to `/photos`. On iPhone or iPad, open **Photos** or go to **Settings → Photos share**.
2. Choose a share where you have read and write access. This choice follows your account. Changing it switches libraries and leaves the previous one intact.
3. Create an album with **+** and open it. Drop pictures onto the gallery or choose **Import**. Importing while an album is open adds the pictures to that album. Use **From share** on the web or **Import from share** on iOS to bring in files already on your NAS. Choose a folder and confirm the item count. The import reads that folder only and leaves source files in place. There is no background share scan.
4. Select pictures to add them to another album, set favorites or edit comma-separated tags. Select a single member to set an album cover. Search by date, original filename or tag. Removing a member or deleting an album preserves originals and other albums.
5. On each Apple device, optionally enable **Back up photos** in Settings. Choose whether to include videos and Live Photo motion. Allow access only to items you want to upload. Existing accessible items are included. Reopen the app to resume a large backup if iOS limits background time.

Backup is one-way. Apple Photos edits, deletions and Apple album membership do not propagate. Live Photo stills and motion clips appear as separate files. Use NASDrive albums to organize the same collection across clients. Changing the share requires enabling backup again on each device.

## What the server keeps

Deploy the matching web client and server together. Back up the database before applying migrations 013 and 014. Keep the application data directory outside every browsable share. Use a Unix filesystem with symlink support for the data directory and hard link support in the photos share.

- The server stages uploads inside the selected share, computes SHA-256 and publishes originals at `YYYY/MM/DD/<sha256>.<extension>`. An existing destination with different bytes produces a conflict. Reimporting matching content for the same account and share reuses the catalogued original. An import from another folder can require space for a second copy.
- The date comes from supported EXIF fields or the QuickTime movie creation time in UTC. Fallbacks include a client-provided date, the source modification date for in-share imports and the UTC import day. Missing metadata or an incorrect camera clock can affect placement.
- The database stores each account's share choice and its library by share, including names, dates, favorites and tags. Anyone with access to the share may see the original files, including embedded GPS and camera metadata. Account-specific album organization does not change file permissions.
- Album directories under `DATA_DIR/photo-albums/<owner hash>/<root hash>/` contain symbolic links to the originals. The optional `.cover` link identifies the album cover. Preserve links as links and keep absolute mount paths stable when backing up and restoring these directories, the database and the shares together.
- Thumbnail generation uses the server cache. JPEG, PNG, GIF, WebP, BMP and TIFF use the image pipeline. HEIC, HEIF, AVIF, MP4, MOV and RAW previews depend on the installed decoders and codecs. The Docker image includes FFmpeg and libheif tools. With `NO_SERVER_SIDE_EXECUTION` enabled, server thumbnails are disabled. Original imports can succeed even when a preview is unavailable.

## Recovery

Retry an interrupted import with the same files. Removing a picture from the library removes its catalogue entry and album links. Delete the original separately in Files only if you intend to remove the underlying file for everyone. After external moves or deletions, verify the correct volume is mounted before using **Clean up missing files**. Cleanup can discard album membership and tags for unavailable files. Import moved files again from their new folder.

## Local verification

Build the web client and server from the repository root, then run the local test harness.

```sh
(cd web && npm run build)
cargo build --locked
python3 scripts/test-ios.py
```

The harness starts a temporary local server with SQLite. Set `DRIVE_WEB_TEST=1` for Chromium interactions with playwright-core available to Node and its browser installed. Set `DRIVE_MEDIA_TEST=1` on macOS with sips, exiftool and FFmpeg for capture-date, byte preservation and thumbnail checks. For simulator tests see [iOS setup](../ios/README.md).
