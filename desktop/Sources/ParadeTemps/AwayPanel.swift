import AppKit
import ParadeTempsCore
import SwiftUI

/// Petite fenêtre au retour d'une absence (pas une notification système) :
/// « Pause », « Je travaillais » (avec recherche de projet), « Plus tard ».
@MainActor
final class AwayPanelController {
    private var panel: NSPanel?

    func show(away: Segment, state: AppState) {
        panel?.close()
        let view = AwayView(away: away, state: state) { [weak self] in self?.close() }
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 380, height: 220),
            styleMask: [.titled, .closable, .nonactivatingPanel, .fullSizeContentView],
            backing: .buffered, defer: false
        )
        panel.title = "Parade Temps"
        panel.titlebarAppearsTransparent = true
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.hidesOnDeactivate = false
        panel.contentView = NSHostingView(rootView: view)
        panel.center()
        panel.orderFrontRegardless()
        self.panel = panel
    }

    func close() {
        panel?.close()
        panel = nil
    }
}

struct AwayView: View {
    let away: Segment
    @ObservedObject var state: AppState
    let dismiss: () -> Void

    @State private var working = false
    @State private var query = ""
    @State private var results: [ProjectHit] = []
    @State private var searchTask: Task<Void, Never>?

    private var range: String {
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        let minutes = Int(away.endedAt.timeIntervalSince(away.startedAt) / 60)
        let duration = minutes >= 60 ? "\(minutes / 60) h \(String(format: "%02d", minutes % 60))" : "\(minutes) min"
        return "de \(f.string(from: away.startedAt)) à \(f.string(from: away.endedAt)) (\(duration))"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Tu t'es absenté \(range).")
                .font(.headline)
            if working {
                TextField("Sur quel projet ?", text: $query)
                    .textFieldStyle(.roundedBorder)
                    .onChange(of: query) { q in search(q) }
                    .onAppear { search("") }
                List(results) { p in
                    Button {
                        state.resolveAway(away, worked: true, project: p)
                        dismiss()
                    } label: {
                        VStack(alignment: .leading) {
                            Text(p.name)
                            if let e = p.entityName { Text(e).font(.caption).foregroundStyle(.secondary) }
                        }
                    }
                    .buttonStyle(.plain)
                }
                .frame(minHeight: 120)
                HStack {
                    Button("Sans projet précis") {
                        state.resolveAway(away, worked: true, project: nil)
                        dismiss()
                    }
                    Spacer()
                    Button("Retour") { working = false }
                }
            } else {
                Text("Réunion, appel, échange hors de l'ordinateur ? Dis-le, sinon cette absence ne compte pas.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack {
                    Button("Pause") {
                        state.resolveAway(away, worked: false, project: nil)
                        dismiss()
                    }
                    Button("Je travaillais…") { working = true }
                        .keyboardShortcut(.defaultAction)
                    Spacer()
                    Button("Plus tard") { dismiss() }
                }
            }
        }
        .padding(18)
        .frame(width: 380)
    }

    private func search(_ q: String) {
        searchTask?.cancel()
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 250_000_000)
            guard !Task.isCancelled else { return }
            results = await state.searchProjects(q)
        }
    }
}
