import Photos
import Foundation

struct AppleImporter {
    let drive: Drive
    let root: String
    let mode: String
    let dateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        return formatter
    }()

    func albumMemberships() -> [String: Set<String>] {
        let groups = PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumRegular, options: nil)
        var memberships = [String: Set<String>]()
        groups.enumerateObjects { album, _, _ in
            guard let title = album.localizedTitle else { return }
            let name = String(title.replacingOccurrences(of: "/", with: "∕")
                .replacingOccurrences(of: "\\", with: "∕").trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
            guard !name.isEmpty, !name.hasPrefix("."), !name.contains(where: \.isNewline) else { return }
            PHAsset.fetchAssets(in: album, options: nil).enumerateObjects { asset, _, _ in
                memberships[asset.localIdentifier, default: []].insert(name)
            }
        }
        return memberships
    }

    func upload(_ resource: PHAssetResource, asset: PHAsset) async throws -> String {
        let temporary = drive.account.temp.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: temporary) }
        let file = temporary.appendingPathComponent("original")
        let options = PHAssetResourceRequestOptions()
        options.isNetworkAccessAllowed = true
        try await PHAssetResourceManager.default().writeData(for: resource, toFile: file, options: options)
        try Task.checkCancellation()
        var params = ["name": resource.originalFilename, "device": "Mac · Apple Photos", "backup_mode": mode]
        let captured = asset.creationDate.map { dateFormatter.string(from: $0) }
        if let captured { params["date"] = String(captured.prefix(10)) }
        if asset.mediaSubtypes.contains(.photoScreenshot) { params["screenshot"] = "true" }
        var request = try drive.request(["api","photos",root,"import"], "POST", query: params)
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let (bytes, response) = try await Drive.transport.upload(for: request, fromFile: file)
        _ = try Drive.check(response)
        struct Imported: Decodable { let path: String }
        let path = try JSONDecoder().decode(Imported.self, from: bytes).path
        var fields: [String: Any] = ["action":"apple_metadata", "path":path, "favorite":asset.isFavorite]
        if let captured { fields["captured"] = captured }
        if let location = asset.location?.coordinate {
            fields["latitude"] = location.latitude
            fields["longitude"] = location.longitude
        }
        try await drive.change(root, fields)
        return path
    }

    func run(progress: @escaping @MainActor (String) -> Void) async throws -> String {
        let granted = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        guard granted == .authorized || granted == .limited else { throw DriveError.status(403) }
        let memberships = albumMemberships()
        let assets = PHAsset.fetchAssets(with: nil)
        var albums = Set(try await drive.photos(root).albums.map(\.name))
        var imported = 0
        var failed = 0
        for index in 0..<assets.count {
            try Task.checkCancellation()
            let asset = assets.object(at: index)
            await progress("Importing \(index + 1) of \(assets.count)")
            let resources = PHAssetResource.assetResources(for: asset).filter {
                [.photo, .video, .pairedVideo, .alternatePhoto].contains($0.type)
            }
            if resources.isEmpty { failed += 1 }
            for resource in resources {
                do {
                    let path = try await upload(resource, asset: asset)
                    for name in memberships[asset.localIdentifier] ?? [] {
                        if !albums.contains(name) {
                            try await drive.change(root, ["action":"album","name":name])
                            albums.insert(name)
                        }
                        try await drive.change(root, ["action":"add","name":name,"path":path])
                    }
                    imported += 1
                } catch {
                    if Task.isCancelled { throw CancellationError() }
                    if case DriveError.session = error { throw error }
                    failed += 1
                }
            }
        }
        return "\(imported) resources imported · \(failed) failed"
    }
}

extension MacLibrary {
    func importPhotos() {
        guard let drive, !root.isEmpty, !importing else { return }
        importing = true
        cacheTask?.cancel()
        let importer = AppleImporter(drive: drive, root: root, mode: mode)
        importTask = Task {
            do {
                progress = try await importer.run { self.progress = $0 }
            } catch is CancellationError { progress = "Import stopped" }
            catch { self.error = error.localizedDescription }
            importing = false
            await refresh()
        }
    }
}
