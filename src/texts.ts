// Alle Oberflächentexte an einer Stelle, damit später weitere Sprachen möglich sind.

import type { Permission, Problem } from "./core";

export const texts = {
  tokenHelpIntro: "Repo Courier braucht einen Fine-grained Token von GitHub:",
  tokenHelpSteps: [
    "Repository access: „Only select repositories“ und nur das eine Repo wählen",
    "Permissions: „Contents: Read and write“ (Metadata kommt automatisch dazu)",
    "Expiration: ein Ablaufdatum setzen",
  ],
  tokenHelpLink: "Token auf GitHub anlegen",
  tokenHelpStorage:
    "Der Token wird nur im sicheren Speicher von Obsidian abgelegt, nicht im Vault.",

  tokenName: "Token",
  tokenStored: "Ein Token ist gespeichert. Zum Ersetzen einen neuen einfügen.",
  tokenMissing: "Noch kein Token gespeichert.",
  tokenPlaceholder: "github_pat_…",
  tokenSave: "Speichern und prüfen",
  tokenCheck: "Token prüfen",
  checking: "Prüfe …",
  tokenOk: (login: string) => `Token ist gültig. Angemeldet als ${login}.`,
  tokenNotStored: "Der Token wurde nicht gespeichert.",
  tokenStoredAnyway: "Der Token wurde gespeichert.",

  repoName: "Repository",
  repoDesc: "Alle Repos, die der Token sehen darf.",
  repoChoose: "Bitte wählen",
  repoPrivate: (name: string) => `${name} (privat)`,
  repoReload: "Liste neu laden",
  repoNone: "Der Token darf auf kein Repo zugreifen. Prüfe „Repository access“ beim Token.",
  branchName: "Branch",
  branchDesc: "Der Standard-Branch ist vorbelegt.",
  loading: "Lade …",

  deviceName: "Gerätename",
  deviceDesc: "Steht im Namen von Konfliktkopien.",
  deviceFallback: "Gerät",

  syncName: "Synchronisieren",
  syncDesc: "Zeigt zuerst eine Übersicht. Ohne deine Bestätigung ändert sich nichts.",
  commandSync: "Jetzt synchronisieren",
  syncButton: "Übersicht anzeigen",

  planTitle: "Übersicht",
  planLoading: "Vergleiche mit GitHub …",
  planSource: (repo: string, branch: string, commit: string) =>
    `${repo}, Branch ${branch}, Stand ${commit}`,
  planNothing: "Es gibt nichts zu tun.",
  planRemoteEmpty: "GitHub nennt keine einzige Datei. Deshalb wird nichts gelöscht.",
  planUnchanged: (count: number) => `Unverändert: ${count}`,
  planFolders: (count: number) => `Neue Ordner: ${count}`,
  groupFolders: "Angelegte Ordner",
  planConfirm: "Ausführen",
  cancel: "Abbrechen",
  close: "Schließen",
  groupConflicts: "Konflikte: GitHub behält den Namen, deine Fassung wird kopiert",
  conflictLine: (path: string, copy: string) => `${path} → Kopie: ${copy}`,
  groupDownload: "Neu laden",
  groupUpdate: "Aktualisieren",
  groupMatching: "Schon gleich, wird nicht geladen",
  groupKeptLocal: "Lokal geändert, bleibt auf dem Gerät",
  groupLocalOnly: "Nur auf diesem Gerät, bleibt unverändert",
  groupDeletions: "Auf GitHub gelöscht, kommt in den Papierkorb",
  groupReleased: "Auf GitHub gelöscht, deine geänderte Fassung bleibt hier",
  groupSkipped: "Übersprungen",
  skipReasons: {
    collision: "unterscheidet sich auf GitHub nur in der Schreibweise von einem anderen Pfad",
    unsafe: "unzulässiger Pfad",
    unreadable: "die lokale Datei lässt sich nicht lesen",
    unindexed: "auf GitHub gelöscht, aber Obsidian kennt die Datei nicht; bitte selbst prüfen",
    blocked: "hier liegt eine Datei, der Ordner kann nicht angelegt werden",
  },

  syncRunning: "Synchronisiere …",
  syncProgress: (done: number, total: number) => `Synchronisiere … ${done + 1} von ${total}`,
  syncDone: "Ergebnis",
  summary: (counts: SummaryCounts, aborted: boolean) => {
    const { downloaded, updated, trashed, released, conflicts, open, waiting, folders } = counts;
    const parts = [`${downloaded} geladen`, `${updated} aktualisiert`];
    if (trashed > 0) parts.push(`${trashed} in den Papierkorb`);
    if (released > 0) parts.push(`${released} nur noch hier`);
    if (folders > 0) parts.push(`${folders} Ordner angelegt`);
    parts.push(`${conflicts} Konflikte`, `${open} offen`);
    if (waiting > 0) parts.push(`${waiting} Löschungen warten`);
    return `${aborted ? "Sync abgebrochen" : "Sync beendet"}: ${parts.join(", ")}.`;
  },
  noticeMore: (count: number) => `… und ${count} weitere`,
  deferredLine: (path: string) => `${path}: verschoben, weil gerade geändert`,

  deletionsTitle: (count: number) => `${count} Dateien löschen?`,
  deletionsText:
    "Diese Dateien wurden auf GitHub gelöscht. Sie kommen in den Ordner „.trash“ deines Vaults und lassen sich von dort zurückholen.",
  deletionsConfirm: "In den Papierkorb",
  deletionsDecline: "Nicht jetzt",
  groupDownloaded: "Geladen",
  groupTrashed: "In den Papierkorb verschoben",
  groupOpenDeletions: "Löschungen, die noch warten",
  groupUpdated: "Aktualisiert",
  groupFailed: "Fehlgeschlagen",
  groupDeferred: "Verschoben, weil seit der Übersicht geändert",

  upToDate: "Alles aktuell.",
  tokenExpiring: (expires: Date) =>
    `Der GitHub-Token läuft am ${dateTime(expires)} ab. Lege einen neuen an und füge ihn in den Einstellungen ein.`,

  statusName: "Status",
  statusDesc: "Letzter Sync, Fehler, Konfliktkopien und was nicht hochgeladen wird.",
  statusButton: "Status anzeigen",
  commandStatus: "Status anzeigen",
  statusTitle: "Status",
  statusLoading: "Prüfe den Vault …",
  statusFailed: "Der Status konnte nicht ermittelt werden.",
  statusSource: (repo: string | null, branch: string | null) =>
    repo && branch ? `${repo}, Branch ${branch}` : "Noch kein Repository gewählt.",
  statusUnconfirmed: "Noch nicht abgeglichen: Die erste Übersicht fehlt.",
  statusLastSync: (time: Date | null) =>
    `Letzter erfolgreicher Sync: ${time ? dateTime(time) : "noch keiner"}`,
  statusLastError: (time: Date, message: string) =>
    `Letzter Fehler (${dateTime(time)}): ${message}`,
  statusNoError: "Letzter Fehler: keiner",
  statusToken: (expires: Date) => `Token gültig bis ${dateTime(expires)}`,
  statusClean: "Keine offenen Punkte und keine lokalen Änderungen.",
  statusGroupCopies: "Konfliktkopien",
  statusGroupDeferred: "Verschoben, weil gerade geändert",
  statusGroupChanged: "Lokal geändert, wird nicht hochgeladen",
  statusGroupLocalOnly: "Nur auf diesem Gerät, wird nicht hochgeladen",
  statusGroupDeleted: "Lokal gelöscht, kommt beim nächsten Sync zurück",
};

function dateTime(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(date.getDate())}.${two(date.getMonth() + 1)}.${date.getFullYear()}, ${clockTime(date)} Uhr`;
}

interface SummaryCounts {
  downloaded: number;
  updated: number;
  trashed: number;
  released: number;
  conflicts: number;
  open: number;
  waiting: number;
  folders: number;
}

export function problemMessage(problem: Problem): string {
  switch (problem.kind) {
    case "noToken":
      return "Es ist kein Token gespeichert. Füge in den Einstellungen einen ein.";
    case "auth":
      return "Der Token ist ungültig oder abgelaufen. Lege auf GitHub einen neuen an und füge ihn hier ein.";
    case "permission":
      return problem.accepted.length > 0
        ? `Dem Token fehlt eine Berechtigung: ${describePermissions(problem.accepted)}. Ergänze sie auf GitHub beim Token.`
        : "GitHub verweigert den Zugriff. Prüfe die Berechtigungen des Tokens und ob die Organisation ihn zulässt.";
    case "notFound":
      return "Nicht gefunden. Entweder gibt es das Repo nicht, oder der Token darf auf dieses private Repo nicht zugreifen. Prüfe „Repository access“ beim Token.";
    case "rateLimit":
      return problem.retryAt
        ? `GitHub begrenzt gerade die Anfragen. Versuche es ab ${clockTime(problem.retryAt)} Uhr erneut.`
        : "GitHub begrenzt gerade die Anfragen. Warte ein paar Minuten und versuche es erneut.";
    case "offline":
      return "Keine Verbindung zu GitHub. Prüfe deine Internetverbindung.";
    case "server":
      return `GitHub hat gerade eine Störung (Status ${problem.status}). Versuche es später erneut.`;
    case "emptyRepo":
      return "Dieses Repo hat noch keinen Commit. Lege auf GitHub eine erste Datei an, etwa eine README, und wähle es dann erneut.";
    case "storage":
      return "Der Token konnte nicht gespeichert werden. Starte Obsidian neu und versuche es erneut.";
    case "noRepo":
      return "Wähle zuerst ein Repository und einen Branch.";
    case "truncatedTree":
      return "Dieses Repo ist zu groß: GitHub liefert die Dateiliste nur gekürzt. Es wurde nichts geändert.";
    case "vault":
      return "Zugriff auf eine Datei im Vault ist gescheitert. Prüfe den Dateinamen und den freien Speicher.";
    case "state":
      return "Der Sync-Stand konnte nicht gespeichert werden. Starte den Sync erneut.";
    case "corrupt":
      return "Der geladene Inhalt ist beschädigt und wurde nicht gespeichert. Versuche es erneut.";
    case "busy":
      return "Es läuft bereits ein Sync.";
    case "planOutdated":
      return "Repository oder Branch wurden geändert. Öffne die Übersicht erneut.";
    case "unexpected":
      return problem.status === null
        ? "Unerwarteter Fehler. Versuche es erneut."
        : `Unerwartete Antwort von GitHub (Status ${problem.status}).`;
  }
}

const permissionNames: Record<string, string> = { contents: "Contents", metadata: "Metadata" };
const permissionLevels: Record<string, string> = { read: "Read", write: "Read and write" };

function describePermissions(accepted: Permission[][]): string {
  return accepted
    .map((all) =>
      all
        .map((p) => `„${permissionNames[p.name] ?? p.name}: ${permissionLevels[p.level] ?? p.level}“`)
        .join(" und "),
    )
    .join(" oder ");
}

function clockTime(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
}
