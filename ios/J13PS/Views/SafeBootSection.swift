// J13PS for iPhone — J13 safe boot and configuration backup (Settings on the PS5 tab).
import SwiftUI
import UniformTypeIdentifiers

/// A plain-text backup file for the Files app.
struct BackupDocument: FileDocument {
    static let readableContentTypes: [UTType] = [.plainText]
    var text: String

    init(text: String) { self.text = text }

    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        text = String(decoding: data, as: UTF8.self)
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: Data(text.utf8))
    }
}

struct SafeBootSection: View {
    @Environment(AppModel.self) private var model
    @State private var status: SafeBootStatus?
    @State private var message = ""
    @State private var busy = false
    @State private var exportDoc: BackupDocument?
    @State private var exporting = false
    @State private var importing = false

    var body: some View {
        Section {
            if let status {
                if status.safeMode {
                    Label("Safe mode: the boot list was skipped after \(status.crashes) unfinished boots"
                          + (status.suspect.isEmpty ? "." : ". Last payload loading: \(status.suspect)."),
                          systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                    Button("Leave safe mode") { act { try await model.client.leaveSafeMode(); return "Safe mode cleared: the next boot loads the list again" } }
                }
                Toggle("J13 boot (safe boot)", isOn: Binding(
                    get: { status.enabled },
                    set: { on in act { try await model.client.setSafeBoot(on); return on ? "J13 boot on" : "J13 boot off: autoload.txt has the list again" } }))
                if status.enabled {
                    LabeledContent("Last boot", value: status.crashes > 0 ? "\(status.phase), \(status.crashes) unfinished" : status.phase)
                }
            } else {
                Text(model.isPaired ? "J13PS Agent 0.4 or newer is needed on the PS5 for J13 boot." : "Connect to the PS5 and pair this iPhone above to use J13 boot and backups.")
                    .foregroundStyle(.secondary)
            }
        } header: {
            Text("Safe boot")
        } footer: {
            Text("With J13 boot on, the agent loads your boot list itself. If the PS5 hangs or crashes while booting \(status?.limit ?? 2) times in a row, the next boot loads nothing and names the payload it was loading. Turn it on the first time while J13PS is open on the PS5.")
        }

        Section {
            Button("Back up settings to Files") {
                act { exportDoc = BackupDocument(text: try await model.client.backup()); exporting = true; return "" }
            }
            .disabled(!model.isPaired)
            Button("Restore from a backup file") { importing = true }
                .disabled(!model.isPaired)
            if !message.isEmpty { Text(message).font(.callout) }
        } header: {
            Text("Backup")
        } footer: {
            Text("autoload.txt, boot profiles, pins, keep-running, versions and the J13 boot setting. Never the pairing PIN or payload files. The PS5 keeps its current settings before a restore.")
        }
        .disabled(busy)
        .task(id: model.isPaired) { await reload() }
        .fileExporter(isPresented: $exporting, document: exportDoc, contentType: .plainText,
                      defaultFilename: "j13ps-backup-\(Date().formatted(.iso8601.year().month().day()))") { result in
            if case .failure(let error) = result { message = error.localizedDescription } else { message = "Backup saved" }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.plainText, .text]) { result in
            switch result {
            case .failure(let error): message = error.localizedDescription
            case .success(let url):
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                guard let text = try? String(contentsOf: url, encoding: .utf8) else { message = "Cannot read that file"; return }
                act {
                    let result = try await model.client.restore(text)
                    return "Restored \(result.restored) files" + (result.missingPayloads.isEmpty ? "" : ". Missing payloads: \(result.missingPayloads.joined(separator: ", "))")
                }
            }
        }
    }

    private func reload() async {
        guard model.isPaired else { status = nil; return }
        status = try? await model.client.safeBoot()
    }

    private func act(_ work: @escaping @MainActor () async throws -> String) {
        busy = true
        Task {
            do { let text = try await work(); if !text.isEmpty { message = text } }
            catch { message = error.localizedDescription }
            await reload()
            busy = false
        }
    }
}
