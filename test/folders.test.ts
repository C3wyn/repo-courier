import { describe, expect, it } from "vitest";
import { REPO, setup } from "./setup";

const remote = {
  "a.md": "A",
  "leer/.gitkeep": "",
  "wiki/concepts/x.md": "x",
  "wiki/entities/.gitkeep": "",
};
const folders = ["leer", "wiki", "wiki/concepts", "wiki/entities"];

describe("Ordner aus dem Repo", () => {
  it("legt sie erst nach bestätigter Übersicht an, auch leere, aber ohne .gitkeep", async () => {
    const t = await setup(remote);

    expect(await t.courier.sync()).toEqual({ ok: true, value: { status: "needsOverview" } });
    const plan = await t.plan();
    expect(plan.folders).toEqual(["leer", "wiki", "wiki/concepts", "wiki/entities"]);
    expect(t.vault.allFolders()).toEqual([]);
    const report = await t.run(plan);

    expect(report.createdFolders).toEqual(plan.folders);
    expect(t.vault.allFolders()).toEqual(folders);
    expect(t.vault.paths()).toEqual(["a.md", "wiki/concepts/x.md"]);
  });

  it("legt versteckte, unsichere und nur in der Schreibweise verschiedene nicht an", async () => {
    const t = await setup({
      ".obsidian/x": "x",
      "wiki/.versteckt/b.md": "B",
      "d\\e/f.md": "x",
      "Neu/.gitkeep": "",
      "neu/.gitkeep": "",
      ["Ü".normalize("NFC") + "/.gitkeep"]: "",
      ["Ü".normalize("NFD") + "/.gitkeep"]: "",
    });

    const report = await t.sync();

    expect(t.vault.allFolders()).toEqual(["wiki"]);
    expect(report.skipped.filter((s) => s.reason === "collision")).toHaveLength(4);
  });

  it("benutzt vorhandene Ordner anderer Schreibweise oder Normalform", async () => {
    const nfd = "Über".normalize("NFD");
    const t = await setup({
      ["Über".normalize("NFC") + "/tief/.gitkeep"]: "",
      "wiki/neu/.gitkeep": "",
    });
    t.vault.folders.add(nfd).add("Wiki");

    await t.sync();

    expect(t.vault.allFolders()).toEqual(["Wiki", "Wiki/neu", nfd, `${nfd}/tief`].sort());
  });

  it("lässt eine Datei am Ordnerpfad unverändert und meldet sie", async () => {
    const t = await setup({ "leer/tief/.gitkeep": "", "a.md": "A" });
    t.vault.put("leer", "meine Datei");

    const report = await t.sync();

    expect(report.skipped).toEqual([{ path: "leer", reason: "blocked" }]);
    expect(report.downloaded).toEqual(["a.md"]);
    expect(t.vault.text("leer")).toBe("meine Datei");
    expect(t.vault.folders.size).toBe(0);
  });

  it("lädt die Dateien auch, wenn ein Ordner scheitert, und versucht es erneut", async () => {
    const t = await setup(remote);
    t.vault.locked.add("leer");

    const report = await t.sync();
    expect(report.failed).toEqual([{ path: "leer", problem: { kind: "vault" } }]);
    expect(report.downloaded).toHaveLength(2);

    t.vault.locked.clear();
    await t.courier.sync();
    expect(t.vault.allFolders()).toEqual(folders);
  });

  it("holt sie bei Daten aus 0.1.0 auch ohne neuen Commit nach", async () => {
    const t = await setup(remote);
    await t.sync();
    t.vault.folders.clear();
    const { repo, branch, files } = t.state.data!.base!;
    t.state.data!.base = { repo, branch, files };

    await t.courier.sync();

    expect(t.vault.allFolders()).toEqual(folders);
  });

  it("stellt lokal gelöschte erst beim nächsten vollen Abgleich wieder her", async () => {
    const t = await setup(remote);
    await t.sync();
    t.vault.folders.delete("leer");

    await t.courier.sync();
    expect(t.vault.allFolders()).not.toContain("leer");

    await t.github.commit(REPO, remote);
    await t.courier.sync();
    expect(t.vault.allFolders()).toContain("leer");
  });

  it("lässt auf GitHub verschwundene Ordner stehen", async () => {
    const t = await setup(remote);
    await t.sync();
    await t.github.commit(REPO, { "a.md": "A" });

    await t.courier.sync();

    expect(t.vault.folders.has("leer")).toBe(true);
  });
});
