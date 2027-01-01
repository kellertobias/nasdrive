import FileProvider
import UIKit
import XCTest

@testable import NASDrive

final class DriveTests: XCTestCase {
    func testTopCitiesWeightEachCapture() throws {
        func pictures(_ city: String, _ lat: Double, _ lon: Double, _ date: String, _ count: Int) throws -> [Picture] {
            try (0..<count).map { index in
                let data = try JSONSerialization.data(withJSONObject: [
                    "path": "\(city)/\(index).jpg", "name": "", "tags": "", "captured": date,
                    "favorite": false, "exif": ["GPSLatitude": lat, "GPSLongitude": lon],
                ])
                return try JSONDecoder().decode(Picture.self, from: data)
            }
        }
        let berlin = try pictures("Berlin", 52.524, 13.4, "2016-03-03", 200)
        let frankfurt = try pictures("Frankfurt", 50.1, 8.675, "2026-02-24", 10)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-03-03T00:00:00Z"))
        let ranked = PictureCity.ranked(berlin + frankfurt, now: now)
        XCTAssertEqual(ranked.map(\.name), ["Frankfurt", "Berlin"])
        XCTAssertEqual(ranked.map { $0.paths.count }, [10, 200])
        XCTAssertEqual(try XCTUnwrap(ranked.first?.score), 10)
        XCTAssertEqual(try XCTUnwrap(ranked.last?.score), 200 * pow(0.95, 120), accuracy: 1e-10)
    }

    func testMapCoordinates() throws {
        func picture(_ exif: [String: Any]) throws -> Picture {
            let data = try JSONSerialization.data(withJSONObject: [
                "path": "clip.mp4", "name": "clip", "tags": "", "captured": "",
                "favorite": false, "exif": exif,
            ])
            return try JSONDecoder().decode(Picture.self, from: data)
        }
        let location = try XCTUnwrap(picture(["GPSLatitude": 51.25, "GPSLongitude": "-0.05"]).location)
        XCTAssertEqual(location.latitude, 51.25)
        XCTAssertEqual(location.longitude, -0.05)
        XCTAssertNil(try picture([:]).location)
        XCTAssertNil(try picture(["GPSLatitude": 91, "GPSLongitude": 7]).location)
    }

    func testOriginAndPaths() throws {
        for input in ["http://nas", "https://u@nas", "nas/path", "nas?redirect=x", "nas#abc", ""] {
            XCTAssertThrowsError(try Account.server(input))
        }
        let server = try Account.server(" files.example.com:8443/ ")
        let client = Drive(account: Account(origin: server, cookie: "sid", user: "alice"))
        XCTAssertThrowsError(try client.request(["webdav", ".."]))
        let req = try client.request(["webdav", "~", "A #1?.png"])
        XCTAssertEqual(req.url?.absoluteString, "https://files.example.com:8443/webdav/~/A%20%231%3F.png")
        XCTAssertEqual(req.value(forHTTPHeaderField: "Cookie"), "nasfiles.sid=sid")
        XCTAssertNotEqual(client.account.id, Account(origin: server, cookie: "", user: "bob").id)
    }
}

extension DriveTests {
    func testImport() throws {
        XCTAssertThrowsError(try PhotoImport.prepare(Data("not an image".utf8), fallback: Date()))
        let data = UIGraphicsImageRenderer(size: CGSize(width: 512, height: 512)).jpegData(
            withCompressionQuality: 0.9
        ) { ctx in
            UIColor.blue.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 512, height: 512))
        }
        let date = Calendar(identifier: .gregorian).date(from: DateComponents(year: 2024, month: 2, day: 29))!
        let photo = try PhotoImport.prepare(data, fallback: date)
        XCTAssertEqual(photo.parts, ["2024", "02", "29", data.hashString + ".jpg"])
        XCTAssertEqual(UIImage(data: photo.thumbnail)?.size.width, 480)
    }
}

#if targetEnvironment(simulator)
    extension DriveTests {
        @MainActor func testDeviceAgainstTemporaryServer() async throws {
            let env = ProcessInfo.processInfo.environment
            guard let port = env["DRIVE_PORT"].flatMap(UInt16.init), let password = env["DRIVE_PASSWORD"] else {
                throw XCTSkip("Use DRIVE_SIMULATOR with scripts/test-ios.py for integration tests")
            }
            let url = URL(string: "http://127.0.0.1:\(port)")!
            let guest = Drive(account: Account(origin: url, cookie: "", user: ""))
            let login = try await guest.send(
                ["auth", "local", "login"], "POST", json: ["username": "testuser", "password": password]
            ).1
            let header = try XCTUnwrap(login.value(forHTTPHeaderField: "Set-Cookie"))
            let cookie = try XCTUnwrap(
                HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: url).first)
            let browser = Drive(account: Account(origin: url, cookie: cookie.value, user: ""))
            let verifier = UUID().uuidString
            let response = try await browser.send(
                ["api", "device", "approve"], "POST", json: ["challenge": Data(verifier.utf8).hashString]
            ).0
            let code = try XCTUnwrap(JSONDecoder().decode([String: String].self, from: response)["code"])
            let account = try await Drive.connect(url, code: code, verifier: verifier)
            let client = Drive(account: account)
            let roots = try await client.list([])
            XCTAssertEqual(roots.first?.id, "Photos")
            try await client.savePictureFilter([.screenshot], root: "Photos")
            let preferences = try await client.send(["api", "photos"]).0
            let settings = try JSONDecoder().decode(PhotoSettings.self, from: preferences)
            XCTAssertEqual(settings.hiddenKinds, ["screenshot"])
            try await client.savePictureFilter([], root: "Photos")
            let data = UIGraphicsImageRenderer(size: CGSize(width: 50, height: 50)).pngData { _ in }
            let date = Date()
            try await client.photoChange(
                root: "Photos", fields: ["action": "album", "name": "Travel + family"])
            let imported = try await client.ingest(
                data, root: "Photos", date: date, album: "Travel + family", name: "Sunny.png", screenshot: true)
            let repeated = try await client.ingest(data, root: "Photos", date: date.addingTimeInterval(-172800))
            XCTAssertEqual(imported, repeated)
            try await client.photoChange(
                root: "Photos", fields: ["action": "tags", "path": imported, "tags": "Italy, Day"])
            try await client.photoChange(
                root: "Photos", fields: ["action": "favorite", "path": imported, "value": "true"])
            try await client.photoChange(
                root: "Photos", fields: ["action": "cover", "path": imported, "name": "Travel + family"])
            try await client.photoChange(
                root: "Photos", fields: ["action": "rename", "name": "Travel + family", "new_name": "Trip"])
            let parts = try PhotoImport.prepare(data, fallback: date).parts
            let remote = try await client.download(["Photos"] + parts)
            XCTAssertEqual(try Data(contentsOf: remote), data)
            let library = try await JSONDecoder().decode(
                Catalogue.self, from: client.send(["api", "photos", "Photos"]).0)
            XCTAssertEqual(library.photos.count, 2)
            let photo = try XCTUnwrap(library.photos.first(where: { $0.path == imported }))
            XCTAssertTrue(photo.favorite)
            XCTAssertEqual(photo.tags, "Italy, Day")
            XCTAssertEqual(photo.name, "Sunny.png")
            XCTAssertEqual(photo.pictureKind, .screenshot)
            XCTAssertFalse(try XCTUnwrap(photo.device).isEmpty)
            try await client.photoChange(root: "Photos", fields: ["action": "trash", "path": imported])
            let trash = try await JSONDecoder().decode(
                Catalogue.self, from: client.send(["api", "photos", "Photos"]).0)
            XCTAssertEqual(trash.deleted?.first?.path, imported)
            XCTAssertEqual(trash.albums.first?.paths, [])
            try await client.photoChange(root: "Photos", fields: ["action": "restore", "path": imported])
            let restored = try await JSONDecoder().decode(
                Catalogue.self, from: client.send(["api", "photos", "Photos"]).0)
            XCTAssertEqual(restored.albums.first?.cover, imported)
            XCTAssertEqual(library.albums.first?.name, "Trip")
            XCTAssertEqual(library.albums.first?.cover, imported)
            XCTAssertEqual(library.albums.first?.paths, [imported])
            try await client.photoChange(root: "Photos", fields: ["action": "delete_album", "name": "Trip"])
            guard Account.load() == nil else { throw XCTSkip("Simulator has an existing account") }
            try account.save()
            defer { try? Account.clear() }
            XCTAssertEqual(Account.load(), account)
            try await NSFileProviderManager.add(account.domain)
            let domains = try await NSFileProviderManager.domains()
            XCTAssertTrue(domains.contains(where: { $0.identifier == account.domain.identifier }))
            let manager = try XCTUnwrap(NSFileProviderManager(for: account.domain))
            do {
                let folder = try await manager.getUserVisibleURL(for: NSFileProviderItemIdentifier("Photos"))
                XCTAssertEqual(folder.lastPathComponent, "Photos")
                let fileID = NSFileProviderItemIdentifier((["Photos"] + parts).joined(separator: "/"))
                let url = try await manager.getUserVisibleURL(for: fileID)
                let downloaded = try await Task.detached {
                    let access = url.startAccessingSecurityScopedResource()
                    defer { if access { url.stopAccessingSecurityScopedResource() } }
                    var failure: NSError?
                    var contents: Result<Data, Error>?
                    NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &failure) {
                        resource in
                        contents = Result { try Data(contentsOf: resource) }
                    }
                    if let failure { throw failure }
                    return try contents?.get()
                }.value
                XCTAssertEqual(downloaded, data)
            } catch {
                try? await NSFileProviderManager.remove(account.domain)
                throw error
            }
            let model = Library()
            await model.sync()
            XCTAssertEqual(model.photoRoot, "Photos")
            XCTAssertTrue(model.library.albums.isEmpty)
            model.autoBackup = true
            _ = try await client.send(["api", "photos"], "PUT", json: ["root": "", "mode":"off"])
            await model.sync()
            XCTAssertFalse(model.autoBackup)
            XCTAssertTrue(model.photoRoot.isEmpty)
            _ = try await client.send(["api", "photos"], "PUT", json: ["root": "Photos", "mode":"shared"])
            let target = ["Photos", "draft #1.txt"]
            try await client.upload(remote, to: target)
            let item = try await client.entry(target)
            try await model.pin(item)
            XCTAssertEqual(try Data(contentsOf: model.offline(item)), data)
            let update = Data("updated offline content".utf8)
            try update.write(to: remote)
            try await client.upload(remote, to: target, version: item.version)
            do {
                try await client.upload(remote, to: target, version: item.version)
                XCTFail("Stale write accepted")
            } catch DriveError.conflict {}
            await model.sync()
            XCTAssertEqual(try Data(contentsOf: model.offline(item)), update)
            try model.unpin(item)
            try await client.move(target, to: ["Photos", "renamed.txt"])
            _ = try await client.send(["webdav", "Photos", "renamed.txt"], "DELETE")
            try await NSFileProviderManager.remove(account.domain)
        }
    }
#endif
