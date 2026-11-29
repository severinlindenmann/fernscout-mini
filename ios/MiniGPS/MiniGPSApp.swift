import SwiftUI

@main
struct MiniGPSApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(Tracker.shared)
                .tint(Color("Brick"))
                .onOpenURL { url in
                    if let s = Setup.parse(url.absoluteString) { Tracker.shared.apply(s) }
                }
        }
        .onChange(of: phase) { p in
            if p == .active { Tracker.shared.foreground() }
        }
    }
}

/// iOS relaunches the app in the background for a significant change, a
/// visit or a fence exit, with no window. The tracker must exist then too.
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        MainActor.assumeIsolated { Tracker.shared.start() }
        return true
    }
}

struct RootView: View {
    @EnvironmentObject private var tracker: Tracker

    var body: some View {
        if tracker.setup == nil {
            NavigationStack { SetupView() }
        } else {
            TabView {
                NavigationStack { StatusView() }
                    .tabItem { Label("Status", systemImage: "location") }
                NavigationStack { AboutView() }
                    .tabItem { Label("About", systemImage: "info.circle") }
            }
        }
    }
}
