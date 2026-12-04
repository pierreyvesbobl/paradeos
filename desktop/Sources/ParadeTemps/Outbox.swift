import Foundation
import ParadeTempsCore

/// File d'envoi persistée : chaque segment créé ou prolongé y est (ré)écrit,
/// et n'en sort qu'une fois accepté par Parade OS. Survit à un redémarrage
/// et aux coupures réseau. Plafonnée : au-delà, les plus anciens tombent.
final class Outbox {
    private struct Entry: Codable {
        var segment: Segment
        var version: Int
    }

    private var entries: [String: Entry] = [:]
    private var dirty = false
    private let url: URL
    private let maxEntries = 20_000

    init() {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ParadeTemps", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        url = dir.appendingPathComponent("outbox.json")
        if let data = try? Data(contentsOf: url) {
            let decoder = JSONDecoder()
            decoder.dateDecodingStrategy = .iso8601
            entries = (try? decoder.decode([String: Entry].self, from: data)) ?? [:]
        }
    }

    var count: Int { entries.count }

    func put(_ s: Segment) {
        let version = (entries[s.ref]?.version ?? 0) + 1
        entries[s.ref] = Entry(segment: s, version: version)
        if entries.count > maxEntries {
            let oldest = entries.values.sorted { $0.segment.startedAt < $1.segment.startedAt }
                .prefix(entries.count - maxEntries)
            for e in oldest { entries.removeValue(forKey: e.segment.ref) }
        }
        // Le segment ouvert est réécrit toutes les 5 s : on ne touche le
        // disque qu'à l'envoi, toutes les 30 s et à la fermeture.
        dirty = true
    }

    /// Un lot à envoyer, avec les versions vues : on ne retire ensuite que
    /// ce qui n'a pas bougé entre-temps (le segment ouvert continue de s'étendre).
    func batch(limit: Int = 500) -> [(segment: Segment, version: Int)] {
        entries.values.sorted { $0.segment.startedAt < $1.segment.startedAt }
            .prefix(limit).map { ($0.segment, $0.version) }
    }

    func acknowledge(_ sent: [(segment: Segment, version: Int)]) {
        for item in sent where entries[item.segment.ref]?.version == item.version {
            entries.removeValue(forKey: item.segment.ref)
        }
        dirty = true
        saveIfNeeded()
    }

    func saveIfNeeded() {
        guard dirty else { return }
        dirty = false
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        guard let data = try? encoder.encode(entries) else { return }
        try? data.write(to: url, options: .atomic)
    }
}
