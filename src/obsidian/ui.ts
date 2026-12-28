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
