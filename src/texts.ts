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
};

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
