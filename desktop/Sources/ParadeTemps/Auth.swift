import AppKit
import CryptoKit
import Foundation

/// Identifiants de l'app auprès de Parade OS : jeton OAuth (rafraîchi tout
/// seul) ou jeton personnel collé à la main (`paradeos_pat_…`).
struct Credentials: Codable {
    enum Kind: String, Codable { case oauth, pat }
    var kind: Kind
    var accessToken: String
    var refreshToken: String?
    var expiresAt: Date?
    var clientId: String?

    var needsRefresh: Bool {
        guard kind == .oauth, let expiresAt else { return false }
        return expiresAt.timeIntervalSinceNow < 120
    }
}

enum AuthError: LocalizedError {
    case server(String)
    case stateMismatch
    case notSignedIn

    var errorDescription: String? {
        switch self {
        case let .server(m): return m
        case .stateMismatch: return "Réponse de connexion inattendue, recommence."
        case .notSignedIn: return "Pas connecté à Parade OS."
        }
    }
}

/// OAuth 2.1 + PKCE sur le serveur d'autorisation de Parade OS (le même que
/// le serveur MCP). Le navigateur revient sur `paradetemps://oauth/callback`.
final class OAuthClient {
    static let redirectURI = "paradetemps://oauth/callback"
    let server: URL

    private var pendingVerifier: String?
    private var pendingState: String?
    private var pendingClientId: String?

    init(server: URL) { self.server = server }

    private var resource: String { server.appendingPathComponent("api/mcp").absoluteString }

    /// Ouvre la page de consentement dans le navigateur.
    func start() async throws {
        let clientId = try await clientIdForServer()
        let verifier = Self.randomURLSafe(48)
        let state = Self.randomURLSafe(16)
        pendingVerifier = verifier
        pendingState = state
        pendingClientId = clientId

        var comps = URLComponents(url: server.appendingPathComponent("oauth/authorize"), resolvingAgainstBaseURL: false)!
        comps.queryItems = [
            .init(name: "response_type", value: "code"),
            .init(name: "client_id", value: clientId),
            .init(name: "redirect_uri", value: Self.redirectURI),
            .init(name: "code_challenge", value: Self.challenge(for: verifier)),
            .init(name: "code_challenge_method", value: "S256"),
            .init(name: "scope", value: "mcp:read mcp:write"),
            .init(name: "state", value: state),
            .init(name: "resource", value: resource),
        ]
        let url = comps.url!
        await MainActor.run { _ = NSWorkspace.shared.open(url) }
    }

    /// Retour du navigateur : échange le code contre des jetons.
    func handleCallback(_ url: URL) async throws -> Credentials {
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let value = { (name: String) in items.first { $0.name == name }?.value }
        if let error = value("error") { throw AuthError.server("Connexion refusée (\(error)).") }
        guard let code = value("code"), value("state") == pendingState,
              let verifier = pendingVerifier, let clientId = pendingClientId
        else { throw AuthError.stateMismatch }
        pendingVerifier = nil
        pendingState = nil
        return try await token([
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": Self.redirectURI,
            "client_id": clientId,
            "code_verifier": verifier,
            "resource": resource,
        ], clientId: clientId)
    }

    func refresh(_ c: Credentials) async throws -> Credentials {
        guard let refresh = c.refreshToken, let clientId = c.clientId else { throw AuthError.notSignedIn }
        return try await token([
            "grant_type": "refresh_token",
            "refresh_token": refresh,
            "client_id": clientId,
            "resource": resource,
        ], clientId: clientId)
    }

    private struct TokenResponse: Decodable {
        let access_token: String
        let refresh_token: String?
        let expires_in: Double?
    }

    private struct OAuthErrorBody: Decodable {
        let error: String?
        let error_description: String?
    }

    private func token(_ form: [String: String], clientId: String) async throws -> Credentials {
        var req = URLRequest(url: server.appendingPathComponent("api/oauth/token"))
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var comps = URLComponents()
        comps.queryItems = form.map { URLQueryItem(name: $0.key, value: $0.value) }
        req.httpBody = comps.percentEncodedQuery?
            .replacingOccurrences(of: "+", with: "%2B")
            .data(using: .utf8)
        let (data, response) = try await URLSession.shared.data(for: req)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            let body = try? JSONDecoder().decode(OAuthErrorBody.self, from: data)
            throw AuthError.server(body?.error_description ?? "Échec de l'échange de jeton.")
        }
        let t = try JSONDecoder().decode(TokenResponse.self, from: data)
        return Credentials(
            kind: .oauth, accessToken: t.access_token, refreshToken: t.refresh_token,
            expiresAt: Date().addingTimeInterval(t.expires_in ?? 3600), clientId: clientId
        )
    }

    /// Enregistrement dynamique (RFC 7591), une fois par serveur.
    private func clientIdForServer() async throws -> String {
        let key = "oauthClientId:\(server.absoluteString)"
        if let id = UserDefaults.standard.string(forKey: key) { return id }
        var req = URLRequest(url: server.appendingPathComponent("api/oauth/register"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "client_name": "Parade Temps (Mac)",
            "redirect_uris": [Self.redirectURI],
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code", "refresh_token"],
        ])
        let (data, response) = try await URLSession.shared.data(for: req)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = json["client_id"] as? String
        else {
            let body = try? JSONDecoder().decode(OAuthErrorBody.self, from: data)
            throw AuthError.server(body?.error_description ?? "Enregistrement de l'app refusé par le serveur.")
        }
        UserDefaults.standard.set(id, forKey: key)
        return id
    }

    static func randomURLSafe(_ bytes: Int) -> String {
        var buf = [UInt8](repeating: 0, count: bytes)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes, &buf)
        return base64url(Data(buf))
    }

    static func challenge(for verifier: String) -> String {
        base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    private static func base64url(_ d: Data) -> String {
        d.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
