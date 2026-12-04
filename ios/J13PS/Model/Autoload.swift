// J13PS for iPhone — autoload.txt editor; same rules as state/autoload.js on the PS5.
// One payload file name per line, "!1000" waits 1000 ms, "@..." directives and "#"
// comments are kept as they are. elfldr and kernel exploits never go in the file.
import Foundation

struct AutoloadFile: Equatable, Sendable {
    enum Kind: Equatable, Sendable { case blank, comment, wait, directive, payload(String) }
    struct Line: Equatable, Sendable { var kind: Kind; var raw: String }

    var lines: [Line]

    init(text: String) {
        lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n").map { raw in
            let trimmed = raw.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty { return Line(kind: .blank, raw: raw) }
            if trimmed.hasPrefix("#") { return Line(kind: .comment, raw: raw) }
            if trimmed.hasPrefix("!") { return Line(kind: .wait, raw: raw) }
            if trimmed.hasPrefix("@") { return Line(kind: .directive, raw: raw) }
            return Line(kind: .payload(trimmed), raw: raw)
        }
    }

    static func neverAutoload(_ name: String) -> Bool {
        name.range(of: #"^(elfldr|umtx|lapse|kexp)[^/]*\.(elf|bin)$"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// The ELF loader and the agent itself: never unloaded, stopped or deleted from the phone
    /// (with Payload Manager they are ordinary lines of autoload.txt).
    static func essential(_ name: String) -> Bool {
        let lower = name.lowercased()
        return lower.contains("elfldr") || lower.contains("kstuff") || lower.contains("j13ps-agent")
    }

    /// The boot chain: never deleted from the phone.
    static func undeletable(_ name: String) -> Bool {
        let lower = name.lowercased()
        return lower.contains("elfldr") || lower.contains("kstuff") || lower.contains("j13ps-agent")
    }

    var order: [String] {
        lines.compactMap { if case .payload(let name) = $0.kind { return name } else { return nil } }
    }

    var text: String {
        var text = lines.map(\.raw).joined(separator: "\n")
        while text.contains("\n\n\n") { text = text.replacingOccurrences(of: "\n\n\n", with: "\n\n") }
        while text.hasPrefix("\n") { text.removeFirst() }
        return text.isEmpty || text.hasSuffix("\n") ? text : text + "\n"
    }

    mutating func add(_ name: String, waitMs: Int = 1000) throws {
        if Self.neverAutoload(name) { throw AgentError(message: "\(name) is loaded by the autoloader itself") }
        guard !order.contains(name) else { return }
        if let last = lines.last, last.kind == .blank { lines.removeLast() }
        if waitMs > 0 { lines.append(Line(kind: .wait, raw: "!\(waitMs)")) }
        lines.append(Line(kind: .payload(name), raw: name))
    }

    mutating func remove(_ name: String) {
        guard let index = lines.firstIndex(where: { $0.kind == .payload(name) }) else { return }
        lines.remove(at: index)
        if index > 0, lines[index - 1].kind == .wait { lines.remove(at: index - 1) }
    }

    /// Reorders payloads (each keeps the wait line right before it) to `newOrder`.
    mutating func reorder(_ newOrder: [String]) {
        var blocks: [String: [Line]] = [:]
        var pending: [Line] = []
        var names: [String] = []
        for line in lines {
            pending.append(line)
            if case .payload(let name) = line.kind { blocks[name] = pending; names.append(name); pending = [] }
        }
        let ordered = newOrder.filter { blocks[$0] != nil } + names.filter { !newOrder.contains($0) }
        lines = ordered.flatMap { blocks[$0] ?? [] } + pending
    }
}
