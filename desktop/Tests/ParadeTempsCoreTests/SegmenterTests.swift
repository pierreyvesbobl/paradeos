import XCTest
@testable import ParadeTempsCore

final class SegmenterTests: XCTestCase {
    private var n = 0
    private func makeSegmenter() -> Segmenter {
        n = 0
        return Segmenter(idleThreshold: 300, maxGap: 90, minAwayToAsk: 600) { [unowned self] in
            n += 1
            return "\(n)"
        }
    }

    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    private func sample(_ s: TimeInterval, app: String = "com.microsoft.VSCode", title: String = "a.ts — paradeos", idle: TimeInterval = 0) -> Sample {
        Sample(at: t0.addingTimeInterval(s), appBundleId: app, appName: "Code", windowTitle: title, urlHost: nil, urlPath: nil, idleSeconds: idle)
    }

    private func upserts(_ e: [SegmenterEvent]) -> [Segment] {
        e.compactMap { if case let .upsert(s) = $0 { return s } else { return nil } }
    }

    func testSameActivityExtendsThenSwitchCloses() {
        let seg = makeSegmenter()
        _ = seg.ingest(sample(0))
        _ = seg.ingest(sample(5))
        let switched = upserts(seg.ingest(sample(10, app: "com.google.Chrome", title: "Gmail")))
        XCTAssertEqual(switched.count, 1)
        XCTAssertEqual(switched[0].ref, "1")
        XCTAssertEqual(switched[0].endedAt, t0.addingTimeInterval(10))
        XCTAssertEqual(seg.current?.ref, "2")
    }

    func testSubSecondExtensionIsNotSent() {
        let seg = makeSegmenter()
        _ = seg.ingest(sample(0))
        XCTAssertTrue(upserts(seg.ingest(sample(0.4))).isEmpty)
        XCTAssertEqual(upserts(seg.ingest(sample(5))).count, 1)
    }

    func testIdleTrimsToLastInteractionAndAsksOnReturn() {
        let seg = makeSegmenter()
        _ = seg.ingest(sample(0))
        _ = seg.ingest(sample(60))
        // À 400 s, inactif depuis 340 s : dernière interaction à 60 s.
        let trimmed = upserts(seg.ingest(sample(400, idle: 340)))
        XCTAssertEqual(trimmed.first?.endedAt, t0.addingTimeInterval(60))
        XCTAssertNil(seg.current)
        // Retour à 1 300 s : absence de 60 à 1 300 s (> 10 min), on demande.
        let back = seg.ingest(sample(1300))
        let away = upserts(back).first
        XCTAssertEqual(away?.kind, .away)
        XCTAssertEqual(away?.startedAt, t0.addingTimeInterval(60))
        XCTAssertEqual(away?.endedAt, t0.addingTimeInterval(1300))
        XCTAssertTrue(back.contains { if case .awayEnded = $0 { return true } else { return false } })
    }

    func testShortAwayIsNotAsked() {
        let seg = makeSegmenter()
        _ = seg.ingest(sample(0))
        _ = seg.ingest(sample(350, idle: 340))
        let back = seg.ingest(sample(420))
        XCTAssertFalse(back.contains { if case .awayEnded = $0 { return true } else { return false } })
    }

    func testGapClosesWithoutCountingIt() {
        let seg = makeSegmenter()
        _ = seg.ingest(sample(0))
        _ = seg.ingest(sample(5))
        let closed = upserts(seg.ingest(sample(500)))
        XCTAssertEqual(closed.first?.endedAt, t0.addingTimeInterval(5))
    }

    func testPauseClosesAndDropsTinySegments() {
        let seg = makeSegmenter()
        _ = seg.ingest(sample(0))
        XCTAssertTrue(upserts(seg.pause(at: t0)).isEmpty)
        _ = seg.ingest(sample(10))
        XCTAssertEqual(upserts(seg.pause(at: t0.addingTimeInterval(20))).first?.endedAt, t0.addingTimeInterval(20))
    }

    func testWebTitle() {
        XCTAssertEqual(WebTitle.pick(windowTitle: "Claude", pageTitle: "État de l'art formation Océa - Claude"), "État de l'art formation Océa - Claude")
        XCTAssertEqual(WebTitle.pick(windowTitle: "Claude", pageTitle: "claude"), "Claude")
        XCTAssertEqual(WebTitle.pick(windowTitle: nil, pageTitle: nil), nil)
    }

    func testURLParts() {
        XCTAssertEqual(URLParts.split("https://www.github.com/parade/x/pull/3?token=abc").host, "www.github.com")
        XCTAssertEqual(URLParts.split("https://github.com/parade/x?token=abc").path, "/parade/x")
        XCTAssertEqual(URLParts.split("https://mail.google.com/mail/u/0/#inbox/FMfcg123").path, "/mail/u/0/#inbox/FMfcg123")
        XCTAssertNil(URLParts.split("file:///Users/me/secret.pdf").host)
    }
}
