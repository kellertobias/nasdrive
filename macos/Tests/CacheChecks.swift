import Foundation

@main
struct CacheChecks {
    static func main() throws {
        let data = Data("""
        {"photos":[{"path":"2024/03/01/a.jpg","captured":"2024-03-01T10:00:00","name":"A",
        "favorite":false,"tags":"travel","hidden":true,"checksum":"abc","exif":{"ISO":100,"Model":"A"}}],
        "albums":[]}
        """.utf8)
        let catalogue = try JSONDecoder().decode(Catalogue.self, from: data)
        let picture = catalogue.photos[0]
        let date = ISO8601DateFormatter().date(from: "2024-03-08T12:00:00Z")!
        precondition(PhotoCache.recent(picture, days: 7, now: date))
        precondition(!PhotoCache.recent(picture, days: 6, now: date))
        precondition(!PhotoCache.recent(picture, days: 0, now: date))
        precondition(picture.hidden == true && picture.matches("Travel"))
        let account = Account(origin: URL(string: "https://example.invalid")!, cookie: "", user: UUID().uuidString)
        let cache = PhotoCache(drive: Drive(account: account), root: "Pictures")
        let manager = FileManager.default
        try manager.createDirectory(at: cache.folder, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: account.cache) }
        for file in [cache.url(picture, 320), cache.url(picture, 1280), cache.url(picture, 1920), cache.original(picture)] {
            try Data([1]).write(to: file)
        }
        let bytes = try cache.prune([picture], days: 0, size: 1280)
        precondition(bytes == 2)
        precondition(manager.fileExists(atPath: cache.url(picture, 320).path))
        precondition(manager.fileExists(atPath: cache.url(picture, 1280).path))
        precondition(!manager.fileExists(atPath: cache.original(picture).path))
        precondition(!manager.fileExists(atPath: cache.url(picture, 1920).path))
        print("Mac cache retention, preview selection and catalogue checks passed")
    }
}
