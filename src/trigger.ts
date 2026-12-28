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
  /** Ribbon-Knopf oder Befehl. */
  manual(): Promise<void>;
  /** Danach startet nichts mehr. */
  stop(): void;
}

export function createSyncTrigger(
  courier: Pick<RepoCourier, "sync" | "whenIdle">,
  ui: TriggerUi,
  clock: Clock,
): SyncTrigger {
  let running = false;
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
    if (!result.ok) {
      if (manual || result.problem.kind !== "offline") show(problemMessage(result.problem), true);
    } else if (result.value.status === "needsOverview") {
      if (manual && !stopped) ui.openOverview();
    } else if (result.value.status === "synced") {
      const message = reportMessage(result.value.report, manual);
      if (message) show(message.text, message.sticky);
    }
  }

  async function request(manual: boolean): Promise<void> {
    if (stopped) return;
    if (!manual && clock.now().getTime() - lastStart < SAME_OCCASION_MS) return;
    if (running) {
      queued = manual || queued === true;
      return;
    }
    running = true;
    lastStart = clock.now().getTime();
    try {
      let next: boolean | null = manual;
      while (next !== null && !stopped) {
        queued = null;
        await runOnce(next);
        next = queued;
      }
    } finally {
      running = false;
      queued = null;
    }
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
): { text: string; sticky: boolean } | null {
  // Ohne Verbindung meldet sich nur ein von Hand gestarteter Sync.
  const aborted = !manual && report.aborted?.kind === "offline" ? null : report.aborted;
  const errors = [
    ...(aborted ? [problemMessage(aborted)] : []),
    ...(report.remoteEmpty ? [texts.planRemoteEmpty] : []),
    ...report.failed.map(({ path, problem }) => `${path}: ${problemMessage(problem)}`),
    ...report.skipped.map(({ path, reason }) => `${path}: ${texts.skipReasons[reason]}`),
    ...report.deferred.map(texts.deferredLine),
    ...report.conflicts.map(({ path, copy }) => texts.conflictLine(path, copy)),
  ];
  const { downloaded, updated, trashed, released, conflicts } = report;
  const changed = [downloaded, updated, trashed, released].some((list) => list.length > 0);
  if (!changed && errors.length === 0) return null;

  const summary = texts.summary(
    {
      downloaded: downloaded.length,
      updated: updated.length,
      trashed: trashed.length,
      released: released.length,
      conflicts: conflicts.length,
      open: report.failed.length + report.deferred.length + report.skipped.length,
      waiting: report.openDeletions.length,
    },
    aborted !== null,
  );
  const lines = errors.slice(0, MAX_LINES);
  if (errors.length > MAX_LINES) lines.push(texts.noticeMore(errors.length - MAX_LINES));
  return { text: [summary, ...lines].join("\n"), sticky: errors.length > 0 };
}
