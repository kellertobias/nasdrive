import SwiftUI
import AuthenticationServices
import FileProvider

@main
struct NASDriveApp: App {
    @StateObject private var model = MacLibrary()
    var body: some Scene {
        WindowGroup {
            ContentView().environmentObject(model)
                .frame(minWidth: 820, minHeight: 540)
        }
        Settings {
            Preferences().environmentObject(model).frame(width: 560, height: 560)
        }
    }
}

@MainActor
final class MacLibrary: NSObject, ObservableObject, ASWebAuthenticationPresentationContextProviding {
    @Published var drive = Account.load().map { Drive(account: $0) }
    @Published var address = ""
    @Published var error: String?
    @Published var code = ""
    @Published var signingIn = false
    @Published var roots: [Entry] = []
    @Published var localFolders: [LocalMapping] = []
    @Published var folderStatus = ""
    @Published var syncingFolders = false
    var folderTask: Task<Void, Never>?
    @Published var mappings: [FinderMapping] = []
    @Published var root = ""
    @Published var mode = ""
    @Published var catalogue = Catalogue()
    @Published var progress = ""
    @Published var cacheStatus = ""
    @Published var importing = false
    @Published var caching = false
    @Published var cacheBytes: Int64 = 0
    var importTask: Task<Void, Never>?
    var cacheTask: Task<Void, Never>?
    private var browser: ASWebAuthenticationSession?
    private var verifier = ""
    private var origin: URL?

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        NSApp.keyWindow ?? NSApp.windows.first ?? NSWindow()
    }

    func prepare() {
        do {
            origin = try Account.server(address)
            verifier = UUID().uuidString + UUID().uuidString
            code = Data(verifier.utf8).hashString
        } catch { self.error = error.localizedDescription }
    }

    func approve() {
        guard let origin, !code.isEmpty, !signingIn else { return }
        let verifier = self.verifier
        let url = origin.absoluteString + "/#device=" + code
        code = ""
        signingIn = true
        browser = ASWebAuthenticationSession(url: URL(string: url)!, callbackURLScheme: "nasdrive-auth") {
            callback, failure in
            Task { @MainActor in
                defer { self.signingIn = false; self.browser = nil }
                guard let callback, callback.host == "paired",
                      let grant = URLComponents(url: callback, resolvingAgainstBaseURL: false)?
                        .queryItems?.first(where: { $0.name == "code" })?.value else {
                    if let failure, (failure as NSError).code != ASWebAuthenticationSessionError.canceledLogin.rawValue {
                        self.error = failure.localizedDescription
                    }
                    return
                }
                do {
                    let account = try await Drive.connect(origin, code: grant, verifier: verifier)
                    if let old = self.drive?.account, old.id != account.id { throw DriveError.session }
                    try account.save()
                    self.drive = Drive(account: account)
                    await self.refresh()
                } catch {
                    self.error = Self.connectionMessage(error)
                }
            }
        }
        browser?.presentationContextProvider = self
        browser?.prefersEphemeralWebBrowserSession = true
        if browser?.start() != true {
            signingIn = false
            error = "Could not open the sign-in window."
        }
    }

    static func connectionMessage(_ error: Error) -> String {
        if let network = error as? URLError, network.code == .notConnectedToInternet {
            return "Your Mac couldn’t reach NASDrive. Check your connection and allow NASDrive in System Settings → Privacy & Security → Local Network. Then start sign-in again."
        }
        return error.localizedDescription
    }

    private var catalogueFile: URL? { drive?.account.cache.appendingPathComponent("catalogue.json") }

    func restoreCatalogue() {
        guard let drive, let file = catalogueFile,
              let data = try? Data(contentsOf: file),
              let saved = try? JSONDecoder().decode(SavedCatalogue.self, from: data) else { return }
        root = saved.root
        catalogue = saved.catalogue
        mappings = FinderMapping.mappings(drive.account)
        localFolders = LocalMapping.mappings(drive.account)
    }

    func refresh() async {
        guard let drive else { return }
        do {
            let folders = try await drive.list([])
            let settings = try await JSONDecoder().decode(PhotoPolicy.self, from: drive.send(["api", "photos"]).0)
            let key = settings.root ?? ""
            let library = key.isEmpty ? Catalogue() : try await drive.photos(key)
            guard self.drive?.account == drive.account else { return }
            roots = folders
            mappings = FinderMapping.mappings(drive.account)
            localFolders = LocalMapping.mappings(drive.account)
            syncFolders()
            if root != key { cacheTask?.cancel(); importTask?.cancel() }
            root = key
            mode = settings.mode ?? "legacy"
            catalogue = library
            if let file = catalogueFile {
                try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                try JSONEncoder().encode(SavedCatalogue(root: key, catalogue: library)).write(to: file, options: .atomic)
            }
            for mapping in mappings {
                if let manager = NSFileProviderManager(for: mapping.domain) {
                    try? await manager.signalEnumerator(for: .rootContainer)
                    try? await manager.signalEnumerator(for: .workingSet)
                }
            }
            if !key.isEmpty && !caching && !importing { updateCache() }
        } catch {
            if error is URLError {
                cacheStatus = Self.connectionMessage(error)
                if catalogue.photos.isEmpty { self.error = cacheStatus }
            }
            else { self.error = error.localizedDescription }
        }
    }

    func addLocation(_ entry: Entry?) {
        guard let drive else { return }
        Task {
            do {
                try await FinderMapping.add(drive.account, parts: entry?.parts ?? [], name: entry?.name ?? "NASDrive")
                mappings = FinderMapping.mappings(drive.account)
            } catch { self.error = error.localizedDescription }
        }
    }

    func removeLocation(_ mapping: FinderMapping) {
        guard let drive else { return }
        Task {
            do {
                try await mapping.remove(drive.account)
                mappings = FinderMapping.mappings(drive.account)
            } catch { self.error = error.localizedDescription }
        }
    }

    func signOut() async {
        guard let drive, !importing, !caching, !syncingFolders else { return }
        do {
            for mapping in mappings { try await mapping.remove(drive.account) }
            _ = try? await drive.send(["auth", "logout"], "POST")
            try Account.clear()
            try? FileManager.default.removeItem(at: drive.account.cache)
            self.drive = nil
            roots = []
            mappings = []
            localFolders = []
            root = ""
            catalogue = Catalogue()
        } catch { self.error = error.localizedDescription }
    }
}

struct ContentView: View {
    @EnvironmentObject var model: MacLibrary
    @State private var section = "Files"
    var body: some View {
        Group {
            if model.drive == nil {
                VStack(spacing: 20) {
                    Image(systemName: "externaldrive.connected.to.line.below").font(.system(size: 48))
                    Text("NASDrive").font(.largeTitle.bold())
                    TextField("https://files.example.com", text: $model.address).frame(width: 360)
                    Button("Sign in with your server") { model.prepare() }
                        .buttonStyle(.borderedProminent).disabled(model.signingIn || model.address.isEmpty)
                    Text("Use your server’s local login or single sign-on.").foregroundStyle(.secondary)
                }
            } else {
                NavigationSplitView {
                    List(selection: $section) {
                        Label("Files", systemImage: "folder").tag("Files")
                        Label("Pictures", systemImage: "photo.on.rectangle").tag("Pictures")
                        Label("Transfers", systemImage: "arrow.up.arrow.down").tag("Transfers")
                        Label("Settings", systemImage: "gearshape").tag("Settings")
                    }.navigationSplitViewColumnWidth(190)
                } detail: {
                    switch section {
                    case "Pictures": Pictures()
                    case "Transfers":
                        VStack(alignment: .leading, spacing: 16) {
                            Text("Transfers").font(.title)
                            Text(model.progress)
                            Text(model.cacheStatus)
                            Text(model.folderStatus)
                            if model.importing { Button("Stop import") { model.importTask?.cancel() } }
                            if model.caching { Button("Stop caching") { model.cacheTask?.cancel() } }
                        }.padding()
                    case "Settings": Preferences()
                    default: FileBrowser()
                    }
                }
                .toolbar { Button("Refresh", systemImage: "arrow.clockwise") { Task { await model.refresh() } } }
            }
        }
        .task(id: model.drive?.account.id) {
            model.restoreCatalogue()
            while model.drive != nil && !Task.isCancelled {
                if !model.importing { await model.refresh() }
                try? await Task.sleep(for: .seconds(90))
            }
        }
        .alert("Check your pairing code", isPresented: Binding(get: { !model.code.isEmpty }, set: {
            if !$0 { model.code = "" }
        })) {
            Button("Continue") { model.approve() }
            Button("Cancel", role: .cancel) {}
        } message: { Text("Approve only if your browser shows \(model.code.prefix(8).uppercased()).") }
        .alert("NASDrive", isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {
            Button("OK") {}
        } message: { Text(model.error ?? "") }
    }
}

struct FileBrowser: View {
    @EnvironmentObject var model: MacLibrary
    @State private var path: [String] = []
    @State private var items: [Entry] = []
    @State private var search = ""
    var body: some View {
        VStack {
            HStack {
                Button("Back", systemImage: "chevron.left") { path.removeLast() }.disabled(path.isEmpty)
                Text(path.isEmpty ? "All shares" : path.joined(separator: " / ")).font(.headline)
                Spacer()
                Button("Add to Finder") {
                    if path.isEmpty { model.addLocation(nil); return }
                    Task {
                        do { model.addLocation(try await model.drive?.entry(path)) }
                        catch { model.error = error.localizedDescription }
                    }
                }
            }.padding()
            List((path.isEmpty ? model.roots : items).filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) }) { item in
                Button {
                    if item.folder { path = item.parts; search = "" }
                    else { open(item) }
                } label: {
                    HStack {
                        Label(item.name, systemImage: item.folder ? "folder.fill" : "doc")
                        Spacer()
                        if !item.folder { Text(ByteCountFormatter.string(fromByteCount: item.size, countStyle: .file)) }
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain)
                .contextMenu {
                    if item.folder {
                        Button("Add to Finder") { model.addLocation(item) }
                        if item.writable { Button("Sync with local folder…") { model.mapLocal(item) } }
                    }
                    else { Button("Open a copy") { open(item) } }
                }
            }.searchable(text: $search)
        }.task(id: path) {
            items = []
            guard !path.isEmpty else { return }
            do { items = try await model.drive?.list(path) ?? [] }
            catch { if !Task.isCancelled { model.error = error.localizedDescription } }
        }
    }
    func open(_ item: Entry) {
        Task {
            do {
                if let url = try await model.drive?.download(item.parts) { NSWorkspace.shared.open(url) }
            } catch { model.error = error.localizedDescription }
        }
    }
}
