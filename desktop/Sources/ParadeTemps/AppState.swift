import AppKit
import Foundation
import ParadeTempsCore
import ServiceManagement

/// Chef d'orchestre : relève toutes les 5 s (et à chaque changement d'app),
/// fusionne en segments, applique la confidentialité, envoie toutes les
/// 2 min, et tient le menu à jour.
@MainActor
final class AppState: ObservableObject {
    static let defaultServer = URL(string: "https://paradeos.vercel.app")!
    static let sampleInterval: TimeInterval = 5
    static let pushInterval: TimeInterval = 120
    static let configInterval: TimeInterval = 15 * 60

    @Published private(set) var signedIn = false
    @Published var privateMode = false {
        didSet {
            UserDefaults.standard.set(privateMode, forKey: "privateMode")
            if privateMode { handle(segmenter.pause(at: Date())) }
        }
    }
    @Published private(set) var today: DayMinutes?
    @Published private(set) var lastSyncAt: Date?
    @Published private(set) var lastError: String?
    @Published private(set) var accessibilityGranted = false
    @Published private(set) var deniedBrowsers: [String] = []
    @Published private(set) var pendingAways: [Segment] = []
    @Published private(set) var updateAvailable: (version: String, url: URL)?
    @Published private(set) var queued = 0
    @Published var launchAtLogin: Bool = SMAppService.mainApp.status == .enabled {
        didSet {
            do {
                if launchAtLogin { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
            } catch {
                lastError = "Lancement à l'ouverture de session : \(error.localizedDescription)"
            }
        }
    }

    let server: URL
    let sampler = Sampler()
    private let outbox = Outbox()
    private lazy var segmenter = Segmenter(nextRef: { [weak self] in self?.nextRef() ?? UUID().uuidString })
    private lazy var oauth = OAuthClient(server: server)
    private lazy var api = Api(server: server, tokenProvider: { [weak self] in
        guard let self else { throw AuthError.notSignedIn }
        return try await self.validToken()
    })
    private var credentials: Credentials?
    private var privacy: [String: PrivacyRule.Level] = [:]
    private var timers: [Timer] = []
    private var pushing = false
    private var refreshTask: Task<Credentials, Error>?
    let awayPanel = AwayPanelController()

    let deviceId: String = {
        if let id = UserDefaults.standard.string(forKey: "deviceId") { return id }
        let id = UUID().uuidString.lowercased()
        UserDefaults.standard.set(id, forKey: "deviceId")
        return id
    }()

    var appVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev"
    }

    init() {
        server = UserDefaults.standard.string(forKey: "server").flatMap(URL.init(string:)) ?? Self.defaultServer
        privateMode = UserDefaults.standard.bool(forKey: "privateMode")
        if let data = Keychain.load(account: "credentials") {
            credentials = try? JSONDecoder().decode(Credentials.self, from: data)
        }
        signedIn = credentials != nil
        pendingAways = Self.loadPendingAways()
        accessibilityGranted = sampler.accessibilityGranted
        if !accessibilityGranted { sampler.requestAccessibility() }
        start()
    }

    // MARK: - Boucle

    private func start() {
        let sampleTimer = Timer.scheduledTimer(withTimeInterval: Self.sampleInterval, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
        sampleTimer.tolerance = 1
        let pushTimer = Timer.scheduledTimer(withTimeInterval: Self.pushInterval, repeats: true) { [weak self] _ in
            Task { @MainActor in await self?.push() }
        }
        pushTimer.tolerance = 10
        let configTimer = Timer.scheduledTimer(withTimeInterval: Self.configInterval, repeats: true) { [weak self] _ in
            Task { @MainActor in await self?.refreshConfig() }
        }
        configTimer.tolerance = 60
        let saveTimer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.outbox.saveIfNeeded() }
        }
        timers = [sampleTimer, pushTimer, configTimer, saveTimer]

        let ws = NSWorkspace.shared.notificationCenter
        ws.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification] {
            ws.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.suspend() }
            }
        }
        DistributedNotificationCenter.default().addObserver(
            forName: Notification.Name("com.apple.screenIsLocked"), object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.suspend() }
        }
        Task { await refreshConfig() }
    }

    private func tick() {
        accessibilityGranted = sampler.accessibilityGranted
        guard signedIn, !privateMode else { return }
        guard var s = sampler.sample() else { return }
        deniedBrowsers = Array(sampler.deniedBrowsers)
        switch level(for: s.appBundleId) {
        case .excluded:
            handle(segmenter.pause(at: s.at))
            return
        case .anonymous:
            s.windowTitle = nil
            s.urlHost = nil
            s.urlPath = nil
        case .full:
            break
        }
        handle(segmenter.ingest(s))
    }

    private func suspend() {
        handle(segmenter.suspend(at: Date()))
        outbox.saveIfNeeded()
        Task { await push() }
    }

    private func level(for bundleId: String?) -> PrivacyRule.Level {
        guard let bundleId else { return .full }
        return privacy[bundleId.lowercased()] ?? .full
    }

    private func handle(_ events: [SegmenterEvent]) {
        for event in events {
            switch event {
            case let .upsert(seg):
                outbox.put(seg)
            case let .awayEnded(seg):
                pendingAways.append(seg)
                savePendingAways()
                awayPanel.show(away: seg, state: self)
            }
        }
        queued = outbox.count
    }

    // MARK: - Absences

    /// Verdict de l'humain sur une absence : pause, ou travail (sur un projet ou non).
    func resolveAway(_ away: Segment, worked: Bool, project: ProjectHit?) {
        var seg = away
        seg.awayVerdict = worked ? .worked : .breakTime
        seg.projectId = worked ? project?.id : nil
        seg.appName = "Hors ordinateur"
        outbox.put(seg)
        pendingAways.removeAll { $0.ref == away.ref }
        savePendingAways()
        queued = outbox.count
        Task { await push() }
    }

    func searchProjects(_ q: String) async -> [ProjectHit] {
        (try? await api.searchProjects(q)) ?? []
    }

    private static func loadPendingAways() -> [Segment] {
        guard let data = UserDefaults.standard.data(forKey: "pendingAways") else { return [] }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        // Au-delà de 7 jours, une absence non tranchée n'a plus d'intérêt.
        let cutoff = Date().addingTimeInterval(-7 * 86_400)
        return ((try? decoder.decode([Segment].self, from: data)) ?? []).filter { $0.endedAt > cutoff }
    }

    private func savePendingAways() {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        UserDefaults.standard.set(try? encoder.encode(pendingAways), forKey: "pendingAways")
    }

    // MARK: - Envoi

    func push() async {
        guard signedIn, !pushing else { return }
        pushing = true
        defer { pushing = false }
        let device = DeviceInfo(id: deviceId, name: Host.current().localizedName, appVersion: appVersion)
        while true {
            let batch = outbox.batch()
            if batch.isEmpty { break }
            do {
                try await api.push(device: device, segments: batch.map(\.segment))
                outbox.acknowledge(batch)
                lastSyncAt = Date()
                lastError = nil
            } catch {
                report(error)
                break
            }
            if batch.count < 500 { break }
        }
        queued = outbox.count
    }

    func refreshConfig() async {
        guard signedIn else { return }
        do {
            let config = try await api.config()
            privacy = Dictionary(config.privacy.map { ($0.bundleId.lowercased(), $0.level) }, uniquingKeysWith: { a, _ in a })
            today = config.today
            if Self.isNewer(config.latestVersion, than: appVersion), let url = URL(string: config.downloadUrl) {
                updateAvailable = (config.latestVersion, url)
            } else {
                updateAvailable = nil
            }
        } catch {
            report(error)
        }
    }

    static func isNewer(_ a: String, than b: String) -> Bool {
        let pa = a.split(separator: ".").compactMap { Int($0) }
        let pb = b.split(separator: ".").compactMap { Int($0) }
        guard !pb.isEmpty else { return false }
        for i in 0..<max(pa.count, pb.count) {
            let x = i < pa.count ? pa[i] : 0
            let y = i < pb.count ? pb[i] : 0
            if x != y { return x > y }
        }
        return false
    }

    private func report(_ error: Error) {
        if case ApiError.unauthorized = error {
            lastError = "Session expirée : reconnecte-toi à Parade OS."
            signOut(keepError: true)
            return
        }
        lastError = error.localizedDescription
    }

    // MARK: - Connexion

    func signIn() {
        Task {
            do { try await oauth.start() } catch { lastError = error.localizedDescription }
        }
    }

    func handleOpenURL(_ url: URL) {
        guard url.scheme == "paradetemps" else { return }
        Task {
            do {
                store(try await oauth.handleCallback(url))
                lastError = nil
                await refreshConfig()
                await push()
            } catch {
                lastError = error.localizedDescription
            }
        }
    }

    func usePersonalToken(_ token: String) {
        let t = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.hasPrefix("paradeos_pat_") else {
            lastError = "Un jeton personnel commence par paradeos_pat_."
            return
        }
        store(Credentials(kind: .pat, accessToken: t, refreshToken: nil, expiresAt: nil, clientId: nil))
        Task {
            await refreshConfig()
            await push()
        }
    }

    func signOut(keepError: Bool = false) {
        credentials = nil
        Keychain.delete(account: "credentials")
        signedIn = false
        if !keepError { lastError = nil }
        handle(segmenter.pause(at: Date()))
    }

    private func store(_ c: Credentials) {
        credentials = c
        if let data = try? JSONEncoder().encode(c) { Keychain.save(data, account: "credentials") }
        signedIn = true
    }

    /// Jeton valide, rafraîchi au besoin. Un seul rafraîchissement à la fois :
    /// le refresh token tourne à chaque usage, deux appels concurrents
    /// invalideraient la session.
    private func validToken() async throws -> String {
        guard let c = credentials else { throw AuthError.notSignedIn }
        guard c.needsRefresh else { return c.accessToken }
        if let task = refreshTask { return try await task.value.accessToken }
        let task = Task { try await oauth.refresh(c) }
        refreshTask = task
        defer { refreshTask = nil }
        do {
            let fresh = try await task.value
            store(fresh)
            return fresh.accessToken
        } catch {
            throw ApiError.unauthorized("Session expirée.")
        }
    }

    func applicationWillTerminate() {
        handle(segmenter.pause(at: Date()))
        outbox.saveIfNeeded()
    }

    // MARK: - Ressources

    private func nextRef() -> String {
        let n = UserDefaults.standard.integer(forKey: "nextRef") + 1
        UserDefaults.standard.set(n, forKey: "nextRef")
        return String(n)
    }

    func open(_ path: String) {
        if let url = URL(string: path, relativeTo: server) { NSWorkspace.shared.open(url) }
    }
}
