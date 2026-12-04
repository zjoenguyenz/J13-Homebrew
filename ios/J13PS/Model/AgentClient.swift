// J13PS for iPhone — client for J13PS Agent (native/agent/j13ps-agent.c on the PS5).
// Plain HTTP on the home network, port 8891, "Authorization: Bearer <token>" after pairing.
import Foundation

struct AgentInfo: Codable, Equatable, Sendable {
    var app: String
    var version: String
    var port: Int
    var address: String
    var dir: String
    var firmware: String?
    var paired: Bool
}

struct PayloadFile: Codable, Identifiable, Hashable, Sendable {
    /// What the agent and autoload.txt call it: a file name, or a Payload Manager
    /// folder ("local/kstuff-ng", "repo/elfldr@e8cce5d1").
    var name: String
    var size: Int64
    var mtime: Int64
    var hasOld: Bool?
    /// The payload file itself (agent 0.5+); Payload Manager folders add kind/title/version from meta.json.
    var file: String?
    var kind: String?
    var title: String?
    var version: String?
    var id: String { name }
    var fileName: String { file ?? name }
    var displayName: String { (title?.isEmpty == false ? title : nil) ?? name }
}

struct RunningPayload: Codable, Hashable, Sendable {
    var pid: Int
    var name: String
    var file: String
}

struct BootProfile: Codable, Identifiable, Hashable, Sendable {
    var id: String
    var name: String
    var payloads: Int
}

struct BootResult: Codable, Sendable {
    struct Item: Codable, Sendable { var name: String; var ok: Bool; var error: String? }
    var results: [Item]
    var loaded: Int
    var failed: Int
}

private struct ItemsOf<T: Codable & Sendable>: Codable, Sendable { var items: [T] }

struct PayloadList: Codable, Sendable {
    var dir: String
    var layout: String?
    var items: [PayloadFile]
}

struct PayloadVersion: Codable, Hashable, Sendable {
    var version: String
    var source: String?
    var at: Double?
}

/// J13 boot (safe boot) as the agent reports it.
struct SafeBootStatus: Codable, Sendable, Equatable {
    var enabled: Bool
    var profile: String
    var phase: String
    var crashes: Int
    var suspect: String
    var safeMode: Bool
    var agentInFolder: Bool
    var limit: Int
}

struct RestoreResult: Codable, Sendable {
    var ok: Bool
    var restored: Int
    var skipped: Int
    var missingPayloads: [String]
}

struct AgentError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

struct AgentClient: Sendable {
    static let port = 8891
    let host: String
    let token: String?

    private var base: URL? { URL(string: "http://\(host):\(Self.port)") }

    private func send(_ path: String, method: String = "GET", body: Data? = nil,
                      contentType: String = "application/octet-stream", timeout: TimeInterval = 15) async throws -> Data {
        guard let url = base.flatMap({ URL(string: path, relativeTo: $0) }) else { throw AgentError(message: "Invalid PS5 address: \(host)") }
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = method
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.httpBody = body
            request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let message = (try? JSONDecoder().decode([String: String].self, from: data))?["error"] ?? "HTTP \(status)"
            throw AgentError(message: message)
        }
        return data
    }

    private static func query(_ name: String) -> String {
        "name=" + (name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? name)
    }

    func info(timeout: TimeInterval = 4) async throws -> AgentInfo {
        try JSONDecoder().decode(AgentInfo.self, from: try await send("/api/info", timeout: timeout))
    }

    func pair(pin: String) async throws -> String {
        let body = try JSONEncoder().encode(["pin": pin])
        let data = try await send("/api/pair", method: "POST", body: body, contentType: "application/json")
        guard let token = (try? JSONDecoder().decode([String: String].self, from: data))?["token"] else {
            throw AgentError(message: "The PS5 did not return a pairing token")
        }
        return token
    }

    func payloads() async throws -> PayloadList {
        try JSONDecoder().decode(PayloadList.self, from: try await send("/api/payloads"))
    }

    /// Returns the name the agent filed it under ("local/<name>" with Payload Manager).
    @discardableResult
    func upload(name: String, data: Data) async throws -> String {
        struct Uploaded: Decodable { var name: String }
        let reply = try await send("/api/payloads?\(Self.query(name))", method: "PUT", body: data, timeout: 120)
        return (try? JSONDecoder().decode(Uploaded.self, from: reply))?.name ?? name
    }

    func delete(name: String) async throws {
        _ = try await send("/api/payloads?\(Self.query(name))", method: "DELETE")
    }

    func load(name: String) async throws {
        _ = try await send("/api/load?\(Self.query(name))", method: "POST", body: Data(), timeout: 30)
    }

    func autoload() async throws -> String {
        String(decoding: try await send("/api/autoload"), as: UTF8.self)
    }

    func setAutoload(_ text: String) async throws {
        _ = try await send("/api/autoload", method: "PUT", body: Data(text.utf8), contentType: "text/plain")
    }

    func versions() async throws -> [String: PayloadVersion] {
        let data = try await send("/api/versions")
        return (try? JSONDecoder().decode([String: PayloadVersion].self, from: data)) ?? [:]
    }

    func running() async throws -> [RunningPayload] {
        try JSONDecoder().decode(ItemsOf<RunningPayload>.self, from: try await send("/api/running")).items
    }

    func stop(pid: Int) async throws {
        _ = try await send("/api/stop?pid=\(pid)", method: "POST", body: Data())
    }

    func rollback(name: String) async throws {
        _ = try await send("/api/rollback?\(Self.query(name))", method: "POST", body: Data())
    }

    func profiles() async throws -> [BootProfile] {
        try JSONDecoder().decode(ItemsOf<BootProfile>.self, from: try await send("/api/profiles")).items
    }

    func saveProfile(id: String, text: String) async throws {
        _ = try await send("/api/profile?id=\(id)", method: "PUT", body: Data(text.utf8), contentType: "text/plain")
    }

    func deleteProfile(id: String) async throws {
        _ = try await send("/api/profile?id=\(id)", method: "DELETE")
    }

    func boot(profile: String) async throws -> BootResult {
        try JSONDecoder().decode(BootResult.self, from: try await send("/api/boot?profile=\(profile)", method: "POST", body: Data(), timeout: 60))
    }

    func apply(profile: String) async throws {
        _ = try await send("/api/apply?profile=\(profile)", method: "POST", body: Data())
    }

    /// watch.txt / pins.txt: one payload name per line.
    func names(_ path: String) async throws -> [String] {
        String(decoding: try await send(path), as: UTF8.self).split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: " notify", with: "") }
            .filter { !$0.isEmpty && !$0.hasPrefix("#") }
    }

    func setNames(_ path: String, _ names: [String]) async throws {
        _ = try await send(path, method: "PUT", body: Data((names.joined(separator: "\n") + "\n").utf8), contentType: "text/plain")
    }

    func setVersions(_ versions: [String: PayloadVersion]) async throws {
        _ = try await send("/api/versions", method: "PUT", body: try JSONEncoder().encode(versions), contentType: "application/json")
    }

    // MARK: J13 safe boot

    func safeBoot() async throws -> SafeBootStatus {
        try JSONDecoder().decode(SafeBootStatus.self, from: try await send("/api/safe-boot"))
    }

    /// On: the current autoload.txt becomes the J13 boot list. Off: autoload.txt gets the list back.
    func setSafeBoot(_ on: Bool) async throws {
        if on { _ = try await send("/api/safe-boot?profile=autoload", method: "POST", body: Data()) }
        else { _ = try await send("/api/safe-boot", method: "DELETE") }
    }

    func leaveSafeMode() async throws {
        _ = try await send("/api/safe-boot/reset", method: "POST", body: Data())
    }

    // MARK: Backup / restore (configuration only: no PIN, no tokens, no payload files)

    func backup() async throws -> String {
        String(decoding: try await send("/api/backup"), as: UTF8.self)
    }

    func restore(_ text: String) async throws -> RestoreResult {
        let data = try await send("/api/restore", method: "POST", body: Data(text.utf8), contentType: "text/plain", timeout: 30)
        return try JSONDecoder().decode(RestoreResult.self, from: data)
    }
}
