import AppKit
import ParadeTempsCore
import SwiftUI

/// Contenu du menu de la barre : état de la capture, journée, raccourcis.
struct MenuView: View {
    @ObservedObject var state: AppState
    @State private var token = ""
    @State private var showToken = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            Divider()
            if state.signedIn {
                todaySection
                if !state.pendingAways.isEmpty { awaySection }
                warnings
                Divider()
                Toggle("Mode privé (capture en pause)", isOn: $state.privateMode)
                Toggle("Lancer à l'ouverture de session", isOn: $state.launchAtLogin)
                Divider()
                HStack {
                    Button("Planning") { state.open("/temps?tab=planning") }
                    Button("Tri") { state.open("/temps?tab=tri") }
                    Button("Réglages") { state.open("/settings/integrations#parade-temps") }
                }
            } else {
                signInSection
            }
            Divider()
            footer
        }
        .padding(14)
        .frame(width: 320)
    }

    private var header: some View {
        HStack {
            Image(systemName: state.privateMode ? "pause.circle" : "clock")
            Text("Parade Temps").font(.headline)
            Spacer()
            Text(status).font(.caption).foregroundStyle(.secondary)
        }
    }

    private var status: String {
        if !state.signedIn { return "Non connecté" }
        if state.privateMode { return "Mode privé" }
        return "Capture active"
    }

    private var todaySection: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let t = state.today {
                Text("Aujourd'hui : \(Self.duration(t.tracked))").font(.subheadline.weight(.semibold))
                Text("\(Self.duration(t.validated)) validé · \(Self.duration(t.suggested)) à valider · \(Self.duration(t.toSort)) à trier")
                    .font(.caption).foregroundStyle(.secondary)
            } else {
                Text("Aujourd'hui : en attente de Parade OS").font(.caption).foregroundStyle(.secondary)
            }
            HStack(spacing: 4) {
                if let at = state.lastSyncAt {
                    Text("Synchro \(at.formatted(date: .omitted, time: .shortened))")
                }
                if state.queued > 0 { Text("· \(state.queued) en attente d'envoi") }
                Spacer()
                Button("Envoyer") { Task { await state.push(); await state.refreshConfig() } }
                    .buttonStyle(.link)
            }
            .font(.caption).foregroundStyle(.secondary)
        }
    }

    private var awaySection: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Absences à trancher").font(.caption.weight(.semibold))
            ForEach(state.pendingAways, id: \.ref) { away in
                Button {
                    state.awayPanel.show(away: away, state: state)
                } label: {
                    Text("\(away.startedAt.formatted(date: .abbreviated, time: .shortened)) – \(away.endedAt.formatted(date: .omitted, time: .shortened))")
                }
                .buttonStyle(.link)
            }
        }
    }

    @ViewBuilder private var warnings: some View {
        if !state.accessibilityGranted {
            warning(
                "Accessibilité non autorisée : les titres de fenêtre ne sont pas lus.",
                action: "Ouvrir les réglages"
            ) {
                state.sampler.requestAccessibility()
                NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
            }
        }
        if !state.deniedBrowsers.isEmpty {
            warning(
                "Automatisation refusée pour un navigateur : son adresse n'est pas lue.",
                action: "Ouvrir les réglages"
            ) {
                NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation")!)
            }
        }
        if let update = state.updateAvailable {
            warning("Nouvelle version \(update.version) disponible.", action: "Télécharger") {
                NSWorkspace.shared.open(update.url)
            }
        }
        if let error = state.lastError {
            Text(error).font(.caption).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func warning(_ text: String, action: String, perform: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(text).font(.caption).fixedSize(horizontal: false, vertical: true)
            Button(action, action: perform).buttonStyle(.link).font(.caption)
        }
    }

    private var signInSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Connecte l'app à ton compte Parade OS pour commencer le suivi.")
                .font(.callout).fixedSize(horizontal: false, vertical: true)
            Button("Se connecter à Parade OS") { state.signIn() }
                .keyboardShortcut(.defaultAction)
            if showToken {
                SecureField("paradeos_pat_…", text: $token)
                    .textFieldStyle(.roundedBorder)
                Button("Utiliser ce jeton") { state.usePersonalToken(token); token = "" }
            } else {
                Button("Coller un jeton personnel") { showToken = true }.buttonStyle(.link).font(.caption)
            }
            if let error = state.lastError {
                Text(error).font(.caption).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var footer: some View {
        HStack {
            Text("v\(state.appVersion)").font(.caption).foregroundStyle(.secondary)
            Spacer()
            if state.signedIn {
                Button("Se déconnecter") { state.signOut() }.buttonStyle(.link).font(.caption)
            }
            Button("Quitter") { NSApp.terminate(nil) }.buttonStyle(.link).font(.caption)
        }
    }

    static func duration(_ minutes: Int) -> String {
        minutes >= 60 ? "\(minutes / 60) h \(String(format: "%02d", minutes % 60))" : "\(minutes) min"
    }
}
