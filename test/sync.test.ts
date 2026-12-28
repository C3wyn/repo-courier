import { describe, expect, it } from "vitest";
import {
  createRepoCourier,
  gitBlobSha,
  type HttpTransport,
  type PluginData,
  type SyncPlan,
  type SyncReport,
  type VaultAccess,
} from "../src/core";
import { problemMessage } from "../src/texts";
import { FakeGitHub, type FakeFile } from "./fake-github";
import { MemoryVault } from "./memory-vault";

const TOKEN = "github_pat_11SECRETSECRETSECRET_geheim";
const REPO = "c3wyn/wiki";
const COPY = "(Konflikt iPhone 2026-12-28 1430)";
const bytes = (text: string) => new TextEncoder().encode(text);

/** Zählt alle Schreibschritte und lässt den Vorgang nach dem gewählten Schritt „sterben“. */
class Crash {
  after = Infinity;
  steps = 0;
  get dead() {
    return this.steps >= this.after;
  }
  alive() {
    if (this.dead) throw new Error("App beendet");
  }
  async write(run: () => Promise<void>) {
    this.alive();
    await run();
    this.steps++;
    this.alive();
  }
}

async function setup(files: Record<string, FakeFile> = {}) {
  const github = new FakeGitHub();
  github.addToken(TOKEN);
  github.addRepo(REPO, { branches: ["main", "entwurf"] });
  await github.commit(REPO, files);
  const vault = new MemoryVault();
  const secrets = new Map<string, string>();
  const state: { data: PluginData | null } = { data: null };
  const crash = new Crash();
  const clock = { time: new Date(2026, 11, 28, 14, 30) };
  const hooks: { beforeRequest?: (url: string) => void } = {};
  const transport: HttpTransport = (request) => {
    hooks.beforeRequest?.(request.url);
    return github.transport(request);
  };

  /** Ein neuer Start des Plugins auf demselben Gerät. */
  const open = (defaultDeviceName = "iPhone") => {
    const guarded: VaultAccess = {
      list: async () => (crash.alive(), vault.list()),
      listFolder: async (folder) => (crash.alive(), vault.listFolder(folder)),
      read: async (path) => (crash.alive(), vault.read(path)),
      create: (path, content) => crash.write(() => vault.create(path, content)),
      overwrite: (path, content) => crash.write(() => vault.overwrite(path, content)),
    };
    return createRepoCourier({
      http: transport,
      secrets: {
        getSecret: (id) => secrets.get(id) ?? null,
        setSecret: (id, value) => void secrets.set(id, value),
      },
      store: {
        load: async () => (crash.alive(), structuredClone(state.data)),
        save: (data) => crash.write(async () => void (state.data = structuredClone(data))),
      },
      clock: { now: () => clock.time },
      vault: guarded,
      defaultDeviceName,
    });
  };

  const courier = open();
  await courier.saveToken(TOKEN);
  await courier.selectRepository(REPO);
  github.requests.length = 0;
  crash.steps = 0;

  const plan = async (using = courier): Promise<SyncPlan> => {
    const result = await using.planSync();
    if (!result.ok) throw new Error(result.problem.kind);
    return result.value;
  };
  const run = async (shown: SyncPlan, using = courier): Promise<SyncReport> => {
    const result = await using.runSync(shown);
    if (!result.ok) throw new Error(result.problem.kind);
    return result.value;
  };
  const sync = async () => run(await plan());
  const base = () => state.data?.base?.files ?? null;
  const blobRequests = () => github.requests.filter((r) => r.url.includes("/git/blobs/")).length;

  return { github, vault, state, crash, clock, hooks, courier, open, plan, run, sync, base, blobRequests };
}

describe("Git-Blob-SHA", () => {
  // Erzeugt mit `git hash-object --no-filters`.
  const pattern = (length: number) => Uint8Array.from({ length }, (_, i) => i % 251);
  it.each([
    ["leer", bytes(""), "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"],
    ["hello", bytes("hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a"],
    ["CRLF", bytes("a\r\nb\r\n"), "c30dea8a3641ea99b125d04d599d843712292759"],
    ["Umlaute", bytes("Ärger über Öl\n"), "96b184ce08526776484e1b8cf41367d5a81a33cc"],
    ["binär", new Uint8Array([0, 1, 2, 255, 254]), "bfa7018e30c510999bbe462316bdd3839a58aa56"],
    ["47 Bytes", pattern(47), "9590bed81c57e0a00bac4f923703427b83ecc296"],
    ["48 Bytes", pattern(48), "4c954b38568dab3f0f619dd3db533d67a6a24489"],
    ["55 Bytes", pattern(55), "9525d86f397cdc2c5a3672bf546c184250c8a02d"],
    ["56 Bytes", pattern(56), "ce6d37c86555d38f5461afbe7f0b0f3373519a72"],
    ["57 Bytes", pattern(57), "594cf8a3966f3b4fc9569bd0f9f4003650683f3d"],
    ["64 Bytes", pattern(64), "96eb299ab61d459148b19b03f71386abcec74669"],
    ["119 Bytes", pattern(119), "67df9f475df2b7188731620c616cf0d720bea7b5"],
    ["120 Bytes", pattern(120), "a25f33861947add5c0538d887432c082b0f6f04e"],
    ["1000 Bytes", pattern(1000), "5bab7ca2f00700d948876448fd735ee860246ef4"],
    ["100000 Bytes", pattern(100000), "88aea5919fa556a475407a5274e7dcd204ab3b64"],
  ])("stimmt mit Git überein: %s", (_name, content, sha) => {
    expect(gitBlobSha(content)).toBe(sha);
  });
});

describe("Übersicht", () => {
  it("ändert bei leerem Vault nichts, solange nicht bestätigt wird", async () => {
    const t = await setup({ "a.md": "A", "wiki/b.md": "B" });
    const before = structuredClone(t.state.data);

    const plan = await t.plan();

    expect(plan).toMatchObject({ firstSync: true, download: ["a.md", "wiki/b.md"], conflicts: [] });
    expect(t.vault.paths()).toEqual([]);
    expect(t.state.data).toEqual(before);
    expect(t.crash.steps).toBe(0);
    expect(t.blobRequests()).toBe(0);
    expect(t.github.requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("fragt den Branch an Caches vorbei ab", async () => {
    const t = await setup({ "a.md": "A" });
    await t.plan();
    t.clock.time = new Date(2026, 11, 28, 14, 31);
    await t.plan();

    const refs = t.github.requests.filter((r) => r.url.includes("/git/ref/heads/main"));
    expect(refs).toHaveLength(2);
    expect(refs.map((r) => r.headers["Cache-Control"])).toEqual(["no-cache", "no-cache"]);
    expect(new Set(refs.map((r) => r.url)).size).toBe(2);
  });

  it("bricht bei gekürztem Tree ab, ohne etwas zu ändern", async () => {
    const t = await setup({ "a.md": "A" });
    t.github.truncated = true;

    const result = await t.courier.planSync();

    expect(result).toEqual({ ok: false, problem: { kind: "truncatedTree" } });
    expect(t.crash.steps).toBe(0);
    expect(!result.ok && problemMessage(result.problem)).toContain("gekürzt");
  });

  it("meldet ein Repo ohne Commit", async () => {
    const t = await setup();
    t.github.addRepo(REPO, { branches: [] });
    expect(await t.courier.planSync()).toEqual({ ok: false, problem: { kind: "emptyRepo" } });
  });

  it("führt genau den gezeigten Stand aus, auch nach einem neuen Commit", async () => {
    const t = await setup({ "a.md": "gezeigt" });
    const plan = await t.plan();
    await t.github.commit(REPO, { "a.md": "neuer", "b.md": "B" });

    await t.run(plan);

    expect(t.vault.paths()).toEqual(["a.md"]);
    expect(t.vault.text("a.md")).toBe("gezeigt");
  });
});

describe("Erster Sync", () => {
  it("befüllt einen leeren Vault bytegenau", async () => {
    const binary = Uint8Array.from({ length: 3000 }, (_, i) => (i * 7) % 256);
    const t = await setup({
      "crlf.md": "eins\r\nzwei\r\n",
      "raw/bild.png": binary,
      "wiki/tief/unten/Übersicht.md": "﻿mit BOM, ohne Zeilenende",
      "leer.md": "",
    });

    const report = await t.sync();

    expect(report.downloaded).toHaveLength(4);
    expect(report.failed).toEqual([]);
    expect(t.vault.files.get("crlf.md")).toEqual(bytes("eins\r\nzwei\r\n"));
    expect(t.vault.files.get("raw/bild.png")).toEqual(binary);
    expect(t.vault.files.get("wiki/tief/unten/Übersicht.md")).toEqual(bytes("﻿mit BOM, ohne Zeilenende"));
    expect(t.vault.files.get("leer.md")).toEqual(new Uint8Array());
    expect(Object.keys(t.base()!)).toHaveLength(4);
    expect(t.base()!["crlf.md"]).toBe(gitBlobSha(bytes("eins\r\nzwei\r\n")));
  });

  it("lädt gleiche Dateien nicht, sondern setzt nur die Basis", async () => {
    const t = await setup({ "a.md": "gleich", "b.md": "neu" });
    t.vault.put("a.md", "gleich");

    const plan = await t.plan();
    expect(plan).toMatchObject({ matching: ["a.md"], download: ["b.md"] });
    const report = await t.run(plan);

    expect(report.matched).toBe(1);
    expect(t.blobRequests()).toBe(1);
    expect(t.vault.writes).toEqual(["b.md"]);
    expect(t.base()!["a.md"]).toBe(gitBlobSha(bytes("gleich")));
  });

  it("behält beide Fassungen und schreibt die Kopie zuerst", async () => {
    const t = await setup({ "wiki/Notiz.md": "von GitHub" });
    t.vault.put("wiki/Notiz.md", "vom Gerät\r\n");

    const plan = await t.plan();
    const copy = `wiki/Notiz ${COPY}.md`;
    expect(plan.conflicts).toEqual([{ path: "wiki/Notiz.md", copy }]);
    const report = await t.run(plan);

    expect(report.conflicts).toEqual(plan.conflicts);
    expect(t.vault.text("wiki/Notiz.md")).toBe("von GitHub");
    expect(t.vault.files.get(copy)).toEqual(bytes("vom Gerät\r\n"));
    expect(t.vault.writes).toEqual([copy, "wiki/Notiz.md"]);
  });

  it("lässt zusätzliche lokale Dateien unverändert und nennt sie", async () => {
    const t = await setup({ "a.md": "A" });
    t.vault.put("eigen.md", "meins");
    t.vault.put(".obsidian/app.json", "{}");

    const plan = await t.plan();
    await t.run(plan);

    expect(plan.localOnly).toEqual(["eigen.md"]);
    expect(t.vault.text("eigen.md")).toBe("meins");
    expect(t.vault.text(".obsidian/app.json")).toBe("{}");
  });

  it("ignoriert versteckte Pfade, Submodule und symbolische Links", async () => {
    const t = await setup({
      "a.md": "A",
      ".gitignore": "x",
      ".obsidian/app.json": "fremd",
      "wiki/.gitkeep": "",
      "wiki/.versteckt/b.md": "B",
      modul: { submodule: "a".repeat(40) },
      "verweis.md": { symlink: "a.md" },
    });
    t.vault.put(".obsidian/app.json", "eigen");
    t.vault.put("verweis.md", "eigen");

    const plan = await t.plan();
    await t.run(plan);

    expect(plan).toMatchObject({ download: ["a.md"], conflicts: [], skipped: [], localOnly: [] });
    expect(t.vault.paths()).toEqual([".obsidian/app.json", "a.md", "verweis.md"]);
    expect(t.vault.text(".obsidian/app.json")).toBe("eigen");
    expect(t.vault.text("verweis.md")).toBe("eigen");
  });

  it("findet Dateien, die dem Vault-Verzeichnis fehlen, im Dateisystem", async () => {
    const t = await setup({ "gleich.md": "g", "anders.md": "GitHub" });
    t.vault.put("gleich.md", "g");
    t.vault.put("anders.md", "lokal");
    t.vault.unindexed.add("gleich.md").add("anders.md");

    const plan = await t.plan();
    await t.run(plan);

    expect(plan).toMatchObject({ download: [], matching: ["gleich.md"] });
    expect(t.vault.text(`anders ${COPY}.md`)).toBe("lokal");
  });
});

describe("Pfade", () => {
  it("erkennt NFC und NFD als dieselbe Datei und behält die lokale Schreibweise", async () => {
    const nfc = "Über/Größe.md".normalize("NFC");
    const nfd = nfc.normalize("NFD");
    const t = await setup({ [nfc]: "GitHub" });
    t.vault.put(nfd, "lokal");

    const plan = await t.plan();
    await t.run(plan);

    expect(plan).toMatchObject({ download: [], localOnly: [] });
    expect(plan.conflicts).toHaveLength(1);
    expect(t.vault.paths()).toHaveLength(2);
    expect(t.vault.text(nfd)).toBe("GitHub");
    expect(t.base()![nfc]).toBeDefined();
    expect((await t.plan()).unchanged).toBe(1);
  });

  it("überspringt Pfade, die sich nur in der Schreibweise unterscheiden", async () => {
    const t = await setup({
      "Notiz.md": "1",
      "notiz.md": "2",
      ["ä.md".normalize("NFC")]: "3",
      ["ä.md".normalize("NFD")]: "4",
      "frei.md": "5",
    });

    const plan = await t.plan();
    await t.run(plan);

    expect(plan.skipped.map((s) => s.reason)).toEqual(Array(4).fill("collision"));
    expect(t.vault.paths()).toEqual(["frei.md"]);
  });

  it("sichert eine lokale Datei, die sich nur in der Schreibweise unterscheidet", async () => {
    const t = await setup({ "notiz.md": "GitHub" });
    t.vault.ignoresCase = true;
    t.vault.put("Notiz.md", "lokal");

    const plan = await t.plan();
    await t.run(plan);

    expect(plan.localOnly).toEqual([]);
    expect(t.vault.text("Notiz.md")).toBe("GitHub");
    expect(t.vault.text(`notiz ${COPY}.md`)).toBe("lokal");
  });

  it("schreibt keine Pfade mit „..“, „\\“ oder leeren Bestandteilen", async () => {
    const t = await setup({ "../raus.md": "x", "a/../b.md": "x", "a//c.md": "x", "d\\e.md": "x", "ok.md": "x" });

    const plan = await t.plan();
    await t.run(plan);

    expect(plan.skipped.map((s) => s.reason)).toEqual(Array(4).fill("unsafe"));
    expect(t.vault.paths()).toEqual(["ok.md"]);
  });
});

describe("Konfliktkopien", () => {
  it("säubert den Gerätenamen", async () => {
    const t = await setup({ "a.md": "GitHub" });
    t.vault.put("a.md", "lokal");
    await t.courier.setDeviceName('  Mias/iPhone: "neu"? <1> | #2 [x]. ');

    expect((await t.courier.state()).deviceName).toBe("Mias iPhone neu 1 2 x");
    expect((await t.plan()).conflicts[0]!.copy).toBe(
      "a (Konflikt Mias iPhone neu 1 2 x 2026-12-28 1430).md",
    );
  });

  it("nimmt ohne Eingabe den Vorschlag der Plattform", async () => {
    const t = await setup();
    await t.courier.setDeviceName("Arbeit");
    await t.courier.setDeviceName("///");
    expect((await t.courier.state()).deviceName).toBe("iPhone");
  });

  it("zählt hoch, wenn der Name mit anderem Inhalt belegt ist, auch auf GitHub", async () => {
    const t = await setup({ "a.md": "GitHub", [`a (Konflikt iPhone 2026-12-28 1430 2).md`]: "fremd" });
    t.vault.put("a.md", "lokal");
    t.vault.put(`a ${COPY}.md`, "älter");

    await t.sync();

    expect(t.vault.text(`a ${COPY}.md`)).toBe("älter");
    expect(t.vault.text("a (Konflikt iPhone 2026-12-28 1430 3).md")).toBe("lokal");
  });

  it("legt keine zweite Kopie gleichen Inhalts an, auch nicht zu anderer Zeit", async () => {
    const t = await setup({ "a.md": "GitHub" });
    t.vault.put("a.md", "lokal");
    t.vault.put("a (Konflikt iPad 2026-01-01 0900).md", "lokal");

    const report = await t.sync();

    expect(report.conflicts[0]!.copy).toBe("a (Konflikt iPad 2026-01-01 0900).md");
    expect(t.vault.paths()).toEqual(["a (Konflikt iPad 2026-01-01 0900).md", "a.md"]);
  });

  it("kommt mit Dateien ohne Endung zurecht", async () => {
    const t = await setup({ LICENSE: "GitHub" });
    t.vault.put("LICENSE", "lokal");
    await t.sync();
    expect(t.vault.text(`LICENSE ${COPY}`)).toBe("lokal");
  });
});

describe("Weitere Syncs", () => {
  it("lädt nur Geändertes und behält lokale Änderungen, solange GitHub gleich bleibt", async () => {
    const t = await setup({ "a.md": "a1", "b.md": "b1", "c.md": "c1", "d.md": "d1" });
    await t.sync();
    t.vault.put("b.md", "b lokal");
    t.vault.files.delete("c.md");
    await t.github.commit(REPO, { "a.md": "a2", "b.md": "b1", "c.md": "c1", "d.md": "d1" });
    t.github.requests.length = 0;

    const plan = await t.plan();
    expect(plan).toMatchObject({
      firstSync: false,
      update: ["a.md"],
      download: ["c.md"],
      keptLocal: ["b.md"],
      conflicts: [],
      unchanged: 1,
    });
    await t.run(plan);

    expect(t.blobRequests()).toBe(2);
    expect([t.vault.text("a.md"), t.vault.text("b.md"), t.vault.text("c.md")]).toEqual(["a2", "b lokal", "c1"]);
  });

  it("sichert eine beidseitig geänderte Datei als Konfliktkopie", async () => {
    const t = await setup({ "a.md": "a1" });
    await t.sync();
    t.vault.put("a.md", "lokal");
    await t.github.commit(REPO, { "a.md": "a2" });

    await t.sync();

    expect(t.vault.text("a.md")).toBe("a2");
    expect(t.vault.text(`a ${COPY}.md`)).toBe("lokal");
  });

  it("rührt auf GitHub gelöschte Dateien noch nicht an und behält ihre Basis", async () => {
    const t = await setup({ "a.md": "a", "weg.md": "w" });
    await t.sync();
    await t.github.commit(REPO, { "a.md": "a" });

    await t.sync();

    expect(t.vault.text("weg.md")).toBe("w");
    expect(t.base()!["weg.md"]).toBeDefined();
  });

  it("verwirft die Basis bei Wechsel von Branch oder Repo", async () => {
    const t = await setup({ "a.md": "A" });
    t.github.addRepo("c3wyn/anderes");
    await t.github.commit("c3wyn/anderes", { "a.md": "A" });
    await t.github.commit(REPO, { "a.md": "A" }, "entwurf");

    await t.sync();
    await t.courier.selectBranch("entwurf");
    expect(t.base()).toBeNull();
    await t.courier.selectBranch("main");
    expect((await t.plan()).firstSync).toBe(true);

    await t.sync();
    await t.courier.selectRepository("c3wyn/anderes");
    expect(t.base()).toBeNull();
    expect(await t.plan()).toMatchObject({ firstSync: true, matching: ["a.md"] });
  });

  it("behält die Basis beim erneuten Wählen und beim Ersetzen des Tokens", async () => {
    const t = await setup({ "a.md": "A" });
    await t.sync();
    await t.courier.selectRepository(REPO);
    await t.courier.saveToken(TOKEN);
    await t.courier.setDeviceName("x");
    expect((await t.plan()).firstSync).toBe(false);
  });

  it("behandelt eine unlesbare Basis als ersten Sync", async () => {
    const t = await setup({ "a.md": "A" });
    await t.sync();
    t.state.data!.base!.files["a.md"] = "kaputt";
    expect((await t.plan()).firstSync).toBe(true);
  });

  it("weist eine Übersicht zu einem anderen Branch ab", async () => {
    const t = await setup({ "a.md": "A" });
    const plan = await t.plan();
    await t.courier.selectBranch("entwurf");

    expect(await t.courier.runSync(plan)).toEqual({ ok: false, problem: { kind: "planOutdated" } });
    expect(t.vault.paths()).toEqual([]);
  });

  it("lässt keine zwei Syncs gleichzeitig zu", async () => {
    const t = await setup({ "a.md": "A" });
    const plan = await t.plan();
    const first = t.courier.runSync(plan);
    expect(await t.courier.runSync(plan)).toEqual({ ok: false, problem: { kind: "busy" } });
    expect((await first).ok).toBe(true);
  });
});

describe("Änderungen während des Syncs", () => {
  it("verschiebt Dateien, die sich seit der Übersicht geändert haben oder neu sind", async () => {
    const t = await setup({ "update.md": "1", "konflikt.md": "GitHub", "neu.md": "GitHub", "ok.md": "ok" });
    t.vault.put("update.md", "1");
    await t.sync();
    t.vault.put("konflikt.md", "lokal");
    t.vault.files.delete("neu.md");
    await t.github.commit(REPO, { "update.md": "2", "konflikt.md": "GitHub 2", "neu.md": "GitHub", "ok.md": "ok 2" });
    const plan = await t.plan();
    const before = { ...t.base()! };

    t.vault.put("update.md", "getippt");
    t.vault.put("konflikt.md", "weitergetippt");
    t.vault.put("neu.md", "eben angelegt");
    const report = await t.run(plan);

    expect(report.deferred.sort()).toEqual(["konflikt.md", "neu.md", "update.md"]);
    expect(report.updated).toEqual(["ok.md"]);
    expect(t.vault.text("update.md")).toBe("getippt");
    expect(t.vault.text("konflikt.md")).toBe("weitergetippt");
    expect(t.vault.text("neu.md")).toBe("eben angelegt");
    expect(t.base()).toEqual({ ...before, "ok.md": gitBlobSha(bytes("ok 2")) });
  });

  it("prüft auch nach dem Laden des Blobs und nach dem Schreiben der Kopie", async () => {
    const t = await setup({ "a.md": "GitHub", "b.md": "GitHub" });
    t.vault.put("a.md", "a lokal");
    t.vault.put("b.md", "b lokal");
    const plan = await t.plan();
    // a: ändert sich, während der Blob lädt.
    let loaded = 0;
    t.hooks.beforeRequest = (url) => {
      if (url.includes("/git/blobs/") && ++loaded === 1) t.vault.put("a.md", "a getippt");
    };
    // b: ändert sich, während die Konfliktkopie entsteht.
    const create = t.vault.create.bind(t.vault);
    t.vault.create = async (path, content) => {
      await create(path, content);
      t.vault.put("b.md", "b getippt");
    };

    const report = await t.run(plan);

    expect(report.deferred).toEqual(["a.md", "b.md"]);
    expect(t.vault.text("a.md")).toBe("a getippt");
    expect(t.vault.text("b.md")).toBe("b getippt");
    expect(t.base()).toEqual({});
  });
});

describe("Fehler bei einzelnen Dateien", () => {
  it("stoppt die übrigen nicht und setzt keine Basis", async () => {
    const t = await setup({ "a.md": "a", "b.md": "b", "c.md": "c", "d.md": "d" });
    t.vault.locked.add("a.md");
    t.github.broken.add(gitBlobSha(bytes("b")));
    t.github.corrupt.add(gitBlobSha(bytes("c")));

    const report = await t.sync();

    expect(report.failed).toEqual([
      { path: "a.md", problem: { kind: "vault" } },
      { path: "b.md", problem: { kind: "server", status: 502 } },
      { path: "c.md", problem: { kind: "corrupt" } },
    ]);
    expect(report.downloaded).toEqual(["d.md"]);
    expect(t.vault.paths()).toEqual(["d.md"]);
    expect(Object.keys(t.base()!)).toEqual(["d.md"]);
  });

  it("überschreibt nichts, wenn der Konfliktkopie das Schreiben misslingt", async () => {
    const t = await setup({ "a.md": "GitHub" });
    t.vault.put("a.md", "lokal");
    t.vault.locked.add(`a ${COPY}.md`);

    const report = await t.sync();

    expect(report.failed).toHaveLength(1);
    expect(t.vault.text("a.md")).toBe("lokal");
  });

  it("hört bei einem Rate-Limit auf", async () => {
    const t = await setup({ "a.md": "a", "b.md": "b" });
    const plan = await t.plan();
    t.github.respondAlways(429);

    const report = await t.run(plan);

    expect(report.aborted).toEqual({ kind: "rateLimit", retryAt: null });
    expect(t.blobRequests()).toBe(1);
  });
});

describe("Abbruch nach jedem Schreibschritt", () => {
  const remote = {
    "gleich.md": "gleich",
    "konflikt.md": "GitHub",
    "neu/tief.md": "neu",
    "update.md": "u2",
  };

  async function prepare() {
    const t = await setup({ "update.md": "u1" });
    await t.sync();
    await t.github.commit(REPO, remote);
    t.vault.put("gleich.md", "gleich");
    t.vault.put("konflikt.md", "lokal");
    t.vault.put("eigen.md", "eigen");
    t.crash.steps = 0;
    return t;
  }

  async function expectComplete(t: Awaited<ReturnType<typeof prepare>>) {
    const contents = Object.fromEntries(t.vault.paths().map((path) => [path, t.vault.text(path)]));
    const copies = Object.keys(contents).filter((path) => path.includes("(Konflikt"));
    expect(copies).toHaveLength(1);
    expect(contents).toEqual({ ...remote, "eigen.md": "eigen", [copies[0]!]: "lokal" });
    expect(t.base()).toEqual(
      Object.fromEntries(Object.entries(remote).map(([path, text]) => [path, gitBlobSha(bytes(text))])),
    );
  }

  it("führt ein neuer Sync zum richtigen Ergebnis, ohne doppelte Konfliktkopien", async () => {
    const reference = await prepare();
    await reference.sync();
    await expectComplete(reference);
    const total = reference.crash.steps;
    // Basis der gleichen Datei, Kopie, Original, neue Datei, Update und je ihre Basis.
    expect(total).toBe(8);

    for (let after = 1; after <= total; after++) {
      const t = await prepare();
      const plan = await t.plan();
      t.crash.after = after;
      await t.courier.runSync(plan);
      expect(t.crash.steps).toBe(after);

      // Neustart, später am Tag.
      t.crash.after = Infinity;
      t.clock.time = new Date(2026, 11, 28, 16, 0);
      const restarted = t.open();
      await t.run(await t.plan(restarted), restarted);

      await expectComplete(t);
    }
  });
});
