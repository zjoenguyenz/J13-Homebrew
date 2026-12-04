// J13PS for iPhone — connect to the PS5 and pair with J13PS Agent.
import SwiftUI

struct PS5View: View {
    @Environment(AppModel.self) private var model
    @State private var pin = ""
    @State private var working = false
    @State private var nightly = NightlyCheck.enabled
    /// The number pad has no return key: a Done button above it, a tap on Connect / Pair,
    /// or the sixth PIN digit closes it.
    @FocusState private var typing: Bool

    var body: some View {
        @Bindable var model = model
        NavigationStack {
            Form {
                Section {
                    connectionStatus
                    TextField("PS5 IP address, e.g. 192.168.1.50", text: $model.host)
                        .keyboardType(.numbersAndPunctuation)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($typing)
                        .submitLabel(.go)
                        .onSubmit { run { await model.connect() } }
                    HStack {
                        Button("Connect") { typing = false; run { await model.connect() } }
                        Spacer()
                        Button("Find PS5") { typing = false; run { await model.scan() } }
                    }
                    .disabled(working)
                } header: {
                    Text("PS5")
                } footer: {
                    if model.info == nil {
                        Text("Start J13PS Agent first: J13PS on the PS5 > Settings > Start agent, or let J13 boot start it. The iPhone must be on the same Wi-Fi.")
                    }
                }

                if let info = model.info {
                    Section("J13PS Agent") {
                        LabeledContent("Address", value: "\(info.address):\(info.port)")
                        LabeledContent("Version", value: info.version)
                        LabeledContent("Payload folder", value: info.dir)
                        LabeledContent("Paired", value: info.paired ? "Yes" : "No")
                    }
                    if !info.paired {
                        Section {
                            TextField("6-digit PIN", text: $pin)
                                .keyboardType(.numberPad)
                                .focused($typing)
                                .onChange(of: pin) { _, value in
                                    // The sixth digit pairs right away.
                                    if value.filter(\.isNumber).count == 6 && !working { pairNow() }
                                }
                            Button("Pair") { pairNow() }
                                .disabled(pin.filter(\.isNumber).count != 6 || working)
                        } header: {
                            Text("Pair this iPhone")
                        } footer: {
                            Text("The PIN is shown on the PS5 in J13PS > Settings > Phone app. When J13 boot started the agent, it is also in /data/j13ps-hb/agent-pin.txt (FTP). It changes every time the agent starts; pairing is kept.")
                        }
                    } else {
                        Section { Button("Unpair this iPhone", role: .destructive) { model.unpair() } }
                    }
                }

                // Always shown, so the settings are easy to find; they need a paired PS5 to work.
                SafeBootSection()

                if !model.connectionMessage.isEmpty {
                    Section { Text(model.connectionMessage).font(.callout) }
                }

                Section {
                    Toggle("Check for updates every night", isOn: $nightly)
                        .onChange(of: nightly) { _, on in
                            NightlyCheck.enabled = on
                            NightlyCheck.schedule()
                            if on { Task { _ = await NightlyCheck.requestPermission() } }
                        }
                } footer: {
                    Text("iOS wakes J13 in the background, usually overnight, and sends a notification when payloads have new versions.")
                }

                Section("About") {
                    LabeledContent("Catalogue", value: model.lastRefresh.map { $0.formatted(.relative(presentation: .named)) } ?? "not loaded")
                    Text("Payloads come from each project's own GitHub releases and the community payload catalogues.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .navigationTitle("PS5")
            .scrollDismissesKeyboard(.interactively)
            .toolbar {
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") { typing = false }
                }
            }
            .overlay { if working { ProgressView() } }
        }
    }

    /// One line that says at a glance whether the phone is talking to the PS5.
    private var connectionStatus: some View {
        let (text, color): (String, Color) = {
            guard let info = model.info else { return ("Not connected", .secondary) }
            return info.paired ? ("Connected · J13PS Agent \(info.version)", Theme.ok) : ("Connected · not paired yet", Theme.warn)
        }()
        return HStack(spacing: 8) {
            Circle().fill(color).frame(width: 10, height: 10)
            Text(text).font(.headline).foregroundStyle(color)
            Spacer()
            if working { ProgressView() }
        }
        .accessibilityElement(children: .combine)
    }

    private func pairNow() {
        typing = false
        let code = pin
        run { await model.pair(pin: code); pin = "" }
    }

    private func run(_ action: @escaping @MainActor () async -> Void) {
        working = true
        Task { await action(); working = false }
    }
}
