# Repo Courier

Gleicht einen Obsidian-Vault mit einem GitHub-Repository ab, das sich auch ohne Zutun des Geräts ändert. Dieses Glossar legt die Begriffe für Code, Oberfläche und Dokumentation fest.

## Language

### Stände

**Basis**:
Der letzte Stand einer Datei, der auf Gerät und GitHub gleich war. Gilt nur für ein bestimmtes Repo und einen bestimmten Branch.
_Avoid_: Cache, Snapshot, letzte Version

**Lokale Fassung**:
Der Inhalt einer Datei im Vault dieses Geräts.
_Avoid_: Kopie, Arbeitskopie

**GitHub-Fassung**:
Der Inhalt einer Datei am aktuellen Ende des gewählten Branches.
_Avoid_: Remote, Server-Version, Original

### Bereiche

**Upload-Ordner**:
Ein vom Nutzer freigegebener Ordner samt Unterordnern, aus dem Änderungen vom Gerät zu GitHub gelangen dürfen.
_Avoid_: Sync-Ordner, Schreibordner

**Nur-lesen-Bereich**:
Alles außerhalb der Upload-Ordner. Änderungen gelangen hier nur von GitHub zum Gerät, bearbeiten lassen sich die Dateien trotzdem.
_Avoid_: Schreibgeschützt, gesperrt

**Gerätedatei**:
Eine Datei, die es nur auf diesem Gerät gibt und die nicht hochgeladen wird.
_Avoid_: Lokale Datei, neue Datei

**Versteckter Pfad**:
Ein Pfad, bei dem ein Bestandteil mit einem Punkt beginnt, etwa `.obsidian` oder `.gitkeep`. Er nimmt am Sync nicht teil.
_Avoid_: Ignorierte Datei, Systemdatei

### Vorgänge

**Sync**:
Ein vollständiger Abgleich zwischen Vault und Branch, von Hand oder automatisch gestartet.
_Avoid_: Pull, Push, Backup

**Übersicht**:
Die Vorschau aller geplanten Änderungen, die der Nutzer bestätigt, bevor zum ersten Mal für ein Repo und einen Branch abgeglichen wird.
_Avoid_: Plan, Vorschau, Diff

**Konflikt**:
Lokale Fassung und GitHub-Fassung weichen beide von der Basis und voneinander ab. Ohne Basis genügt es, dass sie sich unterscheiden.
_Avoid_: Clash, Merge-Konflikt

**Konfliktkopie**:
Die zusätzliche Datei, in der bei einem Konflikt die lokale Fassung erhalten bleibt. Die GitHub-Fassung behält den ursprünglichen Namen.
_Avoid_: Backup, Duplikat

**Verschobene Datei**:
Eine Datei, die sich während des Syncs geändert hat und deshalb erst beim nächsten Sync behandelt wird.
_Avoid_: Fehlgeschlagen, übersprungen

**Übersprungene Datei**:
Eine Datei, die das Plugin bewusst nicht anfasst, weil ihr Pfad oder Zustand keinen sicheren Abgleich erlaubt.
_Avoid_: Ignoriert, fehlgeschlagen

**Wartende Löschung**:
Eine auf der anderen Seite gelöschte Datei, deren Löschung noch bestätigt werden muss.
_Avoid_: Offene Löschung, Papierkorb

### Gerät

**Statusansicht**:
Die Anzeige, die den letzten Sync, den letzten Fehler, offene Punkte und alles nennt, was nicht hochgeladen wird.
_Avoid_: Dashboard, Protokoll, Verlauf

**Gerätename**:
Der einstellbare Name, an dem Konfliktkopien und Commits dieses Geräts zu erkennen sind.
_Avoid_: Benutzername, Hostname
