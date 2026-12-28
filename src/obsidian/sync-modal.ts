// Übersicht anzeigen, bestätigen lassen, ausführen und das Ergebnis melden.

import { type App, Modal, Notice, Setting } from "obsidian";
import type { RepoCourier, SyncPlan, SyncReport } from "../core";
import { problemMessage, texts } from "../texts";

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
    this.addGroups(planGroups(plan));
    if (plan.unchanged > 0) this.addText(texts.planUnchanged(plan.unchanged));
    const pending =
      plan.download.length + plan.update.length + plan.conflicts.length + plan.matching.length;
    if (pending === 0) this.addText(texts.planNothing);
    // Auch ohne Arbeit bestätigt der erste Sync den Stand als Basis.
    this.addButtons(pending > 0 || plan.firstSync ? () => void this.run(plan) : null);
  }

  private async run(plan: SyncPlan): Promise<void> {
    this.setTitle(texts.syncRunning);
    this.contentEl.empty();
    const progress = this.contentEl.createEl("p", { text: texts.syncRunning });
    const result = await this.courier.runSync(plan, (done, total) =>
      progress.setText(texts.syncProgress(done, total)),
    );

    if (this.closed) {
      if (!result.ok) new Notice(problemMessage(result.problem), 0);
      else {
        const { aborted, failed, deferred, conflicts } = result.value;
        // Fehler und Konflikte bleiben stehen, bis man sie antippt.
        const sticky = aborted || failed.length || deferred.length || conflicts.length;
        new Notice(summary(result.value), sticky ? 0 : 8000);
      }
      return;
    }
    this.contentEl.empty();
    this.setTitle(texts.syncDone);
    if (!result.ok) this.addText(problemMessage(result.problem), true);
    else {
      this.addText(summary(result.value));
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
  ];
}

function summary(report: SyncReport): string {
  return texts.summary(
    report.downloaded.length,
    report.updated.length,
    report.conflicts.length,
    report.failed.length + report.deferred.length,
    report.aborted !== null,
  );
}
