import PhotosUI
import QuickLook
import SwiftUI

struct PhotoSettings: Decodable { let root: String? }
struct Picture: Decodable, Identifiable {
    let path: String
    let tags: String
    let name: String
    let captured: String
    let favorite: Bool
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
        _ data: Data, root: String, date: Date, album: String = "", name: String = ""
    ) async throws -> String {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try data.write(to: temp)
        defer { try? FileManager.default.removeItem(at: temp) }
        return try await ingestFile(temp, root: root, date: date, album: album, name: name)
    }
    @discardableResult func ingestFile(
        _ file: URL, root: String, date: Date, album: String = "", name: String = ""
    ) async throws -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        var params = ["date": formatter.string(from: date), "name": name]
        if !album.isEmpty { params["album"] = album }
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
    func photoChange(root: String, fields: [String: String]) async throws {
        var req = try request(["api", "photos", root], "POST")
        var body: [String: Any] = fields
        if let value = fields["value"] { body["value"] = value == "true" }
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
        var saved = local.appendingPathComponent("backups-" + Data(photoRoot.utf8).hashString)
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
                    try await drive.ingestFile(
                        url, root: photoRoot, date: asset.creationDate ?? Date(),
                        name: resource.originalFilename)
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

private struct Tile: View {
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
        }.accessibilityLabel("Photo \(picture.path.prefix(10)) \(picture.tags)")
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

struct PhotosView: View {
    @EnvironmentObject var model: Library
    @State private var picking = false
    @State private var selection: [PhotosPickerItem] = []
    @State private var album = ""
    @State private var favorites = false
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
    enum Prompt: String, Identifiable {
        case create = "New album"
        case rename = "Rename album"
        case tags = "Edit tags"
        case delete = "Delete album"
        case forget = "Remove from library"
        case repair = "Clean up missing files"
        var id: String { rawValue }
        var destructive: Bool { self == .delete || self == .forget || self == .repair }
    }
    private var busy: Bool { model.syncing || model.importing || model.updatingPhotos || loading }
    private var writable: Bool { model.roots.contains { $0.id == model.photoRoot && $0.writable } }
    private var current: Album? { model.library.albums.first { $0.name == album } }
    private var pictures: [Picture] {
        let paths = current.map { Set($0.paths) }
        let words = filter.split(separator: " ")
        return model.library.photos.filter { pic in
            guard (paths?.contains(pic.path) ?? true) && (!favorites || pic.favorite) else { return false }
            let text = "\(pic.name) \(pic.tags) \(pic.captured) \(pic.path.prefix(10))"
            return words.allSatisfy { text.localizedCaseInsensitiveContains(String($0)) }
        }
    }
    private func show(_ next: String = "", liked: Bool = false) {
        album = next
        favorites = liked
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
                try await drive.ingest(data, root: root, date: Date(), album: destination)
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
        case .forget: edit("forget", paths: editedPaths)
        case .repair: model.change(["action": "repair"])
        }
    }
    @ViewBuilder private func actions(_ paths: [String], picture: Picture? = nil) -> some View {
        if let picture {
            Button(
                picture.favorite ? "Remove favorite" : "Favorite",
                systemImage: picture.favorite ? "heart.slash" : "heart"
            ) {
                model.change(["action": "favorite", "path": picture.path, "value": String(!picture.favorite)])
            }
            if current != nil {
                Button("Set album cover", systemImage: "photo") { edit("cover", paths: paths, target: album) }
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
        Button("Remove from library", systemImage: "trash", role: .destructive) {
            editedPaths = paths
            prompt = .forget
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
            Text(picture.name.isEmpty ? String(picture.path.prefix(10)) : picture.name)
            if !picture.tags.isEmpty { Text(picture.tags) }
            if writable && !busy { actions([picture.path], picture: picture) }
        }
    }
    private var detail: some View {
        let items = pictures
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
                        ? String(photo.path.prefix(10))
                        : photo.captured.replacingOccurrences(of: "T", with: " ")
                ).font(.headline)
                if !photo.tags.isEmpty { Text(photo.tags).foregroundStyle(.secondary) }
                HStack(spacing: 26) {
                    if writable {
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
            .quickLookPreview($preview)
            .overlay { if loading { ProgressView().padding().background(.regularMaterial, in: Circle()) } }
    }
    private var albumStrip: some View {
        let map = Dictionary(model.library.photos.map { ($0.path, $0) }, uniquingKeysWith: { a, _ in a })
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 16) {
                Button {
                    show()
                } label: {
                    Label("All photos", systemImage: "square.grid.2x2")
                }
                Button {
                    show(liked: true)
                } label: {
                    Label("Favorites", systemImage: "heart")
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
    private var gallery: some View {
        let items = pictures
        let groups = Dictionary(grouping: items) { String($0.path.prefix(10)) }
        return ScrollView {
            albumStrip
            if model.importing || model.syncing || model.updatingPhotos {
                HStack {
                    ProgressView()
                    Text(model.updatingPhotos ? "Saving…" : model.status).font(.footnote)
                    if model.importing { Button("Stop") { model.photoTask?.cancel() } }
                    if model.syncing && model.autoBackup { Button("Stop") { model.stop() } }
                }.padding()
            }
            if items.isEmpty {
                ContentUnavailableView(
                    "No items", systemImage: "photo",
                    description: Text(
                        "Import with + or drop images here. Touch and hold a photo to edit tags and album membership."
                    ))
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 110), spacing: 3)], spacing: 3) {
                ForEach(groups.keys.sorted(by: >), id: \.self) { day in
                    Section {
                        ForEach(groups[day] ?? []) { picture in tile(picture) }
                    } header: {
                        Text(day).font(.headline).frame(maxWidth: .infinity, alignment: .leading).padding(
                            .horizontal
                        ).padding(.top)
                    }
                }
            }
        }
        .dropDestination(for: Data.self) { items, _ in
            guard writable, !busy else { return false }
            let target = album
            model.importPhotos(items.count) { drive, root, index in
                try await drive.ingest(items[index], root: root, date: Date(), album: target)
            }
            return true
        }
        .refreshable { await model.sync() }
        .searchable(text: $filter, prompt: "Names, tags or dates")
        .toolbar {
            if writable {
                Button(selecting ? "Done" : "Select") {
                    selecting.toggle()
                    selected = []
                }.disabled(busy)
                if selecting {
                    Menu("\(selected.count) selected") { actions(Array(selected)) }.disabled(
                        selected.isEmpty || busy)
                } else {
                    Menu {
                        Button("Photo Library", systemImage: "photo") { picking = true }
                        Button("Import from Files", systemImage: "folder") { importing = true }
                        Button("Import from share", systemImage: "externaldrive") { browse = true }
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
    var body: some View {
        Group {
            if model.photoRoot.isEmpty {
                ContentUnavailableView {
                    Label("Choose a photos share", systemImage: "photo.stack")
                } description: {
                    Text(
                        "The share is saved for your account. Originals are visible to other users of that share. Turn on automatic backup separately in Settings."
                    )
                } actions: {
                    Menu("Select share") {
                        ForEach(model.roots.filter(\.writable)) { root in
                            Button(root.name) { model.choose(root.id) }
                        }
                    }.buttonStyle(.borderedProminent).disabled(
                        busy || !model.roots.contains(where: { $0.writable }))
                }
            } else {
                gallery
            }
        }
        .navigationTitle(current?.name ?? (favorites ? "Favorites" : "Photos"))
        .navigationDestination(
            isPresented: Binding(get: { !focused.isEmpty }, set: { if !$0 { focused = "" } })
        ) {
            detail
        }
        .onChange(of: model.photoRoot) { _, _ in show() }
        .onChange(of: filter) { _, _ in selected = [] }
        .onChange(of: model.library.albums.map(\.name)) { _, names in
            if !album.isEmpty && !names.contains(album) { show() }
        }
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
        .sheet(isPresented: $browse) {
            NavigationStack {
                ShareSource(path: []) { paths in
                    browse = false
                    let target = album
                    model.importPhotos(paths.count) { drive, root, index in
                        var params = ["source": paths[index]]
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
            case .forget:
                Text(
                    "Remove \(editedPaths.count) items from your library and all your albums? Files remain on the share."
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
    let select: ([String]) -> Void
    @State private var files: [Entry] = []
    @State private var failure: String?
    var body: some View {
        let items = files.filter {
            !$0.folder
                && [
                    "jpg", "jpeg", "png", "heic", "heif", "avif", "gif", "bmp", "webp", "tif", "tiff", "dng",
                    "arw", "mov", "mp4",
                ].contains(($0.name as NSString).pathExtension.lowercased())
        }
        return List {
            if let failure { Text(failure) }
            Section {
                Button("Import \(items.count) items") {
                    select(items.map { $0.parts.dropFirst().joined(separator: "/") })
                }.disabled(items.isEmpty)
            } footer: {
                Text(
                    "Copies this folder’s pictures and videos. Source files stay in place. Subfolders are excluded."
                )
            }
            ForEach(files.filter(\.folder)) { folder in
                NavigationLink {
                    ShareSource(path: path + [folder.name], select: select)
                } label: {
                    Label(folder.name, systemImage: "folder")
                }
            }
            ForEach(items) { file in Label(file.name, systemImage: "photo") }
        }.navigationTitle(path.last ?? model.photoRoot).toolbar { Button("Cancel") { dismiss() } }
            .task {
                do { files = try await model.drive?.list([model.photoRoot] + path) ?? [] } catch {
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
    var body: some View {
        ZStack {
            Color.black
            if let image {
                Image(uiImage: image).resizable().scaledToFit().scaleEffect(max(1, zoom))
                    .gesture(
                        MagnifyGesture().updating($zoom) { value, scale, _ in scale = value.magnification })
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
