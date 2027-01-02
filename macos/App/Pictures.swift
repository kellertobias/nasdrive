import SwiftUI
import ImageIO

struct PhotoPolicy: Decodable {
    let root: String?
    let mode: String?
}

struct SavedCatalogue: Codable { let root: String; let catalogue: Catalogue }

struct Catalogue: Codable {
    var photos: [Picture] = []
    var albums: [Album] = []
}

struct Album: Codable, Identifiable {
    let name: String
    let paths: [String]
    var id: String { name }
}

struct Picture: Codable, Identifiable {
    let path: String
    let captured: String
    let name: String
    let tags: String
    let favorite: Bool
    let hidden: Bool?
    let checksum: String?
    let labels: String?
    let faces: [Person]?
    let exif: [String: Scalar]?
    let device: String?
    struct Person: Codable { let name: String }
    struct Scalar: Codable {
        let text: String
        init(from decoder: Decoder) throws {
            let value = try decoder.singleValueContainer()
            if let number = try? value.decode(Double.self) { text = String(number) }
            else if let flag = try? value.decode(Bool.self) { text = String(flag) }
            else { text = try value.decode(String.self) }
        }
        func encode(to encoder: Encoder) throws {
            var value = encoder.singleValueContainer()
            try value.encode(text)
        }
    }
    var id: String { path }
    var title: String { name.isEmpty ? path : name }
    var date: String {
        captured.isEmpty ? String(path.replacingOccurrences(of: "Pictures/", with: "").prefix(10))
            .replacingOccurrences(of: "/", with: "-") : String(captured.prefix(10))
    }
    var movie: Bool { ["mp4","mov","m4v"].contains((path as NSString).pathExtension.lowercased()) }
    func matches(_ search: String) -> Bool {
        let names = faces?.map(\.name).joined(separator: " ") ?? ""
        return search.isEmpty || [title, date, tags, labels ?? "", names].joined(separator: " ")
            .localizedCaseInsensitiveContains(search)
    }
}

extension Drive {
    func photos(_ key: String) async throws -> Catalogue {
        try await JSONDecoder().decode(Catalogue.self, from: send(["api","photos",key]).0)
    }
    func change(_ root: String, _ fields: [String: Any]) async throws {
        var request = try request(["api","photos",root], "POST")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: fields)
        let (_, response) = try await Self.transport.data(for: request)
        _ = try Self.check(response)
    }
}

struct PhotoCache {
    let drive: Drive
    let root: String
    var folder: URL { drive.account.cache.appendingPathComponent(Data(root.utf8).hashString) }
    func key(_ photo: Picture) -> String { Data((photo.path + "|" + (photo.checksum ?? "")).utf8).hashString }
    func url(_ photo: Picture, _ size: Int) -> URL {
        folder.appendingPathComponent(key(photo) + "-" + String(size) + ".jpg")
    }
    func original(_ photo: Picture) -> URL {
        folder.appendingPathComponent(key(photo) + "-original." + (photo.path as NSString).pathExtension)
    }

    func preview(_ photo: Picture, size: Int) async throws -> URL {
        let target = url(photo, size)
        if FileManager.default.fileExists(atPath: target.path) { return target }
        let query = ["path":photo.path, "w":String(size), "format":"jpeg"]
        for attempt in 0...3 {
            do {
                let bytes = try await drive.send(["api","files",root,"thumbnail"], query:query).0
                guard let source = CGImageSourceCreateWithData(bytes as CFData, nil),
                      CGImageSourceGetCount(source) > 0 else { throw DriveError.invalid }
                try Task.checkCancellation()
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try bytes.write(to: target, options: .atomic)
                return target
            } catch DriveError.status(503) where attempt < 3 {
                try await Task.sleep(for: .seconds(attempt + 1))
            }
        }
        throw DriveError.invalid
    }

    func fetch(_ photo: Picture) async throws -> URL {
        let target = original(photo)
        if FileManager.default.fileExists(atPath: target.path) { return target }
        let file = try await drive.download([root] + photo.path.components(separatedBy: "/"))
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        try Task.checkCancellation()
        if let checksum = photo.checksum, !checksum.isEmpty {
            let hash = try LocalMapping.digest(file)
            guard Data(base64Encoded: hash)?.map({ String(format: "%02x", $0) }).joined() == checksum else {
                throw DriveError.conflict
            }
        }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: target.path) {
            try FileManager.default.moveItem(at: file, to: target)
        }
        return target
    }

    static func recent(_ photo: Picture, days: Int, now: Date = Date()) -> Bool {
        guard days > 0, let cutoff = Calendar.current.date(byAdding: .day, value: -days, to: now) else { return false }
        let date = DateFormatter()
        date.locale = Locale(identifier: "en_US_POSIX")
        date.dateFormat = "yyyy-MM-dd"
        return photo.date >= date.string(from: cutoff)
    }

    func prune(_ photos: [Picture], days: Int, size: Int) throws -> Int64 {
        var retain = Set<String>()
        for photo in photos {
            retain.insert(url(photo, 320).lastPathComponent)
            retain.insert(url(photo, size).lastPathComponent)
            if Self.recent(photo, days: days) { retain.insert(original(photo).lastPathComponent) }
        }
        let fm = FileManager.default
        guard fm.fileExists(atPath: folder.path) else { return 0 }
        var bytes: Int64 = 0
        for file in try fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey]) {
            if retain.contains(file.lastPathComponent) {
                bytes += Int64(try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0)
            } else { try fm.removeItem(at: file) }
        }
        return bytes
    }
}

extension MacLibrary {
    var cache: PhotoCache? { drive.map { PhotoCache(drive: $0, root: root) } }
    func updateCache() {
        guard let cache, !root.isEmpty, !caching else { return }
        let size = UserDefaults.standard.integer(forKey: "previewSize") == 1280 ? 1280 : 1920
        let days = UserDefaults.standard.object(forKey: "recentDays") as? Int ?? 30
        let photos = catalogue.photos.sorted { $0.captured > $1.captured }
        caching = true
        cacheTask = Task {
            defer { caching = false }
            var failed = 0
            for (index, photo) in photos.enumerated() {
                if Task.isCancelled { cacheStatus = "Paused"; return }
                cacheStatus = "Caching \(index + 1) of \(photos.count)"
                do {
                    _ = try await cache.preview(photo, size: 320)
                    _ = try await cache.preview(photo, size: size)
                    if PhotoCache.recent(photo, days: days) { _ = try await cache.fetch(photo) }
                } catch { failed += 1 }
            }
            guard !Task.isCancelled else { return }
            do { cacheBytes = try cache.prune(photos, days: days, size: size) }
            catch { self.error = error.localizedDescription }
            cacheStatus = "\(photos.count - failed) cached · \(failed) failed"
        }
    }
}

struct Pictures: View {
    @EnvironmentObject var model: MacLibrary
    @State private var album = ""
    @State private var search = ""
    @State private var selected: Picture?
    @State private var favorites = false
    @State private var showHidden = false
    var body: some View {
        VStack {
            HStack {
                Text("Pictures").font(.title2.bold())
                Spacer()
                Toggle("Favorites", isOn: $favorites).toggleStyle(.button)
                Toggle("Hidden", isOn: $showHidden).toggleStyle(.button)
                Picker("Album", selection: $album) {
                    Text("All pictures").tag("")
                    ForEach(model.catalogue.albums) { Text($0.name).tag($0.name) }
                }.frame(maxWidth: 250)
            }.padding()
            if model.root.isEmpty {
                ContentUnavailableView("Pictures unavailable", systemImage: "photo", description: Text("Choose a Pictures library in your server settings."))
            } else if let cache = model.cache {
                let paths = model.catalogue.albums.first { $0.name == album }.map { Set($0.paths) }
                let items = model.catalogue.photos.filter {
                    (paths?.contains($0.path) ?? true) && $0.matches(search)
                        && (!favorites || $0.favorite) && ($0.hidden == true) == showHidden
                }
                let groups = Dictionary(grouping: items) { String($0.date.prefix(7)) }
                ScrollView {
                    LazyVStack(alignment: .leading) {
                        ForEach(groups.keys.sorted(by: >), id: \.self) { month in
                            Text(month).font(.headline)
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 135))]) {
                                ForEach(groups[month] ?? []) { photo in
                                    Button { selected = photo } label: {
                                        Preview(photo: photo, cache: cache, size: 320)
                                            .frame(height: 140).clipped().clipShape(RoundedRectangle(cornerRadius: 9))
                                            .overlay(alignment: .bottomTrailing) {
                                                if photo.movie { Image(systemName: "play.circle.fill").padding(8) }
                                            }
                                    }.buttonStyle(.plain).help(photo.title)
                                }
                            }
                        }
                    }.padding()
                }
                .searchable(text: $search, prompt: "Names, dates, people or tags")
                .sheet(item: $selected) { photo in
                    PhotoDetail(photo: photo, cache: cache)
                }
            }
        }
    }
}

struct Preview: View {
    let photo: Picture
    let cache: PhotoCache
    let size: Int
    @State private var image: NSImage?
    var body: some View {
        Color.secondary.opacity(0.1).overlay {
            if let image { Image(nsImage: image).resizable().aspectRatio(contentMode: size == 320 ? .fill : .fit) }
            else { Image(systemName: "photo") }
        }.task(id: photo.id) {
            if let url = try? await cache.preview(photo, size: size) { image = NSImage(contentsOf: url) }
        }
    }
}

struct PhotoDetail: View {
    let photo: Picture
    let cache: PhotoCache
    @Environment(\.dismiss) var dismiss
    @EnvironmentObject var model: MacLibrary
    @AppStorage("previewSize") private var size = 1920
    var body: some View {
        VStack {
            HStack {
                Text(photo.title).font(.headline)
                Spacer()
                Button("Open original") {
                    Task {
                        do { NSWorkspace.shared.open(try await cache.fetch(photo)) }
                        catch { model.error = error.localizedDescription }
                    }
                }
                Button("Done") { dismiss() }
            }
            Preview(photo: photo, cache: cache, size: size)
            HStack {
                Text(photo.date)
                Text(photo.tags).foregroundStyle(.secondary)
                Spacer()
                Text(photo.device ?? "").foregroundStyle(.secondary)
            }
            if let names = photo.faces?.map(\.name).filter({ !$0.isEmpty }), !names.isEmpty {
                Text(names.joined(separator: ", "))
            }
            if let latitude = Double(photo.exif?["GPSLatitude"]?.text ?? ""),
               let longitude = Double(photo.exif?["GPSLongitude"]?.text ?? ""),
               let url = URL(string: "https://maps.apple.com/?ll=\(latitude),\(longitude)") {
                Link("Show in Maps", destination: url)
            }
        }.padding().frame(width: 720, height: 560)
    }
}
