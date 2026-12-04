// J13PS for iPhone — the catalogue: browse, search, install payloads on the PS5.
import SwiftUI

struct StatusBadge: View {
    let status: ItemStatus
    let busy: Bool

    private var look: (String, Color) {
        if busy { return ("Working", Theme.accent) }
        switch status {
        case .get: return ("Get", Theme.accent)
        case .installed: return ("Installed", Theme.ok)
        case .update: return ("Update", Theme.warn)
        case .unavailable: return ("PS5 app", Color.secondary)
        }
    }

    var body: some View {
        let (label, color) = look
        Text(label)
            .font(.caption.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 10).padding(.vertical, 4)
            .overlay(Capsule().stroke(color.opacity(0.5)))
    }
}

struct OwnerAvatar: View {
    let repo: String?

    var body: some View {
        let owner = repo?.split(separator: "/").first.map(String.init)
        AsyncImage(url: owner.flatMap { URL(string: "https://avatars.githubusercontent.com/\($0)?s=96") }) { image in
            image.resizable().scaledToFill()
        } placeholder: {
            RoundedRectangle(cornerRadius: 10).fill(.quaternary)
        }
        .frame(width: 44, height: 44)
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }
}

struct StoreView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var category = "All"

    private var visible: [CatalogueItem] {
        model.items.filter { item in
            (category == "All" || item.category == category) &&
            (search.isEmpty || item.name.localizedCaseInsensitiveContains(search) || item.summary.localizedCaseInsensitiveContains(search))
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack {
                            ForEach(model.config.categories, id: \.self) { name in
                                Button(name) { category = name }
                                    .buttonStyle(.bordered)
                                    .tint(category == name ? Theme.accent : Color.secondary)
                            }
                        }
                    }
                    .listRowInsets(EdgeInsets(top: 4, leading: 12, bottom: 4, trailing: 12))
                }
                Section(model.refreshing ? model.catalogueMessage : "\(visible.count) projects") {
                    ForEach(visible) { item in
                        NavigationLink(value: item) {
                            HStack(spacing: 12) {
                                OwnerAvatar(repo: item.repo)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.name).font(.headline)
                                    Text(item.error ?? item.summary).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                                    Text("\(item.category) · \(item.version.isEmpty ? "—" : item.version)").font(.caption2).foregroundStyle(.tertiary)
                                }
                                Spacer()
                                StatusBadge(status: model.status(of: item), busy: model.busy.contains(item.id))
                            }
                        }
                    }
                }
            }
            .navigationTitle("J13PS")
            .navigationDestination(for: CatalogueItem.self) { ItemDetailView(item: $0) }
            .searchable(text: $search, prompt: "Search payloads and apps")
            .refreshable { await model.refreshCatalogue() }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    if model.refreshing { ProgressView() }
                    else { Button { Task { await model.refreshCatalogue() } } label: { Image(systemName: "arrow.clockwise") } }
                }
            }
        }
    }
}

struct ItemDetailView: View {
    @Environment(AppModel.self) private var model
    let item: CatalogueItem

    var body: some View {
        let status = model.status(of: item)
        let busy = model.busy.contains(item.id)
        List {
            Section {
                HStack(spacing: 14) {
                    OwnerAvatar(repo: item.repo)
                    VStack(alignment: .leading) {
                        Text(item.name).font(.title2.bold())
                        Text(item.repo.map { "github.com/\($0)" } ?? item.origin).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    StatusBadge(status: status, busy: busy)
                }
                if !item.summary.isEmpty { Text(item.summary) }
                LabeledContent("Version", value: item.version.isEmpty ? "—" : item.version)
                if !item.publishedAt.isEmpty { LabeledContent("Released", value: String(item.publishedAt.prefix(10))) }
                LabeledContent("Source", value: item.origin)
                if let error = item.error { Text(error).foregroundStyle(.red) }
            }
            if let file = item.file {
                Section("File") {
                    LabeledContent(file.name, value: file.size.map { ByteCountFormatter.string(fromByteCount: $0, countStyle: .file) } ?? FileRules.kind(file.name))
                    if item.phoneInstallable {
                        Button(status == .update ? "Update on PS5" : status == .installed ? "Reinstall on PS5" : "Install on PS5") {
                            Task { await model.install(item, loadAfter: false) }
                        }
                        .disabled(busy || !model.isPaired)
                        if !file.name.lowercased().hasSuffix(".lua") {
                            Button("Install & Load now") { Task { await model.install(item, loadAfter: true) } }
                                .disabled(busy || !model.isPaired)
                        }
                        if !model.isPaired { Text("Pair with the PS5 in the PS5 tab first.").font(.caption).foregroundStyle(.secondary) }
                    } else {
                        Text("\(FileRules.kind(file.name)) files are set up by the J13PS app on the PS5 (Store tab there).")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            if !item.notes.isEmpty && item.notes != item.summary {
                Section("Release notes") { Text(item.notes).font(.callout) }
            }
        }
        .navigationTitle(item.name)
        .navigationBarTitleDisplayMode(.inline)
    }
}
