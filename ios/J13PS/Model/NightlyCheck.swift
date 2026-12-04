// J13PS for iPhone — the nightly update check: iOS wakes the app in the background
// (BGAppRefreshTask, around 3 am when iOS allows it), the catalogue is read again, and
// a notification lists the payloads that have a newer version, with their release notes.
// Tapping it opens the app; "Update all" in the Store tab installs them.
import BackgroundTasks
import Foundation
import UserNotifications

enum NightlyCheck {
    static let taskId = "com.zjoenguyenz.j13ps.refresh"

    static var enabled: Bool {
        get { UserDefaults.standard.object(forKey: "nightlyCheck") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "nightlyCheck") }
    }

    /// Asks iOS to wake the app after the next 3 am.
    static func schedule() {
        guard enabled else { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: taskId); return }
        let request = BGAppRefreshTaskRequest(identifier: taskId)
        var calendar = Calendar.current
        calendar.timeZone = .current
        let now = Date()
        var next = calendar.date(bySettingHour: 3, minute: 0, second: 0, of: now) ?? now.addingTimeInterval(6 * 3600)
        if next <= now { next = calendar.date(byAdding: .day, value: 1, to: next) ?? now.addingTimeInterval(24 * 3600) }
        request.earliestBeginDate = next
        try? BGTaskScheduler.shared.submit(request)
    }

    static func requestPermission() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    }

    /// Posts one notification for the updates found (none when there are none).
    static func notify(_ updates: [CatalogueItem]) async {
        guard !updates.isEmpty else { return }
        let content = UNMutableNotificationContent()
        content.title = updates.count == 1 ? "\(updates[0].name) \(updates[0].version) is out" : "\(updates.count) payload updates for your PS5"
        let lines: [String] = updates.prefix(4).map { item in
            let note: String = item.notes.split(separator: "\n").map { String($0).trimmingCharacters(in: .whitespaces) }
                .first { !$0.isEmpty && !$0.hasPrefix("#") } ?? ""
            return note.isEmpty ? "\(item.name) \(item.version)" : "\(item.name) \(item.version): \(note.prefix(80))"
        }
        content.body = lines.joined(separator: "\n") + (updates.count > 4 ? "\n+\(updates.count - 4) more" : "")
        content.sound = .default
        let request = UNNotificationRequest(identifier: "j13ps-updates", content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
    }
}

extension AppModel {
    /// Runs in the background task: refresh the catalogue, compare with the PS5's payloads
    /// (live when the agent answers, else the list saved at the last connection).
    func backgroundCheck() async {
        NightlyCheck.schedule()
        if !host.isEmpty, (try? await client.info(timeout: 3)) != nil { await reloadLibrary() }
        // Safe mode on the PS5 is worth a notification of its own (once per suspect).
        if !host.isEmpty, let boot = try? await client.safeBoot(), boot.safeMode {
            let key = "safe:\(boot.crashes):\(boot.suspect)"
            if key != UserDefaults.standard.string(forKey: "lastSafeModeNotice") {
                UserDefaults.standard.set(key, forKey: "lastSafeModeNotice")
                let content = UNMutableNotificationContent()
                content.title = "PS5 started in safe mode"
                content.body = boot.suspect.isEmpty ? "The boot list was skipped after \(boot.crashes) unfinished boots." : "The boot list was skipped. Last payload loading: \(boot.suspect)."
                content.sound = .default
                try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "j13ps-safe-mode", content: content, trigger: nil))
            }
        }
        await refreshCatalogue()
        let found = updates
        let key = found.map { "\($0.id)@\($0.version)" }.sorted().joined(separator: ",")
        if key != UserDefaults.standard.string(forKey: "lastNotifiedUpdates") {
            UserDefaults.standard.set(key, forKey: "lastNotifiedUpdates")
            await NightlyCheck.notify(found)
        }
    }
}
