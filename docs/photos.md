# Photo library

## Start a library

1. Open **Settings → Pictures** to set the upload device name. Administrators can select a server-wide mode here.
2. Choose a shared library, personal libraries or off. Upgraded installations keep previous per-account choices until an administrator selects a mode. Open **Pictures** below **Personal** on the web or in the app.
3. Create an album with **+** and open it. Drop photos or videos anywhere in the main gallery to start importing immediately, or choose **Import**. The gallery shows progress and a **Stop** button. Importing while an album is open adds the pictures to that album. In the web **Import** dialog, drop files or click to choose them. Use **Import from share** there or in the iOS import menu to bring in files already on your NAS. Choose a folder and confirm the item count. The web importer can include subfolders. Manual share imports leave source files in place. For automatic imports, use the **_import** folder described below.
4. Select pictures to add them to another album, set favorites or edit comma-separated tags. Select a single member to set an album cover. Search by date, original filename or tag. Removing a member or deleting an album preserves originals and other albums.
5. On each Apple device, optionally enable **Back up photos** in Settings. Choose whether to include videos and Live Photo motion. Allow access only to items you want to upload. Existing accessible items are included. Reopen the app to resume a large backup if iOS limits background time.

Backup is one-way. Apple Photos edits, deletions and Apple album membership do not propagate. Live Photo stills and motion clips appear as separate files. Use NASDrive albums to organize the same collection across clients. Changing the share requires enabling backup again on each device.

## Browse and edit

Open **Filter by type** beside **Import** and uncheck the categories you want to hide. To leave screenshots out every time you open Pictures, uncheck **Screenshots** and choose **Save as default**. The server saves your choice for your account across the web, iPhone and iPad. Other readers keep their own defaults.

**All types** shows everything temporarily. **Use default** restores your saved choices. To remove the saved filter, select **All types** and then **Save as default**. Search, albums, favorites and the map use the filtered results. Hidden items still import and back up normally. Sharing an album shares all its members, including hidden types.

- **Camera photos** have camera model, lens or exposure metadata. These can include HEIC, JPEG and TIFF.
- **Screenshots** use the Apple Photos screenshot flag when available, embedded screenshot markers and common macOS screenshot filenames.
- **Generated & exported** includes recognized editor and generator tags, such as Photoshop, and NASDrive edited copies. An editor can preserve camera metadata, so its export marker takes priority over camera tags.
- **RAW** includes DNG (including Apple ProRAW), ARW, CR2, CR3, NEF, NRW, RAF, RW2, ORF, PEF and SRW. Use ExifTool for container detection and LibRaw for supported previews.
- **Videos** and **Other** keep movies and unclassified images accessible. Removed metadata or changed filenames can lead to missing or incorrect matches.

For older imports, use **Analyze existing items** to read the new tags. This reads originals on demand. Filtering itself uses only the catalogue.

Open **Pictures** for a continuous feed of photos and videos organized by month. The web feed opens at the bottom with the newest pictures. It follows new arrivals while you stay at the bottom and keeps your place when you scroll up. In a scrollable library, the month beside **Pictures** follows the last month heading in view. Click **Pictures** again to jump to the newest pictures. Single-click on desktop to select items. Double-click to open the viewer. On a touch device, tap to open. Use the arrow keys or swipe on iOS to move between items.

The viewer shows capture time, the uploading device label, available EXIF fields, people and location. The upload label defaults to the platform and browser or app. Customize it under **Upload device** before importing. Imports from another folder are labeled **NAS share**. Existing uploads with no label remain unknown.

On the web, click **Albums**, **People** or **Map** to open that view in the center. Click the arrow beside each section to show or hide links to individual albums, people or cities. Search for dates, filenames and tags in the top bar. Open **More actions** beside **Import** to select all pictures, manage an album or name and merge people. Saved folders are in **Import → Import from share**. On a narrow screen, tap the view title to switch sections or create an album.

- **Albums** has a **+** button. Create an album with a selection to add it on the web, or use **Add to album** on an existing selection.
- **Map** is available even before your first import. Photos and videos with GPS coordinates appear as stacks of up to five previews and a total count. Zoom in to separate nearby locations. Select a stack or city to open its gallery with a smaller map alongside it. Use Back or **All locations** on the web to return. The sidebar groups items by the nearest listed city within 50 km, using [Natural Earth populated places](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-populated-places/) supplemented with [Darmstadt’s city centre](https://eurogeologists.eu/wp-content/uploads/2024/01/EGJ56.pdf#page=14). More distant items appear under **Other locations**. This grouping runs in the browser.
  - **Top cities** below the map shows up to ten cities for the current search and type filters. Each photo or video starts with a weight of 1 and keeps 95% of its remaining weight each completed month since capture. The list ranks cities by total weight. Cards show actual counts and the most recent thumbnail. Only the location gallery shows a photo grid. There are no month headings or scrolling date badges on the map or in location galleries.
  - Web maps and the picture information panel use [OpenStreetMap](https://www.openstreetmap.org/copyright) street tiles. Your browser sends the tile area, IP address and site origin to the provider. Photos, filenames and exact pin coordinates stay out of tile requests. The coordinate link opens the exact position on OpenStreetMap. Public tiles are [best effort, for interactive viewing](https://operations.osmfoundation.org/policies/tiles/).
  - Choose **Settings → Pictures → Map detail → Offline** in each browser to use the bundled world-atlas boundaries and city labels without third-party tile requests. This map also appears if street tiles cannot load. If your reverse proxy sets its own Content Security Policy, allow `https://tile.openstreetmap.org` in `img-src` to enable street maps.
  - The native iPhone and iPad app uses Apple Maps through MapKit. It reads embedded coordinates without requesting your current location.
- **Favorites** shows pictures and videos marked with the heart.
- **Duplicates** shows exact copies already in the catalogue and possible visual matches. A thumbnail difference hash can miss matches or group unrelated images. Review the pictures before removing items. Identical repeat uploads already use a single original.
- **Recently deleted** keeps hidden entries, their album memberships, tags and face data until restored or forgotten. **Forget permanently** removes that catalogue information. Both actions leave physical files intact.
- **People** groups detected faces for this account and share. Choose a group to give it a name or merge it into another group. Merging keeps the destination name and cannot be undone. Results are suggestions. Small or obscured faces may be missed. Videos use their preview frame.
- For a photo, rotate or select the area to crop and choose **Save copy**. This creates a separate PNG. The original, including its EXIF data, remains untouched. The copy uses the same library day. Zoom only changes the view. Videos can be played, favorited and added to albums.

Select a picture to open its details on the right. Edit the capture date or image type and choose **Save details**. Corrections change the catalogue and timeline without moving files, rewriting EXIF or breaking album links. **Automatic** clears the type override. Use **Add to album** to search existing albums or create one for the selection.

In **People**, open a person to see the yearly photo counts. Hover over the name and click the pencil to rename in place. Enter saves and Escape cancels. Select one photo and choose **Set as key picture** in its sidebar. Use **Not this person** beside an incorrect face to put only that detection in a new unnamed group. To combine groups, search for the destination in **Merge person**, compare the two portraits, and confirm with **Yes, merge**. The destination keeps its name and key picture.

Open a picture and click the magnifying glass beside an EXIF value to show all matching items. Model matches both camera make and model when the make is available. The filter uses the local catalogue and includes all media types initially. Clear the displayed filter to return to the library.

## Local analysis

The Dockerfile bundles ExifTool, OpenCV, YuNet and SFace. Model files are checked against SHA-256 digests during the build. Uploads and automatic backups run analysis on import. Filesystem imports defer face detection until the scan finishes. When load permits, a worker processes one catalogue entry at a time, skips sleeping pools and yields to scans. MobileNet V2 produces suggested ImageNet labels from thumbnails. These labels can be inaccurate and are separate from manually edited tags. Search also matches named people. No thumbnails leave the server for analysis. Face rectangles, names and numeric matching vectors live in the private database. Vectors are never sent to clients. Protect database backups accordingly. Existing libraries can be processed explicitly with **Analyze existing items** under People, Map or Duplicates. Automatic intake checks only the designated import folder.

For a native server build, put ExifTool and Python 3.11+ on the service PATH. Install NumPy 2.2.6 and opencv-python-headless 4.12.0.88 in its Python environment. Run `sh scripts/picture-models.sh /opt/nasdrive/models` and set `NASDRIVE_FACE_MODELS=/opt/nasdrive/models` in the service. Leaving that variable unset disables face analysis in a native build. No pictures are sent to a recognition service. With `NO_SERVER_SIDE_EXECUTION` enabled, the server skips external metadata and face analysis.

## What the server keeps

Deploy the matching web client and server together. Back up the database before applying migrations 013 through 020. Keep the application data directory outside every browsable share. Use a Unix filesystem with symlink support for the data directory and hard link support in the photos share.

- The server stages uploads inside the selected share, computes SHA-256 and publishes originals at `YYYY/MM/DD/<sha256>.<extension>`. An existing destination with different bytes produces a conflict. Reimporting matching content for the same account and share reuses the catalogued original. An import from another folder can require space for a second copy.
- The date comes from supported EXIF fields or the QuickTime movie creation time in UTC. Fallbacks include a client-provided date, the source modification date for in-share imports and the UTC import day. Missing metadata or an incorrect camera clock can affect placement.
- In shared mode the first administrator to select a share makes their existing catalogue on that share visible to all readers. Writers can change albums, names, favorites and tags. Personal mode uses a separate catalogue and stores originals under each home’s `Pictures/` directory. Switching modes leaves files in place. Anyone with access to the share may see the original files, including embedded GPS and camera metadata.
- Album directories under `DATA_DIR/photo-albums/<owner hash>/<root hash>/` contain symbolic links to the originals. The optional `.cover` link identifies the album cover. Preserve links as links and keep absolute mount paths stable when backing up and restoring these directories, the database and the shares together.
- The web gallery loads up to five visible thumbnails at once. Scrolling past a tile cancels its pending request. If the server is busy, visible tiles retry automatically with increasing delays. Returning to a recent picture reuses a cache of up to 256 previews or 16 MiB, whichever limit comes first. Switching accounts or libraries clears this in-memory cache.
- Thumbnail generation uses the server cache. JPEG, PNG, GIF, WebP, BMP and TIFF use the image pipeline. HEIC, HEIF, AVIF, MP4, M4V, MOV and RAW previews depend on the installed decoders and codecs. The Docker image includes FFmpeg, Pillow with libheif, and ExifTool for embedded RAW previews. M4V imports keep the original bytes and use an MP4 extension in the library. Movies with a small opaque trailer require a successful full decode before inbox cleanup. With `NO_SERVER_SIDE_EXECUTION` enabled, server thumbnails are disabled. Original imports can succeed even when a preview is unavailable.

## Automatic imports from the NAS

The server creates `_import` in the root of the Pictures share during setup. In personal mode each library has its own `Personal/Pictures/_import`. Existing libraries get the folder when the server starts. You can copy files there through Files, WebDAV or a direct share mount while the app is closed.

Place supported photos, RAW files or videos anywhere inside `_import`, including subfolders. The importer leaves the directory tree in place and skips hidden entries, symbolic links, hard links and unsupported formats. It waits 15 minutes after startup and between automatic scans. On the web, choose **Pictures → Import → Scan file system** to start sooner. On iPhone or iPad, use **Pictures → + → Scan file system**. The scan covers the library, even when an album is open. It continues when you close the dialog. After five seconds and at least three processed files the estimate uses average throughput for the current batch. Arrivals after discovery wait for another scan. The **File operations** bar shows both automatic and manual scans throughout the web app. Open it for the file count, countdown while transfers settle, and totals for imported, deferred, failed and retained files. Reopen **Import** to see the last result. Only library writers can request a scan or view its progress. Configured HDD pools must be awake.

Both scan modes wait at least one minute and compare file identity, size and timestamps. Changing or busy files stay for a later scan. On Linux, NASDrive requires a [read lease](https://man7.org/linux/man-pages/man2/F_GETLEASE.2const.html) to keep out active writers, including paused transfers. It checks common media end markers and container sizes too. A sender that closes an interrupted file may leave a valid-looking partial file. For a guaranteed handoff, copy into a hidden directory such as `_import/.incoming` and rename it to a visible name on the same filesystem only after the transfer succeeds. On other Unix systems file locks are advisory.

For Linux shares where SMB or other clients create files under a different UID, include `cap_add: [LEASE]` on the NASDrive Docker service. The packaged helper can then acquire a read lease on an already-open descriptor. The non-root server retains its ordinary file permissions. Missing lease support defers the import and leaves the original in place.

Pictures uses the usual capture dates, thumbnails and duplicate detection. The upload device reads **NAS · _import**. After committing the library entry and verifying the saved bytes, the server removes the file from `_import`. This includes exact duplicates with a verified library copy. Allow enough space for both copies while the import runs.

Failed imports stay in `_import`. Replace or modify an invalid file to retry it. If cleanup is interrupted, the server checks the saved copy again before retrying removal. Older versions recorded successes and failures together, so unchanged files processed before the upgrade stay in place. Turning Pictures off stops automatic imports.

## Folders and sharing

On the web, choose **Add to Pictures** on a folder to save a shortcut for your account. Open it from Pictures to browse current media without copying anything. Remove shortcuts in Settings. Import selected files to include them in the timeline and albums. Importing from another share requires permission to read and share the source and write to the destination. Everyone who can read the destination can see the imported copies.

With sharing permission, use **Share** on a picture or album. Picture links expose the original, including embedded metadata. Album links are read-only and follow current membership. Removing a member excludes it from subsequent album downloads. Deleting the album revokes its links. Manage links in **Shares**. Switching library modes does not revoke file links.

## Recovery

Retry an interrupted import with the same files. Restoring an item recovers its previous album links if the original and album still exist. Delete the original separately in Files only if you intend to remove the underlying file for everyone. After external moves or deletions, verify the correct volume is mounted before using **Clean up missing files**. Cleanup can discard album membership and tags for unavailable files. Import moved files again from their new folder.

## Local verification

Build the web client and server from the repository root, then run the local test harness.

```sh
(cd web && npm run build)
cargo build --locked
python3 scripts/test-ios.py
```

The harness starts a temporary local server with SQLite. Set `DRIVE_WEB_TEST=1` for Chromium interactions with playwright-core available to Node and its browser installed. Add `DRIVE_WEBKIT=1` to run the same checks in Playwright WebKit. Set `DRIVE_INBOX_TEST=1` to test unattended imports and restart behavior. Set `DRIVE_MEDIA_TEST=1` on macOS with ImageMagick, sips, exiftool and FFmpeg for capture-date, byte preservation and thumbnail checks. For simulator tests see [iOS setup](../ios/README.md).

To include the optional face and map integration checks, add the Python environment to PATH, set `NASDRIVE_FACE_MODELS` to the verified model directory and set `DRIVE_FACE_TEST` to a local OpenCV sample `messi5.jpg`. The test uses a repeated face crop as two groups so it can exercise merging.
