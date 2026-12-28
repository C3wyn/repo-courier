// Ein vorhandener Ordner anderer Schreibweise oder Normalform nimmt auch die Dateien auf.
import { describe, expect, it } from "vitest";
import { REPO, setup } from "./setup";

const nfd = "Über".normalize("NFD");
const nfc = "Über".normalize("NFC");

describe.each([
  ["ohne Unterscheidung der Schreibweise", true],
  ["mit Unterscheidung der Schreibweise", false],
])("Vorhandene Ordner %s", (_name, ignoresCase) => {
  it.each([
    ["Schreibweise", "Wiki", "wiki"],
    ["Normalform", nfd, nfc],
  ])("nimmt neue Dateien auf und findet sie wieder: %s", async (_kind, local, remote) => {
    const t = await setup({ [`${remote}/a.md`]: "1", [`${remote}/b.md`]: "b" });
    t.vault.ignoresCase = ignoresCase;
    t.vault.folders.add(local);

    await t.sync();
    expect(t.vault.paths()).toEqual([`${local}/a.md`, `${local}/b.md`]);
    const status = async () => {
      const result = await t.courier.status();
      if (!result.ok) throw new Error(result.problem.kind);
      return result.value;
    };
    expect(await status()).toMatchObject({ changed: [], localOnly: [], deleted: [] });
    expect(await t.courier.sync()).toEqual({ ok: true, value: { status: "upToDate" } });

    await t.github.commit(REPO, { [`${remote}/a.md`]: "2", [`${remote}/b.md`]: "b" });
    const updated = await t.sync();
    expect(updated).toMatchObject({ updated: [`${local}/a.md`], downloaded: [] });
    expect(t.vault.text(`${local}/a.md`)).toBe("2");

    t.vault.put(`${local}/a.md`, "meins");
    expect((await status()).changed).toEqual([`${local}/a.md`]);

    await t.github.commit(REPO, { [`${remote}/a.md`]: "2" });
    const removed = await t.sync();
    expect(removed).toMatchObject({ trashed: [`${local}/b.md`], skipped: [] });
    expect(t.vault.paths()).toEqual([`${local}/a.md`]);
  });

  it("legt auch die Konfliktkopie und tiefere Ordner darin an", async () => {
    const t = await setup({ "wiki/a.md": "GitHub", "wiki/neu/c.md": "c" });
    t.vault.ignoresCase = ignoresCase;
    t.vault.put("Wiki/a.md", "lokal");

    const report = await t.sync();

    expect(report.conflicts).toHaveLength(1);
    expect(t.vault.paths().every((path) => path.startsWith("Wiki/"))).toBe(true);
    expect(t.vault.paths()).toHaveLength(3);
  });
});
