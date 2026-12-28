import type { App } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { createVaultAccess } from "../src/obsidian/vault-access";

// Obsidian liefert nur Typen; hier genügt die Klasse, an der Editoren erkannt werden.
vi.mock("obsidian", () => ({ TextFileView: class {} }));
const { TextFileView } = await import("obsidian");

function setup(disk: string, typed: string, { saveWorks = true } = {}) {
  const file = { path: "Über.md".normalize("NFD") };
  const state = { disk, saves: 0, trashed: [] as unknown[] };
  const view = Object.assign(new (TextFileView as unknown as new () => object)(), {
    file,
    getViewData: () => typed,
    save: async () => {
      state.saves++;
      if (saveWorks) state.disk = typed;
    },
  });
  const app = {
    workspace: { iterateAllLeaves: (visit: (leaf: unknown) => void) => visit({ view }) },
    vault: {
      adapter: {},
      read: async () => state.disk,
      getFileByPath: (path: string) => (path === file.path ? file : null),
      trash: async (...args: unknown[]) => void state.trashed.push(args),
    },
  };
  return { vault: createVaultAccess(app as unknown as App), state, file };
}

describe("Offene Editoren in Obsidian", () => {
  it("schreibt ohne Eingabe nichts, auch bei CRLF und BOM", async () => {
    const t = setup("\uFEFFa\r\nb\r\n", "a\nb\n");
    expect(await t.vault.saveEditors()).toBe(true);
    expect(t.state.saves).toBe(0);
  });

  it("speichert ungespeicherten Text, auch über die andere Unicode-Form", async () => {
    const t = setup("alt", "neu");
    expect(await t.vault.saveEditors("Über.md".normalize("NFC"))).toBe(true);
    expect(t.state.disk).toBe("neu");
  });

  it("meldet, wenn der Text danach nicht in der Datei steht", async () => {
    const t = setup("alt", "neu", { saveWorks: false });
    expect(await t.vault.saveEditors()).toBe(false);
  });

  it("lässt Editoren anderer Dateien in Ruhe", async () => {
    const t = setup("alt", "neu");
    expect(await t.vault.saveEditors("andere.md")).toBe(true);
    expect(t.state.saves).toBe(0);
  });
});

describe("Papierkorb in Obsidian", () => {
  it("nutzt immer den Papierkorb des Vaults", async () => {
    const t = setup("a", "a");
    expect(await t.vault.trash(t.file.path)).toBe(true);
    expect(t.state.trashed).toEqual([[t.file, false]]);
  });

  it("löscht nichts, was der Vault nicht kennt", async () => {
    const t = setup("a", "a");
    expect(await t.vault.trash("fehlt.md")).toBe(false);
    expect(t.state.trashed).toEqual([]);
  });
});
