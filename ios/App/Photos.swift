import MapKit
import PhotosUI
import QuickLook
import SwiftUI

struct PhotoSettings: Decodable {
    let root: String?
    let mode: String?
    let admin: Bool?
    let hiddenKinds: [String]?
}
private extension String {
    var pictureDate: String { hasPrefix("Pictures/") ? String(dropFirst(9)) : self }
}
struct PhotoFace: Decodable {
    let key: Bool?
    let faceId: String?
    let id: String
    let name: String
    let bounds: [Double]
}
struct TagValue: Decodable {
    let text: String
    init(from decoder: Decoder) throws {
        let v = try decoder.singleValueContainer()
        if let n = try? v.decode(Double.self) { text = String(n) } else { text = try v.decode(String.self) }
    }
}
enum PictureSection: String, CaseIterable {
    case pictures = "Pictures"
    case albums = "Albums"
    case map = "Map"
    case favorites = "Favorites"
    case hidden = "Hidden pictures"
    case duplicates = "Duplicates"
    case deleted = "Recently deleted"
    case people = "People"
    var symbol: String {
        switch self {
        case .pictures: "photo.on.rectangle"
        case .albums: "rectangle.stack"
        case .map: "map"
        case .favorites: "heart"
        case .hidden: "eye.slash"
        case .duplicates: "square.on.square"
        case .deleted: "trash"
        case .people: "person.2"
        }
    }
}
enum PictureKind: String, CaseIterable {
    case camera, screenshot, generated, raw, drawing, video, other
    var title: String {
        switch self {
        case .camera: "Camera photos"
        case .screenshot: "Screenshots"
        case .generated: "Generated & exported"
        case .raw: "RAW"
        case .drawing: "Technical drawing"
        case .video: "Videos"
        case .other: "Other"
        }
    }
}

struct Picture: Decodable, Identifiable {
    let kind: String?
    var pictureKind: PictureKind {
        kind.flatMap(PictureKind.init(rawValue:)) ?? (path.hasSuffix(".mov") || path.hasSuffix(".mp4") ? .video : .other)
    }
    let exif: [String: TagValue]?
    let device: String?
    let faces: [PhotoFace]?
    let visual: String?
    let checksum: String?
    let scanned: Bool?
    let indexed: Bool?
    let deletedAt: Int64?
    var location: CLLocationCoordinate2D? {
        guard let lat = Double(exif?["GPSLatitude"]?.text ?? ""),
            let lon = Double(exif?["GPSLongitude"]?.text ?? ""),
            abs(lat) <= 90, abs(lon) <= 180
        else { return nil }
        return .init(latitude: lat, longitude: lon)
    }
    let path: String
    let labels: String?
    let tags: String
    let name: String
    let captured: String
    let favorite: Bool
    let hidden: Bool?
    var movie: Bool { path.hasSuffix(".mp4") || path.hasSuffix(".mov") }
    var id: String { path }
    var file: String { String(path.split(separator: "/").last ?? "") }
}
struct Album: Decodable, Identifiable {
    let name: String
    let paths: [String]
    let cover: String?
    var id: String { name }
}
struct Catalogue: Decodable {
    var photos: [Picture] = []
    var albums: [Album] = []
    var deleted: [Picture]?
    var faceDetection: Bool?
}

extension Drive {
    func thumb(_ root: String, _ path: String) -> URL {
        account.cache.appendingPathComponent(Data((root + "/" + path).utf8).hashString)
    }
    func cache(_ data: Data, at url: URL) throws {
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }
    func preview(_ root: String, _ path: String) async throws -> Data {
        let dest = thumb(root, path)
        if let data = try? Data(contentsOf: dest) { return data }
        for attempt in 0...3 {
            do {
                let data = try await send(
                    ["api", "files", root, "thumbnail"], query: ["path": path, "w": "480", "format": "jpeg"]
                ).0
                try cache(data, at: dest)
                return data
            } catch DriveError.status(503) where attempt < 3 {
                try await Task.sleep(for: .milliseconds(350 * (attempt + 1)))
            } catch DriveError.status(let code) where [404, 415, 422].contains(code) {
                guard !path.hasSuffix(".mov"), !path.hasSuffix(".mp4") else { throw DriveError.invalid }
                let url = try await download([root] + path.components(separatedBy: "/"))
                defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
                guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
                    let small = PhotoImport.thumbnail(source)
                else { throw DriveError.invalid }
                try cache(small, at: dest)
                return small
            }
        }
        throw DriveError.invalid
    }
    @discardableResult func ingest(
        _ data: Data, root: String, date: Date, album: String = "", name: String = "", screenshot: Bool = false
    ) async throws -> String {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try data.write(to: temp)
        defer { try? FileManager.default.removeItem(at: temp) }
        return try await ingestFile(temp, root: root, date: date, album: album, name: name, screenshot: screenshot)
    }
    @discardableResult func ingestFile(
        _ file: URL, root: String, date: Date, album: String = "", name: String = "", backupMode: String? = nil, screenshot: Bool = false
    ) async throws -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        var params = ["date": formatter.string(from: date), "name": name]
        let device =
            UserDefaults.standard.string(forKey: "picture-device")?.trimmingCharacters(
                in: .whitespacesAndNewlines) ?? ""
        params["device"] = await MainActor.run {
            device.isEmpty ? UIDevice.current.model + " · NASDrive" : device
        }
        if !album.isEmpty { params["album"] = album }
        params["backup_mode"] = backupMode
        if screenshot { params["screenshot"] = "true" }
        var req = try request(["api", "photos", root, "import"], "POST", query: params)
        req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let (data, response) = try await Self.transport.upload(for: req, fromFile: file)
        _ = try Self.check(response)
        struct Imported: Decodable { let path: String }
        let path = try JSONDecoder().decode(Imported.self, from: data).path
        if let source = CGImageSourceCreateWithURL(file as CFURL, nil),
            let small = PhotoImport.thumbnail(source)
        {
            try? cache(small, at: thumb(root, path))
        }
        return path
    }
    func savePictureFilter(_ hidden: Set<PictureKind>, root: String) async throws {
        var req = try request(["api", "photos", root, "filter"], "PUT")
        req.httpBody = try JSONEncoder().encode(["hiddenKinds": hidden.map(\.rawValue).sorted()])
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let (_, response) = try await Self.transport.data(for: req)
        _ = try Self.check(response)
    }
    func photoChange(root: String, fields: [String: String]) async throws {
        var req = try request(["api", "photos", root], "POST")
        var body: [String: Any] = fields
        if let value = fields["value"] { body["value"] = value == "true" }
        if fields["action"] == "hidden", let path = fields["path"] {
            body["paths"] = [path]
            body["path"] = nil
        }
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let (_, response) = try await Self.transport.data(for: req)
        _ = try Self.check(response)
    }
}

extension Library {
    func reloadPhotos() async throws {
        guard let drive, !photoRoot.isEmpty else { return }
        let root = photoRoot
        let data = try await drive.send(["api", "photos", root]).0
        guard self.drive?.account == drive.account, photoRoot == root else { return }
        library = try JSONDecoder().decode(Catalogue.self, from: data)
    }
    func change(_ fields: [String: String], paths: [String] = [], done: @escaping () -> Void = {}) {
        guard let drive, !updatingPhotos, !syncing, !importing else { return }
        updatingPhotos = true
        let root = photoRoot
        Task {
            defer { updatingPhotos = false }
            do {
                if paths.isEmpty {
                    try await drive.photoChange(root: root, fields: fields)
                } else {
                    for path in paths {
                        var command = fields
                        command["path"] = path
                        try await drive.photoChange(root: root, fields: command)
                    }
                }
                try await reloadPhotos()
                done()
            } catch {
                self.error = error.localizedDescription
                try? await reloadPhotos()
            }
        }
    }
    func backup() async throws {
        guard let drive else { return }
        let auth = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        guard auth == .authorized || auth == .limited else { throw DriveError.status(403) }
        let assets =
            includeMovies ? PHAsset.fetchAssets(with: nil) : PHAsset.fetchAssets(with: .image, options: nil)
        let destination = photoRoot
        let mode = photoMode
        var saved = local.appendingPathComponent("backups-" + Data((mode+"/"+destination).utf8).hashString)
        try FileManager.default.createDirectory(at: saved, withIntermediateDirectories: true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try saved.setResourceValues(flags)
        var failures = 0
        for index in 0..<assets.count {
            try Task.checkCancellation()
            let asset = assets.object(at: index)
            let resources = PHAssetResource.assetResources(for: asset).filter {
                $0.type == .photo || (includeMovies && ($0.type == .video || $0.type == .pairedVideo))
            }
            if resources.isEmpty {
                failures += 1
                continue
            }
            for resource in resources {
                let suffix = resource.type == .photo ? "" : "-" + String(resource.type.rawValue)
                let marker = saved.appendingPathComponent(Data(asset.localIdentifier.utf8).hashString + suffix)
                if FileManager.default.fileExists(atPath: marker.path) { continue }
                status = "Backing up item \(index+1) of \(assets.count)"
                let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                defer { try? FileManager.default.removeItem(at: url) }
                let options = PHAssetResourceRequestOptions()
                options.isNetworkAccessAllowed = true
                do {
                    try await PHAssetResourceManager.default().writeData(
                        for: resource, toFile: url, options: options)
                    try Task.checkCancellation()
                    guard self.drive?.account == drive.account, destination == photoRoot, mode == photoMode, autoBackup else {throw CancellationError()}
                    try await drive.ingestFile(
                        url, root: destination, date: asset.creationDate ?? Date(),
                        name: resource.originalFilename, backupMode: mode,
                        screenshot: asset.mediaSubtypes.contains(.photoScreenshot))
                    try Data().write(to: marker)
                } catch DriveError.status(let code) where [413, 415, 422].contains(code) {
                    failures += 1
                } catch let e as NSError where e.domain == PHPhotosErrorDomain { failures += 1 }
            }
        }
        if failures > 0 { throw BackupFailure(count: failures) }
    }
    func importPhotos(_ count: Int, upload: @escaping (Drive, String, Int) async throws -> Void) {
        guard let drive, !importing, !syncing, !updatingPhotos, !photoRoot.isEmpty, count > 0 else { return }
        importing = true
        let root = photoRoot
        photoTask = Task {
            defer {
                importing = false
                photoTask = nil
            }
            var failures = 0
            for index in 0..<count {
                if Task.isCancelled { break }
                status = "Importing \(index+1) of \(count)"
                do { try await upload(drive, root, index) } catch {
                    if !Task.isCancelled {
                        failures += 1
                        self.error = error.localizedDescription
                    }
                }
            }
            status = Task.isCancelled ? "Import stopped" : "Imported \(count-failures) of \(count)"
            await Task {
                do { try await self.reloadPhotos() } catch { self.error = error.localizedDescription }
            }.value
        }
    }
}
private struct BackupFailure: LocalizedError {
    let count: Int
    var errorDescription: String? { "\(count) photos could not be imported. Unsupported images were skipped." }
}

struct Tile: View {
    @EnvironmentObject var model: Library
    let picture: Picture
    @State private var image: UIImage?
    @State private var failed = false
    var body: some View {
        Color.secondary.opacity(0.1).aspectRatio(1, contentMode: .fit).overlay {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else if failed {
                Image(systemName: "photo.badge.exclamationmark")
            } else {
                ProgressView()
            }
        }.clipped().contentShape(Rectangle()).task(id: picture.path) {
            do {
                if let drive = model.drive {
                    image = try await UIImage(data: drive.preview(model.photoRoot, picture.path))
                    failed = image == nil
                }
            } catch { failed = true }
        }.accessibilityLabel("Photo \(picture.path.pictureDate.prefix(10)) \(picture.tags)")
    }
}

private struct PickedMovie: Transferable {
    let url: URL
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { file in
            let dest = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try FileManager.default.copyItem(at: file.file, to: dest)
            return Self(url: dest)
        }
    }
}

private struct TopCities: View {
    let items: [Picture]
    let choose: (PictureCity) -> Void
    @State private var ranked: [PictureCity] = []

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !ranked.isEmpty {
                Text("Top cities").font(.headline).padding(.horizontal)
                ScrollView(.horizontal, showsIndicators: false) {
                    LazyHStack(spacing: 10) {
                        ForEach(ranked) { city in
                            Button { choose(city) } label: {
                                HStack(spacing: 10) {
                                    Tile(picture: city.cover)
                                        .frame(width: 48, height: 48)
                                        .clipShape(RoundedRectangle(cornerRadius: 8))
                                    VStack(alignment: .leading) {
                                        Text(city.name).fontWeight(.semibold)
                                        Text(city.paths.count == 1 ? "1 item" : "\(city.paths.count) items")
                                            .font(.caption).foregroundStyle(.secondary)
                                    }.padding(.trailing, 8)
                                }
                                .padding(6)
                                .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
                            }.buttonStyle(.plain)
                        }
                    }.padding(.horizontal)
                }
            }
        }
        .task(id: items.map(\.path)) {
            let task = Task.detached(priority: .userInitiated) { [items] in PictureCity.ranked(items) }
            let result = await withTaskCancellationHandler {
                await task.value
            } onCancel: { task.cancel() }
            if !Task.isCancelled { ranked = result }
        }
    }
}

private struct InboxScan: Decodable {
    let running: Bool
    let total, imported, deferred, failed, retained: Int
    let error: String?
    let phase, root: String?
    let check_seconds, remaining_seconds: Int?

    private var done: Int { imported + deferred + failed + retained }

    var fraction: Double? {
        guard total > 0, phase == "importing" || (phase == nil && done > 0) else { return nil }
        return min(1, Double(done) / Double(total))
    }

    var message: String {
        if let error { return error }
        if running && phase == "queued" { return "Pictures scan queued…" }
        if running && phase == "discovering" { return "Scanning _import… \(total) files found" }
        if running && phase == "checking", let seconds = check_seconds {
            return "Checking \(total) files for changes · \(seconds)s left"
        }
        if running && done == 0 && phase != "importing" {
            return total == 0 ? "Scanning _import and its subfolders…" : "Checking \(total) files for at least one minute…"
        }
        if total == 0 { return "No photos or videos found in _import." }
        var counts = [running ? "Scanning \(done) of \(total)" : "Scan complete", "\(imported) imported"]
        if running, let seconds = remaining_seconds {
            counts.append(seconds < 60 ? "Under a minute left" : "About \((seconds + 59) / 60) min left")
        }
        if deferred > 0 { counts.append("\(deferred) deferred") }
        if failed > 0 { counts.append("\(failed) failed") }
        if retained > 0 { counts.append("\(retained) kept in _import") }
        return counts.joined(separator: " · ")
    }
}

private struct FileOperations: Decodable {
    let picture_scan: InboxScan?
}

private struct ExifSelection {
    let key: String
    let value: String
    let make: String?

    func matches(_ item: Picture) -> Bool {
        func equal(_ field: String, _ expected: String) -> Bool {
            guard let actual = item.exif?[field]?.text else { return false }
            return actual.trimmingCharacters(in: .whitespacesAndNewlines)
                .caseInsensitiveCompare(expected.trimmingCharacters(in: .whitespacesAndNewlines)) == .orderedSame
        }
        guard equal(key, value) else { return false }
        if let make, !make.isEmpty { return equal("Make", make) }
        return true
    }
}

struct PhotosView: View {
    @EnvironmentObject var model: Library
    @State private var scanning = false
    @State private var scanMessage = ""
    @State private var scanFraction: Double?
    @State private var scanTask: Task<Void, Never>?

    private func watchForScans() async {
        guard let drive = model.drive, writable, !model.photoRoot.isEmpty else { return }
        while !Task.isCancelled {
            if !scanning, let response = try? await drive.send(["api", "transfer-jobs"]),
                let operations = try? JSONDecoder().decode(FileOperations.self, from: response.0),
                let scan = operations.picture_scan, scan.running, scan.root == model.photoRoot,
                !Task.isCancelled, model.drive?.account == drive.account, !scanning {
                scanInbox(existing: scan)
            }
            do { try await Task.sleep(for: .seconds(30)) } catch { return }
        }
    }

    private func scanInbox(existing: InboxScan? = nil) {
        guard let drive = model.drive, !scanning, writable else { return }
        let root = model.photoRoot
        scanning = true
        scanFraction = existing?.fraction
        scanMessage = existing?.message ?? "Scanning _import and its subfolders…"
        scanTask = Task {
            defer { if !Task.isCancelled { scanning = false } }
            do {
                var method = existing == nil ? "POST" : "GET"
                while !Task.isCancelled {
                    let data = try await drive.send(["api", "photos", root, "scan"], method).0
                    guard !Task.isCancelled, model.drive?.account == drive.account, model.photoRoot == root else { return }
                    let scan = try JSONDecoder().decode(InboxScan.self, from: data)
                    scanMessage = scan.message
                    scanFraction = scan.fraction
                    if !scan.running {
                        try await model.reloadPhotos()
                        return
                    }
                    method = "GET"
                    try await Task.sleep(for: .seconds(scan.phase == "checking" ? 1 : 4))
                }
            } catch {
                if !Task.isCancelled { scanMessage = error.localizedDescription }
            }
        }
    }

    private func stopScanUpdates() {
        scanTask?.cancel()
        scanTask = nil
        scanning = false
        scanFraction = nil
        scanMessage = ""
    }

    @State private var picking = false
    @State private var selection: [PhotosPickerItem] = []
    @State private var album = ""
    @State private var section: PictureSection
    @State private var person = ""
    @State private var selectedCity: PictureCity?
    @State private var mergeTarget: PhotoFace?
    @State private var information: Picture?
    @State private var editing: Picture?
    @State private var scrollDate = ""
    @State private var scrolling = false
    @State private var didPrompt = false
    private let startAlbum: Bool
    init(initial: PictureSection = .pictures, createAlbum: Bool = false) {
        _section = State(initialValue: initial)
        startAlbum = createAlbum
    }
    @State private var filterOverride: Set<PictureKind>?
    @State private var matching: ExifSelection?
    private var hiddenKinds: Set<PictureKind> { filterOverride ?? (matching == nil ? model.defaultHiddenKinds : []) }
    @State private var filter = ""
    @State private var focused = ""
    @State private var preview: URL?
    @State private var importing = false
    @State private var loading = false
    @State private var selecting = false
    @State private var selected = Set<String>()
    @State private var name = ""
    @State private var editedPaths = [String]()
    @State private var prompt: Prompt?
    @State private var browse = false
    @State private var sharing: LinkTarget?
    private var canShare: Bool { model.roots.contains { $0.id == model.photoRoot && $0.shareable == true } }
    enum Prompt: String, Identifiable {
        case create = "New album"
        case rename = "Rename album"
        case tags = "Edit tags"
        case delete = "Delete album"
        case forget = "Move to Recently deleted"
        case erase = "Forget permanently"
        case person = "Name person"
        case repair = "Clean up missing files"
        var id: String { rawValue }
        var destructive: Bool { self == .delete || self == .erase || self == .forget || self == .repair }
    }
    private var busy: Bool { model.syncing || model.importing || model.updatingPhotos || loading }
    private var writable: Bool { model.roots.contains { $0.id == model.photoRoot && $0.writable } }
    private var current: Album? { model.library.albums.first { $0.name == album } }
    private var pictures: [Picture] {
        let paths = current.map { Set($0.paths) }
        let words = filter.split(separator: " ")
        let source = section == .deleted ? model.library.deleted ?? [] : model.library.photos
        let counts =
            section == .duplicates
            ? Dictionary(grouping: source, by: { $0.visual ?? $0.checksum ?? $0.id }).mapValues { $0.count }
            : [:]
        return source.filter { pic in
            if let matching, !matching.matches(pic) { return false }
            if hiddenKinds.contains(pic.pictureKind) { return false }
            if section == .pictures && pic.hidden == true { return false }
            if section == .hidden && pic.hidden != true { return false }
            if section == .albums && album.isEmpty { return false }
            if section == .map && pic.location == nil { return false }
            if section == .people && !(pic.faces?.contains(where: { $0.id == person }) ?? false) {
                return false
            }
            if section == .duplicates && (counts[pic.visual ?? pic.checksum ?? pic.id] ?? 0) < 2 {
                return false
            }
            guard (paths?.contains(pic.path) ?? true) && (section != .favorites || pic.favorite) else {
                return false
            }
            let text = "\(pic.name) \(pic.tags) \(pic.captured) \(pic.path.pictureDate.prefix(10))"
            let subjects = (pic.faces ?? []).map(\.name).joined(separator: " ")
            let searchable = text + " " + (pic.labels ?? "") + " " + subjects
            return words.allSatisfy { searchable.localizedCaseInsensitiveContains(String($0)) }
        }
    }
    private func show(_ next: String = "", view: PictureSection = .pictures) {
        matching = nil
        album = next
        section = next.isEmpty ? view : .albums
        person = ""
        selectedCity = nil
        selected = []
        selecting = false
        focused = ""
        filter = ""
    }
    private func importURLs(_ urls: [URL]) {
        let destination = album
        model.importPhotos(urls.count) { drive, root, index in
            let url = urls[index]
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            let date = try url.resourceValues(forKeys: [.creationDateKey]).creationDate ?? Date()
            try await drive.ingestFile(
                url, root: root, date: date, album: destination, name: url.lastPathComponent)
        }
    }
    private func importPicked(_ items: [PhotosPickerItem]) {
        let destination = album
        model.importPhotos(items.count) { drive, root, index in
            let item = items[index]
            if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }),
                let video = try await item.loadTransferable(type: PickedMovie.self)
            {
                defer { try? FileManager.default.removeItem(at: video.url) }
                try await drive.ingestFile(video.url, root: root, date: Date(), album: destination)
            } else {
                guard let data = try await item.loadTransferable(type: Data.self) else {
                    throw DriveError.invalid
                }
                var screenshot = false
                var name = ""
                if let id = item.itemIdentifier,
                    [.authorized, .limited].contains(PHPhotoLibrary.authorizationStatus(for: .readWrite)),
                    let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject {
                    screenshot = asset.mediaSubtypes.contains(.photoScreenshot)
                    name = PHAssetResource.assetResources(for: asset).first(where: { $0.type == .photo })?.originalFilename ?? ""
                }
                try await drive.ingest(data, root: root, date: Date(), album: destination, name: name, screenshot: screenshot)
            }
        }
    }
    private func edit(_ action: String, paths: [String], target: String = "") {
        model.change(["action": action, "name": target], paths: paths) {
            selected = []
            selecting = false
        }
    }
    private func confirm(_ type: Prompt) {
        let value = name.trimmingCharacters(in: .whitespacesAndNewlines)
        switch type {
        case .create: model.change(["action": "album", "name": value]) { show(value) }
        case .rename: model.change(["action": "rename", "name": album, "new_name": value]) { show(value) }
        case .delete: model.change(["action": "delete_album", "name": album]) { show() }
        case .tags:
            model.change(["action": "tags", "tags": value], paths: editedPaths) {
                selected = []
                selecting = false
            }
        case .forget: edit("trash", paths: editedPaths)
        case .erase: edit("forget", paths: editedPaths)
        case .person: model.change(["action": "name_person", "person": person, "name": value])
        case .repair: model.change(["action": "repair"])
        }
    }
    @ViewBuilder private func actions(_ paths: [String], picture: Picture? = nil) -> some View {
        if section == .deleted {
            Button("Restore", systemImage: "arrow.uturn.backward") { edit("restore", paths: paths) }
            Button("Forget permanently", systemImage: "trash", role: .destructive) {
                editedPaths = paths
                prompt = .erase
            }
        } else {
            if canShare && paths.count == 1 {
                Button("Share link",systemImage:"link") { sharing = LinkTarget(path:paths[0],album:false) }
            }
            if let picture {
                Button(
                    picture.favorite ? "Remove favorite" : "Favorite",
                    systemImage: picture.favorite ? "heart.slash" : "heart"
                ) {
                    model.change([
                        "action": "favorite", "path": picture.path, "value": String(!picture.favorite),
                    ])
                }
                if current != nil {
                    Button("Set album cover", systemImage: "photo") {
                        edit("cover", paths: paths, target: album)
                    }
                }
            }
            let hide = section != .hidden && picture?.hidden != true
            Button(hide ? "Hide from camera roll" : "Show in camera roll", systemImage: hide ? "eye.slash" : "eye") {
                model.change(["action": "hidden", "value": String(hide)], paths: paths) {
                    selected = []
                    selecting = false
                    if section == .hidden && !model.library.photos.contains(where: { $0.hidden == true }) {
                        show()
                    }
                }
            }
            Button("Edit tags", systemImage: "tag") {
                editedPaths = paths
                name = picture?.tags ?? ""
                prompt = .tags
            }
            if current != nil {
                Button("Remove from album", systemImage: "minus.circle") {
                    edit("remove", paths: paths, target: album)
                }
            }
            ForEach(model.library.albums.filter { $0.name != album }) { group in
                let member = picture.map { group.paths.contains($0.path) } ?? false
                Button(
                    member ? "Remove from \(group.name)" : "Add to \(group.name)",
                    systemImage: member ? "minus.circle" : "plus.circle"
                ) {
                    edit(member ? "remove" : "add", paths: paths, target: group.name)
                }
            }
            Button("Move to Recently deleted", systemImage: "trash", role: .destructive) {
                editedPaths = paths
                prompt = .forget
            }
        }
    }
    private func tile(_ picture: Picture) -> some View {
        Button {
            if selecting {
                if !selected.insert(picture.id).inserted { selected.remove(picture.id) }
                return
            }
            focused = picture.path
        } label: {
            Tile(picture: picture)
                .overlay(alignment: .bottomLeading) {
                    HStack {
                        if picture.favorite { Image(systemName: "heart.fill") }
                        if picture.movie { Image(systemName: "video.fill") }
                        if current?.cover == picture.path { Image(systemName: "star.fill") }
                    }.foregroundStyle(.white).shadow(radius: 2).padding(6)
                }
                .overlay(alignment: .topTrailing) {
                    if selecting {
                        Image(systemName: selected.contains(picture.id) ? "checkmark.circle.fill" : "circle")
                            .font(.title2).foregroundStyle(.white, .teal).shadow(radius: 2).padding(5)
                    }
                }
        }.buttonStyle(.plain).disabled(loading).contextMenu {
            Text(picture.name.isEmpty ? String(picture.path.pictureDate.prefix(10)) : picture.name)
            if !picture.tags.isEmpty { Text(picture.tags) }
            if writable && !busy { actions([picture.path], picture: picture) }
        }
    }
    private var detail: some View {
        let items = locationItems
        let photo = items.first { $0.path == focused }
        return VStack(spacing: 12) {
            TabView(selection: $focused) {
                ForEach(items) { item in
                    PhotoPage(picture: item).tag(item.path)
                }
            }.tabViewStyle(.page(indexDisplayMode: .never))
            if let photo {
                Text(
                    photo.captured.isEmpty
                        ? String(photo.path.pictureDate.prefix(10))
                        : photo.captured.replacingOccurrences(of: "T", with: " ")
                ).font(.headline)
                if !photo.tags.isEmpty { Text(photo.tags).foregroundStyle(.secondary) }
                HStack(spacing: 20) {
                    Button("Information", systemImage: "info.circle") { information = photo }.labelStyle(
                        .iconOnly)
                    if writable && section != .deleted && !photo.movie {
                        Button("Edit", systemImage: "slider.horizontal.3") { editing = photo }.labelStyle(
                            .iconOnly)
                    }
                    if writable && section != .deleted {
                        Button(
                            photo.favorite ? "Remove favorite" : "Favorite",
                            systemImage: photo.favorite ? "heart.fill" : "heart"
                        ) {
                            model.change([
                                "action": "favorite", "value": String(!photo.favorite), "path": photo.path,
                            ])
                        }.labelStyle(.iconOnly).disabled(busy)
                    }
                    Button(
                        photo.movie ? "Play video" : "Open original",
                        systemImage: photo.movie ? "play.circle" : "arrow.up.left.and.arrow.down.right"
                    ) {
                        let root = model.photoRoot
                        loading = true
                        Task {
                            defer { loading = false }
                            do {
                                let local = try await model.drive?.download(
                                    [root] + photo.path.components(separatedBy: "/"))
                                if focused == photo.path && root == model.photoRoot { preview = local }
                            } catch { model.error = error.localizedDescription }
                        }
                    }.disabled(loading)
                    if writable {
                        Menu {
                            actions([photo.path], picture: photo)
                        } label: {
                            Image(systemName: "ellipsis.circle")
                        }.disabled(busy)
                    }
                }.font(.title3).padding(.bottom)
            }
        }.navigationTitle(photo.flatMap { $0.name.isEmpty ? nil : $0.name } ?? "Photos")
            .navigationBarTitleDisplayMode(.inline)
            .onChange(of: items.map(\.id)) { _, ids in if !ids.contains(focused) { focused = ids.first ?? "" } }
            .sheet(item: $information) { picture in
                PictureInformation(picture: picture) { selection in
                    show()
                    filterOverride = nil
                    matching = selection
                }
            }
            .sheet(item: $editing) { QuickEdit(picture: $0, album: album) }
            .quickLookPreview($preview)
            .overlay { if loading { ProgressView().padding().background(.regularMaterial, in: Circle()) } }
    }
    private var availableSections: [PictureSection] {
        let photos = model.library.photos
        let signatures = photos.map { $0.visual ?? $0.checksum ?? $0.id }
        return PictureSection.allCases.filter { category in
            switch category {
            case .hidden: return photos.contains { $0.hidden == true }
            case .favorites: return photos.contains { $0.favorite }
            case .duplicates: return Set(signatures).count < signatures.count
            default: return true
            }
        }
    }
    private var albumStrip: some View {
        let map = Dictionary(model.library.photos.map { ($0.path, $0) }, uniquingKeysWith: { a, _ in a })
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 16) {
                ForEach(availableSections, id: \.self) { category in
                    Button {
                        show(view: category)
                    } label: {
                        Label(category.rawValue, systemImage: category.symbol)
                            .fontWeight(section == category ? .bold : .regular)
                    }
                    if category == .albums && writable {
                        Button("New album", systemImage: "plus.circle") {
                            name = ""
                            prompt = .create
                        }.labelStyle(.iconOnly)
                    }
                }
                ForEach(model.library.albums) { group in
                    Button {
                        show(group.name)
                    } label: {
                        HStack {
                            if let path = group.cover ?? group.paths.first, let picture = map[path] {
                                Tile(picture: picture).frame(width: 44, height: 44).clipShape(
                                    RoundedRectangle(cornerRadius: 8))
                            } else {
                                Image(systemName: "photo.stack")
                            }
                            VStack(alignment: .leading) {
                                Text(group.name).fontWeight(.medium)
                                Text("\(group.paths.count) items").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }.padding(.horizontal)
        }
    }
    private func month(_ key: String) -> String {
        let date = DateFormatter()
        date.locale = Locale(identifier: "en_US_POSIX")
        date.dateFormat = "yyyy/MM"
        return date.date(from: key)?.formatted(.dateTime.month(.wide).year()) ?? key
    }
    private var people: [PersonGroup] {
        var seen = Set<String>()
        var result = [PersonGroup]()
        for item in model.library.photos {
            for face in item.faces ?? [] {
                if !seen.insert(face.id).inserted {
                    if face.key == true, let index = result.firstIndex(where: { $0.id == face.id }) {
                        result[index] = PersonGroup(face: face, picture: item, index: index + 1)
                    }
                    continue
                }
                result.append(PersonGroup(face: face, picture: item, index: result.count + 1))
            }
        }
        return result
    }
    private var selectedPerson: PersonGroup? { person.isEmpty ? nil : people.first { $0.id == person } }
    @ViewBuilder private func collections(_ items: [Picture]) -> some View {
        if section == .map {
            PictureMap(items: items) { selectedCity = $0 }
                .frame(height: 380)
                .clipShape(RoundedRectangle(cornerRadius: 16))
                .padding()
            if !items.isEmpty {
                TopCities(items: items) { selectedCity = $0 }
            }
        }
        if section == .albums && album.isEmpty {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 135))]) {
                ForEach(model.library.albums) { a in
                    Button {
                        show(a.name)
                    } label: {
                        VStack {
                            if let cover = model.library.photos.first(where: {
                                $0.path == (a.cover ?? a.paths.first)
                            }) {
                                Tile(picture: cover).clipShape(RoundedRectangle(cornerRadius: 14))
                            } else {
                                Image(systemName: "rectangle.stack").font(.largeTitle).frame(height: 100)
                            }
                            Text(a.name).font(.headline)
                            Text("\(a.paths.count) items").font(.caption)
                        }
                    }
                }
            }.padding()
            if model.library.albums.isEmpty {
                Text("Use + next to Albums to create an album.").foregroundStyle(.secondary)
            }
        }
        if ([.people, .map, .duplicates].contains(section) || !hiddenKinds.isEmpty) && writable {
            let pending = model.library.photos.filter {
                $0.indexed != true || (model.library.faceDetection == true && $0.scanned != true)
            }
            if !pending.isEmpty {
                Button("Analyze existing items") { edit("analyze", paths: pending.map(\.path)) }.disabled(busy)
            }
        }
        if section == .people {
            if let group = selectedPerson {
                HStack {
                    Button("All people") { person = "" }
                    if writable {
                        Button("Name person") {
                            name = group.face.name
                            prompt = .person
                        }
                        if people.count > 1 {
                            Menu("Merge with") {
                                ForEach(people.filter { $0.id != person }) { other in
                                    Button(other.label) { mergeTarget = other.face }
                                }
                            }
                        }
                    }
                }.padding()
            } else {
                if people.isEmpty { Text("No faces found").foregroundStyle(.secondary).padding() }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 112))], spacing: 20) {
                    ForEach(people) { group in
                        Button {
                            person = group.id
                        } label: {
                            VStack {
                                PersonPortrait(group: group).frame(width: 100, height: 100)
                                Text(group.label)
                            }
                        }
                    }
                }.padding()
            }
        }
    }
    private var showsTypes: Bool {
        (section != .albums || !album.isEmpty) && (section != .people || !person.isEmpty)
    }
    private var typeFilter: some View {
        Menu {
            Button("All types") { filterOverride = [] }
            ForEach(PictureKind.allCases, id: \.self) { kind in
                Toggle(kind.title, isOn: Binding(
                    get: { !hiddenKinds.contains(kind) },
                    set: { enabled in
                        var hidden = hiddenKinds
                        if enabled { hidden.remove(kind) } else { hidden.insert(kind) }
                        filterOverride = hidden
                    }))
                    .disabled(!hiddenKinds.contains(kind) && hiddenKinds.count == PictureKind.allCases.count - 1)
            }
            Divider()
            Button("Use default") { filterOverride = nil }
                .disabled(hiddenKinds == model.defaultHiddenKinds)
            Button("Save as default", systemImage: "checkmark.circle") {
                let choice = hiddenKinds
                Task {
                    if await model.saveDefaultFilter(choice), hiddenKinds == choice {
                        filterOverride = nil
                    }
                }
            }.disabled(busy || hiddenKinds == model.defaultHiddenKinds)
        } label: {
            Label("Filter by type", systemImage: hiddenKinds.isEmpty
                ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
        }.menuActionDismissBehavior(.disabled)
    }
    private var locationItems: [Picture] {
        guard let selectedCity else { return pictures }
        return pictures.filter { selectedCity.paths.contains($0.path) }
    }

    private var locationGallery: some View {
        let items = locationItems
        return GeometryReader { frame in
            HStack(alignment: .top, spacing: 8) {
                ScrollView {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 3)], spacing: 3) {
                        ForEach(items) { picture in tile(picture) }
                    }
                }
                .refreshable { await model.sync() }
                Map(initialPosition: .automatic) {
                    ForEach(items) { picture in
                        if let point = picture.location {
                            Marker(picture.name, coordinate: point)
                        }
                    }
                }
                .mapStyle(.standard)
                .frame(width: min(frame.size.width * 0.32, 390), height: min(frame.size.height * 0.72, 540))
                .clipShape(RoundedRectangle(cornerRadius: 14))
            }.padding(.horizontal, 8)
        }
        .navigationTitle(selectedCity?.name ?? "Location")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if writable {
                Button(selecting ? "Done" : "Select") {
                    selecting.toggle()
                    selected = []
                }.disabled(busy)
                if selecting {
                    Menu("\(selected.count) selected") { actions(Array(selected)) }
                        .disabled(selected.isEmpty || busy)
                }
            }
        }
        .navigationDestination(
            isPresented: Binding(get: { !focused.isEmpty }, set: { if !$0 { focused = "" } })
        ) {
            detail
        }
    }

    private var gallery: some View {
        let items = pictures
        let groups = section == .map ? [:] : Dictionary(grouping: items) { item -> String in
            if section == .duplicates { return item.visual ?? item.checksum ?? item.id }
            if section == .deleted, let timestamp = item.deletedAt {
                let date = Date(timeIntervalSince1970: Double(timestamp) / 1000)
                let components = Calendar.current.dateComponents([.year, .month], from: date)
                return String(format: "%04d/%02d", components.year ?? 0, components.month ?? 0)
            }
            if !item.captured.isEmpty { return String(item.captured.prefix(7)).replacingOccurrences(of: "-", with: "/") }
            return String(item.path.pictureDate.prefix(7))
        }
        return ScrollView {
            albumStrip
            if let selection = matching {
                Button {
                    matching = nil
                    selected = []
                } label: {
                    Label("\(selection.key) · \(selection.value)", systemImage: "xmark.circle.fill")
                }.buttonStyle(.bordered).padding(.horizontal)
            }
            collections(items)
            if !scanMessage.isEmpty {
                HStack {
                    if scanning {
                        ProgressView(value: scanFraction).progressViewStyle(.linear)
                            .frame(width: 84).accessibilityLabel("Pictures scan")
                    }
                    Text(scanMessage).font(.footnote)
                    if !scanning { Button("Dismiss") { scanMessage = "" } }
                }.padding()
            }
            if model.importing || model.syncing || model.updatingPhotos {
                HStack {
                    ProgressView()
                    Text(model.updatingPhotos ? "Saving…" : model.status).font(.footnote)
                    if model.importing { Button("Stop") { model.photoTask?.cancel() } }
                    if model.syncing && model.autoBackup { Button("Stop") { model.stop() } }
                }.padding()
            }
            if items.isEmpty && !hiddenKinds.isEmpty && showsTypes {
                Button("No matching items · Clear type filter") { filterOverride = [] }.padding()
            } else if items.isEmpty && section == .map {
                ContentUnavailableView(
                    "No locations found", systemImage: "mappin.slash",
                    description: Text("Photos and videos with GPS coordinates will appear on the map.")
                )
            } else if items.isEmpty && section != .albums && section != .people {
                ContentUnavailableView(
                    "No items", systemImage: "photo",
                    description: Text(
                        "Import with + or drop images here. Touch and hold a photo to edit tags and album membership."
                    ))
            }
            if section != .map {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 110), spacing: 3)], spacing: 3) {
                    ForEach(groups.keys.sorted(by: >), id: \.self) { day in
                        Section {
                            ForEach(groups[day] ?? []) { picture in tile(picture) }
                        } header: {
                            Text(
                                section == .duplicates ? "Matches · " + String(groups[day]?.count ?? 0) : month(day)
                            ).font(.headline).frame(maxWidth: .infinity, alignment: .leading).padding(
                                .horizontal
                            ).padding(.top)
                        }
                    }
                }
                .scrollTargetLayout()
            }
        }
        .onScrollTargetVisibilityChange(idType: String.self, threshold: 0.1) { visible in
            guard section != .map, let item = visible.first, item.count >= 7 else { return }
            let key = String(item.pictureDate.prefix(7))
            if key.count == 7 { scrollDate = month(key) }
        }
        .overlay(alignment: .trailing) {
            if scrolling && !scrollDate.isEmpty && section != .map && section != .duplicates && section != .deleted {
                Text(scrollDate).font(.caption.bold()).padding(8).background(.regularMaterial, in: Capsule())
                    .padding(.trailing, 10).allowsHitTesting(false)
            }
        }
        .onScrollPhaseChange { _, phase in scrolling = phase != .idle }
        .dropDestination(for: Data.self) { items, _ in
            guard writable, !busy, section != .deleted, !items.isEmpty else { return false }
            let target = album
            model.importPhotos(items.count) { drive, root, index in
                try await drive.ingest(items[index], root: root, date: Date(), album: target)
            }
            return true
        }
        .refreshable { await model.sync() }
        .searchable(text: $filter, prompt: "Names, tags or dates")
        .toolbar {
            if current != nil && canShare {
                Button("Share album",systemImage:"square.and.arrow.up") { sharing=LinkTarget(path:album,album:true) }
            }
            if writable && section != .map {
                Button(selecting ? "Done" : "Select") {
                    selecting.toggle()
                    selected = []
                }.disabled(busy)
            }
            if showsTypes { typeFilter }
            if writable {
                if selecting {
                    Menu("\(selected.count) selected") { actions(Array(selected)) }.disabled(
                        selected.isEmpty || busy)
                } else {
                    Menu {
                        Button("Photo Library", systemImage: "photo") { picking = true }
                        Button("Import from Files", systemImage: "folder") { importing = true }
                        Button("Import from share", systemImage: "externaldrive") { browse = true }
                        Button("Scan file system", systemImage: "folder.badge.magnifyingglass") { scanInbox() }
                            .disabled(scanning)
                        Button("New album", systemImage: "rectangle.stack.badge.plus") {
                            name = ""
                            prompt = .create
                        }
                        if current != nil {
                            Button("Rename album", systemImage: "pencil") {
                                name = album
                                prompt = .rename
                            }
                            Button("Delete album", systemImage: "trash", role: .destructive) {
                                prompt = .delete
                            }
                        } else {
                            Button("Clean up missing files", systemImage: "arrow.clockwise") {
                                prompt = .repair
                            }
                        }
                    } label: {
                        Image(systemName: "plus.circle")
                    }.disabled(busy)
                }
            }
        }
    }
    private var pictureNavigation: some View {
        Group {
            if model.photoRoot.isEmpty {
                ContentUnavailableView {
                    Label("Pictures unavailable", systemImage: "photo.stack")
                } description: {
                    Text(model.photoAdmin ? "Configure Pictures in Settings." : "Ask your administrator for library access.")
                }
            } else {
                gallery
            }
        }
        .navigationTitle(current?.name ?? selectedPerson?.label ?? section.rawValue)
        .onAppear {
            if startAlbum && !didPrompt && model.photoRoot != "" && album.isEmpty && writable {
                didPrompt = true
                name = ""
                prompt = .create
            }
        }
        .confirmationDialog(
            "Merge people?",
            isPresented: Binding(get: { mergeTarget != nil }, set: { if !$0 { mergeTarget = nil } }),
            presenting: mergeTarget
        ) { target in
            Button("Merge", role: .destructive) {
                model.change(["action": "merge_people", "person": person, "target": target.id]) {
                    person = target.id
                }
            }
        } message: { _ in
            Text("This combines both groups permanently.")
        }
        .navigationDestination(
            isPresented: Binding(get: { selectedCity != nil }, set: { showing in
                if !showing {
                    selectedCity = nil
                    selecting = false
                    selected = []
                    focused = ""
                }
            })
        ) {
            locationGallery
        }
        .navigationDestination(
            isPresented: Binding(get: { selectedCity == nil && !focused.isEmpty }, set: { if !$0 { focused = "" } })
        ) {
            detail
        }
        .task(id: [model.key, model.photoRoot, String(writable)]) { await watchForScans() }
        .onDisappear { stopScanUpdates() }
        .onChange(of: model.photoRoot) { _, _ in
            stopScanUpdates()
            filterOverride = nil
            show()
        }
        .onChange(of: model.key) { _, _ in stopScanUpdates(); matching = nil; filterOverride = nil }
        .onChange(of: hiddenKinds) { _, _ in
            selected = []
            focused = ""
        }
        .onChange(of: filter) { _, _ in selected = [] }
        .onChange(of: model.library.albums.map(\.name)) { _, names in
            if !album.isEmpty && !names.contains(album) { show() }
        }
    }
    var body: some View {
        pictureNavigation
        .photosPicker(
            isPresented: $picking, selection: $selection, matching: .any(of: [.images, .videos]),
            preferredItemEncoding: .current
        )
        .onChange(of: selection) { _, items in
            guard !items.isEmpty else { return }
            selection = []
            importPicked(items)
        }
        .fileImporter(
            isPresented: $importing, allowedContentTypes: [.image, .movie], allowsMultipleSelection: true
        ) { result in
            do { importURLs(try result.get()) } catch { model.error = error.localizedDescription }
        }
        .sheet(item:$sharing) { target in
            PictureLink(target:target,root:model.photoRoot)
        }
        .sheet(isPresented: $browse) {
            NavigationStack {
                ShareSource(path: []) { sourceRoot, paths in
                    browse = false
                    let target = album
                    model.importPhotos(paths.count) { drive, root, index in
                        var params = ["source": paths[index],"source_root":sourceRoot]
                        if !target.isEmpty { params["album"] = target }
                        _ = try await drive.send(["api", "photos", root, "import"], "POST", query: params)
                    }
                }
            }
        }
        .alert(
            prompt?.rawValue ?? "",
            isPresented: Binding(get: { prompt != nil }, set: { if !$0 { prompt = nil } }), presenting: prompt
        ) { kind in
            if !kind.destructive { TextField(kind == .tags ? "Family, summer" : "Name", text: $name) }
            Button("Cancel", role: .cancel) {}
            Button(kind.destructive ? "Confirm" : "Save", role: kind.destructive ? .destructive : nil) {
                confirm(kind)
            }
        } message: { kind in
            switch kind {
            case .delete: Text("Delete “\(album)”? Originals and other albums stay intact.")
            case .erase:
                Text("Remove album links and picture metadata permanently? The files stay on the share.")
            case .person: Text("The name is private to your picture library.")
            case .forget:
                Text(
                    "Remove \(editedPaths.count) items from Pictures? You can restore them with their albums and tags."
                )
            case .repair: Text("Remove entries for missing originals? Check that the share is mounted first.")
            case .tags: Text("Replace tags on \(editedPaths.count) items. Separate tags with commas.")
            default: Text("Enter an album name.")
            }
        }
    }
}

private struct ShareSource: View {
    @EnvironmentObject var model: Library
    @Environment(\.dismiss) var dismiss
    let path: [String]
    let select: (String,[String]) -> Void
    @State private var files: [Entry] = []
    @State private var failure: String?
    var body: some View {
        let items = files.filter {
            !$0.folder
                && [
                    "jpg", "jpeg", "png", "heic", "heif", "avif", "gif", "bmp", "webp", "tif", "tiff", "dng",
                    "arw", "cr2", "cr3", "nef", "nrw", "raf", "rw2", "orf", "pef", "srw", "mov", "mp4", "m4v",
                ].contains(($0.name as NSString).pathExtension.lowercased())
        }
        return List {
            if let failure { Text(failure) }
            Section {
                Button("Import \(items.count) items") {
                    select(path.first ?? model.photoRoot,items.map { $0.parts.dropFirst().joined(separator: "/") })
                }.disabled(items.isEmpty)
            } footer: {
                Text(
                    "Copies media into the selected library. Everyone with library access can see the copies. This picker excludes subfolders. Scan file system imports from _import and its subfolders, removing only verified copies."
                )
            }
            ForEach(files.filter(\.folder)) { folder in
                NavigationLink {
                    ShareSource(path: folder.parts, select: select)
                } label: {
                    Label(folder.name, systemImage: "folder")
                }
            }
            ForEach(items) { file in
                Button { select(path.first ?? model.photoRoot,[file.parts.dropFirst().joined(separator:"/")]) } label: { Label(file.name, systemImage: "photo") }
            }
        }.navigationTitle(path.last ?? "Choose a source").toolbar { Button("Cancel") { dismiss() } }
            .task {
                do { files = path.isEmpty ? model.roots.filter { $0.id == model.photoRoot || $0.shareable == true } : try await model.drive?.list(path) ?? [] } catch {
                    failure = error.localizedDescription
                }
            }
    }
}

private struct PhotoPage: View {
    @EnvironmentObject var model: Library
    let picture: Picture
    @State private var image: UIImage?
    @State private var failed = false
    @GestureState private var zoom: CGFloat = 1
    @State private var magnification: CGFloat = 1
    var body: some View {
        ZStack {
            Color.black
            if let image {
                Image(uiImage: image).resizable().scaledToFit().scaleEffect(
                    max(1, min(6, zoom * magnification))
                )
                .onTapGesture(count: 2) { magnification = magnification > 1 ? 1 : 2 }
                .gesture(
                    MagnifyGesture().updating($zoom) { value, scale, _ in scale = value.magnification }.onEnded
                    { magnification = max(1, min(6, magnification * $0.magnification)) })
            } else if failed {
                Text("Preview unavailable. Open the original below.").foregroundStyle(.white).padding()
            } else {
                ProgressView().tint(.white)
            }
        }.clipped().task(id: picture.path) {
            guard let drive = model.drive else { return }
            let root = model.photoRoot
            if let thumb = try? await drive.preview(root, picture.path) { image = UIImage(data: thumb) }
            if !Task.isCancelled && !picture.movie,
                let large = try? await drive.send(
                    ["api", "files", root, "thumbnail"],
                    query: ["path": picture.path, "w": "1920", "format": "jpeg"]
                ).0
            {
                image = UIImage(data: large) ?? image
            }
            failed = image == nil
        }
    }
}

struct PictureLinks: View {
    @State private var expanded = false
    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            ForEach(PictureSection.allCases.dropFirst(), id: \.self) { section in
                HStack {
                    NavigationLink {
                        PhotosView(initial: section)
                    } label: {
                        Label(section.rawValue, systemImage: section.symbol)
                    }.buttonStyle(.borderless)
                    if section == .albums {
                        NavigationLink {
                            PhotosView(initial: .albums, createAlbum: true)
                        } label: {
                            Image(systemName: "plus.circle")
                        }.buttonStyle(.borderless).accessibilityLabel("New album")
                    }
                }
            }
        } label: {
            NavigationLink {
                PhotosView()
            } label: {
                Label("Pictures", systemImage: "photo.on.rectangle").foregroundStyle(.tint)
            }
        }
    }
}

private struct PersonGroup: Identifiable {
    let face: PhotoFace
    let picture: Picture
    let index: Int
    var id: String { face.id }
    var label: String { face.name.isEmpty ? "Person \(index)" : face.name }
}
private struct PersonPortrait: View {
    @EnvironmentObject var model: Library
    let group: PersonGroup
    @State private var portrait: UIImage?
    var body: some View {
        Group {
            if let portrait {
                Image(uiImage: portrait).resizable().scaledToFill()
            } else {
                Image(systemName: "person.crop.circle").resizable().foregroundStyle(.secondary)
            }
        }.clipShape(Circle()).task(id: group.id) {
            let b = group.face.bounds
            guard b.count == 4, let drive = model.drive,
                let bytes = try? await drive.preview(model.photoRoot, group.picture.path),
                let cg = UIImage(data: bytes)?.cgImage
            else { return }
            let width = Double(cg.width)
            let height = Double(cg.height)
            let side = max(width * b[2], height * b[3]) * 1.5
            let rect = CGRect(
                x: (b[0] + b[2] / 2) * width - side / 2, y: (b[1] + b[3] / 2) * height - side / 2, width: side,
                height: side)
            if let crop = cg.cropping(to: rect) { portrait = UIImage(cgImage: crop) }
        }
    }
}
private struct PictureInformation: View {
    @EnvironmentObject var model: Library
    let picture: Picture
    let matchExif: (ExifSelection) -> Void
    @Environment(\.dismiss) var dismiss
    var body: some View {
        NavigationStack {
            List {
                Section("Picture") {
                    Text(picture.name.isEmpty ? picture.file : picture.name)
                    LabeledContent("Type", value: picture.pictureKind.title)
                    LabeledContent("Taken", value: picture.captured.replacingOccurrences(of: "T", with: " "))
                    LabeledContent(
                        "Uploaded from", value: picture.device.flatMap { $0.isEmpty ? nil : $0 } ?? "Unknown")
                }
                if let point = picture.location {
                    Section("Location") {
                        Map(
                            initialPosition: .region(
                                .init(center: point, latitudinalMeters: 3000, longitudinalMeters: 3000))
                        ) {
                            Marker(picture.name, coordinate: point)
                        }.frame(height: 200)
                    }
                }
                Section("People") {
                    ForEach(Array((picture.faces ?? []).enumerated()), id: \.offset) { i, face in
                        let group = PersonGroup(face: face, picture: picture, index: i + 1)
                        HStack {
                            PersonPortrait(group: group).frame(width: 42, height: 42)
                            Text(group.label)
                            if let faceId = face.faceId, model.roots.contains(where: { $0.id == model.photoRoot && $0.writable }) {
                                Spacer()
                                Menu {
                                    Button("Set as key picture") {
                                        model.change(["action":"key_face","person":face.id,"face":faceId]) { dismiss() }
                                    }.disabled(face.key == true)
                                    Button("Not this person") {
                                        model.change(["action":"separate_face","person":face.id,"face":faceId,"path":picture.path]) { dismiss() }
                                    }
                                } label: { Image(systemName: "ellipsis.circle") }
                            }
                        }
                    }
                    if picture.faces?.isEmpty != false {
                        Text(picture.scanned == true ? "No faces detected" : "Not analyzed").foregroundStyle(
                            .secondary)
                    }
                }
                Section("EXIF") {
                    ForEach((picture.exif ?? [:]).keys.sorted(), id: \.self) { key in
                        let value = picture.exif?[key]?.text ?? ""
                        HStack {
                            LabeledContent(key, value: value)
                            Button {
                                let make = key == "Model" ? picture.exif?["Make"]?.text : nil
                                dismiss()
                                matchExif(ExifSelection(key: key, value: value, make: make))
                            } label: {
                                Image(systemName: "magnifyingglass")
                            }.buttonStyle(.borderless).accessibilityLabel("Show all images with \(key) \(value)")
                        }
                    }
                }
            }.navigationTitle("Information").navigationBarTitleDisplayMode(.inline).toolbar {
                Button("Done") { dismiss() }
            }
        }
    }
}

private struct QuickEdit: View {
    @EnvironmentObject var model: Library
    @Environment(\.dismiss) var dismiss
    let picture: Picture
    let album: String
    @State private var image: UIImage?
    @State private var error = ""
    @State private var crop: CGFloat = 1
    @State private var x: CGFloat = 0.5
    @State private var y: CGFloat = 0.5
    @State private var turns = 0
    @State private var loading = false
    private func render(_ original: UIImage, scale: CGFloat) -> UIImage {
        let w = original.size.width * scale
        let h = original.size.height * scale
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let target = CGSize(
            width: round((turns % 2 == 0 ? w : h) * crop), height: round((turns % 2 == 0 ? h : w) * crop))
        return UIGraphicsImageRenderer(size: target, format: format).image { context in
            context.cgContext.translateBy(x: target.width / 2, y: target.height / 2)
            context.cgContext.rotate(by: CGFloat(turns) * CGFloat.pi / 2)
            original.draw(
                in: CGRect(
                    x: -w * (x * (1 - crop) + crop / 2), y: -h * (y * (1 - crop) + crop / 2), width: w,
                    height: h))
        }
    }
    var body: some View {
        NavigationStack {
            VStack {
                if let image {
                    Image(uiImage: render(image, scale: min(1, 960 / max(image.size.width, image.size.height))))
                        .resizable().scaledToFit()
                    Spacer()
                    Button("Rotate", systemImage: "rotate.right") { turns = (turns + 1) % 4 }
                    HStack {
                        Text("Crop")
                        Slider(value: $crop, in: 0.1...1)
                    }
                    if crop < 1 {
                        HStack {
                            Text("Horizontal")
                            Slider(value: $x)
                        }
                        HStack {
                            Text("Vertical")
                            Slider(value: $y)
                        }
                    }
                } else if error.isEmpty {
                    ProgressView()
                }
                if !error.isEmpty { Text(error).foregroundStyle(.red) }
            }.padding().navigationTitle("Edit picture").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save copy") {
                            guard let image, let drive = model.drive else { return }
                            loading = true
                            let root = model.photoRoot
                            Task {
                                defer { loading = false }
                                do {
                                    guard let bytes = render(image, scale: 1).pngData() else {
                                        throw DriveError.invalid
                                    }
                                    let date = DateFormatter()
                                    date.locale = Locale(identifier: "en_US_POSIX")
                                    date.dateFormat = "yyyy/MM/dd"
                                    let taken = date.date(from: String(picture.path.pictureDate.prefix(10))) ?? Date()
                                    let name = (picture.name as NSString).deletingPathExtension + "-edited.png"
                                    try await drive.ingest(
                                        bytes, root: root, date: taken, album: album, name: name)
                                    try await model.reloadPhotos()
                                    dismiss()
                                } catch { self.error = error.localizedDescription }
                            }
                        }.disabled(image == nil || loading || (turns == 0 && crop == 1))
                    }
                }.task {
                    guard let drive = model.drive else { return }
                    do {
                        let file = try await drive.download(
                            [model.photoRoot] + picture.path.components(separatedBy: "/"))
                        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
                        guard let photo = UIImage(contentsOfFile: file.path),
                            photo.size.width * photo.size.height <= 64_000_000
                        else { throw DriveError.invalid }
                        image = photo
                    } catch { self.error = error.localizedDescription }
                }
        }
    }
}

private struct LinkTarget: Identifiable {
    let path: String
    let album: Bool
    var id: String { path }
}
private struct PictureLink: View {
    @EnvironmentObject var model: Library
    @Environment(\.dismiss) var dismiss
    let target: LinkTarget
    let root: String
    @State private var url: URL?
    @State private var password = ""
    @State private var days = 1
    @State private var busy = false
    @State private var error = ""
    var body: some View {
        NavigationStack {
            Form {
                if let url {
                    ShareLink(item:url)
                    Text(url.absoluteString).textSelection(.enabled)
                    Text("You can revoke this link in Shares on the web.")
                } else {
                    Section {
                        SecureField("Optional password",text:$password)
                        Picker("Expires", selection:$days) {
                            Text("One day").tag(1)
                            Text("One week").tag(7)
                            Text("30 days").tag(30)
                        }
                    } footer: {
                        Text(target.album ? "Anyone with the link and optional password can download current and future album members." : "Anyone with the link and optional password can download this file.")
                    }
                    Button("Create link") { Task { await create() } }
                        .disabled(busy || (!password.isEmpty && password.count < 4))
                    if !error.isEmpty { Text(error).foregroundStyle(.red) }
                }
            }.navigationTitle(target.album ? "Share album" : "Share file")
                .toolbar { Button("Done") { dismiss() } }
        }
    }
    private func create() async {
        guard let drive=model.drive else { return }
        busy=true
        defer { busy=false }
        do {
            var req = try drive.request(["api","shares"],"POST")
            req.setValue("application/json",forHTTPHeaderField:"Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject:[
                "root_key":root, "path":target.path, "album":target.album,
                "target_kind":password.isEmpty ? "public":"guest",
                "password":password, "expires_in":86400*days, "share_type":"typical"
            ])
            let (data,response) = try await Drive.transport.data(for:req)
            _ = try Drive.check(response)
            struct LinkResponse: Decodable { let url:URL }
            url = try JSONDecoder().decode(LinkResponse.self,from:data).url
        } catch { self.error=error.localizedDescription }
    }
}
