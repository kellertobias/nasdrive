import QuickLook
import SwiftUI
import WebKit

struct FileRow: View {
    let item: Entry
    var offline = false
    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: item.folder ? "folder.fill" : "doc.fill").font(.title2).foregroundStyle(
                item.folder ? Color.teal : Color.indigo
            ).frame(width: 32)
            VStack(alignment: .leading, spacing: 4) {
                Text(item.name).foregroundStyle(.primary).lineLimit(2)
                if item.parts.count == 1 {
                    Text(item.writable ? "Read and write" : "Read only").font(.caption).foregroundStyle(
                        .secondary)
                } else if !item.folder {
                    Text(
                        ByteCountFormatter.string(fromByteCount: item.size, countStyle: .file) + "  ·  "
                            + Date(timeIntervalSince1970: Double(item.modified) / 1000).formatted(
                                date: .abbreviated, time: .omitted)
                    ).font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            if offline {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.teal).accessibilityLabel("Offline")
            }
        }.padding(.vertical, 4).contentShape(Rectangle())
    }
}

struct OfflineView: View {
    @EnvironmentObject var model: Library
    @State private var preview: URL?
    var body: some View {
        List(model.pinned) { item in
            Button {
                preview = model.offline(item)
            } label: {
                FileRow(item: item, offline: true)
            }.buttonStyle(.plain)
                .swipeActions {
                    Button("Remove", role: .destructive) {
                        do { try model.unpin(item) } catch { model.error = error.localizedDescription }
                    }.disabled(model.syncing)
                }
        }.overlay {
            if model.pinned.isEmpty {
                ContentUnavailableView(
                    "No offline files", systemImage: "arrow.down.circle",
                    description: Text("Touch and hold a file, then choose Keep Offline."))
            }
        }.navigationTitle("Offline").quickLookPreview($preview).refreshable { await model.sync() }
    }
}

struct Browser: View {
    @EnvironmentObject var model: Library
    let parent: Entry
    @State private var files: [Entry] = []
    @State private var search = ""
    @State private var preview: URL?
    @State private var busy = false
    @State private var importing = false
    @State private var naming = false
    @State private var name = ""
    @State private var editing: Entry?
    @State private var removing: Entry?
    @State private var transfer: Entry?
    @State private var copy = false
    @State private var failure: String?
    @State private var operation: Task<Void, Never>?
    private var filtered: [Entry] {
        files.filter {
            (!parent.parts.isEmpty || $0.id == "~" || $0.id != model.photoRoot)
                && (search.isEmpty || $0.name.localizedCaseInsensitiveContains(search))
        }
    }
    private func refresh() async {
        guard let drive = model.drive else { return }
        do {
            files = try await drive.list(parent.parts)
            if parent.parts.isEmpty, let home = files.firstIndex(where: { $0.parts == ["~"] }) {
                let item = files.remove(at: home)
                files.insert(item, at: 0)
            }
            failure = nil
        } catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }
    private func perform(_ work: @escaping (Drive) async throws -> Void) {
        guard let drive = model.drive, !busy else { return }
        busy = true
        operation = Task {
            defer { busy = false }
            do {
                try await work(drive)
                await refresh()
                await model.signal()
            } catch { if !Task.isCancelled { model.error = error.localizedDescription } }
        }
    }
    @ViewBuilder private func actions(_ file: Entry) -> some View {
        if !file.folder {
            if model.pinned.contains(where: { $0.id == file.id }) {
                Button("Remove Offline Copy", systemImage: "minus.circle") {
                    do { try model.unpin(file) } catch { model.error = error.localizedDescription }
                }.disabled(model.syncing)
            } else {
                Button("Keep Offline", systemImage: "arrow.down.circle") {
                    perform { _ in try await model.pin(file) }
                }
            }
        }
        if file.parts.count > 1 {
            Button("Copy to…", systemImage: "doc.on.doc") {
                copy = true
                transfer = file
            }
            if file.writable {
                Button("Move to…", systemImage: "folder") {
                    copy = false
                    transfer = file
                }
                Button("Rename", systemImage: "pencil") {
                    editing = file
                    name = file.name
                    naming = true
                }
                Button("Delete", systemImage: "trash", role: .destructive) { removing = file }
            }
        }
    }
    var body: some View {
        List {
            if let failure {
                Section {
                    Text(failure)
                    Button("Retry") { Task { await refresh() } }
                }
            }
            if parent.parts.isEmpty && search.isEmpty && files.first?.parts.first != "~" { PictureLinks() }
            ForEach(filtered) { file in
                Group {
                    if file.folder {
                        NavigationLink {
                            Browser(parent: file)
                        } label: {
                            FileRow(item: file)
                        }
                    } else {
                        Button {
                            if model.pinned.contains(where: { $0.id == file.id }) {
                                preview = model.offline(file)
                            } else {
                                perform { drive in preview = try await drive.download(file.parts) }
                            }
                        } label: {
                            FileRow(item: file, offline: model.pinned.contains(where: { $0.id == file.id }))
                        }.buttonStyle(.plain)
                    }
                }.contextMenu { actions(file) }
                if parent.parts.isEmpty && search.isEmpty && file.id == files.first?.id
                    && file.parts.first == "~"
                {
                    PictureLinks()
                }
            }
        }.disabled(busy)
            .overlay {
                if busy {
                    VStack {
                        ProgressView()
                        Button("Cancel") { operation?.cancel() }
                    }.padding().background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
                } else if failure == nil && filtered.isEmpty && (!parent.parts.isEmpty || !search.isEmpty) {
                    ContentUnavailableView(search.isEmpty ? "No files" : "No matches", systemImage: "folder")
                }
            }
            .navigationTitle(parent.parts.isEmpty ? "Shares" : parent.name)
            .searchable(text: $search, prompt: "Search this folder")
            .toolbar {
                if parent.writable {
                    Menu {
                        Button("New Folder", systemImage: "folder.badge.plus") {
                            editing = nil
                            name = ""
                            naming = true
                        }
                        Button("Upload Files", systemImage: "square.and.arrow.up") { importing = true }
                    } label: {
                        Image(systemName: "plus.circle")
                    }.disabled(busy)
                }
            }
            .task(id: model.drive?.account) { await refresh() }
            .refreshable { await refresh() }
            .quickLookPreview($preview)
            .sheet(item: $transfer) { file in
                NavigationStack {
                    Destination(parent: .root, source: file, copy: copy) { target in
                        transfer = nil
                        perform { drive in
                            try await drive.move(file.parts, to: target.parts + [file.name], copy: copy)
                        }
                    }
                }
            }
            .alert(editing == nil ? "New folder" : "Rename", isPresented: $naming) {
                TextField("Name", text: $name)
                Button("Cancel", role: .cancel) {}
                Button("Save") {
                    perform { drive in
                        let target = parent.parts + [name]
                        if let editing {
                            try await drive.move(editing.parts, to: target)
                        } else {
                            _ = try await drive.send(["webdav"] + target, "MKCOL")
                        }
                    }
                }.disabled(!Entry.valid(name) || name.hasPrefix("."))
            }
            .confirmationDialog(
                "Permanently delete \(removing?.name ?? "") and its contents?",
                isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                titleVisibility: .visible, presenting: removing
            ) { file in
                Button("Delete", role: .destructive) {
                    perform { drive in _ = try await drive.send(["webdav"] + file.parts, "DELETE") }
                }
            }
            .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true)
        { result in
            perform { drive in
                for url in try result.get() {
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    try await drive.upload(url, to: parent.parts + [url.lastPathComponent])
                }
            }
        }
    }
}

private struct Destination: View {
    @EnvironmentObject var model: Library
    let parent: Entry
    let source: Entry
    let copy: Bool
    let select: (Entry) -> Void
    @State var folders: [Entry] = []
    @State var failure: String?
    var body: some View {
        List {
            if let failure { Text(failure) }
            ForEach(folders) { folder in
                NavigationLink {
                    Destination(parent: folder, source: source, copy: copy, select: select)
                } label: {
                    FileRow(item: folder)
                }
            }
        }.navigationTitle(parent.name).toolbar {
            Button(copy ? "Copy here" : "Move here") { select(parent) }.disabled(!parent.writable)
        }
        .task {
            do {
                folders =
                    try await model.drive?.list(parent.parts).filter {
                        $0.folder && $0.writable && $0.id != source.id
                    } ?? []
            } catch { failure = error.localizedDescription }
        }
    }
}

struct WebClient: UIViewRepresentable {
    let drive: Drive
    func makeCoordinator() -> Delegate { Delegate(origin: drive.account.origin, temp: drive.account.temp) }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = true
        let origin = drive.account.origin
        let cookies = HTTPCookie.cookies(
            withResponseHeaderFields: [
                "Set-Cookie": "nasfiles.sid=\(drive.account.cookie); Path=/; Secure; HttpOnly; SameSite=Lax"
            ], for: origin)
        Task {
            for cookie in cookies { await config.websiteDataStore.httpCookieStore.setCookie(cookie) }
            web.load(URLRequest(url: origin))
        }
        return web
    }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
    final class Delegate: NSObject, WKNavigationDelegate, WKDownloadDelegate {
        let origin: URL
        var downloads: [ObjectIdentifier: URL] = [:]
        let temp: URL
        init(origin: URL, temp: URL) {
            self.origin = origin
            self.temp = temp
        }
        func webView(
            _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = action.request.url else {
                decisionHandler(.cancel)
                return
            }
            if url.scheme == "blob"
                || (url.scheme == "https" && url.host == origin.host && url.port == origin.port)
            {
                if action.shouldPerformDownload {
                    decisionHandler(.download)
                } else if action.targetFrame == nil {
                    decisionHandler(.cancel)
                    webView.load(action.request)
                } else {
                    decisionHandler(.allow)
                }
            } else {
                decisionHandler(.cancel)
                if action.navigationType == .linkActivated && url.scheme == "https" {
                    UIApplication.shared.open(url)
                }
            }
        }
        func webView(
            _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
            decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
        ) {
            let disposition = (response.response as? HTTPURLResponse)?.value(
                forHTTPHeaderField: "Content-Disposition")
            decisionHandler(
                response.canShowMIMEType && disposition?.hasPrefix("attachment") != true ? .allow : .download)
        }
        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload)
        { download.delegate = self }
        func webView(
            _ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload
        ) { download.delegate = self }
        func download(
            _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
            completionHandler: @escaping (URL?) -> Void
        ) {
            let dir = temp.appendingPathComponent(UUID().uuidString)
            guard Entry.valid(suggestedFilename),
                (try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)) != nil
            else {
                completionHandler(nil)
                return
            }
            let url = dir.appendingPathComponent(suggestedFilename)
            downloads[ObjectIdentifier(download)] = url
            completionHandler(url)
        }
        func downloadDidFinish(_ download: WKDownload) {
            guard let url = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
            download.webView?.window?.rootViewController?.present(
                UIDocumentPickerViewController(forExporting: [url], asCopy: true), animated: true)
        }
    }
}
