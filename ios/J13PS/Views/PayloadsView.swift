// J13PS for iPhone — the payloads on the PS5: load now, autoload order, delete.
import SwiftUI

struct PayloadsView: View {
    @Environment(AppModel.self) private var model
    @State private var confirmDelete: String?

    var body: some View {
        NavigationStack {
            Group {
                if !model.isPaired {
                    ContentUnavailableView("Not connected", systemImage: "gamecontroller",
                                           description: Text("Connect and pair with your PS5 in the PS5 tab."))
                } else {
                    list
                }
            }
            .navigationTitle("Payloads")
            .toolbar {
                if model.isPaired { EditButton() }
            }
            .refreshable { await model.reloadLibrary() }
            .confirmationDialog("Delete \(confirmDelete ?? "")?", isPresented: Binding(get: { confirmDelete != nil }, set: { if !$0 { confirmDelete = nil } }),
                                titleVisibility: .visible) {
                Button("Delete from the PS5", role: .destructive) {
                    if let name = confirmDelete { Task { await model.delete(name) } }
                    confirmDelete = nil
                }
            } message: {
                Text("The file is removed from the payload folder and from autoload.txt. This cannot be undone.")
            }
        }
    }

    private var list: some View {
        let rows = model.rows
        let auto = rows.filter { $0.autoloadPosition > 0 }
        let manual = rows.filter { $0.autoloadPosition == 0 }
        return List {
            Section {
                ForEach(auto) { row in rowView(row) }
                    .onMove { from, to in
                        var names = auto.map(\.file.name)
                        names.move(fromOffsets: from, toOffset: to)
                        Task { await model.reorderAutoload(names) }
                    }
            } header: {
                Text("Autoload at boot (in order)")
            } footer: {
                Text(model.payloadDir.isEmpty ? "" : "\(model.payloadDir)/autoload.txt — tap Edit to change the order.")
            }
            Section("Other payloads") {
                if manual.isEmpty { Text("None").foregroundStyle(.secondary) }
                ForEach(manual) { row in rowView(row) }
            }
            if !model.missingAutoload.isEmpty {
                Section("Missing files listed in autoload.txt") {
                    ForEach(model.missingAutoload, id: \.self) { name in
                        HStack {
                            Text(name).foregroundStyle(.orange)
                            Spacer()
                            Button("Remove") { Task { await model.setAutoload(name, on: false) } }
                        }
                    }
                }
            }
        }
    }

    private func rowView(_ row: LibraryRow) -> some View {
        let name = row.file.name
        let isLua = name.lowercased().hasSuffix(".lua")
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).font(.headline)
                    Text([row.version, ByteCountFormatter.string(fromByteCount: row.file.size, countStyle: .file)].filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if row.autoloadPosition > 0 { Text("#\(row.autoloadPosition)").font(.caption.monospacedDigit()).foregroundStyle(Theme.ok) }
            }
            HStack {
                Button(isLua ? "Lua" : "Load now") { Task { await model.load(name) } }
                    .buttonStyle(.borderedProminent)
                    .disabled(isLua || model.busy.contains(name))
                Toggle("Autoload", isOn: Binding(get: { row.autoloadPosition > 0 }, set: { on in Task { await model.setAutoload(name, on: on) } }))
                    .toggleStyle(.button)
                    .disabled(AutoloadFile.neverAutoload(name))
                Spacer()
                Button(role: .destructive) { confirmDelete = name } label: { Image(systemName: "trash") }
                    .buttonStyle(.borderless)
            }
        }
        .padding(.vertical, 4)
    }
}
