import Foundation
import AppKit
import CryptoKit

struct LocalMapping: Codable, Identifiable {
    let id: String
    let bookmark: Data
    let remote: [String]
    let name: String
    struct Version: Codable {
        let local: String
        let server: String
    }

    static func mappings(_ account: Account) -> [LocalMapping] {
        let data = UserDefaults.standard.data(forKey: account.id + ".folders") ?? Data()
        return (try? JSONDecoder().decode([LocalMapping].self, from: data)) ?? []
    }

    static func save(_ mappings: [LocalMapping], account: Account) throws {
        UserDefaults.standard.set(try JSONEncoder().encode(mappings), forKey: account.id + ".folders")
    }

    func directory() throws -> URL {
        var stale = false
        let url = try URL(resolvingBookmarkData: bookmark, options: [.withSecurityScope], relativeTo: nil, bookmarkDataIsStale: &stale)
        guard !stale else { throw DriveError.invalid }
        return url
    }

    static func digest(_ url: URL) throws -> String {
        let stream = try FileHandle(forReadingFrom: url)
        defer { try? stream.close() }
        var hash = SHA256()
        while let chunk = try stream.read(upToCount: 1024 * 1024), !chunk.isEmpty {
            try Task.checkCancellation()
            hash.update(data: chunk)
        }
        return Data(hash.finalize()).base64EncodedString()
    }

    func sync(_ drive: Drive) async throws -> Int {
        let local = try directory()
        guard local.startAccessingSecurityScopedResource() else { throw DriveError.invalid }
        defer { local.stopAccessingSecurityScopedResource() }
        let stateKey = drive.account.id + ".sync." + id
        let data = UserDefaults.standard.data(forKey: stateKey) ?? Data()
        var history = (try? JSONDecoder().decode([String: Version].self, from: data)) ?? [:]
        let fm = FileManager.default
        var queue = [(local, remote)]
        var conflicts = 0
        while let (folder, path) = queue.popLast() {
            try Task.checkCancellation()
            let entries = try await drive.list(path)
            var remoteItems = Dictionary(entries.map { ($0.name,$0) }, uniquingKeysWith: { first,_ in first })
            let children = try fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.isDirectoryKey,.isSymbolicLinkKey,.isRegularFileKey], options: [.skipsHiddenFiles])
            let names = Set(children.map(\.lastPathComponent)).union(remoteItems.keys)
            for name in names.sorted() where Entry.valid(name) && !name.hasPrefix(".") {
                try Task.checkCancellation()
                let url = folder.appendingPathComponent(name)
                let parts = path + [name]
                let key = parts.joined(separator: "/")
                let server = remoteItems.removeValue(forKey: name)
                let exists = fm.fileExists(atPath: url.path)
                let flags = try? url.resourceValues(forKeys: [.isDirectoryKey,.isSymbolicLinkKey,.isRegularFileKey])
                if flags?.isSymbolicLink == true { conflicts += 1; continue }
                if server?.folder == true || flags?.isDirectory == true {
                    if (exists && flags?.isDirectory != true) || server?.folder == false {
                        conflicts += 1
                        continue
                    }
                    if !exists { try fm.createDirectory(at: url, withIntermediateDirectories: false) }
                    if server == nil { _ = try await drive.send(["webdav"] + parts, "MKCOL") }
                    queue.append((url, parts))
                    continue
                }
                if exists && flags?.isRegularFile != true { conflicts += 1; continue }
                let old = history[key]
                let hash = exists ? try Self.digest(url) : nil
                let changedLocal = hash != old?.local
                let changedRemote = server?.version != old?.server
                if let server, exists, changedLocal && changedRemote {
                    let copy = try await drive.download(parts)
                    defer { try? fm.removeItem(at: copy.deletingLastPathComponent()) }
                    guard try Self.digest(copy) == hash, try await drive.entry(parts).version == server.version else {
                        conflicts += 1
                        continue
                    }
                    history[key] = Version(local: hash!, server: server.version)
                } else if let server, !exists || changedRemote {
                    let copy = try await drive.download(parts)
                    defer { try? fm.removeItem(at: copy.deletingLastPathComponent()) }
                    guard try await drive.entry(parts).version == server.version,
                          (exists ? try Self.digest(url) == hash : !fm.fileExists(atPath: url.path)) else {
                        conflicts += 1
                        continue
                    }
                    let bytes = try Self.digest(copy)
                    let staging = folder.appendingPathComponent(".nasdrive-" + UUID().uuidString)
                    defer { try? fm.removeItem(at: staging) }
                    try fm.copyItem(at: copy, to: staging)
                    if exists {
                        guard try Self.digest(url) == hash else { conflicts += 1; continue }
                        _ = try fm.replaceItemAt(url, withItemAt: staging)
                    }
                    else { try fm.moveItem(at: staging, to: url) }
                    history[key] = Version(local: bytes, server: server.version)
                } else if let hash, server == nil || changedLocal {
                    try await drive.upload(url, to: parts, version: server?.version)
                    history[key] = Version(local: hash, server: try await drive.entry(parts).version)
                }
            }
            UserDefaults.standard.set(try JSONEncoder().encode(history), forKey: stateKey)
        }
        return conflicts
    }
}

extension MacLibrary {
    func mapLocal(_ remote: Entry) {
        guard let drive, remote.writable else { return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.prompt = "Sync folder"
        panel.message = "Sync this folder with \(remote.id). Existing files with different contents are kept on both sides."
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            let folders = LocalMapping.mappings(drive.account)
            guard !folders.contains(where: {
                remote.parts.starts(with: $0.remote) || $0.remote.starts(with: remote.parts)
                    || (try? $0.directory().path) == url.path
            }) else { throw DriveError.conflict }
            let bookmark = try url.bookmarkData(options: [.withSecurityScope], includingResourceValuesForKeys: nil, relativeTo: nil)
            let mapping = LocalMapping(id: UUID().uuidString, bookmark: bookmark, remote: remote.parts, name: url.lastPathComponent)
            localFolders = folders + [mapping]
            try LocalMapping.save(localFolders, account: drive.account)
            syncFolders()
        } catch { self.error = error.localizedDescription }
    }

    func syncFolders() {
        guard let drive, !localFolders.isEmpty, !syncingFolders else { return }
        syncingFolders = true
        let folders = localFolders
        folderTask = Task {
            defer { syncingFolders = false }
            var results = [String]()
            for mapping in folders {
                do {
                    let conflicts = try await mapping.sync(drive)
                    results.append(mapping.name + (conflicts == 0 ? " · Synced" : " · \(conflicts) conflicts"))
                } catch { results.append(mapping.name + " · " + error.localizedDescription) }
            }
            folderStatus = results.joined(separator: "\n")
        }
    }
}
