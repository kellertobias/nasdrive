import CryptoKit
import FileProvider
import Foundation
import Security

enum DriveError: LocalizedError {
    case address, session, invalid, conflict
    case status(Int)
    case keychain(OSStatus)
    var errorDescription: String? {
        switch self {
        case .address: "Use the HTTPS address of your NASDrive server without a path."
        case .session: "Sign in again to reconnect NASDrive."
        case .invalid: "Invalid file name or server response."
        case .conflict: "A file already exists or was changed on the server. Refresh before trying again."
        case .status(let code): "Server returned HTTP \(code)."
        case .keychain(let code): "Could not access the shared keychain (\(code))."
        }
    }
}

extension Data {
    var hashString: String { SHA256.hash(data: self).map { String(format: "%02x", $0) }.joined() }
}

struct Account: Codable, Equatable {
    let origin: URL
    let cookie: String
    let user: String
    var id: String { Data((origin.absoluteString + "|" + user).utf8).hashString }
    var temp: URL { FileManager.default.temporaryDirectory.appendingPathComponent(id) }
    var cache: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent(id)
    }
    var snapshots: URL? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "DriveGroup") as? String else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?
            .appendingPathComponent("Library/Caches/Files").appendingPathComponent(id)
    }
    var domain: NSFileProviderDomain {
        NSFileProviderDomain(identifier: .init(rawValue: id), displayName: "NASDrive")
    }
    static func server(_ input: String) throws -> URL {
        let address = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard var parts = URLComponents(string: address.contains("://") ? address : "https://" + address),
            parts.scheme?.lowercased() == "https", parts.host?.isEmpty == false,
            parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
            ["", "/"].contains(parts.path), (1...65535).contains(parts.port ?? 443)
        else { throw DriveError.address }
        parts.path = ""
        guard let url = parts.url else { throw DriveError.address }
        return url
    }
    private static var query: [String: Any] {
        #if os(macOS)
        return [
            kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: "active",
            kSecAttrService as String: "NASDrive session",
            kSecUseDataProtectionKeychain as String: true,
            kSecAttrAccessGroup as String: Bundle.main.object(forInfoDictionaryKey: "DriveKeychain") as! String,
        ]
        #else
        [
            kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: "active",
            kSecAttrService as String: "NASDrive session",
            kSecAttrAccessGroup as String: Bundle.main.object(forInfoDictionaryKey: "DriveGroup") as! String,
        ]
        #endif
    }
    static func load() -> Account? {
        var request = query
        request[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &item) == errSecSuccess, let data = item as? Data
        else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
    }
    func save() throws {
        let attributes: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(self),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        var status = SecItemUpdate(Self.query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(Self.query.merging(attributes) { _, v in v } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw DriveError.keychain(status) }
    }
    static func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw DriveError.keychain(status) }
    }
}

struct Entry: Codable, Identifiable, Hashable {
    let parts: [String]
    let folder: Bool
    let size: Int64
    let modified: Int64
    let writable: Bool
    var label: String? = nil
    var shareable: Bool? = nil
    var id: String { parts.joined(separator: "/") }
    var name: String { label ?? parts.last ?? "NASDrive" }
    var version: String { "\(size)-\(modified)" }
    static func valid(_ name: String) -> Bool {
        !name.isEmpty && name != "." && name != ".." && !name.contains("/") && !name.contains("\\")
            && !name.contains("\0")
    }
    static let root = Entry(parts: [], folder: true, size: 0, modified: 0, writable: false)
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

struct Drive {
    let account: Account
    #if os(macOS)
    var domainID: String? = nil
    #endif
    var snapshotURL: URL? {
        #if os(macOS)
        if let domainID {
            return account.snapshots?.deletingLastPathComponent().appendingPathComponent(domainID)
        }
        #endif
        return account.snapshots
    }
    static let transport: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }()
    func request(_ parts: [String], _ method: String = "GET", query: [String: String] = [:]) throws
        -> URLRequest
    {
        guard parts.allSatisfy(Entry.valid) else { throw DriveError.invalid }
        var url = account.origin
        for part in parts { url.append(path: part, directoryHint: .notDirectory) }
        if !query.isEmpty {
            var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
            components?.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
            // The server decodes query parameters as form data, where + means space.
            let encoded = components?.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
            components?.percentEncodedQuery = encoded
            guard let target = components?.url else { throw DriveError.invalid }
            url = target
        }
        var result = URLRequest(url: url)
        result.httpMethod = method
        result.setValue("1", forHTTPHeaderField: "X-NasFiles-Request")
        if !account.cookie.isEmpty {
            result.setValue("nasfiles.sid=" + account.cookie, forHTTPHeaderField: "Cookie")
        }
        return result
    }
    static func check(_ response: URLResponse, also: [Int] = []) throws -> HTTPURLResponse {
        guard let http = response as? HTTPURLResponse else { throw DriveError.invalid }
        if (200..<300).contains(http.statusCode) || also.contains(http.statusCode) { return http }
        switch http.statusCode {
        case 401: throw DriveError.session
        case 409, 412: throw DriveError.conflict
        default: throw DriveError.status(http.statusCode)
        }
    }
    func send(
        _ parts: [String], _ method: String = "GET", json: [String: String]? = nil,
        query: [String: String] = [:], also: [Int] = []
    ) async throws -> (Data, HTTPURLResponse) {
        var req = try request(parts, method, query: query)
        if let json {
            req.httpBody = try JSONEncoder().encode(json)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await Self.transport.data(for: req)
        return (data, try Self.check(response, also: also))
    }
    static func connect(_ server: URL, code: String, verifier: String) async throws -> Account {
        let guest = Drive(account: Account(origin: server, cookie: "", user: ""))
        let response = try await guest.send(
            ["auth", "device", "exchange"], "POST", json: ["code": code, "verifier": verifier]
        ).1
        guard let header = response.value(forHTTPHeaderField: "Set-Cookie"),
            let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: server)
                .first(where: { $0.name == "nasfiles.sid" })
        else { throw DriveError.session }
        let client = Drive(account: Account(origin: server, cookie: cookie.value, user: ""))
        struct Me: Decodable { let user_id: String }
        let identity = try await JSONDecoder().decode(Me.self, from: client.send(["api", "device", "roots"]).0)
        return Account(origin: server, cookie: cookie.value, user: identity.user_id)
    }
    func list(_ parts: [String]) async throws -> [Entry] {
        struct Caps: Decodable {
            let write: Bool
            let read: Bool
            let share: Bool?
        }
        struct Root: Decodable {
            let key: String
            let display_name: String
            let caps: Caps
        }
        struct Roots: Decodable { let roots: [Root] }
        struct File: Decodable {
            let name: String
            let size: Int64
            let modified_at: Int64
            let is_dir: Bool
        }
        struct Listing: Decodable { let entries: [File] }
        let roots = try await JSONDecoder().decode(Roots.self, from: send(["api", "device", "roots"]).0).roots
            .filter { $0.caps.read && Entry.valid($0.key) }
        guard let key = parts.first else {
            return roots.map {
                Entry(
                    parts: [$0.key], folder: true, size: 0, modified: 0, writable: $0.caps.write,
                    label: $0.display_name, shareable: $0.caps.share)
            }
        }
        guard let root = roots.first(where: { $0.key == key }) else { throw DriveError.status(403) }
        let data = try await send(
            ["api", "files", key, "list"], query: ["path": parts.dropFirst().joined(separator: "/")]
        ).0
        return try JSONDecoder().decode(Listing.self, from: data).entries.filter { Entry.valid($0.name) }.map {
            Entry(
                parts: parts + [$0.name], folder: $0.is_dir, size: $0.size, modified: $0.modified_at,
                writable: root.caps.write)
        }
    }
    func entry(_ parts: [String]) async throws -> Entry {
        if parts.isEmpty { return .root }
        guard let item = try await list(Array(parts.dropLast())).first(where: { $0.parts == parts }) else {
            throw DriveError.status(404)
        }
        return item
    }
    func download(_ parts: [String]) async throws -> URL {
        guard let name = parts.last else { throw DriveError.invalid }
        let (file, response) = try await Self.transport.download(for: request(["webdav"] + parts))
        _ = try Self.check(response)
        let dir = account.temp.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent(name)
        try FileManager.default.moveItem(at: file, to: url)
        return url
    }
    func upload(_ file: URL, to parts: [String], version: String? = nil) async throws {
        var req = try request(["webdav"] + parts, "PUT")
        if let version {
            req.setValue(version, forHTTPHeaderField: "X-NASDrive-Version")
        } else {
            req.setValue("*", forHTTPHeaderField: "If-None-Match")
        }
        let (_, response) = try await Self.transport.upload(for: req, fromFile: file)
        _ = try Self.check(response)
    }
    func move(_ source: [String], to destination: [String], copy: Bool = false) async throws {
        var req = try request(["webdav"] + source, copy ? "COPY" : "MOVE")
        req.setValue(
            try request(["webdav"] + destination).url?.absoluteString, forHTTPHeaderField: "Destination")
        req.setValue("F", forHTTPHeaderField: "Overwrite")
        let (_, response) = try await Self.transport.data(for: req)
        _ = try Self.check(response)
    }
}
