// J13PS for iPhone — the payloads on the PS5: load now, autoload order, delete.
import SwiftUI

struct PayloadsView: View {
    @Environment(AppModel.self) private var model
    @State private var confirmDelete: String?
    @State private var confirmStop: String?
    @State private var newProfileName = ""
    @State private var askingProfileName = false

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
            .confirmationDialog("Stop \(confirmStop ?? "")?", isPresented: Binding(get: { confirmStop != nil }, set: { if !$0 { confirmStop = nil } }),
                                titleVisibility: .visible) {
                Button("Stop payload", role: .destructive) {
                    if let name = confirmStop { Task { await model.stop(name) } }
                    confirmStop = nil
                }
            } message: {
                Text("The payload ends now. It loads again at the next boot if it is in autoload.")
            }
            .alert("Save the autoload list as", isPresented: $askingProfileName) {
                TextField("Name, e.g. Game", text: $newProfileName)
                Button("Save") { let name = newProfileName; newProfileName = ""; Task { await model.saveCurrentAutoload(as: name) } }
                Button("Cancel", role: .cancel) { newProfileName = "" }
            }
            .confirmationDialog("Delete \(confirmDelete ?? "")?", isPresented: Binding(get: { confirmDelete != nil }, set: { if !$0 { confirmDelete = nil } }),
                                titleVisibility: .visible) {
                Button("Delete from the PS5", role: .destructive) {
                    if let name = confirmDelete { Task { await model.delete(name) } }
                    confirmDelete = nil
                }
            } message: {
                Text("The payload is removed from the PS5 (with Payload Manager: its whole folder) and from autoload.txt. This cannot be undone; get it again from the Store or Payload Manager.")
            }
        }
    }

    private var list: some View {
        let rows = model.rows
        let auto = rows.filter { $0.autoloadPosition > 0 }
        let manual = rows.filter { $0.autoloadPosition == 0 }
        return List {
            Section {
                Button {
                    Task { await model.runProfile("autoload", name: "Autoload list") }
                } label: {
                    Label("Load the autoload list now", systemImage: "play.circle.fill")
                }
                .disabled(model.busy.contains("profile:autoload"))
                ForEach(model.profiles) { profile in
                    HStack {
                        VStack(alignment: .leading) {
                            Text(profile.name).font(.headline)
                            Text("\(profile.payloads) payloads").font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button("Load") { Task { await model.runProfile(profile.id, name: profile.name) } }
                            .buttonStyle(.borderedProminent)
                            .disabled(model.busy.contains("profile:" + profile.id))
                        Menu {
                            if profile.id != "j13-boot" {   // J13 boot's own list: never the whole autoload.txt
                                Button("Boot with this set") { Task { await model.applyProfile(profile) } }
                            }
                            Button("Delete", role: .destructive) { Task { await model.deleteProfile(profile) } }
                        } label: { Image(systemName: "ellipsis.circle") }
                    }
                }
                Button { askingProfileName = true } label: { Label("Save the autoload list as a profile", systemImage: "plus") }
            } header: {
                Text("Boot profiles")
            } footer: {
                Text("Load runs a set now, in order. \"Boot with this set\" makes it the autoload list (the old list is kept as autoload.txt.bak).")
            }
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
        let isLua = row.file.fileName.lowercased().hasSuffix(".lua")
        let essential = AutoloadFile.essential(name)
        let process = model.runningProcess(name)
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.file.displayName).font(.headline)
                    Text([row.file.displayName == name ? "" : name, row.version, ByteCountFormatter.string(fromByteCount: row.file.size, countStyle: .file)].filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if model.pinned.contains(name) { Image(systemName: "pin.fill").foregroundStyle(Theme.accent) }
                if process != nil { Text("running").font(.caption).foregroundStyle(Theme.ok) }
                if row.autoloadPosition > 0 { Text("#\(row.autoloadPosition)").font(.caption.monospacedDigit()).foregroundStyle(Theme.ok) }
            }
            HStack {
                if process != nil {
                    Button("Stop", role: .destructive) { confirmStop = name }
                        .buttonStyle(.bordered)
                } else {
                    Button(isLua ? "Lua" : "Load now") { Task { await model.load(name) } }
                        .buttonStyle(.borderedProminent)
                        .disabled(isLua || essential || model.busy.contains(name))
                }
                Toggle("Autoload", isOn: Binding(get: { row.autoloadPosition > 0 }, set: { on in Task { await model.setAutoload(name, on: on) } }))
                    .toggleStyle(.button)
                    .disabled(AutoloadFile.neverAutoload(name) || essential)
                Spacer()
                Menu {
                    Button(model.pinned.contains(name) ? "Unpin" : "Pin to top") { Task { await model.setPinned(name, on: !model.pinned.contains(name)) } }
                    Button(model.watched.contains(name) ? "Keep running: turn off" : "Keep running (reload if it stops)") {
                        Task { await model.setWatched(name, on: !model.watched.contains(name)) }
                    }
                    if row.file.hasOld == true {
                        Button("Roll back to the previous version") { Task { await model.rollback(name) } }
                    }
                    if !AutoloadFile.undeletable(name) {
                        Button("Delete", role: .destructive) { confirmDelete = name }
                    }
                } label: { Image(systemName: "ellipsis.circle").font(.title3) }
            }
        }
        .padding(.vertical, 4)
        .swipeActions(edge: .trailing) {
            if !AutoloadFile.undeletable(name) {
                Button("Delete", role: .destructive) { confirmDelete = name }
            }
        }
    }
}
