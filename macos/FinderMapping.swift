import Foundation
import FileProvider

struct FinderMapping: Codable, Identifiable {
    let id: String
    let parts: [String]
    let name: String

    static var defaults: UserDefaults {
        UserDefaults(suiteName: (Bundle.main.object(forInfoDictionaryKey: "DriveGroup") as! String))!
    }

    static func mappings(_ account: Account) -> [FinderMapping] {
        guard let data = defaults.data(forKey: account.id) else { return [] }
        return (try? JSONDecoder().decode([FinderMapping].self, from: data)) ?? []
    }

    static func path(for id: String) -> [String] {
        guard let account = Account.load() else { return [] }
        return mappings(account).first { $0.id == id }?.parts ?? []
    }

    static func matches(_ id: String, account: Account) -> Bool {
        mappings(account).contains { $0.id == id }
    }

    var domain: NSFileProviderDomain {
        NSFileProviderDomain(identifier: .init(rawValue: id), displayName: name)
    }

    static func add(_ account: Account, parts: [String], name: String) async throws {
        var current = mappings(account)
        guard parts.allSatisfy(Entry.valid), !current.contains(where: {
            parts.starts(with: $0.parts) || $0.parts.starts(with: parts)
        }) else { throw DriveError.conflict }
        let mapping = FinderMapping(id: UUID().uuidString, parts: parts, name: name)
        current.append(mapping)
        defaults.set(try JSONEncoder().encode(current), forKey: account.id)
        do {
            try await NSFileProviderManager.add(mapping.domain)
        } catch {
            current.removeLast()
            defaults.set(try JSONEncoder().encode(current), forKey: account.id)
            throw error
        }
    }

    func remove(_ account: Account) async throws {
        try await NSFileProviderManager.remove(domain)
        Self.defaults.set(try JSONEncoder().encode(Self.mappings(account).filter { $0.id != id }), forKey: account.id)
    }
}
