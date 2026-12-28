// Vault-Zugriff des Sync-Kerns über die öffentliche API von Obsidian.

import { type App, TextFileView } from "obsidian";
import type { VaultAccess } from "../core";

export function createVaultAccess({ vault, workspace }: App): VaultAccess {
  const { adapter } = vault;
  const samePath = (a: string, b: string) => a.normalize("NFC") === b.normalize("NFC");
  // Der Editor kennt nur „\n“; BOM und CRLF der Datei sind kein ungespeicherter Text.
  const plain = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  // Obsidian verlangt einen eigenen ArrayBuffer genau in Länge des Inhalts.
  const buffer = (content: Uint8Array) => new Uint8Array(content).buffer;

  /**
   * Dateien, die wir überschrieben haben, während ein Editor sie zeigte. Weicht er noch ab, hat er
   * vielleicht nicht nachgeladen; das lässt sich nicht von Getipptem unterscheiden.
   */
  const reloading = new Set<string>();
  const pathKey = (path: string) => path.normalize("NFC");

  function viewsOf(path?: string): TextFileView[] {
    const views: TextFileView[] = [];
    workspace.iterateAllLeaves(({ view }) => {
      if (!(view instanceof TextFileView) || !view.file) return;
      if (path === undefined || samePath(view.file.path, path)) views.push(view);
    });
    return views;
  }

  async function createFolders(path: string): Promise<void> {
    const parts = path.split("/").slice(0, -1);
    for (let depth = 1; depth <= parts.length; depth++) {
      const folder = parts.slice(0, depth).join("/");
      if (await adapter.exists(folder)) continue;
      try {
        await vault.createFolder(folder);
      } catch (error) {
        if (!(await adapter.exists(folder))) throw error;
      }
    }
  }

  /** `false`: Der Editor zeigt auch nach dem Speichern anderen Text als die Datei. */
  async function saveView(view: TextFileView): Promise<boolean> {
    const { file } = view;
    if (!file) return true;
    const saved = async () => plain(view.getViewData()) === plain(await vault.read(file));
    // Ohne Eingabe nichts schreiben, sonst könnten sich Zeilenenden ändern.
    if (await saved()) return true;
    // Im Zweifel nicht speichern: Alter Text würde sonst die neue Fassung ersetzen.
    if (reloading.has(pathKey(file.path))) return false;
    await view.save();
    return saved();
  }

  return {
    async saveEditors(path) {
      const views = viewsOf(path);
      let all = true;
      const behind = new Set<string>();
      for (const view of views) {
        const key = pathKey(view.file!.path);
        try {
          if (!(await saveView(view))) {
            all = false;
            behind.add(key);
          }
        } catch {
          all = false;
          behind.add(key);
        }
      }
      // Zeigen alle Editoren den Stand der Datei, ist wieder klar, was Getipptes ist.
      for (const key of [...reloading]) {
        if ((path === undefined || key === pathKey(path)) && !behind.has(key)) reloading.delete(key);
      }
      return all;
    },

    async trash(path) {
      const file = vault.getFileByPath(path);
      if (!file) return false;
      // `false`: immer in den Ordner `.trash` des Vaults, nie endgültig löschen.
      await vault.trash(file, false);
      return true;
    },

    async list() {
      return vault.getFiles().map((file) => file.path);
    },

    async listFolder(folder) {
      if (folder && !(await adapter.exists(folder))) return [];
      const { files } = await adapter.list(folder || "/");
      return files.map((path) => path.slice(path.lastIndexOf("/") + 1));
    },

    // Über den Adapter, damit auch Dateien zählen, die der Vault noch nicht kennt.
    async read(path) {
      const stat = await adapter.stat(path);
      if (!stat) return null;
      if (stat.type !== "file") throw new Error("Kein Dateipfad");
      return new Uint8Array(await adapter.readBinary(path));
    },

    async listSubfolders(folder) {
      if (folder && (await adapter.stat(folder))?.type !== "folder") return [];
      const { folders } = await adapter.list(folder || "/");
      return folders.map((path) => path.slice(path.lastIndexOf("/") + 1));
    },

    async createFolder(path) {
      // `createFolders` legt alles über dem letzten Bestandteil an.
      await createFolders(`${path}/_`);
      if ((await adapter.stat(path))?.type !== "folder") throw new Error("Kein Ordner");
    },

    async create(path, content) {
      await createFolders(path);
      await vault.createBinary(path, buffer(content));
    },

    async overwrite(path, content) {
      if (viewsOf(path).length > 0) reloading.add(pathKey(path));
      const file = vault.getFileByPath(path);
      if (file) await vault.modifyBinary(file, buffer(content));
      else await adapter.writeBinary(path, buffer(content));
    },
  };
}
