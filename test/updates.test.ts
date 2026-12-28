import { describe, expect, it } from "vitest";
import { gitBlobSha, type SyncOptions, type SyncOutcome, type SyncReport } from "../src/core";
import { bytes, REPO, setup, TOKEN } from "./setup";

type Test = Awaited<ReturnType<typeof setup>>;
type Files = Record<string, string>;

const files = (count: number, prefix = "alt"): Files =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`${prefix}${i + 1}.md`, `${i + 1}`]));

async function outcome(t: Test, options?: SyncOptions): Promise<SyncOutcome> {
  const result = await t.courier.sync(options);
  if (!result.ok) throw new Error(result.problem.kind);
  return result.value;
}

async function report(t: Test, options?: SyncOptions): Promise<SyncReport> {
  const result = await outcome(t, options);
  if (result.status !== "synced") throw new Error(result.status);
  return result.report;
}

/** Ein bestätigter erster Sync, danach zählen die Anfragen neu. */
async function synced(remote: Files) {
  const t = await setup(remote);
  await t.sync();
  t.github.requests.length = 0;
  return t;
}

/** Antwortet auf die Rückfrage und merkt sich die gezeigten Listen. */
function answering(answer: boolean | null) {
  const asked: string[][] = [];
  const confirmDeletions = async (paths: string[]) => (asked.push(paths), answer);
  return { asked, confirmDeletions };
}

const paths = (t: Test) => t.github.requests.map((r) => new URL(r.url).pathname);

describe("Sync ohne Übersicht", () => {
  it("verlangt zuerst die bestätigte Übersicht, ohne GitHub zu fragen", async () => {
    const t = await setup({ "a.md": "A" });
    expect(await outcome(t)).toEqual({ status: "needsOverview" });
    await t.plan();
    t.github.requests.length = 0;
    expect(await outcome(t, { manual: true })).toEqual({ status: "needsOverview" });
    expect(t.github.requests).toEqual([]);
    expect(t.vault.paths()).toEqual([]);
  });

  it("verlangt sie nach einem Wechsel des Branches erneut", async () => {
    const t = await synced({ "a.md": "A" });
    await t.courier.selectBranch("entwurf");
    expect(await outcome(t)).toEqual({ status: "needsOverview" });
  });

  it("lädt nur geänderte Blobs", async () => {
    const t = await synced({ "a.md": "a1", "b.md": "b1" });
    await t.github.commit(REPO, { "a.md": "a2", "b.md": "b1", "neu.md": "n" });

    expect(await report(t)).toMatchObject({ updated: ["a.md"], downloaded: ["neu.md"] });
    expect(t.blobRequests()).toBe(2);
    expect(t.vault.text("a.md")).toBe("a2");
  });
});

describe("Schneller Ausstieg", () => {
  it("endet bei unverändertem Commit nach der Abfrage des Commits", async () => {
    const t = await synced({ "a.md": "A", "wiki/tief/b.md": "B" });
    t.vault.put("a.md", "lokal geändert");

    expect(await outcome(t)).toEqual({ status: "upToDate" });
    expect(paths(t)).toEqual([`/repos/${REPO}/git/ref/heads/main`]);
    expect(t.github.requests[0]!.headers["Cache-Control"]).toBe("no-cache");
    expect(t.vault.text("a.md")).toBe("lokal geändert");
  });

  it.each([["a.md"], ["wiki/tief/b.md"]])("stellt trotzdem %s wieder her", async (path) => {
    const t = await synced({ "a.md": "A", "wiki/tief/b.md": "B" });
    const content = t.vault.text(path);
    t.vault.files.delete(path);

    expect(await report(t)).toMatchObject({ downloaded: [path] });
    expect(t.vault.text(path)).toBe(content);
  });

  it("hält Dateien, die nur dem Vault-Verzeichnis fehlen, nicht für verschwunden", async () => {
    const t = await synced({ "a.md": "A" });
    t.vault.unindexed.add("a.md");
    expect(await outcome(t)).toEqual({ status: "upToDate" });
  });

  it("liest den Stand erneut, solange etwas offen war", async () => {
    const t = await synced({ "a.md": "a1", "b.md": "b1" });
    t.vault.locked.add("a.md");
    await t.github.commit(REPO, { "a.md": "a2", "b.md": "b1" });
    expect((await report(t)).failed).toHaveLength(1);
    t.vault.locked.clear();

    expect(await report(t)).toMatchObject({ updated: ["a.md"] });
    expect(await outcome(t)).toEqual({ status: "upToDate" });
  });

  it("gilt nicht nach verschobenen oder übersprungenen Dateien", async () => {
    const t = await synced({ "a.md": "a1" });
    await t.github.commit(REPO, { "a.md": "a2" });
    t.vault.editors.set("a.md", "getippt");
    t.vault.stuck.add("a.md");
    expect((await report(t)).deferred).toEqual(["a.md"]);
    expect(t.state.data!.base!.synced).toBeUndefined();

    const collision = await synced({ "a.md": "a", "Notiz.md": "1", "notiz.md": "2" });
    expect((await report(collision)).skipped).toHaveLength(2);
    expect((await report(collision)).skipped).toHaveLength(2);
  });

  it("liest Daten aus 0.1.0 ohne die Basis zu verlieren", async () => {
    const t = await synced({ "a.md": "A", "weg.md": "w" });
    const data = t.state.data!;
    data.base = { repo: data.base!.repo, branch: data.base!.branch, files: data.base!.files };
    await t.github.commit(REPO, { "a.md": "A" });

    expect(await report(t)).toMatchObject({ trashed: ["weg.md"], downloaded: [], conflicts: [] });
    expect(t.base()).toEqual({ "a.md": gitBlobSha(bytes("A")) });
    expect(await outcome(t)).toEqual({ status: "upToDate" });
  });

  it("verwirft nur unbrauchbare neue Angaben, nicht die Basis", async () => {
    const t = await synced({ "a.md": "A" });
    Object.assign(t.state.data!.base!, { synced: 1, declined: "x" });
    expect((await report(t)).downloaded).toEqual([]);
    expect(t.blobRequests()).toBe(0);
  });
});

describe("Auf GitHub gelöscht", () => {
  it("verschiebt eine unveränderte Datei in den Papierkorb", async () => {
    const t = await synced({ "a.md": "A", "wiki/weg.md": "w" });
    await t.github.commit(REPO, { "a.md": "A" });

    const plan = await t.plan();
    expect(plan).toMatchObject({ deletions: ["wiki/weg.md"], localOnly: [] });
    expect(t.vault.paths()).toEqual(["a.md", "wiki/weg.md"]);

    expect((await report(t)).trashed).toEqual(["wiki/weg.md"]);
    expect(t.vault.paths()).toEqual(["a.md"]);
    expect([...t.vault.trashed.keys()]).toEqual(["wiki/weg.md"]);
    expect(Object.keys(t.base()!)).toEqual(["a.md"]);
  });

  it("behält eine geänderte Datei als reine Gerätedatei und entfernt die Basis", async () => {
    const t = await synced({ "a.md": "A", "weg.md": "w" });
    t.vault.put("weg.md", "meine Notiz");
    await t.github.commit(REPO, { "a.md": "A" });

    expect(await t.plan()).toMatchObject({ deletions: [], released: ["weg.md"], localOnly: [] });
    expect(await report(t)).toMatchObject({ trashed: [], released: ["weg.md"] });
    expect(t.vault.text("weg.md")).toBe("meine Notiz");
    expect(Object.keys(t.base()!)).toEqual(["a.md"]);
    expect((await t.plan()).localOnly).toEqual(["weg.md"]);
  });

  it("entfernt die Basis, wenn die Datei auf beiden Seiten fehlt", async () => {
    const t = await synced({ "a.md": "A", "weg.md": "w" });
    t.vault.files.delete("weg.md");
    await t.github.commit(REPO, { "a.md": "A" });

    expect(await report(t)).toMatchObject({ trashed: [], released: [], failed: [] });
    expect(Object.keys(t.base()!)).toEqual(["a.md"]);
  });

  it("löscht nicht, was der Vault nicht kennt, sondern meldet es", async () => {
    const t = await synced({ "a.md": "A", "weg.md": "w" });
    t.vault.unindexed.add("weg.md");
    await t.github.commit(REPO, { "a.md": "A" });

    expect((await report(t)).skipped).toEqual([{ path: "weg.md", reason: "unindexed" }]);
    expect(t.vault.text("weg.md")).toBe("w");
    expect(t.base()!["weg.md"]).toBeDefined();
  });

  it.each([
    ["ein gekürzter Tree", (t: Test) => void (t.github.truncated = true)],
    ["ein leerer Tree", async (t: Test) => void (await t.github.commit(REPO, {}))],
    ["ein Serverfehler", (t: Test) => t.github.respondAlways(502)],
    [
      "ein Fehler beim Lesen des Trees",
      (t: Test) =>
        void (t.hooks.beforeRequest = (url) => {
          if (url.includes("/git/trees/")) throw new Error("kaputt");
        }),
    ],
  ])("löst nie Löschungen aus: %s", async (_name, sabotage) => {
    const t = await synced({ "a.md": "A", "b.md": "B" });
    await t.github.commit(REPO, { "a.md": "A" });
    await sabotage(t);

    await t.courier.sync({ manual: true, ...answering(true) });

    expect(t.vault.paths()).toEqual(["a.md", "b.md"]);
    expect(Object.keys(t.base()!)).toEqual(["a.md", "b.md"]);
  });

  it("löscht nicht, wenn sich die lokale Datei nicht lesen lässt", async () => {
    const t = await synced({ "a.md": "A", "weg.md": "w" });
    await t.github.commit(REPO, { "a.md": "A" });
    const read = t.vault.read.bind(t.vault);
    t.vault.read = async (path) => {
      if (path === "weg.md") throw new Error("EIO");
      return read(path);
    };

    expect((await report(t)).skipped).toEqual([{ path: "weg.md", reason: "unreadable" }]);
    expect(t.vault.paths()).toEqual(["a.md", "weg.md"]);
  });

  it("zählt von Submodul, Link oder Kollision Ersetztes nicht als gelöscht", async () => {
    const t = await setup({
      "a.md": "a",
      "modul/x.md": "x",
      "link.md": "l",
      "ordner/y.md": "y",
      "Notiz.md": "n",
    });
    await t.sync();
    await t.github.commit(REPO, {
      "a.md": "a",
      modul: { submodule: "a".repeat(40) },
      "link.md": { symlink: "a.md" },
      ordner: { symlink: "a.md" },
      "notiz.md": "1",
      "NOTIZ.md": "2",
    });

    const result = await report(t);

    expect(result.trashed).toEqual([]);
    expect(t.vault.trashed.size).toBe(0);
    expect(Object.keys(t.base()!)).toHaveLength(5);
  });

  it("löscht bei geänderter Schreibweise nicht die eben abgeglichene Datei", async () => {
    const t = await setup({ "Notiz.md": "n" });
    t.vault.ignoresCase = true;
    await t.sync();
    await t.github.commit(REPO, { "notiz.md": "n" });

    expect(await report(t)).toMatchObject({ trashed: [], released: [] });
    expect(t.vault.text("Notiz.md")).toBe("n");
    expect(Object.keys(t.base()!)).toEqual(["notiz.md"]);
  });

  it("behandelt eine Umbenennung als Löschen und Neuanlegen", async () => {
    const t = await synced({ "alt.md": "x" });
    await t.github.commit(REPO, { "neu.md": "x" });
    expect(await report(t)).toMatchObject({ downloaded: ["neu.md"], trashed: ["alt.md"] });
  });
});

describe("Rückfrage bei Löschungen", () => {
  const keep = { "bleibt.md": "1" };

  async function deleted(count: number) {
    const t = await synced({ ...keep, ...files(count) });
    await t.github.commit(REPO, { "bleibt.md": "2", "neu.md": "n" });
    return t;
  }

  it("löscht 4 Dateien ohne Rückfrage", async () => {
    const t = await deleted(4);
    const ui = answering(false);

    expect((await report(t, ui)).trashed).toHaveLength(4);
    expect(ui.asked).toEqual([]);
  });

  it("fragt ab 5 und lädt vorher alles Übrige", async () => {
    const t = await deleted(5);
    const seen: string[][] = [];
    const result = await report(t, {
      confirmDeletions: async (list) => (seen.push(list, t.vault.paths()), true),
    });

    expect(seen[0]).toEqual(Object.keys(files(5)));
    expect(seen[1]).toContain("neu.md");
    expect(result).toMatchObject({ updated: ["bleibt.md"], downloaded: ["neu.md"] });
    expect(result.trashed).toHaveLength(5);
    expect(t.vault.paths()).toEqual(["bleibt.md", "neu.md"]);
    expect(t.vault.trashed.size).toBe(5);
  });

  it("löscht nach einer Ablehnung nichts und fragt automatisch nicht erneut", async () => {
    const t = await deleted(5);
    const no = answering(false);
    const first = await report(t, no);
    expect(first).toMatchObject({ trashed: [], downloaded: ["neu.md"] });
    expect(first.openDeletions).toHaveLength(5);
    expect(t.vault.trashed.size).toBe(0);
    expect(Object.keys(t.base()!)).toHaveLength(7);

    // Auch nach einem Neustart.
    const restarted = await t.open().sync(no);
    expect(restarted).toMatchObject({ ok: true, value: { status: "synced" } });
    await report(t, no);
    expect(no.asked).toHaveLength(1);
  });

  it("fragt automatisch erneut, wenn sich die Liste ändert", async () => {
    const t = await synced({ ...keep, ...files(6) });
    await t.github.commit(REPO, { ...keep, "alt6.md": "6" });
    const no = answering(false);
    await report(t, no);
    await t.github.commit(REPO, keep);

    await report(t, no);
    await report(t, no);

    expect(no.asked.map((list) => list.length)).toEqual([5, 6]);
  });

  it("fragt manuell immer und löscht nach Zustimmung", async () => {
    const t = await deleted(5);
    const no = answering(false);
    await report(t, no);
    await report(t, { manual: true, ...no });
    const yes = answering(true);

    expect((await report(t, { manual: true, ...yes })).trashed).toHaveLength(5);
    expect(no.asked).toHaveLength(2);
    expect(t.state.data!.base!.declined).toBeUndefined();
    expect(await outcome(t)).toEqual({ status: "upToDate" });
  });

  it("merkt sich nichts, wenn die Rückfrage ohne Entscheidung endet", async () => {
    const t = await deleted(5);
    const none = answering(null);
    await report(t, none);
    await report(t, none);
    expect(none.asked).toHaveLength(2);
    expect(t.vault.trashed.size).toBe(0);
  });

  it("fragt auch nach bestätigter Übersicht", async () => {
    const t = await deleted(5);
    const plan = await t.plan();
    expect(plan.deletions).toHaveLength(5);
    const no = answering(false);

    const result = await t.courier.runSync(plan, undefined, no.confirmDeletions);

    expect(result).toMatchObject({ ok: true, value: { trashed: [] } });
    expect(no.asked).toHaveLength(1);
  });

  it("prüft nach der Rückfrage jede Datei erneut", async () => {
    const t = await deleted(5);
    const result = await report(t, {
      confirmDeletions: async () => {
        t.vault.put("alt1.md", "inzwischen geändert");
        t.vault.editors.set("alt2.md", "noch nicht gespeichert");
        return true;
      },
    });

    expect(result.deferred).toEqual(["alt1.md", "alt2.md"]);
    expect(result.trashed).toEqual(["alt3.md", "alt4.md", "alt5.md"]);
    expect(t.vault.text("alt1.md")).toBe("inzwischen geändert");
    expect(t.vault.text("alt2.md")).toBe("noch nicht gespeichert");
  });

  it("löscht nichts, wenn währenddessen der Branch gewechselt wurde", async () => {
    const t = await deleted(5);
    const result = await report(t, {
      confirmDeletions: async () => {
        await t.courier.selectBranch("entwurf");
        return true;
      },
    });

    expect(result.aborted).toEqual({ kind: "planOutdated" });
    expect(t.vault.trashed.size).toBe(0);
    expect(t.state.data!.branch).toBe("entwurf");
  });

  it("macht bei einer fehlgeschlagenen Löschung mit den übrigen weiter", async () => {
    const t = await synced({ ...keep, ...files(2) });
    t.vault.locked.add("alt1.md");
    await t.github.commit(REPO, keep);

    const result = await report(t);

    expect(result).toMatchObject({ trashed: ["alt2.md"], failed: [{ path: "alt1.md" }] });
    expect(Object.keys(t.base()!).sort()).toEqual(["alt1.md", "bleibt.md"]);
  });

  it("kommt nach einem Abbruch mitten im Löschen zum selben Ergebnis", async () => {
    for (let after = 1; after <= 6; after++) {
      const t = await synced({ ...keep, ...files(2) });
      await t.github.commit(REPO, keep);
      t.crash.steps = 0;
      t.crash.after = after;
      await t.courier.sync();
      t.crash.after = Infinity;

      await t.open().sync();

      expect(t.vault.paths()).toEqual(["bleibt.md"]);
      expect(Object.keys(t.base()!)).toEqual(["bleibt.md"]);
    }
  });
});

describe("Offene Editoren", () => {
  it("speichert sie vor dem Einlesen", async () => {
    const t = await synced({ "a.md": "a1" });
    await t.github.commit(REPO, { "a.md": "a2" });
    t.vault.editors.set("a.md", "getippt");

    const result = await report(t);

    expect(result.conflicts).toHaveLength(1);
    expect(t.vault.text(result.conflicts[0]!.copy)).toBe("getippt");
  });

  it("speichert direkt vor dem Überschreiben erneut und verschiebt die Datei", async () => {
    const t = await synced({ "a.md": "a1" });
    await t.github.commit(REPO, { "a.md": "a2" });
    t.hooks.beforeRequest = (url) => {
      if (url.includes("/git/blobs/")) t.vault.editors.set("a.md", "während des Ladens getippt");
    };

    expect((await report(t)).deferred).toEqual(["a.md"]);
    expect(t.vault.text("a.md")).toBe("während des Ladens getippt");
  });

  it("überschreibt nichts, wenn sich ein Editor nicht speichern lässt", async () => {
    const t = await synced({ "a.md": "a1" });
    await t.github.commit(REPO, { "a.md": "a2" });
    t.vault.editors.set("a.md", "hängt");
    t.vault.stuck.add("a.md");

    expect((await report(t)).deferred).toEqual(["a.md"]);
    expect(t.vault.text("a.md")).toBe("a1");
    expect(t.vault.editors.get("a.md")).toBe("hängt");
  });
});

describe("Nebenläufigkeit und Fehler", () => {
  it("lehnt einen zweiten Sync ab und meldet, wann er frei ist", async () => {
    const t = await synced({ "a.md": "A" });
    const first = t.courier.sync();
    expect(await t.courier.sync()).toEqual({ ok: false, problem: { kind: "busy" } });
    let idle = false;
    void t.courier.whenIdle().then(() => (idle = true));
    await first;
    await t.courier.whenIdle();
    expect(idle).toBe(true);
  });

  it("bricht ohne Verbindung mitten im Sync ab", async () => {
    const t = await synced({ "a.md": "a1", "b.md": "b1" });
    await t.github.commit(REPO, { "a.md": "a2", "b.md": "b2" });
    t.hooks.beforeRequest = (url) => {
      if (url.includes("/git/blobs/")) t.github.offline = true;
    };

    const result = await report(t);

    expect(result).toMatchObject({ aborted: { kind: "offline" }, failed: [] });
    expect(t.blobRequests()).toBe(1);
  });

  it("behält die Basis beim Ersetzen des Tokens", async () => {
    const t = await synced({ "a.md": "A" });
    await t.courier.saveToken(TOKEN);
    expect(await outcome(t)).toEqual({ status: "upToDate" });
  });
});
