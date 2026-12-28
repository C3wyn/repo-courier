import { describe, expect, it } from "vitest";
import { createSyncTrigger, type TriggerUi } from "../src/trigger";
import { REPO, setup } from "./setup";

async function start(remote: Record<string, string> = { "a.md": "A" }, confirmed = true) {
  const t = await setup(remote);
  if (confirmed) await t.sync();
  t.github.requests.length = 0;

  const messages: { text: string; sticky: boolean; visible: boolean }[] = [];
  const seen = { overviews: 0, asked: 0 };
  const ui: TriggerUi = {
    openOverview: () => void seen.overviews++,
    confirmDeletions: async () => (seen.asked++, false),
    showMessage: (text, sticky) => {
      const message = { text, sticky, visible: true };
      messages.push(message);
      return { visible: () => message.visible };
    },
  };
  const trigger = createSyncTrigger(t.courier, ui, { now: () => t.clock.time });
  const later = (seconds = 60) =>
    void (t.clock.time = new Date(t.clock.time.getTime() + seconds * 1000));
  const checks = () => t.github.requests.filter((r) => r.url.includes("/git/ref/")).length;
  return { ...t, trigger, ui, seen, messages, later, checks };
}

describe("Auslöser", () => {
  it("startet vor der bestätigten Übersicht nichts und öffnet sie nur von Hand", async () => {
    const t = await start({ "a.md": "A" }, false);

    await t.trigger.automatic();
    expect(t.seen.overviews).toBe(0);
    t.later();
    await t.trigger.manual();

    expect(t.seen.overviews).toBe(1);
    expect(t.github.requests).toEqual([]);
    expect(t.messages).toEqual([]);
  });

  it("synct danach direkt, ohne Änderungen still", async () => {
    const t = await start();
    await t.trigger.manual();
    expect(t.checks()).toBe(1);
    expect(t.seen.overviews).toBe(0);
    expect(t.messages).toEqual([]);
  });

  it("zählt Start und Sichtbarwerden nur einmal", async () => {
    const t = await start();
    await Promise.all([t.trigger.automatic(), t.trigger.automatic()]);
    t.later(1);
    await t.trigger.automatic();
    expect(t.checks()).toBe(1);

    t.later();
    await t.trigger.automatic();
    expect(t.checks()).toBe(2);
  });

  it("merkt höchstens einen weiteren Sync vor", async () => {
    const t = await start();
    await Promise.all([t.trigger.manual(), t.trigger.manual(), t.trigger.manual(), t.trigger.manual()]);
    expect(t.checks()).toBe(2);
  });

  it("holt nach, was während eines langen Syncs passiert", async () => {
    const t = await start();
    let further: Promise<void> | undefined;
    t.hooks.beforeRequest = () => {
      if (further) return;
      t.later();
      further = t.trigger.automatic();
    };
    await t.trigger.automatic();
    await further;
    expect(t.checks()).toBe(2);
  });

  it("wartet, bis eine laufende Übersicht fertig ist", async () => {
    const t = await start();
    const overview = t.courier.planSync();
    await t.trigger.manual();
    await overview;
    expect(t.checks()).toBe(2);
    expect(t.messages).toEqual([]);
  });

  it("startet nach dem Entladen nichts mehr, auch nichts Vorgemerktes", async () => {
    const t = await start();
    const running = t.trigger.manual();
    void t.trigger.manual();
    t.trigger.stop();
    await running;
    await t.trigger.manual();
    await t.trigger.automatic();
    expect(t.checks()).toBe(0);
  });

  it("stellt nach dem Entladen keine Rückfrage mehr", async () => {
    const remote = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`${n}.md`, `${n}`]));
    const t = await start(remote);
    await t.github.commit(REPO, { "6.md": "6" });
    t.hooks.beforeRequest = () => t.trigger.stop();

    await t.trigger.automatic();

    expect(t.seen.asked).toBe(0);
    expect(t.vault.trashed.size).toBe(0);
    expect(t.state.data!.base!.declined).toBeUndefined();
  });
});

describe("Meldungen", () => {
  it("fasst Änderungen kurz zusammen", async () => {
    const t = await start({ "a.md": "a1", "weg.md": "w" });
    await t.github.commit(REPO, { "a.md": "a2" });

    await t.trigger.automatic();

    expect(t.messages).toMatchObject([
      {
        text: "Sync beendet: 0 geladen, 1 aktualisiert, 1 in den Papierkorb, 0 Konflikte, 0 offen.",
        sticky: false,
      },
    ]);
  });

  it("lässt Konflikte stehen und nennt sie", async () => {
    const t = await start({ "a.md": "a1" });
    t.vault.put("a.md", "lokal");
    await t.github.commit(REPO, { "a.md": "a2" });

    await t.trigger.automatic();

    expect(t.messages[0]).toMatchObject({ sticky: true });
    expect(t.messages[0]!.text).toContain("Kopie: a (Konflikt iPhone");
  });

  it("meldet offline nur beim Sync von Hand", async () => {
    const t = await start();
    t.github.offline = true;

    await t.trigger.automatic();
    expect(t.messages).toEqual([]);
    await t.trigger.manual();

    expect(t.messages).toMatchObject([{ sticky: true }]);
    expect(t.messages[0]!.text).toContain("Keine Verbindung");
  });

  it("meldet einen Verbindungsabbruch mitten im Sync automatisch nicht", async () => {
    const t = await start({ "a.md": "a1" });
    await t.github.commit(REPO, { "a.md": "a2" });
    t.hooks.beforeRequest = (url) => {
      if (url.includes("/git/blobs/")) t.github.offline = true;
    };
    await t.trigger.automatic();
    expect(t.messages).toEqual([]);
  });

  it("stapelt dieselbe stehende Fehlermeldung nicht", async () => {
    const t = await start();
    t.github.respondAlways(401);

    await t.trigger.automatic();
    t.later();
    await t.trigger.automatic();
    expect(t.messages).toHaveLength(1);

    t.messages[0]!.visible = false; // angetippt
    t.later();
    await t.trigger.automatic();
    expect(t.messages).toHaveLength(2);
  });

  it("schweigt, solange eine abgelehnte Löschung unverändert wartet", async () => {
    const remote = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`${n}.md`, `${n}`]));
    const t = await start(remote);
    await t.github.commit(REPO, { "6.md": "6" });

    await t.trigger.automatic();
    t.later();
    await t.trigger.automatic();

    expect(t.seen.asked).toBe(1);
    expect(t.messages).toEqual([]);
  });
});
