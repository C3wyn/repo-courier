import { describe, expect, it } from "vitest";
import type { StatusOverview } from "../src/core";
import { COPY, REPO, setup, TOKEN } from "./setup";

type Test = Awaited<ReturnType<typeof setup>>;

async function synced(remote: Record<string, string> = { "a.md": "A" }) {
  const t = await setup(remote);
  await t.sync();
  t.github.requests.length = 0;
  return t;
}

async function status(t: Test): Promise<StatusOverview> {
  const result = await t.open().status();
  if (!result.ok) throw new Error(result.problem.kind);
  return result.value;
}

const later = (t: Test, minutes = 60) =>
  void (t.clock.time = new Date(t.clock.time.getTime() + minutes * 60_000));

/** GitHub nennt bei jeder Antwort dieses Ablaufdatum. */
function expiring(t: Test, value: string) {
  const respond = t.github.transport;
  Object.assign(t.github, {
    transport: async (request: Parameters<typeof respond>[0]) => {
      const response = await respond(request);
      const headers = { ...response.headers, "GitHub-Authentication-Token-Expiration": value };
      return { ...response, headers };
    },
  });
}

describe("Lokale Änderungen im Status", () => {
  it("ermittelt sie ohne Verbindung und ohne Anfrage an GitHub", async () => {
    const t = await synced({ "a.md": "A", "wiki/b.md": "B", "c.md": "C" });
    t.github.offline = true;
    t.vault.put("a.md", "geändert");
    t.vault.files.delete("c.md");
    t.vault.put("neu.md", "n");
    t.vault.put(".obsidian/app.json", "{}");
    t.vault.put("wiki/.versteckt", "v");
    const writes = t.vault.writes.length;

    expect(await status(t)).toMatchObject({
      confirmed: true,
      changed: ["a.md"],
      localOnly: ["neu.md"],
      deleted: ["c.md"],
    });
    expect(t.github.requests).toEqual([]);
    expect(t.vault.writes).toHaveLength(writes);
  });

  it("berücksichtigt, was nur im Editor steht", async () => {
    const t = await synced();
    t.vault.editors.set("a.md", "getippt");
    expect((await status(t)).changed).toEqual(["a.md"]);
  });

  it("hält nicht geladene und anders geschriebene Dateien nicht für gelöscht oder neu", async () => {
    const t = await synced({ "a.md": "A", "notiz.md": "n" });
    t.vault.unindexed.add("a.md");
    t.vault.ignoresCase = true;
    t.vault.files.set("Notiz.md", t.vault.files.get("notiz.md")!);
    t.vault.files.delete("notiz.md");

    expect(await status(t)).toMatchObject({ changed: [], localOnly: [], deleted: [] });
  });

  it("vergleicht vor der ersten Übersicht nichts", async () => {
    const t = await setup({ "a.md": "A" });
    t.vault.put("eigen.md", "e");
    expect(await status(t)).toMatchObject({ confirmed: false, localOnly: [], lastSync: null });
  });
});

describe("Konfliktkopien im Status", () => {
  it("nennt Kopien zu vorhandenen Originalen, nicht zusätzlich als „nur auf dem Gerät“", async () => {
    const t = await synced({ "wiki/Notiz.md": "GitHub" });
    t.vault.put("wiki/Notiz.md", "lokal");
    await t.github.commit(REPO, { "wiki/Notiz.md": "neu" });
    await t.courier.sync();
    const copy = `wiki/Notiz ${COPY}.md`;
    const orphan = `weg ${COPY}.md`;
    t.vault.put(orphan, "ohne Original");

    expect(await status(t)).toMatchObject({
      conflictCopies: [{ path: copy, original: "wiki/Notiz.md" }],
      localOnly: [orphan],
    });

    t.vault.files.delete(copy);
    expect((await status(t)).conflictCopies).toEqual([]);
  });
});

describe("Gemerkter Ausgang der Syncs", () => {
  it("aktualisiert den Zeitpunkt auch beim schnellen Sync", async () => {
    const t = await synced();
    expect((await status(t)).lastSync).toEqual(t.clock.time);
    later(t);
    await t.courier.sync();
    expect((await status(t)).lastSync).toEqual(t.clock.time);
  });

  it("behält den letzten Fehler mit Zeitpunkt und den letzten Erfolg", async () => {
    const t = await synced();
    const success = t.clock.time;
    later(t);
    t.github.offline = true;
    await t.courier.sync();
    const failed = t.clock.time;
    expect(await status(t)).toMatchObject({
      lastSync: success,
      lastError: { time: failed, problem: { kind: "offline" } },
    });

    t.github.offline = false;
    later(t);
    await t.courier.sync();
    expect(await status(t)).toMatchObject({ lastSync: t.clock.time, lastError: { time: failed } });
  });

  it("merkt sich wartende Löschungen, übersprungene, verschobene und fehlgeschlagene Dateien", async () => {
    const remote = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`${n}.md`, `${n}`]));
    const t = await synced({ ...remote, "fest.md": "1", "tippt.md": "1" });
    await t.github.commit(REPO, {
      "fest.md": "2",
      "tippt.md": "2",
      "Doppelt.md": "x",
      "doppelt.md": "y",
    });
    t.vault.locked.add("fest.md");
    t.vault.editors.set("tippt.md", "getippt");
    t.vault.stuck.add("tippt.md");

    await t.courier.sync();

    expect(await status(t)).toMatchObject({
      pendingDeletions: ["1.md", "2.md", "3.md", "4.md", "5.md"],
      skipped: [
        { path: "Doppelt.md", reason: "collision" },
        { path: "doppelt.md", reason: "collision" },
      ],
      deferred: ["tippt.md"],
      failed: [{ path: "fest.md", problem: { kind: "vault" } }],
      localOnly: [],
    });
    t.vault.files.delete("1.md");
    expect((await status(t)).pendingDeletions).toHaveLength(4);
  });

  it("speichert weder Token noch Inhalte oder Antworttexte", async () => {
    const t = await synced({ "a.md": "geheimer Inhalt" });
    t.github.respondAlways(
      403,
      { "x-accepted-github-permissions": "contents=read; <b>Rohtext</b>=read" },
      { message: "Rohtext von GitHub" },
    );
    await t.courier.sync();

    const stored = JSON.stringify(t.state.data);
    for (const secret of [TOKEN, "geheimer Inhalt", "Rohtext"]) {
      expect(stored).not.toContain(secret);
    }
    expect((await status(t)).lastError!.problem).toEqual({
      kind: "permission",
      accepted: [[{ name: "contents", level: "read" }]],
    });
  });

  it("übersteht das Speichern als JSON, auch beim Rate-Limit", async () => {
    const t = await synced();
    t.github.respondAlways(429, { "retry-after": "60" });
    await t.courier.sync();
    t.state.data = JSON.parse(JSON.stringify(t.state.data));

    expect((await status(t)).lastError!.problem).toEqual({
      kind: "rateLimit",
      retryAt: new Date(t.clock.time.getTime() + 60_000),
    });
  });

  it("verwirft unbrauchbare Angaben, nicht die Basis", async () => {
    const t = await synced();
    const basis = t.base();
    for (const broken of [
      "kaputt",
      { repo: REPO, branch: "main", lastSync: "gestern", lastError: 7, skipped: [{ path: 1 }] },
    ]) {
      Object.assign(t.state.data!, { status: broken, tokenExpires: 5, tokenWarned: {} });
      expect(await status(t)).toMatchObject({
        confirmed: true,
        lastSync: null,
        lastError: null,
        skipped: [],
      });
      await t.courier.sync();
      expect(t.base()).toEqual(basis);
    }
  });

  it("liest Daten ohne Status aus früheren Versionen", async () => {
    const t = await synced();
    const { secretId, repo, branch, deviceName, base } = t.state.data!;
    t.state.data = { secretId, repo, branch, deviceName, base } as never;
    expect(await status(t)).toMatchObject({ confirmed: true, lastSync: null });
  });

  it("scheitert nicht, wenn sich der Status nicht speichern lässt", async () => {
    const t = await synced();
    const data = t.state.data;
    Object.defineProperty(t.state, "data", {
      get: () => data,
      set: () => {
        throw new Error("voll");
      },
    });

    expect(await t.courier.sync()).toEqual({ ok: true, value: { status: "upToDate" } });
  });

  it("verwirft den Status beim Wechsel von Branch oder Repo", async () => {
    const t = await synced();
    await t.courier.selectBranch("entwurf");
    await t.courier.selectBranch("main");
    expect(await status(t)).toMatchObject({ lastSync: null, lastError: null });
  });
});

describe("Ablauf des Tokens", () => {
  it.each([
    ["2027-01-27 09:15:00 UTC", "2027-01-27T09:15:00.000Z"],
    ["2027-01-27 09:15:00 +0100", "2027-01-27T08:15:00.000Z"],
    ["2027-01-27 09:15:00 -0530", "2027-01-27T14:45:00.000Z"],
  ])("liest %s", async (header, expected) => {
    const t = await synced();
    expiring(t, header);
    await t.courier.sync();
    expect((await status(t)).token).toEqual({ expires: new Date(expected), soon: false });
  });

  it.each(["", "bald", "2027-02-30 09:15:00 UTC", "2027-01-27 09:15:00 CET", "2027-01-27"])(
    "ignoriert „%s“",
    async (header) => {
      const t = await synced();
      expiring(t, header);
      expect((await t.courier.sync()).ok).toBe(true);
      expect((await status(t)).token).toBeNull();
    },
  );

  it("warnt ab 7 Tagen davor, höchstens einmal je Kalendertag", async () => {
    const t = await synced();
    const expires = new Date(t.clock.time.getTime() + 8 * 24 * 60 * 60_000);
    expiring(t, expires.toISOString().replace("T", " ").replace(".000Z", " UTC"));
    await t.courier.sync();
    expect(await t.courier.tokenWarning()).toBeNull();

    later(t, 24 * 60);
    expect(await t.courier.tokenWarning()).toEqual(expires);
    expect(await t.open().tokenWarning()).toBeNull();
    expect((await status(t)).token).toEqual({ expires, soon: true });

    later(t, 24 * 60);
    expect(await t.courier.tokenWarning()).toEqual(expires);
  });

  it("vergisst die Angabe bei einem neuen Token", async () => {
    const t = await synced();
    expiring(t, "2027-01-01 00:00:00 UTC");
    await t.courier.sync();
    expect(await t.courier.tokenWarning()).not.toBeNull();
    t.github.offline = true;

    await t.courier.saveToken("github_pat_neu");

    expect((await status(t)).token).toBeNull();
    expect(await t.courier.tokenWarning()).toBeNull();
  });
});
