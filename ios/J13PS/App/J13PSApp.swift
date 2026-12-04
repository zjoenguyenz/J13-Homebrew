// J13PS for iPhone — manage the payloads on a jailbroken PS5 through J13PS Agent.
import SwiftUI

@main
struct J13PSApp: App {
    @State private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .preferredColorScheme(.dark)
                .tint(Theme.accent)
        }
        .backgroundTask(.appRefresh(NightlyCheck.taskId)) { [model] in
            await model.backgroundCheck()
        }
    }
}

enum Theme {
    static let accent = Color(red: 0.49, green: 0.77, blue: 1.0)   // #7cc4ff, as on the PS5
    static let ok = Color(red: 0.29, green: 0.87, blue: 0.5)
    static let warn = Color(red: 0.98, green: 0.75, blue: 0.14)
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        TabView {
            StoreView()
                .tabItem { Label("Store", systemImage: "square.grid.2x2") }
            PayloadsView()
                .tabItem { Label("Payloads", systemImage: "shippingbox") }
            PS5View()
                .tabItem { Label("PS5", systemImage: "gamecontroller") }
        }
        .overlay(alignment: .bottom) { ToastView() }
        // Back in the app: what is on the PS5 may have changed (Payload Manager, the PS5 app).
        .onChange(of: scenePhase) { _, phase in
            if phase == .active && model.isPaired { Task { await model.reloadLibrary() } }
        }
        .task {
            NightlyCheck.schedule()
            if NightlyCheck.enabled { _ = await NightlyCheck.requestPermission() }
            if !model.host.isEmpty { await model.connect() }
            if model.items.isEmpty || (model.lastRefresh.map { Date().timeIntervalSince($0) > 6 * 3600 } ?? true) {
                await model.refreshCatalogue()
            }
        }
    }
}

struct ToastView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if !model.toast.isEmpty {
            Text(model.toast)
                .font(.callout)
                .padding(.horizontal, 16).padding(.vertical, 10)
                .background(.thinMaterial, in: Capsule())
                .padding(.horizontal, 16)
                .padding(.bottom, 110)   // above the floating tab bar
                .onTapGesture { model.toast = "" }
                .task(id: model.toast) {
                    try? await Task.sleep(for: .seconds(4))
                    model.toast = ""
                }
        }
    }
}
