import AuthenticationServices
import BackgroundTasks
import FileProvider
import Photos
import QuickLook
import SwiftUI

@main struct DriveApp: App {
    @StateObject private var model = Library.shared
    init() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Library.taskID, using: nil) { task in
            let work = Task { @MainActor in
                await Library.shared.sync()
                task.setTaskCompleted(success: !Task.isCancelled && Library.shared.status == "Up to date")
            }
            task.expirationHandler = { work.cancel() }
        }
    }
    @Environment(\.scenePhase) private var phase
    var body: some Scene {
        WindowGroup {
            Group {
                if let drive = model.drive {
                    TabView {
                        Tab("Files", systemImage: "folder") { NavigationStack { Browser(parent: .root) } }
                        Tab("Pictures", systemImage: "photo.on.rectangle") { NavigationStack { PhotosView() } }
                        Tab("Offline", systemImage: "arrow.down.circle") { NavigationStack { OfflineView() } }
                        Tab("Web", systemImage: "safari") { WebClient(drive: drive).id(drive.account.cookie) }
                        Tab("Settings", systemImage: "gearshape") { NavigationStack { SettingsView() } }
                    }.id(drive.account.id)
                } else {
                    SignIn()
                }
            }
            .environmentObject(model)
            .tint(Color(red: 0.02, green: 0.5, blue: 0.55))
            .alert(
                "NASDrive",
                isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })
            ) {
                Button("OK") { model.error = nil }
            } message: {
                Text(model.error ?? "")
            }
            .task { await model.start() }
            .onChange(of: phase) { _, value in
                if value == .active { Task { await model.sync() } }
                if value == .background { model.schedule() }
            }
        }

    }
}

struct SignIn: View {
    @EnvironmentObject var model: Library
    @State private var address = ""
    @State private var privacy = false
    var body: some View {
        ZStack {
            LinearGradient(
                colors: [
                    Color.teal.opacity(0.16), Color(uiColor: .systemBackground), Color.indigo.opacity(0.06),
                ], startPoint: .topLeading, endPoint: .bottomTrailing
            ).ignoresSafeArea()
            ScrollView {
                VStack(spacing: 24) {
                    Image(systemName: "folder.fill.badge.plus").font(.system(size: 76)).foregroundStyle(
                        .teal, .blue.gradient)
                    VStack(spacing: 10) {
                        Text("NASDrive").font(.system(.largeTitle, design: .rounded, weight: .bold))
                        Text("Your files and photos on your own server.").multilineTextAlignment(.center)
                            .foregroundStyle(.secondary)
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Server address").font(.headline)
                        TextField("Server", text: $address, prompt: Text(verbatim: "https://files.example.com"))
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .textContentType(.URL).padding().background(
                                .background, in: RoundedRectangle(cornerRadius: 14)
                            ).overlay(RoundedRectangle(cornerRadius: 14).stroke(.secondary.opacity(0.25)))
                        Button {
                            model.login(address)
                        } label: {
                            Label("Continue in browser", systemImage: "arrow.up.right.square").frame(
                                maxWidth: .infinity
                            ).padding(.vertical, 6)
                        }
                        .buttonStyle(.borderedProminent).controlSize(.large).disabled(
                            address.isEmpty || model.signingIn)
                        Text(
                            "Sign in with your server’s account or single sign-on. Your password stays in the browser."
                        ).font(.footnote).foregroundStyle(.secondary)
                    }
                    VStack(alignment: .leading, spacing: 14) {
                        Label("Browse your shares in Apple Files", systemImage: "folder")
                        Label("Keep selected files offline", systemImage: "arrow.down.circle")
                        Label("Choose whether to back up photos", systemImage: "photo.on.rectangle")
                    }.font(.subheadline).frame(maxWidth: .infinity, alignment: .leading).padding().background(
                        .thinMaterial, in: RoundedRectangle(cornerRadius: 18))
                    Button("Privacy policy") { privacy = true }.font(.footnote)
                        .sheet(isPresented: $privacy) {
                            NavigationStack { PrivacyView().toolbar { Button("Done") { privacy = false } } }
                        }
                }.frame(maxWidth: 440).padding(26).padding(.top, 60).frame(maxWidth: .infinity)
            }
        }
    }
}

@MainActor final class Library: NSObject, ObservableObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = Library()
    nonisolated static let taskID = Bundle.main.bundleIdentifier! + ".sync"
    @Published var drive = Account.load().map(Drive.init)
    @Published var error: String?
    @Published var signingIn = false
    @Published var pinned: [Entry] = []
    @Published var photoRoot = ""
    @Published var photoMode = "legacy"
    @Published var photoAdmin = false
    @Published private(set) var defaultHiddenKinds = Set<PictureKind>()
    @Published var autoBackup = false
    @Published var includeMovies = false
    @Published var photoTask: Task<Void, Never>?
    @Published var updatingPhotos = false
    @Published var library = Catalogue()
    @Published var syncing = false
    @Published var status = ""
    @Published var roots: [Entry] = []
    @Published var lastSync: Date?
    @Published var importing = false
    private var browser: ASWebAuthenticationSession?
    private var backupTask: Task<Void, Error>?
    private var defaults: UserDefaults { .standard }
    var key: String { drive?.account.id ?? "none" }
    var local: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent(key)
    }
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
            ?? UIWindow()
    }
    func login(_ address: String) {
        do {
            let origin = try Account.server(address)
            let verifier = UUID().uuidString + UUID().uuidString
            let challenge = Data(verifier.utf8).hashString
            let prompt = UIAlertController(
                title: "Check the pairing code",
                message:
                    "Approve only if \(origin.host() ?? address) shows \(challenge.prefix(8).uppercased()).",
                preferredStyle: .alert)
            prompt.addAction(UIAlertAction(title: "Cancel", style: .cancel))
            prompt.addAction(
                UIAlertAction(title: "Continue", style: .default) { _ in
                    self.authorize(origin, challenge: challenge, verifier: verifier)
                })
            var presenter = UIApplication.shared.connectedScenes.compactMap {
                ($0 as? UIWindowScene)?.keyWindow?.rootViewController
            }.first
            while let next = presenter?.presentedViewController { presenter = next }
            presenter?.present(prompt, animated: true)
        } catch { self.error = error.localizedDescription }
    }
    private func authorize(_ origin: URL, challenge: String, verifier: String) {
        signingIn = true
        let url = URL(string: origin.absoluteString + "/#device=" + challenge)!
        browser = ASWebAuthenticationSession(url: url, callbackURLScheme: "nasdrive-auth") {
            callback, failure in
            Task { @MainActor in
                defer {
                    self.signingIn = false
                    self.browser = nil
                }
                guard let callback, callback.host == "paired",
                    let code = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems?.first(
                        where: { $0.name == "code" })?.value
                else {
                    if let failure,
                        (failure as NSError).code != ASWebAuthenticationSessionError.canceledLogin.rawValue
                    {
                        self.error = failure.localizedDescription
                    }
                    return
                }
                do {
                    let account = try await Drive.connect(origin, code: code, verifier: verifier)
                    if let old = self.drive?.account, old.id != account.id { throw DriveError.session }
                    try account.save()
                    self.drive = Drive(account: account)
                    await self.start()
                } catch { self.error = error.localizedDescription }
            }
        }
        browser?.prefersEphemeralWebBrowserSession = true
        browser?.presentationContextProvider = self
        if browser?.start() != true {
            signingIn = false
            error = "Could not open the sign-in window."
        }
    }
    override init() {
        super.init()
        restorePreferences()
    }
    private func restorePreferences() {
        guard drive != nil else { return }
        pinned =
            (try? JSONDecoder().decode([Entry].self, from: defaults.data(forKey: key + ".pins") ?? Data()))
            ?? []
        defaultHiddenKinds = Set((defaults.stringArray(forKey: key + ".hiddenKinds") ?? [])
            .compactMap(PictureKind.init(rawValue:)))
        photoMode = defaults.string(forKey: key + ".mode") ?? "legacy"
        photoRoot = defaults.string(forKey: key + ".photos") ?? ""
        includeMovies = defaults.bool(forKey: key + ".movies")
        autoBackup = defaults.bool(forKey: key + ".auto")
        lastSync = defaults.object(forKey: key + ".sync") as? Date
    }
    func start() async {
        guard let drive else { return }
        restorePreferences()
        do {
            if try await !NSFileProviderManager.domains().contains(where: {
                $0.identifier == drive.account.domain.identifier
            }) {
                try await NSFileProviderManager.add(drive.account.domain)
            }
        } catch { self.error = "Apple Files could not connect. " + error.localizedDescription }
        await sync()
    }
    func disconnect() async {
        guard let drive, !syncing, !importing, !updatingPhotos else { return }
        do {
            if try await NSFileProviderManager.domains().contains(where: {
                $0.identifier == drive.account.domain.identifier
            }) {
                try await NSFileProviderManager.remove(drive.account.domain)
            }
            for folder in [local, drive.account.temp, drive.account.cache, drive.account.snapshots].compactMap({
                $0
            })
            where FileManager.default.fileExists(atPath: folder.path) {
                try FileManager.default.removeItem(at: folder)
            }
            try Account.clear()
            for suffix in [".pins", ".photos", ".mode", ".auto", ".sync", ".movies", ".hiddenKinds"] {
                defaults.removeObject(forKey: key + suffix)
            }
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.taskID)
            self.drive = nil
            pinned = []
            roots = []
            library = Catalogue()
            photoRoot = ""
            photoAdmin = false
            defaultHiddenKinds = []
            photoMode = "legacy"
            autoBackup = false
            includeMovies = false
            status = ""
            lastSync = nil
            do { _ = try await drive.send(["auth", "logout"], "POST", also: [307]) } catch {
                self.error = "Local data removed. Server logout could not be confirmed."
            }
        } catch { self.error = error.localizedDescription }
    }
    func schedule() {
        guard drive != nil else { return }
        let request = BGProcessingTaskRequest(identifier: Self.taskID)
        request.requiresNetworkConnectivity = true
        request.earliestBeginDate = Date(timeIntervalSinceNow: 900)
        do { try BGTaskScheduler.shared.submit(request) } catch {
            status = "Background refresh unavailable. Open NASDrive to sync."
        }
    }
    func signal() async {
        guard let domain = drive?.account.domain, let manager = NSFileProviderManager(for: domain) else {
            return
        }
        try? await manager.signalEnumerator(for: .workingSet)
        try? await manager.signalEnumerator(for: .rootContainer)
    }
    func sync() async {
        guard let drive, !syncing, !importing, !updatingPhotos else { return }
        syncing = true
        defer {
            syncing = false
            schedule()
        }
        status = "Checking for changes…"
        do {
            roots = try await drive.list([])
            await signal()
            var failures = 0
            for file in pinned {
                try Task.checkCancellation()
                do {
                    let current = try await drive.entry(file.parts)
                    if current.version != file.version
                        || !FileManager.default.fileExists(atPath: offline(file).path)
                    {
                        try await pin(current)
                    }
                } catch { failures += 1 }
            }
            let settings = try await drive.send(["api", "photos"]).0
            let policy = try JSONDecoder().decode(PhotoSettings.self, from: settings)
            photoAdmin = policy.admin == true
            setDefaultFilter(Set((policy.hiddenKinds ?? []).compactMap(PictureKind.init(rawValue:))))
            let mode = policy.mode ?? "legacy"
            let remote = policy.root ?? ""
            let changed = mode != photoMode || remote != photoRoot
            photoMode = mode
            defaults.set(mode, forKey: key + ".mode")
            let paused =
                autoBackup
                && (changed || !roots.contains(where: { $0.id == remote && $0.writable }))
            if changed || paused { applyRoot(remote) }
            if !photoRoot.isEmpty {
                try await reloadPhotos()
                if autoBackup {
                    backupTask = Task { try await self.backup() }
                    defer { backupTask = nil }
                    try await withTaskCancellationHandler(
                        operation: { try await backupTask?.value },
                        onCancel: { Task { @MainActor in self.backupTask?.cancel() } })
                }
                if autoBackup { try await reloadPhotos() }
            }
            lastSync = Date()
            defaults.set(lastSync, forKey: key + ".sync")
            status =
                paused
                ? "Photos share changed. Backup is off until you enable it here."
                : failures == 0 ? "Up to date" : "\(failures) offline files could not be refreshed."
        } catch { status = error is CancellationError ? "Sync stopped" : error.localizedDescription }
    }
    func stop() { backupTask?.cancel() }
    func offline(_ item: Entry) -> URL {
        local.appendingPathComponent(Data(item.id.utf8).hashString).appendingPathComponent(item.name)
    }
    func pin(_ item: Entry) async throws {
        guard let drive else { return }
        let temp = try await drive.download(item.parts)
        defer { try? FileManager.default.removeItem(at: temp.deletingLastPathComponent()) }
        guard self.drive?.account == drive.account else { throw DriveError.session }
        let dest = offline(item)
        var folder = dest.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try folder.setResourceValues(flags)
        if FileManager.default.fileExists(atPath: dest.path) {
            _ = try FileManager.default.replaceItemAt(dest, withItemAt: temp)
        } else {
            try FileManager.default.moveItem(at: temp, to: dest)
        }
        pinned.removeAll { $0.id == item.id }
        pinned.append(item)
        defaults.set(try JSONEncoder().encode(pinned), forKey: key + ".pins")
    }
    func unpin(_ item: Entry) throws {
        let url = offline(item).deletingLastPathComponent()
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
        pinned.removeAll { $0.id == item.id }
        defaults.set(try JSONEncoder().encode(pinned), forKey: key + ".pins")
    }
    func choose(_ root: String, global: Bool = false) {
        guard let drive, !syncing, !importing, !updatingPhotos else { return }
        updatingPhotos = true
        Task {
            defer { updatingPhotos = false }
            do {
                let mode = global ? (root.isEmpty ? "off" : root == "~" ? "personal" : "shared") : "legacy"
                var body = ["root":root]
                if global { body["mode"] = mode }
                _ = try await drive.send(["api", "photos"], "PUT", json: body)
                photoMode = mode
                defaults.set(mode, forKey: key + ".mode")
                applyRoot(root)
                try await reloadPhotos()
            } catch { self.error = error.localizedDescription }
        }
    }
    private func setDefaultFilter(_ hidden: Set<PictureKind>) {
        defaultHiddenKinds = hidden
        defaults.set(hidden.map(\.rawValue), forKey: key + ".hiddenKinds")
    }
    func saveDefaultFilter(_ hidden: Set<PictureKind>) async -> Bool {
        guard let drive, !photoRoot.isEmpty, !syncing, !importing, !updatingPhotos else { return false }
        updatingPhotos = true
        defer { updatingPhotos = false }
        do {
            try await drive.savePictureFilter(hidden, root: photoRoot)
            setDefaultFilter(hidden)
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }
    func setMovies(_ enabled: Bool) {
        includeMovies = enabled
        defaults.set(enabled, forKey: key + ".movies")
        if enabled && autoBackup { Task { await sync() } }
    }
    private func applyRoot(_ root: String) {
        setMovies(false)
        photoRoot = root
        autoBackup = false
        library = Catalogue()
        defaults.set(root, forKey: key + ".photos")
        defaults.set(false, forKey: key + ".auto")
    }
    func setBackup(_ enabled: Bool) async {
        let consentMode = photoMode
        let consentRoot = photoRoot
        if enabled {
            let auth = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
            guard auth == .authorized || auth == .limited else {
                error = "Allow photo access in iOS Settings to back up photos."
                return
            }
        }
        guard consentRoot == photoRoot, consentMode == photoMode else { return }
        autoBackup = enabled
        defaults.set(enabled, forKey: key + ".auto")
        if enabled { await sync() }
    }
}

struct SettingsView: View {
    @AppStorage("picture-device") private var uploadDevice = ""
    @EnvironmentObject var model: Library
    @State private var confirm = false
    @State private var proposal: String?
    var body: some View {
        Form {
            Section("Server") {
                Text(model.drive?.account.origin.absoluteString ?? "")
                Button("Sign in again") {
                    if let address = model.drive?.account.origin.absoluteString { model.login(address) }
                }
                .disabled(model.signingIn || model.syncing || model.importing || model.updatingPhotos)
            }
            Section {
                LabeledContent("Pictures", value: model.photoRoot.isEmpty ? "Unavailable" : model.photoMode == "personal" ? "Personal/Pictures" : model.photoRoot)
                if model.photoAdmin {
                    Menu("Configure server library") {
                        Button("Personal libraries") { proposal = "~" }
                        ForEach(model.roots.filter { $0.writable && $0.id != "~" }) { root in
                            Button("Shared · " + root.name) { proposal = root.id }
                        }
                        Button("Off",role:.destructive) { proposal = "" }
                    }
                    .confirmationDialog("Change Pictures for all accounts?", isPresented: Binding(get:{proposal != nil}, set:{if !$0 { proposal = nil }}),presenting:proposal) { root in
                        Button("Apply to server") { model.choose(root, global: true) }
                    } message: { root in
                        Text(root == "~" ? "Use each account’s Personal/Pictures folder." : root.isEmpty ? "Turn off Pictures for everyone. Files will stay in place." : "Use "+root+" for everyone with access to that share. First setup shares your catalogue including albums, locations, faces and recently deleted items.")
                    }
                } else if model.photoMode == "legacy" {
                    Picker("Photos share", selection: Binding(get: {model.photoRoot}, set: {model.choose($0)})) {
                        Text("Off").tag("")
                        ForEach(model.roots.filter(\.writable)) { Text($0.name).tag($0.id) }
                    }
                }
                if model.roots.contains(where: { $0.id == model.photoRoot && $0.writable }) {
                    TextField("Upload device (optional)", text: $uploadDevice)
                        .onChange(of: uploadDevice) { _, value in
                            if value.utf8.count > 100 { uploadDevice = String(value.dropLast()) }
                        }
                    Toggle(
                        "Include videos and Live Photo motion",
                        isOn: Binding(get: { model.includeMovies }, set: model.setMovies))
                    Toggle(
                        "Back up photos",
                        isOn: Binding(
                            get: { model.autoBackup }, set: { value in Task { await model.setBackup(value) } }))
                }
            } footer: {
                Text(
                    "Library mode is configured by the administrator. Backup is specific to this device. It uploads accessible originals, including existing images and optional videos, to the share. Others with access may see location metadata. Deletions stay local."
                )
            }
            .disabled(model.syncing || model.importing || model.updatingPhotos)
            Section("Synchronization") {
                Text(model.status)
                if let last = model.lastSync { LabeledContent("Last sync") { Text(last, style: .relative) } }
                if model.syncing && model.autoBackup {
                    Button("Stop backup") { model.stop() }
                } else {
                    Button("Sync now") { Task { await model.sync() } }.disabled(
                        model.syncing || model.importing || model.updatingPhotos)
                }
                Text(
                    "In Files, open Browse → Edit and enable NASDrive. Use Keep Downloaded in Files or save a read-only copy in the Offline tab. iOS schedules background updates."
                ).font(.footnote)
            }
            NavigationLink("Privacy policy") { PrivacyView() }
            Button("Sign out", role: .destructive) { confirm = true }.disabled(
                model.syncing || model.importing || model.updatingPhotos)
        }.navigationTitle("Settings").confirmationDialog(
            "Remove this account, the Files location and offline copies? Let pending changes finish first.",
            isPresented: $confirm, titleVisibility: .visible
        ) {
            Button("Remove from device", role: .destructive) { Task { await model.disconnect() } }
        }
    }
}

struct PrivacyView: View {
    var body: some View {
        List {
            Section("Server and sign-in") {
                Text(
                    "NASDrive connects to the server you enter. Your server and its sign-in provider process authentication and may log your IP address and activity. The app stores your session in the device Keychain and shares it with its Files extension."
                )
            }
            Section("Files and photos") {
                Text(
                    "The app sends files you upload or edit to that server. Photo backup is optional. When enabled, it sends accessible original images and, if selected, videos and Live Photo motion to your share. Files may include location and camera information. Anyone with access to the share may read them. Your server can store upload labels, tags, GPS information, face matching data and names. Face grouping runs on the server. Maps use Apple Maps. Forget permanently removes the catalogue entry and leaves the original file on the share."
                )
                Text(
                    "Turn off backup in Settings or change Photos access in iOS Settings. This stops future backups. To delete uploaded files, remove them from the server. Ask your server administrator about logs, backups and account deletion."
                )
            }
            Section("On this device") {
                Text(
                    "The app stores offline files, thumbnails, preferences and backup progress locally. Sign out to remove the account and its offline copies. Files exported to other apps remain there. NASDrive includes no advertising or analytics SDKs. Your server’s web interface and identity provider have their own privacy policies."
                )
            }
        }.navigationTitle("Privacy policy")
    }
}
