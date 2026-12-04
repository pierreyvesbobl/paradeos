import AppKit
import SwiftUI

/// Point d'entrée : une app de barre de menus, sans icône dans le Dock
/// (LSUIElement). Le retour OAuth arrive par `paradetemps://oauth/callback`.
///
/// Sur un MacBook à encoche, une barre de menus chargée masque les icônes
/// qui débordent, sans prévenir : l'app ne doit donc pas dépendre que de son
/// icône. Elle ouvre une fenêtre au lancement tant que rien n'est réglé, et
/// à chaque réouverture depuis le Finder ou Spotlight.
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
    private var window: NSWindow?

    func applicationDidFinishLaunching(_ notification: Notification) {
        if !state.signedIn || !state.accessibilityGranted { showWindow() }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showWindow()
        return true
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        urls.forEach(state.handleOpenURL)
    }

    func applicationWillTerminate(_ notification: Notification) {
        state.applicationWillTerminate()
    }

    func showWindow() {
        if window == nil {
            let w = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 340, height: 420),
                styleMask: [.titled, .closable, .miniaturizable],
                backing: .buffered, defer: false
            )
            w.title = "Parade Temps"
            w.isReleasedWhenClosed = false
            w.contentView = NSHostingView(rootView: MenuView(state: state))
            w.center()
            window = w
        }
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
    }
}
