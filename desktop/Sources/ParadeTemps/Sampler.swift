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

    /// Apps faites d'une page web (Electron) dont la fenêtre garde un titre
    /// générique (« Claude ») : on lit le titre de la page, qui nomme la
    /// conversation ou le document.
    private static let webTitleApps: Set<String> = [
        "com.anthropic.claudefordesktop",
    ]

    /// Processus déjà prévenus qu'on lit leur accessibilité (AXManualAccessibility).
    private var axEnabledPids: Set<pid_t> = []
    /// Zone web retrouvée par fenêtre : on n'arpente l'arbre qu'une fois.
    private var webAreas: [pid_t: (window: AXUIElement, area: AXUIElement)] = [:]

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
        var title = windowTitle(pid: app.processIdentifier)
        if let bundleId, Self.webTitleApps.contains(bundleId),
           let page = webPageTitle(pid: app.processIdentifier) {
            title = WebTitle.pick(windowTitle: title, pageTitle: page)
        }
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

    private func focusedWindow(pid: pid_t) -> AXUIElement? {
        let app = AXUIElementCreateApplication(pid)
        var window: AnyObject?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &window) == .success,
              let win = window
        else { return nil }
        return (win as! AXUIElement)
    }

    private func firstWindow(pid: pid_t) -> AXUIElement? {
        var windows: AnyObject?
        guard AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXWindowsAttribute as CFString, &windows) == .success
        else { return nil }
        return (windows as? [AXUIElement])?.first
    }

    /// Titre de la page affichée par une app Electron. Le premier appel
    /// demande à l'app d'exposer son contenu ; la zone web est mise en cache
    /// par fenêtre, ensuite seule sa propriété titre est relue.
    func webPageTitle(pid: pid_t) -> String? {
        guard AXIsProcessTrusted() else { return nil }
        if !axEnabledPids.contains(pid) {
            AXUIElementSetAttributeValue(
                AXUIElementCreateApplication(pid), "AXManualAccessibility" as CFString, kCFBooleanTrue
            )
            axEnabledPids.insert(pid)
        }
        guard let window = focusedWindow(pid: pid) ?? firstWindow(pid: pid) else { return nil }
        if let cached = webAreas[pid], CFEqual(cached.window, window), let t = Self.title(of: cached.area) {
            return t
        }
        webAreas[pid] = nil
        guard let area = Self.findWebArea(in: window) else { return nil }
        webAreas[pid] = (window, area)
        return Self.title(of: area)
    }

    private static func title(of element: AXUIElement) -> String? {
        var value: AnyObject?
        guard AXUIElementCopyAttributeValue(element, kAXTitleAttribute as CFString, &value) == .success,
              let t = value as? String, !t.isEmpty
        else { return nil }
        return t
    }

    /// Parcours en largeur, borné : la zone web est près de la racine.
    private static func findWebArea(in root: AXUIElement) -> AXUIElement? {
        var queue: [(AXUIElement, Int)] = [(root, 0)]
        var visited = 0
        while !queue.isEmpty, visited < 800 {
            let (el, depth) = queue.removeFirst()
            visited += 1
            var role: AnyObject?
            AXUIElementCopyAttributeValue(el, kAXRoleAttribute as CFString, &role)
            if (role as? String) == "AXWebArea" { return el }
            guard depth < 16 else { continue }
            var children: AnyObject?
            if AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &children) == .success,
               let list = children as? [AXUIElement] {
                queue.append(contentsOf: list.map { ($0, depth + 1) })
            }
        }
        return nil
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
