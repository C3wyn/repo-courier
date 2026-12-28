// Was die Statusansicht zeigt: der gemerkte Ausgang der Syncs und die lokalen Änderungen. Intern.

import { folderResolver } from "./folders";
import { foldKey, folderOf, isConflictCopyName, isHiddenPath, pathKey } from "./paths";
import type { StoredProblem, StoredStatus, VaultAccess } from "./ports";
import type { Permission, Problem } from "./problem";
import { gitBlobSha } from "./sha1";
import { inVault, saveEditors, type Skipped, skipReasons, type SyncReport } from "./sync";

export interface ConflictCopy {
  path: string;
  original: string;
}

export interface LocalChanges {
  /** Weicht von der Basis ab. */
  changed: string[];
  /** Nicht in der Basis, ohne Konfliktkopien. */
  localOnly: string[];
  /** In der Basis, aber nicht mehr auf dem Gerät. */
  deleted: string[];
  conflictCopies: ConflictCopy[];
  unreadable: string[];
}

export const emptyStatus = (repo: string, branch: string): StoredStatus => ({
  repo,
  branch,
  pendingDeletions: [],
  skipped: [],
  deferred: [],
  failed: [],
  remoteEmpty: false,
});

/** Ein Sync, der bis zum Ende kam, ohne dass etwas offen ist. */
export function upToDateStatus(status: StoredStatus, time: Date): StoredStatus {
  const { repo, branch, lastError } = status;
  return {
    ...emptyStatus(repo, branch),
    ...(lastError ? { lastError } : {}),
    lastSync: time.toISOString(),
  };
}

export function reportStatus(status: StoredStatus, report: SyncReport, time: Date): StoredStatus {
  const { pendingDeletions, skipped, deferred, failed, remoteEmpty, aborted } = report;
  const next: StoredStatus = {
    ...status,
    pendingDeletions,
    skipped,
    deferred,
    failed: failed.map(({ path, problem }) => ({ path, problem: storeProblem(problem) })),
    remoteEmpty,
  };
  return aborted ? errorStatus(next, aborted, time) : { ...next, lastSync: time.toISOString() };
}

export const errorStatus = (status: StoredStatus, problem: Problem, time: Date): StoredStatus => ({
  ...status,
  lastError: { time: time.toISOString(), problem: storeProblem(problem) },
});

export function sameSkipped(a: Skipped[], b: Skipped[]): boolean {
  const key = (list: Skipped[]) =>
    JSON.stringify(list.map(({ path, reason }) => [path, reason]).sort());
  return key(a) === key(b);
}

/** Berechtigungen stammen aus einem Header von GitHub: nur schlichte Namen werden gespeichert. */
function cleanPermissions(raw: unknown): Permission[][] {
  if (!Array.isArray(raw)) return [];
  const word = (value: unknown) => typeof value === "string" && /^[a-z0-9_]{1,40}$/i.test(value);
  return raw
    .filter(Array.isArray)
    .map((all: unknown[]) =>
      all
        .map(record)
        .filter((entry) => word(entry["name"]) && word(entry["level"]))
        .map((entry) => ({ name: entry["name"] as string, level: entry["level"] as string })),
    )
    .filter((all) => all.length > 0);
}

export function storeProblem(problem: Problem): StoredProblem {
  if (problem.kind === "rateLimit") {
    return { kind: "rateLimit", retryAt: toIso(problem.retryAt) };
  }
  if (problem.kind === "permission") {
    return { kind: "permission", accepted: cleanPermissions(problem.accepted) };
  }
  return problem;
}

type Kind = Problem["kind"];
type Readers = {
  [K in Kind]: (raw: Record<string, unknown>) => Extract<Problem, { kind: K }> | null;
};

/** Je Fehlerart ein Leser. Fehlt eine Art, scheitert der Typecheck. */
const readers: Readers = {
  noToken: () => ({ kind: "noToken" }),
  auth: () => ({ kind: "auth" }),
  notFound: () => ({ kind: "notFound" }),
  offline: () => ({ kind: "offline" }),
  emptyRepo: () => ({ kind: "emptyRepo" }),
  storage: () => ({ kind: "storage" }),
  noRepo: () => ({ kind: "noRepo" }),
  truncatedTree: () => ({ kind: "truncatedTree" }),
  vault: () => ({ kind: "vault" }),
  state: () => ({ kind: "state" }),
  corrupt: () => ({ kind: "corrupt" }),
  busy: () => ({ kind: "busy" }),
  planOutdated: () => ({ kind: "planOutdated" }),
  permission: ({ accepted }) => ({ kind: "permission", accepted: cleanPermissions(accepted) }),
  rateLimit: ({ retryAt }) => ({ kind: "rateLimit", retryAt: readDate(retryAt) }),
  server: ({ status }) => (typeof status === "number" ? { kind: "server", status } : null),
  unexpected: ({ status }) => ({
    kind: "unexpected",
    status: typeof status === "number" ? status : null,
  }),
};

/** `null`: unbrauchbar. */
export function readProblem(raw: unknown): Problem | null {
  const problem = record(raw);
  const kind = problem["kind"];
  if (typeof kind !== "string" || !Object.prototype.hasOwnProperty.call(readers, kind)) return null;
  return readers[kind as Kind](problem);
}

/** Für bereits geprüfte Angaben: macht aus der gespeicherten Form wieder ein `Problem`. */
export const toProblem = (problem: StoredProblem): Problem =>
  problem.kind === "rateLimit"
    ? { kind: "rateLimit", retryAt: readDate(problem.retryAt) }
    : problem;

export function readDate(raw: unknown): Date | null {
  if (typeof raw !== "string") return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

const toIso = (date: Date | null) =>
  date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;

/** Der Status gilt nur für sein Repo und seinen Branch. Unbrauchbare Angaben entfallen einzeln. */
export function readStatus(
  raw: unknown,
  repo: string | null,
  branch: string | null,
): StoredStatus | null {
  const status = record(raw);
  if (!repo || !branch || status["repo"] !== repo || status["branch"] !== branch) return null;
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const strings = (value: unknown) =>
    list(value).filter((item): item is string => typeof item === "string");

  const lastSync = toIso(readDate(status["lastSync"]));
  const error = record(status["lastError"]);
  const errorTime = toIso(readDate(error["time"]));
  const errorProblem = readProblem(error["problem"]);
  return {
    repo,
    branch,
    ...(lastSync ? { lastSync } : {}),
    ...(errorTime && errorProblem
      ? { lastError: { time: errorTime, problem: storeProblem(errorProblem) } }
      : {}),
    pendingDeletions: strings(status["pendingDeletions"]),
    skipped: list(status["skipped"]).flatMap((item) => {
      const { path, reason } = record(item);
      const known = skipReasons.find((candidate) => candidate === reason);
      return typeof path === "string" && known ? [{ path, reason: known }] : [];
    }),
    deferred: strings(status["deferred"]),
    failed: list(status["failed"]).flatMap((item) => {
      const { path, problem } = record(item);
      const read = readProblem(problem);
      return typeof path === "string" && read ? [{ path, problem: storeProblem(read) }] : [];
    }),
    remoteEmpty: status["remoteEmpty"] === true,
  };
}

export function record(value: unknown): Record<string, unknown> {
  return (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
}

/** Vergleicht den Vault mit der Basis. Fragt GitHub nicht und ändert keine Datei. */
export async function scanLocal(
  vault: VaultAccess,
  base: Record<string, string>,
): Promise<LocalChanges> {
  await saveEditors(vault);
  const local = new Map<string, string>();
  const folded = new Map<string, string>();
  for (const path of await inVault(() => vault.list())) {
    if (isHiddenPath(path)) continue;
    local.set(pathKey(path), path);
    folded.set(foldKey(path), path);
  }

  const found: LocalChanges = {
    changed: [],
    localOnly: [],
    deleted: [],
    conflictCopies: [],
    unreadable: [],
  };
  /** Dateien, die zu einem Eintrag der Basis gehören. */
  const known = new Set<string>();
  const { resolve } = folderResolver(vault);

  for (const [key, sha] of Object.entries(base)) {
    if (isHiddenPath(key)) continue;
    let path = local.get(key) ?? key;
    let content: Uint8Array | null;
    try {
      if (!local.has(key)) {
        path = await resolve(key);
        path = local.get(pathKey(path)) ?? path;
      }
      // Das Dateisystem zählt: Das Verzeichnis des Vaults kann unvollständig sein.
      content = await vault.read(path);
    } catch {
      known.add(path);
      found.unreadable.push(path);
      continue;
    }
    if (!content) {
      found.deleted.push(path);
      continue;
    }
    // Auf manchen Geräten trifft auch eine andere Schreibweise dieselbe Datei.
    if (!local.has(pathKey(path))) path = folded.get(foldKey(key)) ?? path;
    known.add(path);
    if (gitBlobSha(content) !== sha) found.changed.push(path);
  }

  // Schlüssel je Ordner, damit nur Nachbarn als Original in Frage kommen.
  const folders = new Map<string, string[]>();
  const existing = new Set([...local.values(), ...known]);
  for (const path of existing) {
    const folder = pathKey(folderOf(path));
    folders.set(folder, [...(folders.get(folder) ?? []), path]);
  }
  const copies = new Set<string>();
  for (const path of existing) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (!name.includes(" (Konflikt ")) continue;
    const original = folders
      .get(pathKey(folderOf(path)))!
      .find((candidate) => isConflictCopyName(name, candidate));
    if (!original) continue;
    copies.add(path);
    found.conflictCopies.push({ path, original });
  }

  found.localOnly = [...local.values()].filter((path) => !known.has(path) && !copies.has(path));
  const byName = (a: string, b: string) => a.localeCompare(b);
  found.changed.sort(byName);
  found.localOnly.sort(byName);
  found.deleted.sort(byName);
  found.conflictCopies.sort((a, b) => byName(a.path, b.path));
  return found;
}
