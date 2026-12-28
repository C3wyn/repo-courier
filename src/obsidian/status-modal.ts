// Statusansicht: letzter Sync, Fehler und alles, was offen ist oder nicht hochgeladen wird.

import { type App, Modal, Setting } from "obsidian";
import type { RepoCourier, StatusOverview } from "../core";
import { problemMessage, texts } from "../texts";
import { addGroups, type Group } from "./ui";

export class StatusModal extends Modal {
  private closed = false;

  constructor(
    app: App,
    private readonly courier: RepoCourier,
    private readonly sync: () => Promise<void>,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.closed = false;
    this.modalEl.addClass("repo-courier-sync");
    this.setTitle(texts.statusTitle);
    this.contentEl.createEl("p", { text: texts.statusLoading });
    void this.load();
  }

  override onClose(): void {
    this.closed = true;
    this.contentEl.empty();
  }

  private async load(): Promise<void> {
    const result = await this.courier.status();
    if (this.closed) return;
    this.contentEl.empty();
    if (!result.ok) {
      this.addText(`${texts.statusFailed} ${problemMessage(result.problem)}`, true);
      this.addButtons(false);
      return;
    }
    this.render(result.value);
  }

  private render(status: StatusOverview): void {
    this.addText(texts.statusSource(status.repo, status.branch));
    if (!status.confirmed) this.addText(texts.statusUnconfirmed);
    this.addText(texts.statusLastSync(status.lastSync));
    const error = status.lastError;
    this.addText(
      error
        ? texts.statusLastError(error.time, problemMessage(error.problem))
        : texts.statusNoError,
    );
    if (status.token) {
      const { expires, soon } = status.token;
      this.addText(soon ? texts.tokenExpiring(expires) : texts.statusToken(expires), soon);
    }
    if (status.remoteEmpty) this.addText(texts.planRemoteEmpty, true);

    const groups = this.groups(status);
    addGroups(this.contentEl, groups);
    if (status.confirmed && groups.every((group) => group.lines.length === 0)) {
      this.addText(texts.statusClean);
    }
    this.addButtons(status.repo !== null, status.confirmed);
  }

  private groups(status: StatusOverview): Group[] {
    return [
      {
        title: texts.groupFailed,
        lines: status.failed.map(({ path, problem }) => `${path}: ${problemMessage(problem)}`),
        isError: true,
      },
      {
        title: texts.statusGroupCopies,
        lines: status.conflictCopies.map(({ path }) => this.fileLine(path)),
      },
      { title: texts.groupPendingDeletions, lines: status.pendingDeletions },
      {
        title: texts.groupSkipped,
        lines: status.skipped.map(({ path, reason }) => `${path}: ${texts.skipReasons[reason]}`),
        isError: true,
      },
      { title: texts.statusGroupDeferred, lines: status.deferred },
      { title: texts.statusGroupChanged, lines: status.changed },
      { title: texts.statusGroupLocalOnly, lines: status.localOnly },
      { title: texts.statusGroupDeleted, lines: status.deleted },
    ];
  }

  private fileLine(path: string): Group["lines"][number] {
    const file = this.app.vault.getFileByPath(path);
    if (!file) return path;
    return {
      text: path,
      open: () => {
        this.close();
        void this.app.workspace.getLeaf(false).openFile(file);
      },
    };
  }

  private addText(text: string, isError = false): void {
    this.contentEl.createEl("p", { text, cls: isError ? "repo-courier-error" : "" });
  }

  private addButtons(canSync: boolean, confirmed = true): void {
    const buttons = new Setting(this.contentEl).setClass("repo-courier-buttons");
    buttons.addButton((button) =>
      button.setButtonText(texts.close).onClick(() => this.close()),
    );
    if (!canSync) return;
    buttons.addButton((button) =>
      button
        .setButtonText(texts.commandSync)
        .setCta()
        .onClick(async () => {
          // Ohne bestätigten Stand öffnet der Sync die Übersicht; der Status wäre nur im Weg.
          if (!confirmed) {
            this.close();
            await this.sync();
            return;
          }
          button.setDisabled(true).setButtonText(texts.syncRunning);
          await this.sync();
          if (!this.closed) await this.load();
        }),
    );
  }
}
