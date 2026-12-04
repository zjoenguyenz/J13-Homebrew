// J13PS home-screen widget: payloads running on the PS5 + one-tap load
// of pinned payloads. Talks to J13PS Agent directly (same AgentClient as
// the app). An unsigned IPA re-signed by Sideloadly carries no App Group,
// so the widget cannot read the app's pairing: it pairs ONCE on its own
// with the PS5 address + PIN entered in "Edit Widget", then keeps its
// token in its own keychain. The PIN is only used while no token exists.
import AppIntents
import Security
import SwiftUI
import WidgetKit

// MARK: - Widget keychain (its own service; the app's is separate)

enum WidgetKeychain {
    private static let service = "com.zjoenguyenz.j13ps.widget.agent"

    static func token(for host: String) -> String? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service,
                                    kSecAttrAccount as String: host,
                                    kSecReturnData as String: true]
        var out: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess,
              let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ token: String?, for host: String) {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service,
                                    kSecAttrAccount as String: host]
        SecItemDelete(query as CFDictionary)
        guard let token else { return }
        var add = query
        add[kSecValueData as String] = Data(token.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(add as CFDictionary, nil)
    }
}

// MARK: - Configuration ("Edit Widget")

struct J13PSWidgetConfig: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "J13PS"
    static let description = IntentDescription("Payloads running on your PS5, and one-tap load for pinned payloads.")

    @Parameter(title: "PS5 IP address")
    var host: String?

    @Parameter(title: "Pairing PIN (J13PS > Settings on the PS5)")
    var pin: String?

    init() {}
}

// MARK: - Quick load (interactive button)

struct LoadPayloadIntent: AppIntent {
    static let title: LocalizedStringResource = "Load payload"
    static let description = IntentDescription("Loads a payload on the PS5 through J13PS Agent.")
    static let isDiscoverable = false

    @Parameter(title: "PS5 IP address") var host: String
    @Parameter(title: "Payload") var name: String

    init() {}

    init(host: String, name: String) {
        self.host = host
        self.name = name
    }

    func perform() async throws -> some IntentResult {
        let client = AgentClient(host: host, token: WidgetKeychain.token(for: host))
        try await client.load(name: name)
        return .result()
    }
}

// MARK: - Timeline

struct J13PSEntry: TimelineEntry {
    enum State: Sendable {
        case notConfigured
        case needsPairing(String)
        case offline(String)
        case ok(running: [String], pins: [String])
    }

    let date: Date
    let host: String
    let state: State

    static let sample = J13PSEntry(date: .now, host: "192.168.1.50",
                                   state: .ok(running: ["ftpsrv.elf", "websrv.elf"],
                                              pins: ["ftpsrv.elf", "kstuff.elf", "shadowmount.elf"]))
}

struct J13PSProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> J13PSEntry { .sample }

    func snapshot(for configuration: J13PSWidgetConfig, in context: Context) async -> J13PSEntry {
        if context.isPreview { return .sample }
        return await Self.entry(for: configuration)
    }

    func timeline(for configuration: J13PSWidgetConfig, in context: Context) async -> Timeline<J13PSEntry> {
        let entry = await Self.entry(for: configuration)
        // iOS budgets widget refreshes; 15 min is the shortest that is
        // honoured reliably. A quick-load tap also reloads the widget.
        return Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(15 * 60)))
    }

    static func entry(for configuration: J13PSWidgetConfig) async -> J13PSEntry {
        let host = (configuration.host ?? "").trimmingCharacters(in: .whitespaces)
        guard !host.isEmpty else { return J13PSEntry(date: .now, host: "", state: .notConfigured) }

        var token = WidgetKeychain.token(for: host)
        if token == nil {
            let pin = (configuration.pin ?? "").filter(\.isNumber)
            guard !pin.isEmpty else {
                return J13PSEntry(date: .now, host: host,
                                  state: .needsPairing("Edit the widget and enter the PIN from J13PS > Settings"))
            }
            do {
                let fresh = try await AgentClient(host: host, token: nil).pair(pin: pin)
                WidgetKeychain.save(fresh, for: host)
                token = fresh
            } catch {
                return J13PSEntry(date: .now, host: host, state: .needsPairing(error.localizedDescription))
            }
        }

        let client = AgentClient(host: host, token: token)
        do {
            let running = try await client.running().map(\.name)
            let pins = (try? await client.names("/api/pins")) ?? []
            return J13PSEntry(date: .now, host: host, state: .ok(running: running, pins: pins))
        } catch let error as AgentError where error.message.contains("pair") {
            // Token no longer known to the agent: pair again with the PIN.
            WidgetKeychain.save(nil, for: host)
            return J13PSEntry(date: .now, host: host,
                              state: .needsPairing("Pairing expired: enter the current PIN from J13PS > Settings"))
        } catch {
            return J13PSEntry(date: .now, host: host, state: .offline(error.localizedDescription))
        }
    }
}

// MARK: - Views

struct J13PSWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: J13PSEntry

    var body: some View {
        content
            .containerBackground(for: .widget) {
                LinearGradient(colors: [Color(red: 0.05, green: 0.07, blue: 0.16),
                                        Color(red: 0.10, green: 0.14, blue: 0.32)],
                               startPoint: .topLeading, endPoint: .bottomTrailing)
            }
            .foregroundStyle(.white)
    }

    @ViewBuilder private var content: some View {
        switch entry.state {
        case .notConfigured:
            message(icon: "gearshape", title: "Set up J13PS",
                    text: "Touch and hold, then Edit Widget: enter the PS5's IP address and PIN.")
        case .needsPairing(let text):
            message(icon: "lock", title: "Pair with PS5", text: text)
        case .offline(let text):
            message(icon: "wifi.slash", title: "PS5 not reachable",
                    text: "\(entry.host): \(text)")
        case .ok(let running, let pins):
            switch family {
            case .systemSmall: small(running: running)
            case .systemLarge: wide(running: running, pins: pins, rows: 8, buttons: 6)
            default: wide(running: running, pins: pins, rows: 4, buttons: 3)
            }
        }
    }

    private func header(_ running: [String]) -> some View {
        HStack(spacing: 6) {
            Circle().fill(Color.green).frame(width: 8, height: 8)
            Text("PS5").font(.caption.bold())
            Spacer(minLength: 4)
            Text(entry.date, style: .time).font(.caption2).foregroundStyle(.white.opacity(0.6))
        }
    }

    private func small(running: [String]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            header(running)
            Text("\(running.count)").font(.system(size: 34, weight: .bold, design: .rounded))
            Text(running.count == 1 ? "payload running" : "payloads running")
                .font(.caption2).foregroundStyle(.white.opacity(0.7))
            ForEach(running.prefix(2), id: \.self) { name in
                Text(name).font(.caption2).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func wide(running: [String], pins: [String], rows: Int, buttons: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            header(running)
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Running (\(running.count))").font(.caption.bold()).foregroundStyle(.white.opacity(0.7))
                    if running.isEmpty {
                        Text("Nothing running").font(.caption).foregroundStyle(.white.opacity(0.5))
                    }
                    ForEach(running.prefix(rows), id: \.self) { name in
                        Label(name, systemImage: "bolt.fill").font(.caption).lineLimit(1)
                    }
                    if running.count > rows {
                        Text("+\(running.count - rows) more").font(.caption2).foregroundStyle(.white.opacity(0.5))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                VStack(alignment: .leading, spacing: 4) {
                    Text("Quick load").font(.caption.bold()).foregroundStyle(.white.opacity(0.7))
                    if pins.isEmpty {
                        Text("Pin payloads in J13PS").font(.caption).foregroundStyle(.white.opacity(0.5))
                    }
                    ForEach(pins.prefix(buttons), id: \.self) { name in
                        let isRunning = running.contains(name)
                        Button(intent: LoadPayloadIntent(host: entry.host, name: name)) {
                            HStack(spacing: 4) {
                                Image(systemName: isRunning ? "checkmark.circle.fill" : "play.circle.fill")
                                Text(name).lineLimit(1)
                            }
                            .font(.caption)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        .padding(.vertical, 3).padding(.horizontal, 6)
                        .background(Color.white.opacity(isRunning ? 0.08 : 0.16), in: Capsule())
                        .disabled(isRunning)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            Spacer(minLength: 0)
        }
    }

    private func message(icon: String, title: String, text: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: icon).font(.title3)
            Text(title).font(.headline)
            Text(text).font(.caption2).foregroundStyle(.white.opacity(0.7)).lineLimit(4)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Widget

struct J13PSPayloadWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "J13PSPayloads", intent: J13PSWidgetConfig.self,
                               provider: J13PSProvider()) { entry in
            J13PSWidgetView(entry: entry)
        }
        .configurationDisplayName("J13PS Payloads")
        .description("What is running on your PS5, and one-tap load for pinned payloads.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

@main
struct J13PSWidgetBundle: WidgetBundle {
    var body: some Widget {
        J13PSPayloadWidget()
    }
}
