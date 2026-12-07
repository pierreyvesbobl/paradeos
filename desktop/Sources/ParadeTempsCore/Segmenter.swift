import Foundation

/// Un relevé : ce qui est au premier plan à un instant donné.
public struct Sample: Equatable {
    public var at: Date
    public var appBundleId: String?
    public var appName: String?
    public var windowTitle: String?
    public var urlHost: String?
    public var urlPath: String?
    /// Secondes depuis la dernière interaction clavier/souris.
    public var idleSeconds: TimeInterval

    public init(
        at: Date, appBundleId: String?, appName: String?, windowTitle: String?,
        urlHost: String?, urlPath: String?, idleSeconds: TimeInterval
    ) {
        self.at = at
        self.appBundleId = appBundleId
        self.appName = appName
        self.windowTitle = windowTitle
        self.urlHost = urlHost
        self.urlPath = urlPath
        self.idleSeconds = idleSeconds
    }

    /// Deux relevés de même app, même titre, même hôte prolongent le même segment.
    func sameActivity(as s: Segment) -> Bool {
        appBundleId == s.appBundleId && windowTitle == s.windowTitle && urlHost == s.urlHost
    }
}

/// Segment tel qu'envoyé à Parade OS (cf. lib/schemas/desktop-activity.ts).
public struct Segment: Codable, Equatable {
    public enum Kind: String, Codable { case active, away }
    public enum Verdict: String, Codable { case breakTime = "break", worked }

    public var ref: String
    public var startedAt: Date
    public var endedAt: Date
    public var kind: Kind
    public var awayVerdict: Verdict?
    public var projectId: String?
    public var appBundleId: String?
    public var appName: String?
    public var windowTitle: String?
    public var urlHost: String?
    public var urlPath: String?
}

/// Ce que le segmenteur signale à l'app.
public enum SegmenterEvent: Equatable {
    /// Segment créé ou prolongé : à (re)pousser.
    case upsert(Segment)
    /// Retour après une absence : demander à l'humain ce qu'il faisait.
    case awayEnded(Segment)
}

/// Fusionne les relevés en segments, rogne l'inactivité et isole les absences.
///
/// Règles, à la TraceTime :
///  - même app, même titre, même hôte → le segment s'étend ;
///  - au-delà de `idleThreshold` sans interaction, le segment est rogné à
///    la dernière interaction, et l'absence devient un segment `away` dont
///    l'humain tranche le sens au retour ;
///  - veille, verrouillage, mode privé, app exclue : le segment est clos,
///    rien n'est compté.
public final class Segmenter {
    public let idleThreshold: TimeInterval
    /// Au-delà, deux relevés ne se suivent pas (Mac suspendu, app gelée).
    public let maxGap: TimeInterval
    /// Une absence plus courte ne vaut pas la peine de déranger l'humain.
    public let minAwayToAsk: TimeInterval

    private var nextRef: () -> String
    private(set) public var current: Segment?
    private var lastSampleAt: Date?
    /// Début de l'absence en cours (dernière interaction), nil si présent.
    private(set) public var awaySince: Date?

    public init(
        idleThreshold: TimeInterval = 300,
        maxGap: TimeInterval = 90,
        minAwayToAsk: TimeInterval = 600,
        nextRef: @escaping () -> String
    ) {
        self.idleThreshold = idleThreshold
        self.maxGap = maxGap
        self.minAwayToAsk = minAwayToAsk
        self.nextRef = nextRef
    }

    /// Un relevé de travail (app non exclue, mode privé coupé).
    public func ingest(_ s: Sample) -> [SegmenterEvent] {
        var events: [SegmenterEvent] = []
        defer { lastSampleAt = s.at }

        // Trou dans les relevés (veille non notifiée, app suspendue) : on
        // clôt sans compter le trou.
        if let last = lastSampleAt, s.at.timeIntervalSince(last) > maxGap, awaySince == nil {
            close(at: last, into: &events)
        }

        if s.idleSeconds >= idleThreshold {
            let lastInteraction = s.at.addingTimeInterval(-s.idleSeconds)
            if awaySince == nil {
                if let cur = current {
                    close(at: max(cur.startedAt, lastInteraction), into: &events)
                }
                awaySince = lastInteraction
            }
            return events
        }

        if let since = awaySince {
            let back = s.at.addingTimeInterval(-s.idleSeconds)
            endAway(from: since, to: back, into: &events)
        }

        if var cur = current, s.sameActivity(as: cur) {
            cur.endedAt = s.at
            // Le titre peut rester le même alors que le chemin change (SPA).
            cur.urlPath = s.urlPath ?? cur.urlPath
            current = cur
            // Envoyé à la seconde près : sous la seconde, début = fin, refusé.
            if cur.endedAt.timeIntervalSince(cur.startedAt) >= 1 { events.append(.upsert(cur)) }
            return events
        }

        if current != nil { close(at: s.at, into: &events) }
        current = Segment(
            ref: nextRef(), startedAt: s.at, endedAt: s.at, kind: .active,
            awayVerdict: nil, projectId: nil, appBundleId: s.appBundleId, appName: s.appName,
            windowTitle: s.windowTitle, urlHost: s.urlHost, urlPath: s.urlPath
        )
        return events
    }

    /// Veille, verrouillage, mode privé, app exclue : on clôt, sans absence à trancher.
    public func pause(at: Date) -> [SegmenterEvent] {
        var events: [SegmenterEvent] = []
        close(at: at, into: &events)
        awaySince = nil
        lastSampleAt = nil
        return events
    }

    /// Veille ou verrouillage : l'absence commence maintenant et sera tranchée au retour.
    public func suspend(at: Date) -> [SegmenterEvent] {
        var events: [SegmenterEvent] = []
        close(at: at, into: &events)
        if awaySince == nil { awaySince = at }
        return events
    }

    private func close(at end: Date, into events: inout [SegmenterEvent]) {
        guard var cur = current else { return }
        current = nil
        cur.endedAt = max(cur.startedAt, end)
        // Le serveur exige fin > début ; un relevé isolé compte son intervalle.
        if cur.endedAt.timeIntervalSince(cur.startedAt) < 1 { return }
        events.append(.upsert(cur))
    }

    private func endAway(from since: Date, to back: Date, into events: inout [SegmenterEvent]) {
        awaySince = nil
        guard back.timeIntervalSince(since) >= minAwayToAsk else { return }
        let away = Segment(
            ref: nextRef(), startedAt: since, endedAt: back, kind: .away, awayVerdict: nil,
            projectId: nil, appBundleId: nil, appName: nil, windowTitle: nil, urlHost: nil,
            urlPath: nil
        )
        events.append(.upsert(away))
        events.append(.awayEnded(away))
    }
}
