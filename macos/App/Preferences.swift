import SwiftUI
import FileProvider
import Photos

struct Preferences: View {
    @EnvironmentObject var model: MacLibrary
    @AppStorage("recentDays") private var days = 30
    @AppStorage("previewSize") private var size = 1920
    @State private var confirmImport = false
    @State private var removing: FinderMapping?
    @State private var confirmLogout = false

    var body: some View {
        Form {
            Section("Pictures") {
                Picker("Preview size", selection: $size) {
                    Text("720p · 1280 px").tag(1280)
                    Text("1080p · 1920 px").tag(1920)
                }
                Stepper("Keep originals for \(days) days", value: $days, in: 0...3650)
                Text("Keep thumbnails and previews for every picture. Set days to zero to fetch originals only when opened.")
                    .foregroundStyle(.secondary)
                LabeledContent("Local storage", value: ByteCountFormatter.string(fromByteCount: model.cacheBytes, countStyle: .file))
                Button("Update cache") { model.updateCache() }.disabled(model.caching || model.importing)
                Button("Import from Apple Photos…") { confirmImport = true }
                    .disabled(model.importing || !model.roots.contains { $0.id == model.root && $0.writable })
                Text(model.progress)
            }.disabled(model.root.isEmpty)
            Section("Finder") {
                Button("Add all shares to Finder") { model.addLocation(nil) }
                    .disabled(model.drive == nil || !model.mappings.isEmpty)
                Text("To add an individual folder, open it in Files and choose Add to Finder. Use Keep Downloaded or Remove Download in Finder.")
                    .foregroundStyle(.secondary)
                ForEach(model.mappings) { mapping in
                    HStack {
                        Text(mapping.parts.isEmpty ? "All shares" : mapping.parts.joined(separator: " / "))
                        Spacer()
                        Button("Show in Finder") {
                            Task {
                                do {
                                    guard let manager = NSFileProviderManager(for: mapping.domain) else { throw DriveError.invalid }
                                    NSWorkspace.shared.open(try await manager.getUserVisibleURL(for: .rootContainer))
                                } catch { model.error = error.localizedDescription }
                            }
                        }
                        Button("Remove") { removing = mapping }
                    }
                }
            }
            Section("Local folders") {
                Text("Right-click a writable folder in Files to map it to a local folder. Both sides keep full copies. Deletions are restored from the other side.")
                    .foregroundStyle(.secondary)
                ForEach(model.localFolders) { folder in
                    HStack {
                        Text(folder.name + " ↔ " + folder.remote.joined(separator: " / "))
                        Spacer()
                        Button("Disconnect") {
                            guard let account = model.drive?.account else { return }
                            model.localFolders.removeAll { $0.id == folder.id }
                            do { try LocalMapping.save(model.localFolders, account: account) }
                            catch { model.error = error.localizedDescription }
                        }.disabled(model.syncingFolders)
                    }
                }
                Text(model.folderStatus)
                Button("Sync now") { model.syncFolders() }.disabled(model.syncingFolders || model.localFolders.isEmpty)
            }
            Section("Account") {
                Text(model.drive?.account.origin.absoluteString ?? "Signed out")
                Button("Sign out") { confirmLogout = true }
                    .disabled(model.drive == nil || model.importing || model.caching)
            }
        }.formStyle(.grouped)
        .onChange(of: days) { model.restartCache() }
        .onChange(of: size) { model.restartCache() }
        .confirmationDialog("Import your Apple Photos library?", isPresented: $confirmImport) {
            Button("Import originals") { model.importPhotos() }
        } message: {
            Text("Upload accessible photos, videos, albums, dates and locations to \(model.root). Other library members may see them. NASDrive detects faces separately because Apple Photos does not expose People names.")
        }
        .confirmationDialog("Remove this Finder location?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { mapping in
            Button("Remove", role: .destructive) { model.removeLocation(mapping) }
        } message: { _ in Text("Finish syncing first. Local copies may be removed.") }
        .confirmationDialog("Sign out and remove local copies?", isPresented: $confirmLogout) {
            Button("Sign out", role: .destructive) { Task { await model.signOut() } }
        }
    }
}

extension MacLibrary {
    func restartCache() {
        let task = cacheTask
        task?.cancel()
        Task {
            await task?.value
            if !importing { updateCache() }
        }
    }
}
