import Foundation

/// Réduit une URL d'onglet à ce que Parade OS garde : l'hôte et le chemin,
/// sans query string (jetons, identifiants de session, recherches). Seule
/// exception : le fragment de Gmail, qui porte l'identifiant du fil.
public enum URLParts {
    public static func split(_ raw: String?) -> (host: String?, path: String?) {
        guard let raw, let comps = URLComponents(string: raw.trimmingCharacters(in: .whitespaces)),
              let scheme = comps.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = comps.host?.lowercased(), !host.isEmpty
        else { return (nil, nil) }
        var path = comps.path.isEmpty ? "/" : comps.path
        if host == "mail.google.com", let fragment = comps.fragment, !fragment.isEmpty {
            path += "#\(fragment)"
        }
        return (host, String(path.prefix(500)))
    }
}
