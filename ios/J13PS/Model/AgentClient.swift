// J13PS for iPhone — client for J13PS Agent (native/agent/j13ps-agent.c on the PS5).
// Plain HTTP on the home network, port 8891, "Authorization: Bearer <token>" after pairing.
import Foundation

struct AgentInfo: Codable, Equatable, Sendable {
    var app: String
    var version: String
    var port: Int
    var address: String
    var dir: String
    var paired: Bool
}

struct PayloadFile: Codable, Identifiable, Hashable, Sendable {
    var name: String
    var size: Int64
    var mtime: Int64
    var id: String { name }
}

struct PayloadList: Codable, Sendable {
    var dir: String
    var items: [PayloadFile]
}

struct PayloadVersion: Codable, Hashable, Sendable {
    var version: String
    var source: String?
    var at: Double?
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

    func upload(name: String, data: Data) async throws {
        _ = try await send("/api/payloads?\(Self.query(name))", method: "PUT", body: data, timeout: 120)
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

    func setVersions(_ versions: [String: PayloadVersion]) async throws {
        _ = try await send("/api/versions", method: "PUT", body: try JSONEncoder().encode(versions), contentType: "application/json")
    }
}
