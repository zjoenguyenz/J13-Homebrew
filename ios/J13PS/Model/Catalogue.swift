// J13PS for iPhone — the catalogue: the same built-in sources and community feeds as the
// PS5 app (Resources/catalogue-sources.json, exported by tools/export-sources.mjs),
// with the same file-picking rules as state/assets.js.
import Foundation

struct CatalogueSource: Codable, Sendable, Hashable {
    var id: String
    var name: String
    var repo: String?
    var category: String
    var description: String?
    var asset: String?
    var prerelease: Bool?
    var fwMin: Int?
    var fwMax: Int?
}

struct CatalogueFeed: Codable, Sendable, Hashable {
    var id: String
    var name: String
    var url: String
}

struct CatalogueConfig: Codable, Sendable {
    var categories: [String]
    var feeds: [CatalogueFeed]
    var sources: [CatalogueSource]

    static func bundled() -> CatalogueConfig {
        guard let url = Bundle.main.url(forResource: "catalogue-sources", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let config = try? JSONDecoder().decode(CatalogueConfig.self, from: data)
        else { return CatalogueConfig(categories: ["All"], feeds: [], sources: []) }
        return config
    }
}

struct ReleaseFile: Codable, Sendable, Hashable {
    var name: String
    var size: Int64?
    var url: String
    /// Publisher SHA-256 (64 lowercase hex) from GitHub's release-asset
    /// digest or a feed checksum; nil when the publisher gave none.
    var sha256: String? = nil

    static func sha256(from value: String?) -> String? {
        guard var hex = value?.trimmingCharacters(in: .whitespaces).lowercased() else { return nil }
        if hex.hasPrefix("sha256:") { hex.removeFirst(7) }
        let isHex = hex.count == 64 && hex.allSatisfy { $0.isHexDigit }
        return isHex ? hex : nil
    }
}

struct CatalogueItem: Codable, Sendable, Identifiable, Hashable {
    var id: String
    var name: String
    var category: String
    var summary: String
    var repo: String?
    var version: String
    var publishedAt: String
    var notes: String
    var file: ReleaseFile?
    var otherFiles: [ReleaseFile]
    var origin: String          // "GitHub" or the feed's name
    var error: String?
    var fwMin: Int? = nil       // firmware range the authors state, as 1360 for 13.60
    var fwMax: Int? = nil

    enum Compatibility { case yes, no, unknown }

    func compatibility(with console: Int?) -> Compatibility {
        guard let console, fwMin != nil || fwMax != nil else { return .unknown }
        if let fwMin, console < fwMin { return .no }
        if let fwMax, console > fwMax { return .no }
        return .yes
    }

    var firmwareText: String? {
        guard fwMin != nil || fwMax != nil else { return nil }
        return "\(Firmware.text(fwMin) ?? "?") – \(Firmware.text(fwMax) ?? "newer")"
    }

    /// The phone can install payloads (sent to the PS5 through the agent). Packages,
    /// app folders and archives are set up by the J13PS app on the PS5.
    var phoneInstallable: Bool { file.map { FileRules.isPayload($0.name) } ?? false }
}

enum Firmware {
    /// "13.60" -> 1360; also "13.6", "13600007", "FW 13.60".
    static func number(_ value: Any?) -> Int? {
        guard let value else { return nil }
        let text: String = String(describing: value).trimmingCharacters(in: .whitespaces)
        if text.range(of: #"^\d{7,8}$"#, options: .regularExpression) != nil, let whole = Int(text) {
            let major: Int = whole / 1_000_000
            let minor: Int = (whole / 10_000) % 100
            return major * 100 + minor
        }
        guard let match = text.range(of: #"\d{1,2}\.\d{1,2}"#, options: .regularExpression) else { return nil }
        let parts: [String] = text[match].split(separator: ".").map { String($0) }
        guard parts.count == 2, let major = Int(parts[0]) else { return nil }
        var minorText: String = parts[1]
        if minorText.count == 1 { minorText += "0" }
        let minor: Int = Int(minorText) ?? 0
        return major * 100 + minor
    }

    static func text(_ number: Int?) -> String? {
        guard let number else { return nil }
        return String(format: "%d.%02d", number / 100, number % 100)
    }

    private static func first(_ raw: [String: Any], _ keys: [String]) -> Any? {
        for key in keys { if let value = raw[key] { return value } }
        return nil
    }

    /// (min, max) from a feed entry's usual field spellings.
    static func range(in raw: [String: Any]) -> (Int?, Int?) {
        var low: Int? = number(first(raw, ["fw_min", "min_fw", "minFw", "fwMin", "firmware_min", "minFirmware"]))
        var high: Int? = number(first(raw, ["fw_max", "max_fw", "maxFw", "fwMax", "firmware_max", "maxFirmware"]))
        if low == nil, high == nil, let range = first(raw, ["fw", "firmware", "fw_range", "fwRange", "firmwares", "supported_fw"]) {
            if let list = range as? [Any] {
                let values: [Int] = list.compactMap { number($0) }
                low = values.min()
                high = values.max()
            } else {
                let text: String = String(describing: range)
                let parts: [String] = text.components(separatedBy: "-").map { $0.trimmingCharacters(in: .whitespaces) }
                low = number(parts.first)
                if parts.count > 1 { high = number(parts[1]) } else if !text.hasSuffix("+") { high = low }
            }
        }
        return (low, high)
    }
}

enum FileRules {
    static func kind(_ name: String) -> String {
        let n = name.lowercased()
        if n.hasSuffix(".pkg") || n.hasSuffix(".fpkg") { return "Package" }
        if n.hasSuffix(".elf") || n.hasSuffix(".bin") || n.hasSuffix(".lua") { return "Payload" }
        if n.hasSuffix(".ffpkg") || n.hasSuffix(".exfat") || n.hasSuffix(".ffpfs") || n.hasSuffix(".ffpfsc") { return "Homebrew image" }
        if n.hasSuffix(".zip") || n.hasSuffix(".7z") || n.hasSuffix(".rar") || n.hasSuffix(".tar") || n.hasSuffix(".tar.gz") || n.hasSuffix(".tgz") { return "Archive" }
        return "File"
    }

    static func isPayload(_ name: String) -> Bool { kind(name) == "Payload" }

    // NSRegularExpression is immutable and thread-safe once built.
    nonisolated(unsafe) private static let never = try! NSRegularExpression(
        pattern: #"(\.(sha\d*|md5|sig|asc|txt|md|json|exe|msi|dmg|appimage|deb|rpm|apk)$)|(^|[^a-z])(windows|win|win64|win32|x64|x86|mac|macos|osx|darwin|linux|posix|x86_64|aarch64|arm64|source|setup|installer|android|ios)([^a-z]|$)"#,
        options: [.caseInsensitive])

    static func score(_ name: String) -> Int {
        if never.firstMatch(in: name, range: NSRange(name.startIndex..., in: name)) != nil { return -1 }
        var score: Int
        switch kind(name) {
        case "Package": score = 50
        case "Payload": score = 45
        case "Homebrew image": score = 40
        case "Archive": score = 30
        default: return -1
        }
        let n = name.lowercased()
        if n.contains("ps5") { score += 20 }
        if n.contains("ps4") { score -= 30 }
        if n.contains("debug") || n.contains("test") || n.contains("symbols") { score -= 10 }
        return score
    }

    static func ranked(_ files: [ReleaseFile], pattern: String?) -> [ReleaseFile] {
        var only: NSRegularExpression? = nil
        if let pattern { only = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) }
        var scored: [(file: ReleaseFile, score: Int)] = []
        for file in files {
            if let only {
                let range = NSRange(file.name.startIndex..., in: file.name)
                if only.firstMatch(in: file.name, range: range) == nil { continue }
            }
            let value: Int = score(file.name)
            if value < 0 { continue }
            scored.append((file: file, score: value))
        }
        scored.sort { left, right in
            if left.score != right.score { return left.score > right.score }
            return left.file.name < right.file.name
        }
        return scored.map { $0.file }
    }
}

/// Reads community feeds and GitHub releases. Answers are cached with their ETag, so a
/// refresh usually costs nothing against GitHub's 60-requests-an-hour limit.
actor CatalogueFetcher {
    private struct Cached: Codable { var etag: String?; var body: Data }
    private var cache: [String: Cached] = [:]
    private let cacheURL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("j13ps-http-cache.json")

    init() {
        if let data = try? Data(contentsOf: cacheURL), let saved = try? JSONDecoder().decode([String: Cached].self, from: data) { cache = saved }
    }

    private func get(_ urlString: String, github: Bool) async throws -> Data {
        guard let url = URL(string: urlString) else { throw AgentError(message: "Bad URL \(urlString)") }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.setValue("J13PS-iOS", forHTTPHeaderField: "User-Agent")
        if github {
            request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
            request.setValue("2022-11-28", forHTTPHeaderField: "X-GitHub-Api-Version")
        }
        if let etag = cache[urlString]?.etag { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        let (data, response) = try await URLSession.shared.data(for: request)
        let http = response as? HTTPURLResponse
        let status = http?.statusCode ?? 0
        if status == 304, let cached = cache[urlString] { return cached.body }
        if status == 403 || status == 429 { throw AgentError(message: "GitHub rate limit reached, try again later") }
        if status == 404 { throw AgentError(message: "Not found") }
        guard (200..<300).contains(status) else { throw AgentError(message: "HTTP \(status)") }
        cache[urlString] = Cached(etag: http?.value(forHTTPHeaderField: "ETag"), body: data)
        if let encoded = try? JSONEncoder().encode(cache) { try? encoded.write(to: cacheURL, options: .atomic) }
        return data
    }

    // ---- feeds (ps5-payload-manager repository format, field names vary)
    func feedItems(_ feed: CatalogueFeed) async throws -> [CatalogueItem] {
        let data = try await get(feed.url, github: false)
        let json = try JSONSerialization.jsonObject(with: data)
        let list = (json as? [[String: Any]])
            ?? ((json as? [String: Any]).flatMap { ($0["payloads"] ?? $0["items"] ?? $0["entries"]) as? [[String: Any]] })
            ?? []
        func pick(_ object: [String: Any], _ keys: [String]) -> String? {
            for key in keys { if let value = object[key] as? String, !value.isEmpty { return value } }
            return nil
        }
        var seen = Set<String>()
        return list.compactMap { raw in
            guard let url = pick(raw, ["url", "download_url", "downloadUrl", "download", "browser_download_url", "link"]), url.hasPrefix("http") else { return nil }
            let fileName = pick(raw, ["filename", "file", "fileName", "asset"])
                ?? (URL(string: url)?.lastPathComponent.removingPercentEncoding ?? "payload.elf")
            let name = pick(raw, ["name", "title", "displayName"]) ?? fileName
            let repo = Self.repo(of: pick(raw, ["repo", "source", "source_url", "sourceUrl", "github", "homepage", "project"]) ?? "") ?? Self.repo(of: url)
            let id = Self.slug(repo.map { String($0.split(separator: "/").last ?? "") } ?? name)
            guard !seen.contains(id) else { return nil }
            seen.insert(id)
            let description = pick(raw, ["description", "desc", "summary"]) ?? ""
            let firmware = Firmware.range(in: raw)
            var item = CatalogueItem(id: id, name: name, category: Self.category(pick(raw, ["category", "type", "group"]) ?? "\(name) \(description)"),
                                 summary: description, repo: repo, version: pick(raw, ["version", "tag", "tag_name", "release"]) ?? "latest",
                                 publishedAt: pick(raw, ["updated", "last_updated", "lastUpdated", "date"]) ?? "", notes: description,
                                 file: ReleaseFile(name: fileName, size: nil, url: url,
                                                   sha256: ReleaseFile.sha256(from: pick(raw, ["checksum", "sha256", "digest"]))),
                                 otherFiles: [], origin: feed.name, error: nil)
            item.fwMin = firmware.0
            item.fwMax = firmware.1
            return item
        }
    }

    // ---- GitHub releases of one source
    func releaseItem(_ source: CatalogueSource) async -> CatalogueItem {
        var item = CatalogueItem(id: source.id, name: source.name, category: source.category, summary: source.description ?? "",
                                 repo: source.repo, version: "", publishedAt: "", notes: "", file: nil, otherFiles: [], origin: "GitHub", error: nil)
        item.fwMin = source.fwMin
        item.fwMax = source.fwMax
        guard let repo = source.repo else { return item }
        do {
            let data = try await get("https://api.github.com/repos/\(repo)/releases?per_page=5", github: true)
            let releases = (try JSONSerialization.jsonObject(with: data) as? [[String: Any]]) ?? []
            let usable = releases.filter { ($0["draft"] as? Bool) != true }
            guard let release = (source.prerelease == true ? usable.first : (usable.first { ($0["prerelease"] as? Bool) != true } ?? usable.first)) else {
                item.error = "No release yet"; return item
            }
            item.version = release["tag_name"] as? String ?? ""
            item.publishedAt = String((release["published_at"] as? String ?? "").prefix(10))
            item.notes = String((release["body"] as? String ?? "").prefix(2000))
            let files = ((release["assets"] as? [[String: Any]]) ?? []).compactMap { asset -> ReleaseFile? in
                guard let name = asset["name"] as? String, let url = asset["browser_download_url"] as? String else { return nil }
                return ReleaseFile(name: name, size: (asset["size"] as? NSNumber)?.int64Value, url: url,
                                   sha256: ReleaseFile.sha256(from: asset["digest"] as? String))
            }
            let ranked = FileRules.ranked(files, pattern: source.asset)
            item.file = ranked.first
            item.otherFiles = FileRules.ranked(files, pattern: nil)
            if item.file == nil { item.error = "No file for the PS5 in this release" }
        } catch {
            item.error = error.localizedDescription
        }
        return item
    }

    static func repo(of text: String) -> String? {
        guard let range = text.range(of: #"github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)"#, options: .regularExpression) else {
            return text.range(of: #"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$"#, options: .regularExpression) != nil ? text : nil
        }
        let parts = text[range].split(separator: "/")
        guard parts.count >= 3 else { return nil }
        return "\(parts[1])/\(parts[2])".replacingOccurrences(of: ".git", with: "")
    }

    static func slug(_ text: String) -> String {
        let lowered = text.lowercased().replacingOccurrences(of: #"\.(elf|bin|lua)$"#, with: "", options: .regularExpression)
        let dashed = lowered.replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
        let trimmed = dashed.trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        return trimmed.isEmpty ? "payload" : String(trimmed.prefix(40))
    }

    static func category(_ text: String) -> String {
        let map: [(String, String)] = [("kernel|enabler|hen|jailbreak|exploit", "Enabler"), ("loader|autoload", "Loader"),
                                       ("network|server|ftp|smb|http|web", "Network"), ("file|manager|explorer", "Files"),
                                       ("emul", "Emulators"), ("app|game|homebrew", "Apps")]
        for (pattern, category) in map where text.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil { return category }
        return "Tools"
    }
}
