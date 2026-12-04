import AppKit
import ApplicationServices
import Foundation
import ParadeTempsCore

/// Lit ce qui est au premier plan : app, titre de la fenêtre active
/// (Accessibilité) et URL de l'onglet actif des navigateurs (Apple Events,
/// sans extension). Aucune capture d'écran.
final class Sampler {
    /// Navigateurs dont on sait lire l'onglet actif, et le script pour le faire.
    private static let browsers: [String: String] = [
        "com.apple.Safari": "tell application id \"com.apple.Safari\" to get URL of front document",
        "com.google.Chrome": chromium("com.google.Chrome"),
        "com.brave.Browser": chromium("com.brave.Browser"),
        "com.microsoft.edgemac": chromium("com.microsoft.edgemac"),
        "company.thebrowser.Browser": chromium("company.thebrowser.Browser"),
        "company.thebrowser.dia": chromium("company.thebrowser.dia"),
        "com.vivaldi.Vivaldi": chromium("com.vivaldi.Vivaldi"),
        "org.chromium.Chromium": chromium("org.chromium.Chromium"),
    ]

    private static func chromium(_ id: String) -> String {
        "tell application id \"\(id)\" to get URL of active tab of front window"
    }

    private var scripts: [String: NSAppleScript] = [:]
    /// Navigateurs pour lesquels l'utilisateur a refusé l'Automatisation.
    private(set) var deniedBrowsers: Set<String> = []
    private var lastURLKey: String?
    private var lastURL: String?
    private let ownBundleId = Bundle.main.bundleIdentifier

    var accessibilityGranted: Bool { AXIsProcessTrusted() }

    func requestAccessibility() {
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(options)
    }

    /// Secondes depuis la dernière interaction clavier, souris ou trackpad.
    static func idleSeconds() -> TimeInterval {
        guard let any = CGEventType(rawValue: UInt32.max) else { return 0 }
        return CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: any)
    }

    /// Le relevé courant, ou nil si rien d'exploitable (Parade Temps lui-même au premier plan).
    func sample(now: Date = Date()) -> Sample? {
        guard let app = NSWorkspace.shared.frontmostApplication else { return nil }
        let bundleId = app.bundleIdentifier
        if bundleId == ownBundleId { return nil }
        let title = windowTitle(pid: app.processIdentifier)
        var host: String?
        var path: String?
        if let bundleId, Self.browsers[bundleId] != nil {
            (host, path) = URLParts.split(activeTabURL(bundleId: bundleId, title: title))
        }
        return Sample(
            at: now, appBundleId: bundleId, appName: app.localizedName,
            windowTitle: title.map { String($0.prefix(500)) }, urlHost: host, urlPath: path,
            idleSeconds: Self.idleSeconds()
        )
    }

    private func windowTitle(pid: pid_t) -> String? {
        guard AXIsProcessTrusted() else { return nil }
        let app = AXUIElementCreateApplication(pid)
        var window: AnyObject?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &window) == .success,
              let win = window
        else { return nil }
        var title: AnyObject?
        guard AXUIElementCopyAttributeValue(win as! AXUIElement, kAXTitleAttribute as CFString, &title) == .success,
              let t = title as? String, !t.isEmpty
        else { return nil }
        return t
    }

    /// L'URL ne change en pratique qu'avec le titre : on ne réinterroge le
    /// navigateur (10 à 50 ms) que quand le titre bouge.
    private func activeTabURL(bundleId: String, title: String?) -> String? {
        guard !deniedBrowsers.contains(bundleId), let source = Self.browsers[bundleId] else { return nil }
        let key = "\(bundleId)|\(title ?? "")"
        if key == lastURLKey { return lastURL }
        let script = scripts[bundleId] ?? NSAppleScript(source: source)
        scripts[bundleId] = script
        var error: NSDictionary?
        let result = script?.executeAndReturnError(&error)
        if let error, let code = error[NSAppleScript.errorNumber] as? Int, code == -1743 {
            // Automatisation refusée : on n'insiste pas jusqu'au prochain lancement.
            deniedBrowsers.insert(bundleId)
            return nil
        }
        lastURLKey = key
        lastURL = result?.stringValue
        return lastURL
    }
}
