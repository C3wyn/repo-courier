// Ablaufsteuerung: wann ein Sync läuft und was davon gemeldet wird. Kennt Obsidian nicht.

import type { Clock, ConfirmDeletions, RepoCourier, SyncReport } from "./core";
import { problemMessage, texts } from "./texts";

/** Start und Sichtbarwerden der App fallen oft zusammen und sollen nur einmal zählen. */
const SAME_OCCASION_MS = 5000;
const MAX_LINES = 5;

export interface ShownMessage {
  /** Steht die Meldung noch auf dem Bildschirm? */
  visible(): boolean;
}

export interface TriggerUi {
  openOverview(): void;
  confirmDeletions: ConfirmDeletions;
  /** `sticky`: bleibt stehen, bis man sie antippt. */
  showMessage(text: string, sticky: boolean): ShownMessage;
}

export interface SyncTrigger {
  /** Start oder Rückkehr in die App. */
  automatic(): Promise<void>;
  /** Ribbon-Knopf oder Befehl. Erfüllt, wenn auch vorgemerkte Syncs fertig sind. */
  manual(): Promise<void>;
  /** Danach startet nichts mehr. */
  stop(): void;
}

export function createSyncTrigger(
  courier: Pick<RepoCourier, "sync" | "whenIdle" | "tokenWarning">,
  ui: TriggerUi,
  clock: Clock,
): SyncTrigger {
  let current: Promise<void> | null = null;
  /** Höchstens ein vorgemerkter Sync; `true`: von Hand verlangt. */
  let queued: boolean | null = null;
  let stopped = false;
  let lastStart = -Infinity;
  const standing = new Map<string, ShownMessage>();

  function show(text: string, sticky: boolean): void {
    if (!sticky) return void ui.showMessage(text, false);
    if (standing.get(text)?.visible()) return;
    standing.set(text, ui.showMessage(text, true));
  }

  async function runOnce(manual: boolean): Promise<void> {
    await courier.whenIdle();
    if (stopped) return;
    lastStart = clock.now().getTime();
    const result = await courier.sync({
      manual,
      confirmDeletions: async (paths) => (stopped ? null : ui.confirmDeletions(paths)),
    });
    // Offline bleibt ein automatischer Sync stumm, er steht nur im Status.
    let offline = false;
    if (!result.ok) {
      offline = result.problem.kind === "offline";
      if (manual || !offline) show(problemMessage(result.problem), true);
    } else if (result.value.status === "needsOverview") {
      if (manual && !stopped) ui.openOverview();
    } else {
      const outcome = result.value;
      let message = null;
      if (outcome.status === "synced") {
        offline = outcome.report.aborted?.kind === "offline";
        message = reportMessage(outcome.report, manual, !manual && outcome.skippedKnown);
      }
      if (message) show(message.text, message.sticky);
      // Ohne Rückmeldung wirkte der Knopf, als täte er nichts.
      else if (manual) show(texts.upToDate, false);
    }
    if (stopped || (offline && !manual)) return;
    const expires = await courier.tokenWarning().catch(() => null);
    if (expires) show(texts.tokenExpiring(expires), true);
  }

  async function drain(manual: boolean): Promise<void> {
    try {
      let next: boolean | null = manual;
      while (next !== null && !stopped) {
        queued = null;
        await runOnce(next);
        next = queued;
      }
    } finally {
      current = null;
      queued = null;
    }
  }

  function request(manual: boolean): Promise<void> {
    if (stopped) return Promise.resolve();
    if (!manual && clock.now().getTime() - lastStart < SAME_OCCASION_MS) return Promise.resolve();
    if (current) {
      queued = manual || queued === true;
      return current;
    }
    lastStart = clock.now().getTime();
    return (current = drain(manual));
  }

  return {
    automatic: () => request(false),
    manual: () => request(true),
    stop: () => void (stopped = true),
  };
}

/** Kurze Zusammenfassung eines Syncs, `null`, wenn es nichts zu sagen gibt. */
export function reportMessage(
  report: SyncReport,
  manual: boolean,
  /** Übersprungene Dateien wurden schon gemeldet und zählen nur noch mit. */
  quietSkipped = false,
): { text: string; sticky: boolean } | null {
  // Ohne Verbindung meldet sich nur ein von Hand gestarteter Sync.
  const aborted = !manual && report.aborted?.kind === "offline" ? null : report.aborted;
  const errors = [
    ...(aborted ? [problemMessage(aborted)] : []),
    ...(report.remoteEmpty ? [texts.planRemoteEmpty] : []),
    ...report.failed.map(({ path, problem }) => `${path}: ${problemMessage(problem)}`),
    ...(quietSkipped ? [] : report.skipped).map(
      ({ path, reason }) => `${path}: ${texts.skipReasons[reason]}`,
    ),
    ...report.deferred.map(texts.deferredLine),
    ...report.conflicts.map(({ path, copy }) => texts.conflictLine(path, copy)),
  ];
  const { downloaded, updated, trashed, released, conflicts } = report;
  const changed = [downloaded, updated, trashed, released, report.createdFolders].some(
    (list) => list.length > 0,
  );
  // Wartende Löschungen nennt nur ein von Hand gestarteter Sync.
  const waiting = manual && report.pendingDeletions.length > 0;
  if (!changed && errors.length === 0 && !waiting) return null;

  const summary = texts.summary(
    {
      downloaded: downloaded.length,
      updated: updated.length,
      trashed: trashed.length,
      released: released.length,
      conflicts: conflicts.length,
      open: report.failed.length + report.deferred.length + report.skipped.length,
      waiting: report.pendingDeletions.length,
      folders: report.createdFolders.length,
    },
    aborted !== null,
  );
  const lines = errors.slice(0, MAX_LINES);
  if (errors.length > MAX_LINES) lines.push(texts.noticeMore(errors.length - MAX_LINES));
  return { text: [summary, ...lines].join("\n"), sticky: errors.length > 0 };
}
