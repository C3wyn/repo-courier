// Jede Zeile der Tabelle „Abgleich im Nur-lesen-Bereich“ über den automatischen `sync()`.
import { describe, expect, it } from "vitest";
import { gitBlobSha, type SyncReport } from "../src/core";
import { bytes, COPY, REPO, setup } from "./setup";

type Files = Record<string, string>;

interface Row {
  row: string;
  /** Stand beim bestätigten ersten Sync, zusätzlich zu `fest.md`. */
  before: Files;
  /** Änderungen am Gerät; `null` löscht. */
  local: Record<string, string | null>;
  /** Neuer Stand auf GitHub, zusätzlich zu `fest.md`. */
  remote: Files;
  /** Danach im Vault und in der Basis, jeweils ohne `fest.md`. */
  vault: Files;
  base: Files;
  report: Partial<SyncReport>;
  trashed?: string[];
  /** Danach im Status als nicht hochgeladen genannt. */
  changed?: string[];
  localOnly?: string[];
}

const copy = `x ${COPY}.md`;
const quiet = { downloaded: [], updated: [], conflicts: [], trashed: [], released: [] };

const rows: Row[] = [
  {
    row: "gleich Basis | geändert → herunterladen",
    before: { "x.md": "1" },
    local: {},
    remote: { "x.md": "2" },
    vault: { "x.md": "2" },
    base: { "x.md": "2" },
    report: { updated: ["x.md"] },
  },
  {
    row: "geändert | gleich Basis → lokale Fassung behalten und als nicht hochgeladen anzeigen",
    before: { "x.md": "1" },
    local: { "x.md": "lokal" },
    remote: { "x.md": "1" },
    vault: { "x.md": "lokal" },
    base: { "x.md": "1" },
    report: quiet,
    changed: ["x.md"],
  },
  {
    row: "geändert, gleich GitHub | geändert, gleich lokal → nur Basis aktualisieren",
    before: { "x.md": "1" },
    local: { "x.md": "2" },
    remote: { "x.md": "2" },
    vault: { "x.md": "2" },
    base: { "x.md": "2" },
    report: { ...quiet, matched: 1 },
  },
  {
    row: "geändert | anders geändert → GitHub behält den Namen, lokale Fassung wird Konfliktkopie",
    before: { "x.md": "1" },
    local: { "x.md": "lokal" },
    remote: { "x.md": "2" },
    vault: { "x.md": "2", [copy]: "lokal" },
    base: { "x.md": "2" },
    report: { conflicts: [{ path: "x.md", copy }] },
  },
  {
    row: "gelöscht | vorhanden → GitHub-Fassung wiederherstellen",
    before: { "x.md": "1" },
    local: { "x.md": null },
    remote: { "x.md": "1" },
    vault: { "x.md": "1" },
    base: { "x.md": "1" },
    report: { downloaded: ["x.md"] },
  },
  {
    row: "gleich Basis | gelöscht → lokal in den Papierkorb",
    before: { "x.md": "1" },
    local: {},
    remote: {},
    vault: {},
    base: {},
    report: { trashed: ["x.md"] },
    trashed: ["x.md"],
  },
  {
    row: "geändert | gelöscht → als reine Gerätedatei behalten und anzeigen, Basis entfernen",
    before: { "x.md": "1" },
    local: { "x.md": "meine Notiz" },
    remote: {},
    vault: { "x.md": "meine Notiz" },
    base: {},
    report: { released: ["x.md"], trashed: [] },
    localOnly: ["x.md"],
  },
  {
    row: "gelöscht | gelöscht → Basis entfernen",
    before: { "x.md": "1" },
    local: { "x.md": null },
    remote: {},
    vault: {},
    base: {},
    report: quiet,
  },
  {
    row: "neu | fehlt → auf dem Gerät belassen und als nicht hochgeladen anzeigen",
    before: {},
    local: { "x.md": "neu" },
    remote: {},
    vault: { "x.md": "neu" },
    base: {},
    report: quiet,
    localOnly: ["x.md"],
  },
  {
    row: "fehlt | neu → herunterladen",
    before: {},
    local: {},
    remote: { "x.md": "neu" },
    vault: { "x.md": "neu" },
    base: { "x.md": "neu" },
    report: { downloaded: ["x.md"] },
  },
  {
    row: "neu | neu, gleicher Inhalt → Basis setzen",
    before: {},
    local: { "x.md": "gleich" },
    remote: { "x.md": "gleich" },
    vault: { "x.md": "gleich" },
    base: { "x.md": "gleich" },
    report: { ...quiet, matched: 1 },
  },
  {
    row: "neu | neu, anderer Inhalt → wie „geändert / anders geändert“",
    before: {},
    local: { "x.md": "lokal" },
    remote: { "x.md": "GitHub" },
    vault: { "x.md": "GitHub", [copy]: "lokal" },
    base: { "x.md": "GitHub" },
    report: { conflicts: [{ path: "x.md", copy }] },
  },
];

describe("Nur-lesen-Bereich: Abgleichstabelle, automatischer Sync", () => {
  it.each(rows)("$row", async (row) => {
    const fixed = { "fest.md": "f" };
    const t = await setup({ ...fixed, ...row.before });
    await t.sync();
    for (const [path, content] of Object.entries(row.local)) {
      if (content === null) t.vault.files.delete(path);
      else t.vault.put(path, content);
    }
    await t.github.commit(REPO, { ...fixed, ...row.remote });

    const result = await t.courier.sync();

    if (!result.ok || result.value.status !== "synced") throw new Error("kein Sync");
    expect(result.value.report).toMatchObject({ failed: [], skipped: [], ...row.report });
    const contents = Object.fromEntries(t.vault.paths().map((path) => [path, t.vault.text(path)]));
    expect(contents).toEqual({ ...fixed, ...row.vault });
    expect(t.base()).toEqual(
      Object.fromEntries(
        Object.entries({ ...fixed, ...row.base }).map(([path, text]) => [
          path,
          gitBlobSha(bytes(text)),
        ]),
      ),
    );
    expect([...t.vault.trashed.keys()]).toEqual(row.trashed ?? []);
    expect(await t.courier.status()).toMatchObject({
      ok: true,
      value: { changed: row.changed ?? [], localOnly: row.localOnly ?? [] },
    });
  });
});
