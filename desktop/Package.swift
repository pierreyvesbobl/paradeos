// swift-tools-version:5.9
import PackageDescription

// App Mac « Parade Temps » : capteur d'activité qui pousse vers Parade OS.
// `ParadeTempsCore` : logique pure (fusion des relevés en segments, URL),
// testée sans AppKit. `ParadeTemps` : l'app (barre de menus, capture,
// connexion, envoi). Construire avec scripts/build-app.sh, pas `swift run`
// (il faut un bundle .app signé pour les permissions macOS).
let package = Package(
    name: "ParadeTemps",
    platforms: [.macOS(.v13)],
    targets: [
        .target(name: "ParadeTempsCore"),
        .executableTarget(name: "ParadeTemps", dependencies: ["ParadeTempsCore"]),
        .testTarget(name: "ParadeTempsCoreTests", dependencies: ["ParadeTempsCore"]),
    ],
    swiftLanguageVersions: [.v5]
)
