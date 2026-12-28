// Übersicht anzeigen, bestätigen lassen, ausführen und das Ergebnis melden.

import { type App, Modal, Setting } from "obsidian";
import type { ConfirmDeletions, RepoCourier, SyncPlan, SyncReport } from "../core";
import { problemMessage, texts } from "../texts";
import { reportMessage } from "../trigger";
import { showMessage } from "./ui";

interface Group {
  title: string;
  lines: string[];
  isError?: boolean;
}

export class SyncModal extends Modal {
  private closed = false;

  constructor(
    app: App,
    private readonly courier: RepoCourier,
    private readonly confirmDeletions: ConfirmDeletions,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.closed = false;
    this.modalEl.addClass("repo-courier-sync");
    this.setTitle(texts.planTitle);
    void this.showPlan();
  }

  override onClose(): void {
    this.closed = true;
    this.contentEl.empty();
  }

  private async showPlan(): Promise<void> {
    this.contentEl.createEl("p", { text: texts.planLoading });
    const result = await this.courier.planSync();
    if (this.closed) return;
    this.contentEl.empty();
    if (!result.ok) {
      this.addText(problemMessage(result.problem), true);
      this.addButtons(null);
      return;
    }
    const plan = result.value;
    this.addText(texts.planSource(plan.repo, plan.branch, plan.commit.slice(0, 7)));
    if (plan.remoteEmpty) this.addText(texts.planRemoteEmpty, true);
    this.addGroups(planGroups(plan));
    if (plan.unchanged > 0) this.addText(texts.planUnchanged(plan.unchanged));
    const pending =
      plan.download.length +
      plan.update.length +
      plan.conflicts.length +
      plan.matching.length +
      plan.deletions.length +
      plan.released.length;
    if (pending === 0) this.addText(texts.planNothing);
    // Auch ohne Arbeit bestätigt der erste Sync den Stand als Basis.
    this.addButtons(pending > 0 || plan.firstSync ? () => void this.run(plan) : null);
  }

  private async run(plan: SyncPlan): Promise<void> {
    this.setTitle(texts.syncRunning);
    this.contentEl.empty();
    const progress = this.contentEl.createEl("p", { text: texts.syncRunning });
    const result = await this.courier.runSync(
      plan,
      (done, total) => progress.setText(texts.syncProgress(done, total)),
      this.confirmDeletions,
    );

    if (this.closed) {
      if (!result.ok) showMessage(problemMessage(result.problem), true);
      else {
        const message = reportMessage(result.value, true);
        if (message) showMessage(message.text, message.sticky);
      }
      return;
    }
    this.contentEl.empty();
    this.setTitle(texts.syncDone);
    if (!result.ok) this.addText(problemMessage(result.problem), true);
    else {
      this.addText(summary(result.value));
      if (result.value.remoteEmpty) this.addText(texts.planRemoteEmpty, true);
      if (result.value.aborted) this.addText(problemMessage(result.value.aborted), true);
      this.addGroups(reportGroups(result.value));
    }
    this.addButtons(null);
  }

  private addText(text: string, isError = false): void {
    this.contentEl.createEl("p", { text, cls: isError ? "repo-courier-error" : "" });
  }

  private addGroups(groups: Group[]): void {
    for (const { title, lines, isError } of groups) {
      if (lines.length === 0) continue;
      const details = this.contentEl.createEl("details", { cls: "repo-courier-group" });
      // Lange Listen sind zugeklappt, damit alle Gruppen auf dem iPhone sichtbar bleiben.
      details.open = isError === true || lines.length <= 10;
      details.createEl("summary", {
        text: `${title} (${lines.length})`,
        cls: isError ? "repo-courier-error" : "",
      });
      const list = details.createEl("ul");
      for (const line of lines) list.createEl("li", { text: line });
    }
  }

  private addButtons(confirm: (() => void) | null): void {
    const buttons = new Setting(this.contentEl).setClass("repo-courier-buttons");
    buttons.addButton((button) =>
      button
        .setButtonText(confirm ? texts.cancel : texts.close)
        .onClick(() => this.close()),
    );
    if (confirm) {
      buttons.addButton((button) => button.setButtonText(texts.planConfirm).setCta().onClick(confirm));
    }
  }
}

function planGroups(plan: SyncPlan): Group[] {
  return [
    {
      title: texts.groupConflicts,
      lines: plan.conflicts.map(({ path, copy }) => texts.conflictLine(path, copy)),
    },
    { title: texts.groupDownload, lines: plan.download },
    { title: texts.groupUpdate, lines: plan.update },
    { title: texts.groupDeletions, lines: plan.deletions },
    { title: texts.groupReleased, lines: plan.released },
    { title: texts.groupMatching, lines: plan.matching },
    { title: texts.groupKeptLocal, lines: plan.keptLocal },
    { title: texts.groupLocalOnly, lines: plan.localOnly },
    {
      title: texts.groupSkipped,
      lines: plan.skipped.map(({ path, reason }) => `${path}: ${texts.skipReasons[reason]}`),
      isError: true,
    },
  ];
}

function reportGroups(report: SyncReport): Group[] {
  return [
    {
      title: texts.groupFailed,
      lines: report.failed.map(({ path, problem }) => `${path}: ${problemMessage(problem)}`),
      isError: true,
    },
    { title: texts.groupDeferred, lines: report.deferred, isError: true },
    {
      title: texts.groupConflicts,
      lines: report.conflicts.map(({ path, copy }) => texts.conflictLine(path, copy)),
    },
    { title: texts.groupDownloaded, lines: report.downloaded },
    { title: texts.groupUpdated, lines: report.updated },
    { title: texts.groupTrashed, lines: report.trashed },
    { title: texts.groupReleased, lines: report.released },
    { title: texts.groupOpenDeletions, lines: report.openDeletions },
    {
      title: texts.groupSkipped,
      lines: report.skipped.map(({ path, reason }) => `${path}: ${texts.skipReasons[reason]}`),
      isError: true,
    },
  ];
}

function summary(report: SyncReport): string {
  return texts.summary(
    {
      downloaded: report.downloaded.length,
      updated: report.updated.length,
      trashed: report.trashed.length,
      released: report.released.length,
      conflicts: report.conflicts.length,
      open: report.failed.length + report.deferred.length + report.skipped.length,
      waiting: report.openDeletions.length,
    },
    report.aborted !== null,
  );
}
