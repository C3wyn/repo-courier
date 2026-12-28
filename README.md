# Repo Courier

Obsidian-Plugin, das einen Vault mit einem GitHub-Repository verbindet. Es läuft auch auf dem iPhone und braucht weder ein installiertes Git noch eine zweite App.

> **Früher Teststand (0.1).** Das Plugin lädt bisher nur von GitHub in den Vault und wird von Hand gestartet. Es schreibt nichts auf GitHub. Teste es mit einem neuen, leeren Vault und nicht mit deinen einzigen Notizen.

## Voraussetzungen

- Obsidian 1.11.4 oder neuer
- Ein GitHub-Repository mit mindestens einem Commit

**Verwende das Plugin nicht in einem Ordner, der schon ein Git-Klon ist.** Git würde die vom Plugin geschriebenen Dateien als deine eigenen Änderungen anzeigen. Lege dafür einen eigenen Vault an.

## 1. Token anlegen

1. Öffne auf GitHub [New fine-grained personal access token](https://github.com/settings/personal-access-tokens/new).
2. Setze ein Ablaufdatum.
3. Wähle unter „Repository access“ die Option „Only select repositories“ und nur das eine Repo.
4. Stelle unter „Repository permissions“ den Eintrag „Contents“ auf „Read and write“. Für den jetzigen Teststand genügt „Read-only“, das Hochladen folgt später.
5. Kopiere den Token. GitHub zeigt ihn nur einmal.

## 2. Mit BRAT installieren

1. Lege in Obsidian einen neuen, leeren Vault an.
2. Öffne Einstellungen → Community-Plugins und erlaube Community-Plugins.
3. Suche nach „BRAT“, installiere und aktiviere es.
4. Öffne die Einstellungen von BRAT und wähle „Add beta plugin“.
5. Gib `C3wyn/repo-courier` ein, wähle die neueste Version und bestätige.
6. Aktiviere „Repo Courier“ unter Community-Plugins, falls es noch nicht aktiv ist.

Neue Versionen holst du in Obsidian über den BRAT-Befehl zum Suchen nach Updates.

## 3. Verbinden und laden

1. Öffne Einstellungen → Repo Courier.
2. Füge den Token ein und tippe auf „Speichern und prüfen“.
3. Wähle Repository und Branch.
4. Tippe auf „Übersicht anzeigen“. Bis hierhin ändert sich im Vault nichts.
5. Prüfe die Übersicht und bestätige sie.

## Gut zu wissen

- Unterscheidet sich eine vorhandene Datei von der Fassung auf GitHub, bleiben beide erhalten. Deine Fassung liegt als `Name (Konflikt Gerät Datum Uhrzeit).md` daneben.
- Dateien und Ordner, deren Name mit einem Punkt beginnt, werden nicht übertragen. Das gilt auch für `.obsidian`.
- Der Token liegt im Schlüsselspeicher von Obsidian (`SecretStorage`), nicht in den Dateien des Vaults. Wie dieser Speicher auf iOS verschlüsselt, ist nicht dokumentiert. Begrenze den Token deshalb auf ein Repo.
- Das Plugin verbindet sich nur mit `api.github.com` und sammelt keine Nutzungsdaten.

## Entwicklung

```
npm install
npm test
npm run build
```

## Lizenz

[MIT](LICENSE)
