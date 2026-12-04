import AppKit
import SwiftUI

/// Point d'entrée : une app de barre de menus, sans fenêtre ni icône dans le Dock
/// (LSUIElement). Le retour OAuth arrive par `paradetemps://oauth/callback`.
@main
struct ParadeTempsApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    var body: some Scene {
        MenuBarExtra {
            MenuView(state: delegate.state)
        } label: {
            Image(systemName: "clock")
        }
        .menuBarExtraStyle(.window)
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    let state = AppState()

    func application(_ application: NSApplication, open urls: [URL]) {
        urls.forEach(state.handleOpenURL)
    }

    func applicationWillTerminate(_ notification: Notification) {
        state.applicationWillTerminate()
    }
}
