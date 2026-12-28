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

describe("Ordner in Obsidian", () => {
  function setup(entries: Record<string, "file" | "folder">) {
    const app = {
      workspace: {},
      vault: {
        adapter: {
          exists: async (path: string) => path in entries,
          stat: async (path: string) => (path in entries ? { type: entries[path] } : null),
          list: async (folder: string) => ({
            files: [],
            folders: Object.keys(entries).filter(
              (path) =>
                entries[path] === "folder" &&
                (folder === "/" ? !path.includes("/") : path.startsWith(`${folder}/`)),
            ),
          }),
        },
        createFolder: async (path: string) => void (entries[path] = "folder"),
      },
    };
    return createVaultAccess(app as unknown as App);
  }

  it("legt fehlende Eltern mit an und nennt nur die Namen der Unterordner", async () => {
    const entries: Record<string, "file" | "folder"> = {};
    const vault = setup(entries);
    await vault.createFolder("a/b");
    expect(entries).toEqual({ a: "folder", "a/b": "folder" });
    expect(await vault.listSubfolders("a")).toEqual(["b"]);
    expect(await vault.listSubfolders("")).toEqual(["a"]);
    expect(await vault.listSubfolders("fehlt")).toEqual([]);
  });

  it("scheitert, wenn dort eine Datei liegt", async () => {
    await expect(setup({ a: "file" }).createFolder("a")).rejects.toThrow();
  });
});

describe("Editor nach eigenem Schreiben", () => {
  /** Der Editor lädt erst nach, wenn der Test es sagt. */
  function open() {
    const file = { path: "a.md" };
    const state = { disk: "alt", shown: "alt", saves: 0 };
    const view = Object.assign(new (TextFileView as unknown as new () => object)(), {
      file,
      getViewData: () => state.shown,
      save: async () => {
        state.saves++;
        state.disk = state.shown;
      },
    });
    const app = {
      workspace: { iterateAllLeaves: (visit: (leaf: unknown) => void) => visit({ view }) },
      vault: {
        adapter: {},
        read: async () => state.disk,
        getFileByPath: () => file,
        modifyBinary: async (_file: unknown, data: ArrayBuffer) =>
          void (state.disk = new TextDecoder().decode(data)),
      },
    };
    const vault = createVaultAccess(app as unknown as App);
    const overwrite = (text: string) => vault.overwrite("a.md", new TextEncoder().encode(text));
    return { vault, state, overwrite };
  }

  it("schreibt den veralteten Text nicht zurück", async () => {
    const t = open();
    await t.overwrite("neu");

    expect(await t.vault.saveEditors()).toBe(false);
    expect(await t.vault.saveEditors("a.md")).toBe(false);
    expect(t.state).toMatchObject({ disk: "neu", saves: 0 });
  });

  it("speichert im Zweifel nicht und lässt den getippten Text im Editor", async () => {
    const t = open();
    await t.overwrite("neu");
    t.state.shown = "alt und getippt";

    expect(await t.vault.saveEditors("a.md")).toBe(false);
    expect(t.state).toMatchObject({ disk: "neu", shown: "alt und getippt", saves: 0 });
  });

  it("speichert Getipptes wieder, sobald der Editor nachgeladen hat", async () => {
    const t = open();
    await t.overwrite("neu");
    t.state.shown = "neu";
    expect(await t.vault.saveEditors("a.md")).toBe(true);
    t.state.shown = "neu und getippt";

    expect(await t.vault.saveEditors("a.md")).toBe(true);
    expect(t.state.disk).toBe("neu und getippt");
  });
});
