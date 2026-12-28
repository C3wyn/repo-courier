// Rückfrage, bevor viele Dateien in den Papierkorb wandern.

import { type App, Modal, Setting } from "obsidian";
import { texts } from "../texts";

export class DeletionModal extends Modal {
  /** Schließen ohne Knopf gilt als „Nicht jetzt“. */
  private answer: boolean | null = false;
  private resolve: (answer: boolean | null) => void = () => {};

  constructor(
    app: App,
    private readonly paths: string[],
  ) {
    super(app);
  }

  ask(): Promise<boolean | null> {
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.open();
    });
  }

  /** Beim Entladen des Plugins: nichts löschen und nichts merken. */
  cancel(): void {
    this.answer = null;
    this.close();
  }

  override onOpen(): void {
    this.modalEl.addClass("repo-courier-sync");
    this.setTitle(texts.deletionsTitle(this.paths.length));
    this.contentEl.createEl("p", { text: texts.deletionsText });
    const list = this.contentEl.createEl("ul", { cls: "repo-courier-group" });
    for (const path of this.paths) list.createEl("li", { text: path });
    new Setting(this.contentEl)
      .setClass("repo-courier-buttons")
      .addButton((button) =>
        button.setButtonText(texts.deletionsDecline).onClick(() => this.close()),
      )
      .addButton((button) =>
        button.setButtonText(texts.deletionsConfirm).setWarning().onClick(() => {
          this.answer = true;
          this.close();
        }),
      );
  }

  override onClose(): void {
    this.contentEl.empty();
    this.resolve(this.answer);
  }
}
