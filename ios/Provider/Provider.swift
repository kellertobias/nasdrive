import FileProvider
import Foundation
import UniformTypeIdentifiers

private typealias ID = NSFileProviderItemIdentifier
extension NSFileProviderItemIdentifier {
    fileprivate var parts: [String] { self == .rootContainer ? [] : rawValue.components(separatedBy: "/") }
}

private final class Item: NSObject, NSFileProviderItem {
    let entry: Entry
    let base: [String]
    init(_ entry: Entry, base: [String]) {
        self.entry = entry
        self.base = base
    }
    var itemIdentifier: ID { entry.parts == base ? .rootContainer : ID(entry.id) }
    var parentItemIdentifier: ID {
        entry.parts.count <= base.count + 1 ? .rootContainer : ID(entry.parts.dropLast().joined(separator: "/"))
    }
    var filename: String { entry.name }
    var contentType: UTType {
        entry.folder ? .folder : UTType(filenameExtension: (filename as NSString).pathExtension) ?? .data
    }
    var documentSize: NSNumber? { entry.folder ? nil : NSNumber(value: entry.size) }
    var contentModificationDate: Date? {
        entry.modified == 0 ? nil : Date(timeIntervalSince1970: Double(entry.modified) / 1000)
    }
    var itemVersion: NSFileProviderItemVersion {
        .init(
            contentVersion: Data(entry.version.utf8),
            metadataVersion: Data("\(entry.name)-\(entry.writable)".utf8))
    }
    var capabilities: NSFileProviderItemCapabilities {
        var result: NSFileProviderItemCapabilities = [.allowsReading]
        if entry.folder { result.insert(.allowsContentEnumerating) }
        if entry.writable {
            result.insert(entry.folder ? .allowsAddingSubItems : .allowsWriting)
            if entry.parts.count > max(base.count, 1) {
                result.formUnion([.allowsDeleting, .allowsRenaming, .allowsReparenting])
            }
        }
        return result
    }
}

private func providerError(_ error: Error) -> Error {
    switch error {
    case DriveError.session: return NSFileProviderError(.notAuthenticated)
    case DriveError.status(404): return NSFileProviderError(.noSuchItem)
    case DriveError.conflict, DriveError.status(405): return NSFileProviderError(.filenameCollision)
    case is URLError: return NSFileProviderError(.serverUnreachable)
    default: return error
    }
}

private func run<T>(_ work: @escaping () async throws -> T, _ completion: @escaping (T?, Error?) -> Void)
    -> Progress
{
    let progress = Progress(totalUnitCount: 1)
    let task = Task {
        do { completion(try await work(), nil) } catch { completion(nil, providerError(error)) }
        progress.completedUnitCount = 1
    }
    progress.cancellationHandler = { task.cancel() }
    return progress
}

final class Provider: NSObject, NSFileProviderReplicatedExtension {
    let domain: NSFileProviderDomain
    required init(domain: NSFileProviderDomain) { self.domain = domain }
    func invalidate() {}
    private var base: [String] {
        #if os(macOS)
        return FinderMapping.path(for: domain.identifier.rawValue)
        #else
        return []
        #endif
    }

    private func path(_ id: ID) throws -> [String] {
        if id == .rootContainer { return base }
        guard id.parts.starts(with: base), id.parts.count > base.count,
              id.parts.allSatisfy(Entry.valid) else { throw DriveError.invalid }
        return id.parts
    }

    private func client() throws -> Drive {
        guard let account = Account.load() else { throw DriveError.session }
        #if os(macOS)
        guard FinderMapping.matches(domain.identifier.rawValue, account: account) else { throw DriveError.session }
        #else
        guard account.id == domain.identifier.rawValue else {
            throw DriveError.session
        }
        #endif
        #if os(macOS)
        return Drive(account: account, domainID: domain.identifier.rawValue)
        #else
        return Drive(account: account)
        #endif
    }
    func enumerator(for containerItemIdentifier: NSFileProviderItemIdentifier, request: NSFileProviderRequest)
        throws -> NSFileProviderEnumerator
    {
        if containerItemIdentifier == .trashContainer { throw NSFileProviderError(.noSuchItem) }
        return Folder(client: try client(), id: containerItemIdentifier, base: base)
    }
    func item(
        for identifier: NSFileProviderItemIdentifier, request: NSFileProviderRequest,
        completionHandler: @escaping (NSFileProviderItem?, Error?) -> Void
    ) -> Progress {
        run({ try await Item(self.client().entry(self.path(identifier)), base: self.base) }, completionHandler)
    }
    func fetchContents(
        for itemIdentifier: NSFileProviderItemIdentifier, version requestedVersion: NSFileProviderItemVersion?,
        request: NSFileProviderRequest, completionHandler: @escaping (URL?, NSFileProviderItem?, Error?) -> Void
    ) -> Progress {
        run({ () async throws -> (URL, Item) in
            let drive = try self.client()
            let entry = try await drive.entry(self.path(itemIdentifier))
            let item = Item(entry, base: self.base)
            if let requestedVersion, requestedVersion.contentVersion != item.itemVersion.contentVersion {
                throw NSFileProviderError(.cannotSynchronize)
            }
            let url = try await drive.download(entry.parts)
            guard try await drive.entry(entry.parts).version == entry.version else {
                throw NSFileProviderError(.cannotSynchronize)
            }
            return (url, item)
        }) { value, error in completionHandler(value?.0, value?.1, error) }
    }
    func createItem(
        basedOn itemTemplate: NSFileProviderItem, fields: NSFileProviderItemFields, contents url: URL?,
        options: NSFileProviderCreateItemOptions, request: NSFileProviderRequest,
        completionHandler: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void
    ) -> Progress {
        run({
            let drive = try self.client()
            let parts = try self.path(itemTemplate.parentItemIdentifier) + [itemTemplate.filename]
            if itemTemplate.contentType == .folder {
                _ = try await drive.send(["webdav"] + parts, "MKCOL")
            } else if let url {
                try await drive.upload(url, to: parts)
            } else {
                throw DriveError.invalid
            }
            return try await Item(drive.entry(parts), base: self.base)
        }) { item, error in completionHandler(item, [], false, error) }
    }
    func modifyItem(
        _ item: NSFileProviderItem, baseVersion version: NSFileProviderItemVersion,
        changedFields: NSFileProviderItemFields, contents newContents: URL?,
        options: NSFileProviderModifyItemOptions, request: NSFileProviderRequest,
        completionHandler: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void
    ) -> Progress {
        run({
            let drive = try self.client()
            guard item.itemIdentifier != .rootContainer else { throw DriveError.invalid }
            let parts = try self.path(item.itemIdentifier)
            let destination = try self.path(item.parentItemIdentifier) + [item.filename]
            let previous = try await drive.entry(parts)
            guard Data(previous.version.utf8) == version.contentVersion else {
                throw NSFileProviderError(.cannotSynchronize)
            }
            if changedFields.contains(.contents) {
                guard let newContents else { throw DriveError.invalid }
                try await drive.upload(newContents, to: parts, version: previous.version)
            }
            if parts != destination { try await drive.move(parts, to: destination) }
            return try await Item(drive.entry(destination), base: self.base)
        }) { value, error in completionHandler(value, [], false, error) }
    }
    func deleteItem(
        identifier: NSFileProviderItemIdentifier, baseVersion version: NSFileProviderItemVersion,
        options: NSFileProviderDeleteItemOptions, request: NSFileProviderRequest,
        completionHandler: @escaping (Error?) -> Void
    ) -> Progress {
        run({
            let drive = try self.client()
            guard identifier != .rootContainer else { throw DriveError.invalid }
            let entry = try await drive.entry(self.path(identifier))
            guard Data(entry.version.utf8) == version.contentVersion else {
                throw NSFileProviderError(.cannotSynchronize)
            }
            if entry.folder && !options.contains(.recursive) {
                guard try await drive.list(entry.parts).isEmpty else {
                    throw NSFileProviderError(.directoryNotEmpty)
                }
            }
            _ = try await drive.send(["webdav"] + entry.parts, "DELETE")
        }) { _, error in completionHandler(error) }
    }
}

// Only revisit folders Files has enumerated. Compare durable snapshots across extension launches.
private actor Snapshots {
    static let shared = Snapshots()
    // Each folder and the working set have separate anchors. Keep one previous
    // generation so a failed observer delivery can be replayed after relaunch.
    struct Generation: Codable {
        let anchor: Data
        let items: [Entry]
        init(_ items: [Entry]) {
            self.items = items
            anchor = Data(UUID().uuidString.utf8)
        }
    }
    struct History: Codable {
        let latest: Generation
        let previous: Generation?
    }
    typealias Table = [String: History]
    func read(_ drive: Drive) -> Table {
        guard let url = drive.snapshotURL else { return [:] }
        return (try? JSONDecoder().decode(Table.self, from: Data(contentsOf: url))) ?? [:]
    }
    func save(_ items: [Entry], for id: ID, drive: Drive) throws -> Generation {
        guard let url = drive.snapshotURL else { throw NSFileProviderError(.cannotSynchronize) }
        var table = read(drive)
        let current = table[id.rawValue]?.latest
        if let current, current.items == items { return current }
        let generation = Generation(items)
        table[id.rawValue] = History(latest: generation, previous: current)
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(table).write(to: url, options: .atomic)
        return generation
    }
}

private final class Folder: NSObject, NSFileProviderEnumerator {
    let client: Drive
    let id: ID
    private var task: Task<Void, Never>?
    let base: [String]
    init(client: Drive, id: ID, base: [String]) {
        self.base = base
        self.client = client
        self.id = id
    }
    func invalidate() { task?.cancel() }
    private func entries(_ key: ID) async throws -> [Entry] {
        let parts = key == .rootContainer ? base : key.parts
        guard parts.starts(with: base), parts.allSatisfy(Entry.valid) else { throw DriveError.invalid }
        do { return try await client.list(parts) }
        catch DriveError.status(404) where key != .rootContainer { return [] }
    }
    private func scan() async throws -> [Entry] {
        if id != .workingSet { return try await entries(id) }
        let folders = await Snapshots.shared.read(client).keys.filter { $0 != ID.workingSet.rawValue }.sorted()
        var items: [Entry] = []
        for folder in folders {
            try Task.checkCancellation()
            items += try await entries(ID(folder))
        }
        return items
    }
    func enumerateItems(for observer: NSFileProviderEnumerationObserver, startingAt page: NSFileProviderPage) {
        task = Task {
            do {
                let items = try await scan()
                _ = try await Snapshots.shared.save(items, for: id, drive: client)
                observer.didEnumerate(items.map { Item($0, base: base) })
                observer.finishEnumerating(upTo: nil)
            } catch { observer.finishEnumeratingWithError(providerError(error)) }
        }
    }
    func currentSyncAnchor(completionHandler: @escaping (NSFileProviderSyncAnchor?) -> Void) {
        Task {
            do {
                let history = await Snapshots.shared.read(client)[id.rawValue]
                let current: Snapshots.Generation
                if let history {
                    current = history.latest
                } else {
                    current = try await Snapshots.shared.save([], for: id, drive: client)
                }
                completionHandler(NSFileProviderSyncAnchor(current.anchor))
            } catch { completionHandler(nil) }
        }
    }
    func enumerateChanges(for observer: NSFileProviderChangeObserver, from anchor: NSFileProviderSyncAnchor) {
        task = Task {
            do {
                let history = await Snapshots.shared.read(client)[id.rawValue]
                guard
                    let before = [history?.latest, history?.previous].compactMap({ $0 }).first(where: {
                        $0.anchor == anchor.rawValue
                    })?.items
                else { throw NSFileProviderError(.syncAnchorExpired) }
                let after = try await scan()
                let ids = Set(after.map(\.id))
                let old = Set(before)
                let generation = try await Snapshots.shared.save(after, for: id, drive: client)
                observer.didDeleteItems(
                    withIdentifiers: before.filter { !ids.contains($0.id) }.map { ID($0.id) })
                observer.didUpdate(after.filter { !old.contains($0) }.map { Item($0, base: base) })
                observer.finishEnumeratingChanges(
                    upTo: NSFileProviderSyncAnchor(generation.anchor), moreComing: false)
            } catch { observer.finishEnumeratingWithError(providerError(error)) }
        }
    }
}
