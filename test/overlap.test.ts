// Statusansicht und Sync greifen nie gleichzeitig auf den Vault zu.
import { describe, expect, it } from "vitest";
import { REPO, setup } from "./setup";

type Test = Awaited<ReturnType<typeof setup>>;

async function synced(remote: Record<string, string> = { "a.md": "a1" }) {
  const t = await setup(remote);
  await t.sync();
  return t;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Hält den ersten Aufruf von `vault.list` an, bis er freigegeben wird. */
function holdList(t: Test) {
  const list = t.vault.list.bind(t.vault);
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let calls = 0;
  t.vault.list = async () => {
    if (++calls === 1) await gate;
    return list();
  };
  return { release, calls: () => calls };
}

async function deletionsPending() {
  const files = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`${n}.md`, `${n}`]));
  const t = await synced({ ...files, "bleibt.md": "1" });
  await t.github.commit(REPO, { "bleibt.md": "2" });
  return t;
}

describe("Status und Sync", () => {
  it("der Status wartet auf den laufenden Sync und zeigt dann dessen Stand", async () => {
    const t = await deletionsPending();
    let answer = (_: boolean) => {};
    let asked = () => {};
    const question = new Promise<void>((resolve) => (asked = resolve));
    const sync = t.courier.sync({
      confirmDeletions: () => (asked(), new Promise<boolean>((resolve) => (answer = resolve))),
    });
    await question;
    let saves = 0;
    const save = t.vault.saveEditors.bind(t.vault);
    t.vault.saveEditors = async (path) => (saves++, save(path));

    let shown = false;
    const status = t.courier.status().then((result) => ((shown = true), result));
    await settle();
    expect(shown).toBe(false);
    expect(saves).toBe(0);

    answer(true);
    await sync;
    expect(await status).toMatchObject({
      ok: true,
      value: { changed: [], localOnly: [], deleted: [] },
    });
  });

  it.each([
    ["Sync", (t: Test) => t.courier.sync()],
    ["Übersicht", (t: Test) => t.courier.planSync()],
  ])("%s wartet auf den Status, statt mit „busy“ zu scheitern", async (_name, start) => {
    const t = await synced();
    await t.github.commit(REPO, { "a.md": "a2" });
    const held = holdList(t);
    const status = t.courier.status();
    await settle();

    let done = false;
    const run = start(t).then((result) => ((done = true), result));
    await settle();
    expect(done).toBe(false);
    expect(held.calls()).toBe(1);

    held.release();
    expect((await run).ok).toBe(true);
    expect((await status).ok).toBe(true);
  });

  it("verklemmt nicht, wenn Sync oder Status scheitern", async () => {
    const t = await synced();
    t.github.offline = true;
    const failed = t.courier.sync();
    expect((await t.courier.status()).ok).toBe(true);
    await failed;

    const list = t.vault.list.bind(t.vault);
    t.vault.list = async () => {
      throw new Error("kaputt");
    };
    const status = t.courier.status();
    t.github.offline = false;
    const sync = t.courier.sync();
    expect((await status).ok).toBe(false);
    expect((await sync).ok).toBe(true);
    t.vault.list = list;
    expect((await t.courier.status()).ok).toBe(true);
  });
});
