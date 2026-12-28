// Vault-Zugriff des Sync-Kerns über die öffentliche API von Obsidian.

import type { Vault } from "obsidian";
import type { VaultAccess } from "../core";

export function createVaultAccess(vault: Vault): VaultAccess {
  const { adapter } = vault;
  // Obsidian verlangt einen eigenen ArrayBuffer genau in Länge des Inhalts.
  const buffer = (content: Uint8Array) => new Uint8Array(content).buffer;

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

  return {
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

    async create(path, content) {
      await createFolders(path);
      await vault.createBinary(path, buffer(content));
    },

    async overwrite(path, content) {
      const file = vault.getFileByPath(path);
      if (file) await vault.modifyBinary(file, buffer(content));
      else await adapter.writeBinary(path, buffer(content));
    },
  };
}
