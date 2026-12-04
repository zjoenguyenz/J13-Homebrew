// J13PS for iPhone — app state: the PS5 connection, the catalogue, the payload library.
import Foundation
import CryptoKit
import Observation
import Security

enum Keychain {
    private static let service = "com.zjoenguyenz.j13ps.agent"

    static func token(for host: String) -> String? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecAttrAccount as String: host, kSecReturnData as String: true]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ token: String?, for host: String) {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: host]
        SecItemDelete(query as CFDictionary)
        guard let token else { return }
        var add = query
        add[kSecValueData as String] = Data(token.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(add as CFDictionary, nil)
    }
}

struct LibraryRow: Identifiable, Hashable {
    var file: PayloadFile
    var autoloadPosition: Int   // 1-based, 0 = not in autoload.txt
    var version: String
    var id: String { file.name }
}

/// `managed`: a newer version exists of a payload Payload Manager installed from its repository (updated there, not by J13).
enum ItemStatus { case get, installed, update, managed, unavailable }

@MainActor
@Observable
final class AppModel {
    // Connection
    var host: String = UserDefaults.standard.string(forKey: "ps5Host") ?? ""
    var info: AgentInfo?
    var connectionMessage = ""
    var isPaired: Bool { info?.paired == true }

    // Catalogue
    let config = CatalogueConfig.bundled()
    var items: [CatalogueItem] = []
    var catalogueMessage = ""
    var refreshing = false
    var lastRefresh: Date? = UserDefaults.standard.object(forKey: "lastRefresh") as? Date
    var showOtherFirmwares = UserDefaults.standard.bool(forKey: "showOtherFirmwares") {
        didSet { UserDefaults.standard.set(showOtherFirmwares, forKey: "showOtherFirmwares") }
    }
    /// The PS5's firmware as 1360: from J13PS Agent once connected, else the last one seen.
    var consoleFirmware: Int? {
        Firmware.number(info?.firmware) ?? (UserDefaults.standard.object(forKey: "consoleFirmware") as? Int)
    }

    // Library on the PS5
    var payloadDir = ""
    var files: [PayloadFile] = []
    var autoload = AutoloadFile(text: "")
    var versions: [String: PayloadVersion] = [:]
    var busy: Set<String> = []     // payload or item ids being worked on
    var running: [RunningPayload] = []
    var profiles: [BootProfile] = []
    var watched: Set<String> = []
    var pinned: Set<String> = []
    var toast = ""

    private let fetcher = CatalogueFetcher()
    private let itemsURL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("catalogue.json")

    init() {
        if let data = try? Data(contentsOf: itemsURL), let saved = try? JSONDecoder().decode([CatalogueItem].self, from: data) { items = saved }
    }

    var client: AgentClient { AgentClient(host: host, token: Keychain.token(for: host)) }

    // MARK: connection

    func connect() async {
        host = host.trimmingCharacters(in: .whitespaces)
        UserDefaults.standard.set(host, forKey: "ps5Host")
        guard !host.isEmpty else { connectionMessage = "Enter the PS5's IP address"; return }
        do {
            info = try await client.info()
            if let fw = Firmware.number(info?.firmware) { UserDefaults.standard.set(fw, forKey: "consoleFirmware") }
            connectionMessage = isPaired ? "Connected to J13PS Agent \(info?.version ?? "")" : "Enter the PIN shown in J13PS > Settings on the PS5"
            if isPaired { await reloadLibrary() }
        } catch {
            info = nil
            connectionMessage = "No J13PS Agent at \(host): start it in J13PS > Settings on the PS5"
        }
    }

    func pair(pin: String) async {
        do {
            let token = try await AgentClient(host: host, token: nil).pair(pin: pin.filter(\.isNumber))
            Keychain.save(token, for: host)
            await connect()
        } catch {
            connectionMessage = error.localizedDescription
        }
    }

    func unpair() {
        Keychain.save(nil, for: host)
        info = nil
        files = []
        connectionMessage = "Unpaired"
    }

    /// Finds J13PS Agent on the phone's Wi-Fi network (/24).
    func scan() async {
        guard let prefix = LocalNetwork.ipv4Prefix() else { connectionMessage = "Connect the iPhone to the same Wi-Fi as the PS5"; return }
        connectionMessage = "Looking for the PS5 on \(prefix).x ..."
        let found = await withTaskGroup(of: String?.self) { group -> String? in
            for last in 1...254 {
                group.addTask {
                    let candidate = "\(prefix).\(last)"
                    if let info = try? await AgentClient(host: candidate, token: nil).info(timeout: 1.5), info.app == "j13ps-agent" { return candidate }
                    return nil
                }
            }
            for await result in group { if let result { group.cancelAll(); return result } }
            return nil
        }
        if let found { host = found; await connect() } else { connectionMessage = "No PS5 found. Is J13PS Agent running?" }
    }

    // MARK: library

    func reloadLibrary() async {
        do {
            let list = try await client.payloads()
            payloadDir = list.dir
            files = list.items
            autoload = AutoloadFile(text: try await client.autoload())
            versions = try await client.versions()
            running = (try? await client.running()) ?? []
            profiles = (try? await client.profiles()) ?? []
            watched = Set((try? await client.names("/api/watch")) ?? [])
            pinned = Set((try? await client.names("/api/pins")) ?? [])
            UserDefaults.standard.set(try? JSONEncoder().encode(versions), forKey: "lastVersions")
            UserDefaults.standard.set(Dictionary(files.map { ($0.fileName, $0.name) }, uniquingKeysWith: { first, _ in first }), forKey: "lastFileNames")
        } catch {
            toast = error.localizedDescription
        }
    }

    var rows: [LibraryRow] {
        let order = autoload.order
        let rows: [LibraryRow] = files.map { file in
            LibraryRow(file: file, autoloadPosition: (order.firstIndex(of: file.name) ?? -1) + 1, version: versions[file.name]?.version ?? file.version ?? "")
        }
        return rows.sorted { left, right in
            let leftPin: Bool = pinned.contains(left.file.name), rightPin: Bool = pinned.contains(right.file.name)
            if leftPin != rightPin { return leftPin }
            let leftAuto: Int = left.autoloadPosition == 0 ? Int.max : left.autoloadPosition
            let rightAuto: Int = right.autoloadPosition == 0 ? Int.max : right.autoloadPosition
            if leftAuto != rightAuto { return leftAuto < rightAuto }
            return left.file.name < right.file.name
        }
    }

    var missingAutoload: [String] {
        let present = Set(files.map(\.name))
        return autoload.order.filter { !present.contains($0) }
    }

    func load(_ name: String) async {
        busy.insert(name); defer { busy.remove(name) }
        do { try await client.load(name: name); toast = "\(name) sent to the ELF loader" } catch { toast = error.localizedDescription }
    }

    func setAutoload(_ name: String, on: Bool) async {
        var edited = autoload
        do {
            if on { try edited.add(name) } else { edited.remove(name) }
            try await client.setAutoload(edited.text)
            autoload = edited
        } catch { toast = error.localizedDescription }
    }

    func reorderAutoload(_ order: [String]) async {
        var edited = autoload
        edited.reorder(order)
        do { try await client.setAutoload(edited.text); autoload = edited } catch { toast = error.localizedDescription }
    }

    func delete(_ name: String) async {
        do {
            if autoload.order.contains(name) { await setAutoload(name, on: false) }
            try await client.delete(name: name)
            versions[name] = nil
            try? await client.setVersions(versions)
            files.removeAll { $0.name == name }
            toast = "\(name) deleted"
        } catch { toast = error.localizedDescription }
    }

    func runningProcess(_ name: String) -> RunningPayload? { running.first { $0.file == name } }

    func stop(_ name: String) async {
        guard let process = runningProcess(name) else { return }
        do { try await client.stop(pid: process.pid); toast = "\(name) stopped"; running = (try? await client.running()) ?? running }
        catch { toast = error.localizedDescription }
    }

    func rollback(_ name: String) async {
        do { try await client.rollback(name: name); toast = "\(name) is back to the previous version"; await reloadLibrary() }
        catch { toast = error.localizedDescription }
    }

    func setWatched(_ name: String, on: Bool) async {
        var next = watched
        if on { next.insert(name) } else { next.remove(name) }
        do { try await client.setNames("/api/watch", next.sorted()); watched = next; toast = on ? "J13PS Agent reloads \(name) if it stops" : "\(name) is not watched" }
        catch { toast = error.localizedDescription }
    }

    func setPinned(_ name: String, on: Bool) async {
        var next = pinned
        if on { next.insert(name) } else { next.remove(name) }
        do { try await client.setNames("/api/pins", next.sorted()); pinned = next } catch { toast = error.localizedDescription }
    }

    // MARK: boot profiles

    func runProfile(_ id: String, name: String) async {
        busy.insert("profile:" + id); defer { busy.remove("profile:" + id) }
        do {
            let result = try await client.boot(profile: id)
            let failed = result.results.filter { !$0.ok }.map(\.name)
            toast = "\(name): \(result.loaded) loaded" + (failed.isEmpty ? "" : ", failed: " + failed.joined(separator: ", "))
            running = (try? await client.running()) ?? running
        } catch { toast = error.localizedDescription }
    }

    func applyProfile(_ profile: BootProfile) async {
        do { try await client.apply(profile: profile.id); toast = "\(profile.name) is now the boot list"; await reloadLibrary() }
        catch { toast = error.localizedDescription }
    }

    func saveCurrentAutoload(as name: String) async {
        let id = String(name.lowercased().map { $0.isLetter || $0.isNumber ? $0 : "-" }.prefix(24))
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        guard !id.isEmpty, id != "autoload" else { toast = "Choose another name"; return }
        let kept: [AutoloadFile.Line] = autoload.lines.filter { (line: AutoloadFile.Line) -> Bool in line.kind != .comment }
        let body: String = kept.map { $0.raw }.joined(separator: "\n")
        do { try await client.saveProfile(id: id, text: "# \(name)\n" + body); profiles = (try? await client.profiles()) ?? profiles; toast = "Saved \(name)" }
        catch { toast = error.localizedDescription }
    }

    func deleteProfile(_ profile: BootProfile) async {
        do { try await client.deleteProfile(id: profile.id); profiles.removeAll { $0.id == profile.id } } catch { toast = error.localizedDescription }
    }

    // MARK: catalogue

    func status(of item: CatalogueItem) -> ItemStatus {
        guard let file = item.file, item.phoneInstallable else { return .unavailable }
        // Matched by file name: with Payload Manager the payload is filed as "local/<name>".
        let byFile: [String: String] = files.isEmpty
            ? (UserDefaults.standard.dictionary(forKey: "lastFileNames") as? [String: String] ?? [:])
            : Dictionary(files.map { ($0.fileName, $0.name) }, uniquingKeysWith: { first, _ in first })
        guard let name = byFile[file.name] else { return .get }
        var known = versions
        if known.isEmpty, let data = UserDefaults.standard.data(forKey: "lastVersions"),
           let saved = try? JSONDecoder().decode([String: PayloadVersion].self, from: data) { known = saved }
        // J13's own record first, else the version Payload Manager wrote in the folder's meta.json.
        let have = known[name]?.version ?? files.first { $0.name == name }?.version ?? ""
        if Self.sameVersion(have, item.version) { return .installed }
        return name.hasPrefix("repo/") ? .managed : .update
    }

    /// "v0.28" == "0.28", case-insensitive.
    static func sameVersion(_ a: String, _ b: String) -> Bool {
        func norm(_ s: String) -> String {
            var t = s.trimmingCharacters(in: .whitespaces).lowercased()
            if t.hasPrefix("v") { t.removeFirst() }
            return t
        }
        return !a.isEmpty && norm(a) == norm(b)
    }

    func installedVersion(of item: CatalogueItem) -> String? {
        guard let file = item.file, let found = files.first(where: { $0.fileName == file.name }) else { return nil }
        return versions[found.name]?.version ?? found.version
    }

    /// A payload Payload Manager installed from its repository: J13 does not put a second copy next to it.
    func managedByPayloadManager(_ item: CatalogueItem) -> Bool {
        guard let file = item.file else { return false }
        return files.contains { $0.fileName == file.name && $0.kind == "repo" }
    }

    var updates: [CatalogueItem] {
        items.filter { status(of: $0) == .update && $0.compatibility(with: consoleFirmware) != .no && !managedByPayloadManager($0) }
    }

    func updateAll() async {
        let list = updates
        for item in list { await install(item, loadAfter: false) }
        toast = list.isEmpty ? "Everything is up to date" : "\(list.count) payload(s) updated"
    }

    /// The Store's refresh: the catalogues and what is on the PS5 now (so statuses follow the console).
    func refreshAll() async {
        if isPaired { await reloadLibrary() }
        await refreshCatalogue()
    }

    func refreshCatalogue() async {
        guard !refreshing else { return }
        refreshing = true; defer { refreshing = false }
        catalogueMessage = "Reading catalogues..."
        var byId: [String: CatalogueItem] = [:]
        var feedRepos: [String: CatalogueItem] = [:]
        for feed in config.feeds {
            if let list = try? await fetcher.feedItems(feed) {
                for item in list {
                    if let repo = item.repo?.lowercased() {
                        if feedRepos[repo] == nil { feedRepos[repo] = item }   // first feed wins for a repository
                    } else if byId[item.id] == nil {
                        byId[item.id] = item                                     // feed entries hosted outside GitHub
                    }
                }
            }
        }
        catalogueMessage = "Checking GitHub..."
        var result: [CatalogueItem] = []
        for source in config.sources {
            if let repo = source.repo?.lowercased(), var fromFeed = feedRepos.removeValue(forKey: repo) {
                fromFeed.id = source.id; fromFeed.name = source.name; fromFeed.category = source.category
                if fromFeed.fwMin == nil && fromFeed.fwMax == nil { fromFeed.fwMin = source.fwMin; fromFeed.fwMax = source.fwMax }
                if let text = source.description, !text.isEmpty { fromFeed.summary = text }
                result.append(fromFeed)
            } else {
                result.append(await fetcher.releaseItem(source))
            }
        }
        let known = Set(result.map(\.id))
        result += (Array(feedRepos.values) + Array(byId.values)).filter { !known.contains($0.id) }.sorted { $0.name.lowercased() < $1.name.lowercased() }
        items = result
        lastRefresh = Date()
        UserDefaults.standard.set(lastRefresh, forKey: "lastRefresh")
        if let data = try? JSONEncoder().encode(result) {
            try? FileManager.default.createDirectory(at: itemsURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: itemsURL, options: .atomic)
        }
        catalogueMessage = "\(result.count) projects"
    }

    /// Downloads the payload on the phone and sends it to the PS5 (optionally loads it).
    func install(_ item: CatalogueItem, loadAfter: Bool) async {
        guard let file = item.file, item.phoneInstallable else { toast = "Install this one from the J13PS app on the PS5"; return }
        guard isPaired else { toast = "Pair with the PS5 first"; return }
        if managedByPayloadManager(item) { toast = "\(item.name) is managed by Payload Manager: update it there"; return }
        busy.insert(item.id); defer { busy.remove(item.id) }
        do {
            toast = "Downloading \(file.name)..."
            guard let url = URL(string: file.url) else { throw AgentError(message: "Bad download link") }
            let (data, response) = try await URLSession.shared.data(from: url)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard (200..<300).contains(status), !data.isEmpty else { throw AgentError(message: "Download failed (HTTP \(status))") }
            if let size = file.size, size > 0, Int64(data.count) != size { throw AgentError(message: "Download incomplete") }
            if data.prefix(15).range(of: Data("<!DOCTYPE".utf8)) != nil || data.prefix(6).range(of: Data("<html".utf8)) != nil {
                throw AgentError(message: "The link returned a web page, not a payload")
            }
            // Integrity: the publisher's SHA-256 when known; a .elf payload must start with \u{7F}ELF (.bin is not checked:
            // some loaders take raw payloads under that extension).
            if let expected = file.sha256 {
                let actual = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
                guard actual == expected else { throw AgentError(message: "The file does not match the publisher's SHA-256, so it was not sent") }
            }
            let lowerName = file.name.lowercased()
            if lowerName.hasSuffix(".elf"),
               Array(data.prefix(4)) != [0x7F, 0x45, 0x4C, 0x46] {
                throw AgentError(message: "\(file.name) is not an ELF payload (damaged download?)")
            }
            toast = "Sending to the PS5..."
            let fileName = file.name.replacingOccurrences(of: "[^A-Za-z0-9._ ()+-]", with: "_", options: .regularExpression)
            let name = try await client.upload(name: fileName, data: data)
            versions = (try? await client.versions()) ?? versions
            versions[name] = PayloadVersion(version: item.version, source: item.id, at: Date().timeIntervalSince1970 * 1000)
            try await client.setVersions(versions)
            if loadAfter { try await client.load(name: name) }
            await reloadLibrary()
            let check = file.sha256 == nil ? "" : " (SHA-256 verified)"
            toast = loadAfter ? "\(name) installed and loaded\(check)" : "\(name) installed\(check)"
        } catch {
            toast = error.localizedDescription
        }
    }
}

enum LocalNetwork {
    /// "192.168.1" for a phone at 192.168.1.23 on Wi-Fi (en0).
    static func ipv4Prefix() -> String? {
        var addresses: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&addresses) == 0, let first = addresses else { return nil }
        defer { freeifaddrs(addresses) }
        for pointer in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let interface = pointer.pointee
            guard let address = interface.ifa_addr, address.pointee.sa_family == UInt8(AF_INET),
                  String(cString: interface.ifa_name) == "en0" else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(address, socklen_t(address.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
                let ip = String(cString: host)
                let parts = ip.split(separator: ".")
                if parts.count == 4 { return parts.prefix(3).joined(separator: ".") }
            }
        }
        return nil
    }
}
