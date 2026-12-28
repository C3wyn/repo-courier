// Meldungen und Fenster, die Sync und Übersicht gemeinsam nutzen.

import { type App, Notice, type Plugin } from "obsidian";
import type { ConfirmDeletions } from "../core";
import type { ShownMessage } from "../trigger";
import { DeletionModal } from "./deletion-modal";

export function showMessage(text: string, sticky: boolean): ShownMessage {
  const notice = new Notice(text, sticky ? 0 : 8000);
  notice.messageEl.addClass("repo-courier-notice");
  return { visible: () => notice.messageEl.isConnected };
}

export interface Group {
  title: string;
  lines: (string | { text: string; open: () => void })[];
  isError?: boolean;
}

/** Aufklappbare Listen; leere Gruppen entfallen. */
export function addGroups(parent: HTMLElement, groups: Group[]): void {
  for (const { title, lines, isError } of groups) {
    if (lines.length === 0) continue;
    const details = parent.createEl("details", { cls: "repo-courier-group" });
    // Lange Listen sind zugeklappt, damit alle Gruppen auf dem iPhone sichtbar bleiben.
    details.open = isError === true || lines.length <= 10;
    details.createEl("summary", {
      text: `${title} (${lines.length})`,
      cls: isError ? "repo-courier-error" : "",
    });
    const list = details.createEl("ul");
    for (const line of lines) {
      if (typeof line === "string") list.createEl("li", { text: line });
      else {
        const link = list.createEl("li").createEl("button", {
          text: line.text,
          cls: "repo-courier-open",
        });
        link.addEventListener("click", line.open);
      }
    }
  }
}

/** Offene Rückfragen werden beim Entladen des Plugins ohne Entscheidung geschlossen. */
export function createDeletionPrompt(app: App, plugin: Plugin): ConfirmDeletions {
  const open = new Set<DeletionModal>();
  let unloaded = false;
  plugin.register(() => {
    unloaded = true;
    open.forEach((modal) => modal.cancel());
  });
  return async (paths) => {
    if (unloaded) return null;
    const modal = new DeletionModal(app, paths);
    open.add(modal);
    try {
      return await modal.ask();
    } finally {
      open.delete(modal);
    }
  };
}
