// Was geschrieben wurde und woran etwas scheiterte, geht nicht unter.
import { describe, expect, it } from "vitest";
import { COPY, REPO, setup } from "./setup";

type Test = Awaited<ReturnType<typeof setup>>;

/** Ab dem nächsten Schreiben oder Verschieben lässt sich nichts mehr speichern. */
function failSavesAfter(t: Test, operation: "create" | "overwrite" | "trash") {
  let broken = false;
  let data = t.state.data;
  Object.defineProperty(t.state, "data", {
    get: () => data,
    set: (value) => {
      if (broken) throw new Error("voll");
      data = value;
    },
  });
  const original = t.vault[operation].bind(t.vault) as (...args: unknown[]) => Promise<unknown>;
  Object.assign(t.vault, {
    [operation]: async (...args: unknown[]) => {
      const result = await original(...args);
      // Die Konfliktkopie zählt noch nicht: Es geht um die eigentliche Datei.
      if (!String(args[0]).includes("(Konflikt")) broken = true;
      return result;
    },
  });
}

describe("Basis lässt sich nach dem Schreiben nicht speichern", () => {
  it.each([
    ["Download", "create", {}, { "neu.md": "n" }, { downloaded: ["neu.md"] }],
    ["Update", "overwrite", { "a.md": "1" }, { "a.md": "2" }, { updated: ["a.md"] }],
    ["Papierkorb", "trash", { "a.md": "1", "b.md": "b" }, { "b.md": "b" }, { trashed: ["a.md"] }],
  ] as const)("meldet %s trotzdem", async (_name, operation, before, remote, expected) => {
    const t = await setup({ ...before });
    await t.sync();
    await t.github.commit(REPO, { ...remote });
    failSavesAfter(t, operation);

    const report = await t.sync();

    expect(report).toMatchObject(expected);
    expect(report.failed).toMatchObject([{ problem: { kind: "state" } }]);
  });

  it("meldet den Konflikt mit seiner Kopie trotzdem", async () => {
    const t = await setup({ "a.md": "1" });
    await t.sync();
    t.vault.put("a.md", "lokal");
    await t.github.commit(REPO, { "a.md": "2" });
    failSavesAfter(t, "overwrite");

    const report = await t.sync();

    expect(report.conflicts).toEqual([{ path: "a.md", copy: `a ${COPY}.md` }]);
    expect(report.failed).toMatchObject([{ problem: { kind: "state" } }]);
  });
});

describe("Fehler beim Erstellen der Übersicht", () => {
  it("steht als letzter Fehler im Status", async () => {
    const t = await setup({ "a.md": "A" });
    t.github.truncated = true;

    await t.courier.planSync();

    expect(await t.courier.status()).toMatchObject({
      ok: true,
      value: {
        confirmed: false,
        lastError: { time: t.clock.time, problem: { kind: "truncatedTree" } },
      },
    });
  });
});
