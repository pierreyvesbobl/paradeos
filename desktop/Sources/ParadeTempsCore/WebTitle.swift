import Foundation

/// Choix du titre d'une app faite d'une page web : celui de la page quand il
/// dit quelque chose de plus que le nom de l'app.
public enum WebTitle {
    public static func pick(windowTitle: String?, pageTitle: String?) -> String? {
        guard let page = pageTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !page.isEmpty else {
            return windowTitle
        }
        let generic = (windowTitle ?? "").trimmingCharacters(in: .whitespaces)
        if page.caseInsensitiveCompare(generic) == .orderedSame { return windowTitle }
        return page
    }
}
