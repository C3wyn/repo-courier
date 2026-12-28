// Abgleich zwischen Vault und GitHub: Plan erstellen und bestätigten Plan ausführen. Intern.

import { gitBlobSha } from "./sha1";
import type { GitHub, TreeEntry } from "./github";
import {
  conflictPath,
  foldKey,
  folderOf,
  isConflictCopyName,
  isHiddenPath,
  isUnsafePath,
  pathKey,
} from "./paths";
import type { VaultAccess } from "./ports";
import { type Problem, ProblemError } from "./problem";

export interface Conflict {
  path: string;
  /** Name, unter dem die lokale Fassung erhalten bleibt. */
  copy: string;
}

export type SkipReason =
  /** Mehrere Pfade auf GitHub unterscheiden sich nur in der Schreibweise. */
  | "collision"
  /** Der Pfad enthält „..“, „\“ oder leere Bestandteile. */
  | "unsafe"
  /** Die lokale Datei ließ sich nicht lesen. */
  | "unreadable";

/** Die Übersicht: was ein bestätigter Sync tun wird. */
export interface SyncPlan {
  repo: string;
  branch: string;
  /** Der gezeigte Stand. Genau er wird ausgeführt. */
  commit: string;
  /** Es gibt noch keine Basis für dieses Repo und diesen Branch. */
  firstSync: boolean;
  download: string[];
  update: string[];
  conflicts: Conflict[];
  /** Schon gleich wie auf GitHub, nur die Basis wird gesetzt. */
  matching: string[];
  /** Lokal geändert, auf GitHub unverändert: bleibt, wie es ist. */
  keptLocal: string[];
  /** Gibt es nur auf diesem Gerät. */
  localOnly: string[];
  skipped: { path: string; reason: SkipReason }[];
  unchanged: number;
}

export interface SyncReport {
  downloaded: string[];
  updated: string[];
  conflicts: Conflict[];
  matched: number;
  /** Seit der Übersicht geändert und deshalb nicht angefasst. */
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
    download: [],
    update: [],
    conflicts: [],
    matching: [],
    keptLocal: [],
    localOnly: [],
    skipped: [],
    unchanged: 0,
  };
  const basis = new Map(Object.entries(base ?? {}));

  const local = new Map<string, string>();
  for (const path of await inVault(() => vault.list())) local.set(pathKey(path), path);

  // Submodule und symbolische Links bleiben unangetastet.
  const files = entries.filter(
    (entry) => entry.type === "blob" && entry.mode !== "120000" && !isHiddenOrIgnored(entry.path),
  );
  const spellings = new Map<string, number>();
  for (const { path } of files) spellings.set(foldKey(path), (spellings.get(foldKey(path)) ?? 0) + 1);
  const taken = new Set(spellings.keys());
  const work: Work = { steps: [], matching: [], time, device, taken };
  // GitHub-Pfade, die lokal eine Datei anderer Schreibweise treffen.
  const aliased = new Set<string>();

  for (const { path: remotePath, sha: remoteSha } of files) {
    const key = pathKey(remotePath);
    const path = local.get(key) ?? remotePath;
    if (isUnsafePath(remotePath)) {
      plan.skipped.push({ path: remotePath, reason: "unsafe" });
      continue;
    }
    if (spellings.get(foldKey(remotePath))! > 1) {
      plan.skipped.push({ path: remotePath, reason: "collision" });
      continue;
    }

    let content: Uint8Array | null;
    try {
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

  const remote = new Set(entries.map((entry) => pathKey(entry.path)));
  plan.localOnly = [...local]
    .filter(([key, path]) => !remote.has(key) && !aliased.has(foldKey(path)) && !isHiddenPath(path))
    .map(([, path]) => path)
    .sort((a, b) => a.localeCompare(b));
  return { plan, work };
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

export async function executePlan(
  vault: VaultAccess,
  github: GitHub,
  plan: SyncPlan,
  work: Work,
  /** Schreibt Basiseinträge fort. */
  saveBase: (entries: [string, string][]) => Promise<void>,
  onProgress: (done: number, total: number) => void,
): Promise<SyncReport> {
  const report: SyncReport = {
    downloaded: [],
    updated: [],
    conflicts: [],
    matched: 0,
    deferred: [],
    failed: [],
    aborted: null,
  };
  // Auch ohne Dateien: Ab jetzt ist die erste Übersicht bestätigt.
  await saveBase(work.matching);
  report.matched = work.matching.length;

  for (const [index, step] of work.steps.entries()) {
    onProgress(index, work.steps.length);
    try {
      await executeStep(vault, github, plan, work, step, report, saveBase);
    } catch (error) {
      const problem: Problem =
        error instanceof ProblemError ? error.problem : { kind: "vault" };
      if (problem.kind === "auth" || problem.kind === "rateLimit" || problem.kind === "planOutdated") {
        report.aborted = problem;
        break;
      }
      report.failed.push({ path: step.path, problem });
    }
  }
  return report;
}

async function executeStep(
  vault: VaultAccess,
  github: GitHub,
  plan: SyncPlan,
  work: Work,
  step: Step,
  report: SyncReport,
  saveBase: (entries: [string, string][]) => Promise<void>,
): Promise<void> {
  const { path, key, localSha, remoteSha } = step;
  const content = await github.blob(plan.repo, remoteSha);
  if (gitBlobSha(content) !== remoteSha) throw new ProblemError({ kind: "corrupt" });

  // Liefert den aktuellen Inhalt, solange er noch dem eingelesenen Stand entspricht.
  const unchanged = async () => {
    const current = await vault.read(path);
    if ((current && gitBlobSha(current)) === localSha) return { current };
    report.deferred.push(path);
    return null;
  };

  const before = await unchanged();
  if (!before) return;

  if (step.kind === "conflict") {
    // Der in der Übersicht genannte Name gilt, solange er noch frei ist.
    const found = await findCopy(vault, path, localSha!, work.device, work.time, work.taken, step.copy!);
    if (!found.exists) await vault.create(found.copy, before.current!);
    if (!(await unchanged())) return;
    await vault.overwrite(path, content);
    await saveBase([[key, remoteSha]]);
    report.conflicts.push({ path, copy: found.copy });
    return;
  }

  if (step.kind === "download") await vault.create(path, content);
  else await vault.overwrite(path, content);
  await saveBase([[key, remoteSha]]);
  (step.kind === "download" ? report.downloaded : report.updated).push(path);
}

async function inVault<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw new ProblemError({ kind: "vault" });
  }
}
