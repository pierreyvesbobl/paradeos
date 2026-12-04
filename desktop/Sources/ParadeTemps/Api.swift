import Foundation
import ParadeTempsCore

/// Client des routes `/api/desktop/*` de Parade OS. Le contrat côté serveur
/// est `lib/schemas/desktop-activity.ts` : le modifier dans le même commit.
struct DeviceInfo: Encodable {
    let id: String
    let name: String?
    let appVersion: String?
}

struct DayMinutes: Decodable {
    let tracked: Int
    let validated: Int
    let suggested: Int
    let toSort: Int
    let date: String
}

struct PrivacyRule: Decodable {
    enum Level: String, Decodable { case full, anonymous, excluded }
    let bundleId: String
    let name: String?
    let level: Level
}

struct DesktopConfig: Decodable {
    let latestVersion: String
    let downloadUrl: String
    let privacy: [PrivacyRule]
    let today: DayMinutes
}

struct ProjectHit: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    let entityName: String?
}

enum ApiError: LocalizedError {
    case unauthorized(String)
    case http(Int, String)

    var errorDescription: String? {
        switch self {
        case let .unauthorized(m): return m
        case let .http(code, m): return "Parade OS a répondu \(code) : \(m)"
        }
    }
}

final class Api {
    let server: URL
    private let tokenProvider: () async throws -> String

    init(server: URL, tokenProvider: @escaping () async throws -> String) {
        self.server = server
        self.tokenProvider = tokenProvider
    }

    static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        return e
    }()

    private struct ErrorBody: Decodable { let error: String? }

    private func send(_ path: String, method: String = "GET", body: Data? = nil, query: [URLQueryItem] = []) async throws -> Data {
        var comps = URLComponents(url: server.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { comps.queryItems = query }
        var req = URLRequest(url: comps.url!)
        req.httpMethod = method
        req.timeoutInterval = 30
        req.setValue("Bearer \(try await tokenProvider())", forHTTPHeaderField: "Authorization")
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let message = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error ?? "erreur inconnue"
            if status == 401 { throw ApiError.unauthorized(message) }
            throw ApiError.http(status, message)
        }
        return data
    }

    private struct Batch: Encodable {
        let device: DeviceInfo
        let segments: [Segment]
    }

    func push(device: DeviceInfo, segments: [Segment]) async throws {
        _ = try await send("api/desktop/activity", method: "POST", body: try Self.encoder.encode(Batch(device: device, segments: segments)))
    }

    func config() async throws -> DesktopConfig {
        try JSONDecoder().decode(DesktopConfig.self, from: try await send("api/desktop/config"))
    }

    private struct ProjectsBody: Decodable { let projects: [ProjectHit] }

    func searchProjects(_ q: String) async throws -> [ProjectHit] {
        let data = try await send("api/desktop/projects", query: [URLQueryItem(name: "q", value: q)])
        return try JSONDecoder().decode(ProjectsBody.self, from: data).projects
    }
}
