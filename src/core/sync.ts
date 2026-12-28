// Abgleich zwischen Vault und GitHub: Plan erstellen und bestätigten Plan ausführen. Intern.

import { gitBlobSha } from "./sha1";
import type { GitHub, TreeEntry } from "./github";
import {
  conflictPath,
  findName,
  foldKey,
  folderOf,
  isConflictCopyName,
  isHiddenPath,
  isUnsafePath,
  pathKey,
} from "./paths";
import { folderResolver } from "./folders";
import type { VaultAccess } from "./ports";
import { type Problem, ProblemError } from "./problem";

export interface Conflict {
  path: string;
  /** Name, unter dem die lokale Fassung erhalten bleibt. */
  copy: string;
}

export const skipReasons = [
  /** Mehrere Pfade auf GitHub unterscheiden sich nur in der Schreibweise. */
  "collision",
  /** Der Pfad enthält „..“, „\“ oder leere Bestandteile. */
  "unsafe",
  /** Die lokale Datei ließ sich nicht lesen. */
  "unreadable",
  /** Auf GitHub gelöscht, aber der Vault kennt die lokale Datei nicht. */
  "unindexed",
  /** An der Stelle eines Ordners liegt lokal eine Datei. */
  "blocked",
] as const;

export type SkipReason = (typeof skipReasons)[number];

export interface Skipped {
  path: string;
  reason: SkipReason;
}

/** Ab so vielen Löschungen in einem Sync wird nachgefragt. */
const ASK_FROM = 5;

/** `true` löscht, `false` lehnt ab (wird gemerkt), `null`: keine Entscheidung. */
export type ConfirmDeletions = (paths: string[]) => Promise<boolean | null>;

/** Die Übersicht: was ein bestätigter Sync tun wird. */
export interface SyncPlan {
  repo: string;
  branch: string;
  /** Der gezeigte Stand. Genau er wird ausgeführt. */
  commit: string;
  /** Es gibt noch keine Basis für dieses Repo und diesen Branch. */
  firstSync: boolean;
  /** Ordner, die es auf GitHub gibt und lokal noch nicht, Eltern zuerst. */
  folders: string[];
  download: string[];
  update: string[];
  conflicts: Conflict[];
  /** Schon gleich wie auf GitHub, nur die Basis wird gesetzt. */
  matching: string[];
  /** Lokal geändert, auf GitHub unverändert: bleibt, wie es ist. */
  keptLocal: string[];
  /** Gibt es nur auf diesem Gerät. */
  localOnly: string[];
  /** Auf GitHub gelöscht, lokal unverändert: kommt in den Papierkorb. */
  deletions: string[];
  /** Auf GitHub gelöscht, lokal geändert: bleibt als reine Gerätedatei. */
  released: string[];
  /** GitHub nennt gar keine Datei. Dann wird nichts gelöscht. */
  remoteEmpty: boolean;
  skipped: Skipped[];
  unchanged: number;
}

export interface SyncReport {
  createdFolders: string[];
  downloaded: string[];
  updated: string[];
  conflicts: Conflict[];
  matched: number;
  /** In den Papierkorb verschoben. */
  trashed: string[];
  released: string[];
  /** Noch nicht ausgeführte Löschungen. */
  pendingDeletions: string[];
  skipped: Skipped[];
  remoteEmpty: boolean;
  /** Seit dem Einlesen geändert und deshalb nicht angefasst. */
  deferred: string[];
  failed: { path: string; problem: Problem }[];
  /** Fehler, der auch alle übrigen Dateien getroffen hätte; danach wurde nichts mehr versucht. */
  aborted: Problem | null;
}

interface Step {
  kind: "download" | "update" | "conflict";
  /** Pfad im Vault, in der dort vorhandenen Schreibweise. */
  path: string;
  key: string;
  /** Eingelesener Stand, `null`: die Datei fehlte. */
  localSha: string | null;
  remoteSha: string;
  copy: string | null;
}

export interface Work {
  steps: Step[];
  /** Basiseinträge ohne Schreibvorgang. */
  matching: [string, string][];
  time: Date;
  device: string;
  /** Namen auf GitHub, die eine Konfliktkopie nicht belegen darf. */
  taken: Set<string>;
  deletions: Deletion[];
  /** Basiseinträge, die ohne Schreibvorgang entfallen. */
  forget: string[];
}

interface Deletion {
  path: string;
  key: string;
  /** Stand der Basis; nur eine unveränderte Datei wird gelöscht. */
  sha: string;
}

/** Änderung an der gespeicherten Basis. `null` entfernt die Angabe. */
export interface BaseChange {
  set?: [string, string][];
  remove?: string[];
  synced?: string | null;
  declined?: string[] | null;
}

export async function createPlan(
  vault: VaultAccess,
  entries: TreeEntry[],
  base: Record<string, string> | null,
  context: { repo: string; branch: string; commit: string; device: string; time: Date },
): Promise<{ plan: SyncPlan; work: Work }> {
  const { repo, branch, commit, device, time } = context;
  const plan: SyncPlan = {
    repo,
    branch,
    commit,
    firstSync: base === null,
    folders: [],
    download: [],
    update: [],
    conflicts: [],
    matching: [],
    keptLocal: [],
    localOnly: [],
    deletions: [],
    released: [],
    remoteEmpty: false,
    skipped: [],
    unchanged: 0,
  };
  const basis = new Map(Object.entries(base ?? {}));
  await saveEditors(vault);

  const local = new Map<string, string>();
  for (const path of await inVault(() => vault.list())) local.set(pathKey(path), path);

  // Submodule und symbolische Links bleiben unangetastet.
  const files = entries.filter(
    (entry) => entry.type === "blob" && entry.mode !== "120000" && !isHiddenOrIgnored(entry.path),
  );
  const spellings = new Map<string, number>();
  for (const { path } of files) spellings.set(foldKey(path), (spellings.get(foldKey(path)) ?? 0) + 1);
  const taken = new Set(spellings.keys());
  const work: Work = { steps: [], matching: [], time, device, taken, deletions: [], forget: [] };
  const folders = folderResolver(vault);
  // GitHub-Pfade, die lokal eine Datei anderer Schreibweise treffen.
  const aliased = new Set<string>();

  for (const { path: remotePath, sha: remoteSha } of files) {
    const key = pathKey(remotePath);
    if (isUnsafePath(remotePath)) {
      plan.skipped.push({ path: remotePath, reason: "unsafe" });
      continue;
    }
    if (spellings.get(foldKey(remotePath))! > 1) {
      plan.skipped.push({ path: remotePath, reason: "collision" });
      continue;
    }

    let path = local.get(key) ?? remotePath;
    let content: Uint8Array | null;
    try {
      if (!local.has(key)) {
        path = await folders.resolve(remotePath);
        path = local.get(pathKey(path)) ?? path;
      }
      // Fragt das Dateisystem, nicht das Verzeichnis des Vaults: das kann unvollständig sein.
      content = await vault.read(path);
    } catch {
      plan.skipped.push({ path, reason: "unreadable" });
      continue;
    }
    if (content && !local.has(key)) aliased.add(foldKey(remotePath));
    const localSha = content && gitBlobSha(content);
    const baseSha = basis.get(key);
    const step = { path, key, localSha, remoteSha, copy: null };

    if (localSha === remoteSha) {
      if (baseSha === remoteSha) plan.unchanged++;
      else {
        plan.matching.push(path);
        work.matching.push([key, remoteSha]);
      }
    } else if (localSha === null) {
      plan.download.push(path);
      work.steps.push({ ...step, kind: "download" });
    } else if (localSha === baseSha) {
      plan.update.push(path);
      work.steps.push({ ...step, kind: "update" });
    } else if (remoteSha === baseSha) {
      plan.keptLocal.push(path);
    } else {
      try {
        const { copy } = await findCopy(vault, path, localSha, device, time, taken);
        plan.conflicts.push({ path, copy });
        work.steps.push({ ...step, kind: "conflict", copy });
      } catch {
        plan.skipped.push({ path, reason: "unreadable" });
      }
    }
  }

  await planFolders(vault, folders.subfolders, entries, plan);

  // Ordner zählen nicht: An die Stelle einer Datei kann ein Ordner getreten sein.
  const present = entries.filter((entry) => entry.type !== "tree");
  plan.remoteEmpty = present.length === 0 && basis.size > 0;
  if (!plan.remoteEmpty) {
    const presentKeys = new Set(present.map((entry) => pathKey(entry.path)));
    // Ein Submodul oder Link an Stelle eines Ordners ersetzt dessen Dateien, löscht sie aber nicht.
    const replaced = present
      .filter((entry) => entry.type === "commit" || entry.mode === "120000")
      .map((entry) => `${pathKey(entry.path)}/`);

    for (const [key, baseSha] of [...basis].sort(([a], [b]) => a.localeCompare(b))) {
      if (presentKeys.has(key) || replaced.some((folder) => key.startsWith(folder))) continue;
      if (isHiddenPath(key) || isUnsafePath(key)) continue;
      // Wegen Kollision übersprungen: unklar, welche Fassung diese Datei ersetzt.
      if ((spellings.get(foldKey(key)) ?? 0) > 1) continue;
      // Nur die Schreibweise hat sich geändert, und lokal ist es dieselbe Datei.
      if (aliased.has(foldKey(key))) {
        work.forget.push(key);
        continue;
      }
      let path = local.get(key) ?? key;
      let content: Uint8Array | null;
      try {
        if (!local.has(key)) {
          path = await folders.resolve(key);
          path = local.get(pathKey(path)) ?? path;
        }
        content = await vault.read(path);
      } catch {
        plan.skipped.push({ path, reason: "unreadable" });
        continue;
      }
      if (!content) work.forget.push(key);
      else if (gitBlobSha(content) !== baseSha) {
        work.forget.push(key);
        plan.released.push(path);
      } else if (!local.has(pathKey(path))) plan.skipped.push({ path, reason: "unindexed" });
      else {
        plan.deletions.push(path);
        work.deletions.push({ path, key, sha: baseSha });
      }
    }
  }

  const remote = new Set(entries.map((entry) => pathKey(entry.path)));
  const listed = new Set([...plan.deletions, ...plan.released]);
  plan.localOnly = [...local]
    .filter(([key, path]) => !remote.has(key) && !aliased.has(foldKey(path)) && !isHiddenPath(path))
    .filter(([, path]) => !listed.has(path))
    .map(([, path]) => path)
    .sort((a, b) => a.localeCompare(b));
  return { plan, work };
}

/**
 * Ordner aus dem Tree, die lokal fehlen, auch wenn darin nur Verstecktes liegt. Ein vorhandener
 * Ordner anderer Schreibweise oder Normalform wird mitbenutzt.
 */
async function planFolders(
  vault: VaultAccess,
  subfolders: (folder: string) => Promise<string[]>,
  entries: TreeEntry[],
  plan: SyncPlan,
): Promise<void> {
  const spellings = new Map<string, number>();
  for (const { path } of entries) {
    spellings.set(foldKey(path), (spellings.get(foldKey(path)) ?? 0) + 1);
  }
  const folders = entries
    .filter(({ type, path }) => type === "tree" && !isHiddenPath(path) && !isUnsafePath(path))
    .map(({ path }) => path)
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));

  /** Ordner auf GitHub → Pfad im Vault. Was hier fehlt, samt allem darunter, bleibt aus. */
  const resolved = new Map<string, { path: string; missing: boolean }>([
    ["", { path: "", missing: false }],
  ]);

  for (const remotePath of folders) {
    const parent = resolved.get(folderOf(remotePath));
    if (!parent) continue;
    const name = remotePath.slice(remotePath.lastIndexOf("/") + 1);
    const at = (child: string) => (parent.path ? `${parent.path}/${child}` : child);
    const collides = spellings.get(foldKey(remotePath))! > 1;
    try {
      const existing = parent.missing
        ? undefined
        : findName(await subfolders(parent.path), name);
      if (collides) {
        // Ein vorhandener Ordner bleibt, aber keine der Schreibweisen wird neu angelegt.
        if (existing === undefined) plan.skipped.push({ path: remotePath, reason: "collision" });
      } else if (existing !== undefined) {
        resolved.set(remotePath, { path: at(existing), missing: false });
      } else if (!parent.missing && findName(await vault.listFolder(parent.path), name) !== undefined) {
        plan.skipped.push({ path: at(name), reason: "blocked" });
      } else {
        resolved.set(remotePath, { path: at(name), missing: true });
        plan.folders.push(at(name));
      }
    } catch {
      plan.skipped.push({ path: at(name), reason: "unreadable" });
    }
  }
}

/** Unsichere Pfade werden nicht still ignoriert, sondern gemeldet. */
function isHiddenOrIgnored(path: string): boolean {
  return isHiddenPath(path) && !isUnsafePath(path);
}

/**
 * Sucht eine Konfliktkopie mit gleichem Inhalt, etwa aus einem abgebrochenen Sync.
 * Gibt es keine, wird der nächste freie Name vorgeschlagen.
 */
async function findCopy(
  vault: VaultAccess,
  path: string,
  sha: string,
  device: string,
  time: Date,
  taken: Set<string>,
  preferred?: string,
): Promise<{ copy: string; exists: boolean }> {
  const folder = folderOf(path);
  const shaAt = async (candidate: string) => {
    const content = await vault.read(candidate);
    return content && gitBlobSha(content);
  };
  for (const name of await vault.listFolder(folder)) {
    if (!isConflictCopyName(name, path)) continue;
    const candidate = folder ? `${folder}/${name}` : name;
    if ((await shaAt(candidate)) === sha) return { copy: candidate, exists: true };
  }
  for (let number = preferred ? 0 : 1; ; number++) {
    const candidate = number === 0 ? preferred! : conflictPath(path, device, time, number);
    if (taken.has(foldKey(candidate))) continue;
    const existing = await shaAt(candidate);
    if (existing === null) return { copy: candidate, exists: false };
    if (existing === sha) return { copy: candidate, exists: true };
  }
}

export interface Execution {
  vault: VaultAccess;
  github: GitHub;
  plan: SyncPlan;
  work: Work;
  /** Von Hand gestartet: fragt auch nach bereits abgelehnten Löschungen. */
  manual: boolean;
  declined: string[] | null;
  save: (change: BaseChange) => Promise<void>;
  /** Wirft, wenn Repo oder Branch inzwischen gewechselt wurden. */
  assertCurrent: () => Promise<void>;
  onProgress: (done: number, total: number) => void;
  confirmDeletions?: ConfirmDeletions | undefined;
}

export async function executePlan(execution: Execution): Promise<SyncReport> {
  const { plan, work, save, onProgress } = execution;
  const report: SyncReport = {
    createdFolders: [],
    downloaded: [],
    updated: [],
    conflicts: [],
    matched: 0,
    trashed: [],
    released: [],
    pendingDeletions: [],
    skipped: [...plan.skipped],
    remoteEmpty: plan.remoteEmpty,
    deferred: [],
    failed: [],
    aborted: null,
  };
  // Auch ohne Dateien: Ab jetzt ist die erste Übersicht bestätigt.
  // Der Commit gilt erst wieder als abgeglichen, wenn am Ende nichts offen ist.
  await save({ set: work.matching, remove: work.forget, synced: null });
  report.matched = work.matching.length;
  report.released = [...plan.released];

  for (const path of plan.folders) {
    await guard(report, path, async () => {
      await execution.vault.createFolder(path);
      report.createdFolders.push(path);
    });
  }

  for (const [index, step] of work.steps.entries()) {
    onProgress(index, work.steps.length);
    if (!(await guard(report, step.path, () => executeStep(execution, step, report)))) break;
  }
  if (!report.aborted) await executeDeletions(execution, report);
  else report.pendingDeletions = [...plan.deletions];

  const complete =
    !report.aborted &&
    !report.remoteEmpty &&
    report.deferred.length === 0 &&
    report.failed.length === 0 &&
    report.skipped.length === 0 &&
    report.pendingDeletions.length === 0;
  if (complete) {
    // Ohne diese Angabe liest der nächste Sync nur den Stand neu.
    await save({ synced: plan.commit }).catch(() => {});
  }
  return report;
}

/** Führt den Vorgang für eine Datei aus. `false`: danach ist nichts mehr zu versuchen. */
async function guard(report: SyncReport, path: string, run: () => Promise<void>): Promise<boolean> {
  try {
    await run();
  } catch (error) {
    const problem: Problem = error instanceof ProblemError ? error.problem : { kind: "vault" };
    if (["auth", "rateLimit", "offline", "planOutdated"].includes(problem.kind)) {
      report.aborted = problem;
      return false;
    }
    report.failed.push({ path, problem });
  }
  return true;
}

async function executeDeletions(execution: Execution, report: SyncReport): Promise<void> {
  const { vault, plan, work, manual, declined, save, assertCurrent } = execution;
  if (work.deletions.length === 0) {
    // Ein leerer Stand sagt nichts darüber, ob die abgelehnten Löschungen erledigt sind.
    if (declined && !plan.remoteEmpty) await save({ declined: null });
    return;
  }

  if (work.deletions.length >= ASK_FROM) {
    const keys = work.deletions.map(({ key }) => key);
    const asked = manual || JSON.stringify(keys) !== JSON.stringify(declined);
    const answer = asked ? await execution.confirmDeletions?.([...plan.deletions]) : null;
    if (answer !== true) {
      report.pendingDeletions = [...plan.deletions];
      if (answer === false) await save({ declined: keys });
      return;
    }
  }
  if (declined) await save({ declined: null });

  for (const [index, { path, key, sha }] of work.deletions.entries()) {
    const proceed = await guard(report, path, async () => {
      // Die Rückfrage kann lange offen gewesen sein.
      await assertCurrent();
      const unchanged = await unchangedContent(vault, path, sha);
      if (!unchanged) {
        report.deferred.push(path);
      } else if (await vault.trash(path)) {
        report.trashed.push(path);
        await save({ remove: [key] });
      } else {
        report.skipped.push({ path, reason: "unindexed" });
      }
    });
    if (!proceed) {
      report.pendingDeletions = plan.deletions.slice(index);
      return;
    }
  }
}

/**
 * Speichert zuerst offene Editoren und vergleicht dann die Datei mit dem eingelesenen Stand.
 * `null`: Sie hat sich geändert und wird nicht angefasst.
 */
async function unchangedContent(vault: VaultAccess, path: string, sha: string | null) {
  if (!(await saveEditors(vault, path))) return null;
  const current = await vault.read(path);
  return (current && gitBlobSha(current)) === sha ? { current } : null;
}

export async function saveEditors(vault: VaultAccess, path?: string): Promise<boolean> {
  try {
    return await vault.saveEditors(path);
  } catch {
    return false;
  }
}

async function executeStep(
  execution: Execution,
  step: Step,
  report: SyncReport,
): Promise<void> {
  const { vault, github, plan, work, save } = execution;
  const { path, key, localSha, remoteSha } = step;
  const content = await github.blob(plan.repo, remoteSha);
  if (gitBlobSha(content) !== remoteSha) throw new ProblemError({ kind: "corrupt" });

  // Liefert den aktuellen Inhalt, solange er noch dem eingelesenen Stand entspricht.
  const unchanged = async () => {
    const found = await unchangedContent(vault, path, localSha);
    if (!found) report.deferred.push(path);
    return found;
  };

  const before = await unchanged();
  if (!before) return;

  if (step.kind === "conflict") {
    // Der in der Übersicht genannte Name gilt, solange er noch frei ist.
    const found = await findCopy(vault, path, localSha!, work.device, work.time, work.taken, step.copy!);
    if (!found.exists) await vault.create(found.copy, before.current!);
    if (!(await unchanged())) return;
    await vault.overwrite(path, content);
    // Erst melden, dann speichern: Was geschrieben ist, erfährt der Nutzer auf jeden Fall.
    report.conflicts.push({ path, copy: found.copy });
    await save({ set: [[key, remoteSha]] });
    return;
  }

  if (step.kind === "download") await vault.create(path, content);
  else await vault.overwrite(path, content);
  (step.kind === "download" ? report.downloaded : report.updated).push(path);
  await save({ set: [[key, remoteSha]] });
}

/** Fehlt dem Gerät keine Datei der Basis? Im Zweifel `false`, dann wird voll abgeglichen. */
export async function hasAllFiles(
  vault: VaultAccess,
  files: Record<string, string>,
): Promise<boolean> {
  const folders = new Map<string, string[]>();
  for (const path of Object.keys(files)) {
    const folder = folderOf(path);
    folders.set(folder, [...(folders.get(folder) ?? []), path]);
  }
  const { resolve } = folderResolver(vault);
  try {
    for (const paths of folders.values()) {
      // Lokal kann der Ordner anders geschrieben sein als in der Basis.
      const folder = folderOf(await resolve(paths[0]!));
      const names = new Set((await vault.listFolder(folder)).map(pathKey));
      for (const path of paths) {
        const name = path.slice(path.lastIndexOf("/") + 1);
        if (!names.has(name) && (await vault.read(await resolve(path))) === null) return false;
      }
    }
  } catch {
    return false;
  }
  return true;
}

export async function inVault<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw new ProblemError({ kind: "vault" });
  }
}
