import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRepoCourier, type HttpTransport } from "../src/core";
import { problemMessage } from "../src/texts";
import { FakeGitHub } from "./fake-github";
import { MemoryVault } from "./memory-vault";

const TOKEN = "github_pat_11SECRETSECRETSECRET_geheim";
const NEW_TOKEN = "github_pat_22NEWNEWNEWNEW_auchgeheim";

function setup(transport?: HttpTransport) {
  const github = new FakeGitHub();
  github.addToken(TOKEN);
  const secrets = new Map<string, string>();
  const saved: { data: unknown } = { data: null };
  const open = () =>
    createRepoCourier({
      http: transport ?? github.transport,
      secrets: {
        getSecret: (id) => secrets.get(id) ?? null,
        setSecret: (id, value) => void secrets.set(id, value),
      },
      store: {
        load: async () => structuredClone(saved.data),
        save: async (data) => void (saved.data = structuredClone(data)),
      },
      clock: { now: () => new Date("2026-12-28T12:00:00Z") },
      vault: new MemoryVault(),
    });
  return { github, secrets, saved, open, courier: open() };
}

const logged: unknown[] = [];
beforeEach(() => {
  logged.length = 0;
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args));
  }
});
afterEach(() => vi.restoreAllMocks());

describe("Token speichern und prüfen", () => {
  it("startet ohne Token und ohne Auswahl", async () => {
    const { courier, github } = setup();
    expect(await courier.state()).toMatchObject({ hasToken: false, repo: null, branch: null });
    expect(await courier.checkToken()).toEqual({ ok: false, problem: { kind: "noToken" } });
    expect(github.requests).toHaveLength(0);
  });

  it("legt den Token nur im sicheren Speicher ab", async () => {
    const { courier, secrets, saved, open } = setup();
    const result = await courier.saveToken(`  ${TOKEN}\n`);

    expect(result).toEqual({ stored: true, check: { ok: true, value: { login: "c3wyn" } } });
    expect([...secrets.values()]).toEqual([TOKEN]);
    const [id] = [...secrets.keys()];
    expect(id).toMatch(/^repo-courier-token-[0-9a-f]{12}$/);
    expect(saved.data).toMatchObject({ secretId: id });
    expect(JSON.stringify(saved.data)).not.toContain(TOKEN);
    expect((await open().state()).hasToken).toBe(true);
  });

  it("vergibt je Vault einen anderen Namen", async () => {
    const first = setup();
    const second = setup();
    await first.courier.saveToken(TOKEN);
    await second.courier.saveToken(TOKEN);
    expect([...first.secrets.keys()]).not.toEqual([...second.secrets.keys()]);
  });

  it("speichert einen ungültigen Token nicht und behält den bisherigen", async () => {
    const { courier, secrets } = setup();
    await courier.saveToken(TOKEN);
    const result = await courier.saveToken("github_pat_falsch");

    expect(result).toEqual({ stored: false, check: { ok: false, problem: { kind: "auth" } } });
    expect([...secrets.values()]).toEqual([TOKEN]);
  });

  it("weist Eingaben mit Leerzeichen ab, ohne sie zu senden", async () => {
    const { courier, github } = setup();
    const result = await courier.saveToken("zwei worte");
    expect(result).toEqual({ stored: false, check: { ok: false, problem: { kind: "auth" } } });
    expect(github.requests).toHaveLength(0);
  });

  it("speichert den Token auch offline, damit er nicht erneut eingefügt werden muss", async () => {
    const { courier, github, secrets } = setup();
    github.offline = true;
    const result = await courier.saveToken(TOKEN);
    expect(result).toEqual({ stored: true, check: { ok: false, problem: { kind: "offline" } } });
    expect([...secrets.values()]).toEqual([TOKEN]);
  });

  it("ersetzt den Token, ohne Repo und Branch zu verlieren", async () => {
    const { courier, github, secrets } = setup();
    github.addToken(NEW_TOKEN);
    github.addRepo("c3wyn/wiki", { branches: ["main", "entwurf"] });
    await courier.saveToken(TOKEN);
    await courier.selectRepository("c3wyn/wiki");
    await courier.selectBranch("entwurf");
    const [id] = [...secrets.keys()];

    await courier.saveToken(NEW_TOKEN);

    expect([...secrets]).toEqual([[id, NEW_TOKEN]]);
    expect(await courier.state()).toMatchObject({ hasToken: true, repo: "c3wyn/wiki", branch: "entwurf" });
  });

  it("meldet beim Prüfen, wenn der Token das gewählte Repo nicht mehr lesen darf", async () => {
    const { courier, github } = setup();
    github.addRepo("c3wyn/wiki");
    await courier.saveToken(TOKEN);
    await courier.selectRepository("c3wyn/wiki");
    github.addToken(NEW_TOKEN);

    const result = await courier.saveToken(NEW_TOKEN);

    expect(result).toEqual({ stored: true, check: { ok: false, problem: { kind: "notFound" } } });
  });
});

describe("Repo und Branch wählen", () => {
  it("listet Repos über mehrere Ergebnisseiten", async () => {
    const { courier, github } = setup();
    github.pageSize = 2;
    for (const name of ["a", "b", "c", "d", "e"]) github.addRepo(`c3wyn/${name}`);
    await courier.saveToken(TOKEN);

    const result = await courier.listRepositories();

    expect(result.ok && result.value.map((repo) => repo.fullName)).toEqual(
      ["a", "b", "c", "d", "e"].map((name) => `c3wyn/${name}`),
    );
  });

  it("sendet den Token nicht an eine fremde Folgeseite", async () => {
    const urls: string[] = [];
    const { courier } = setup(async (request) => {
      urls.push(request.url);
      const user = request.url.endsWith("/user");
      return {
        status: 200,
        headers: (user ? {} : { link: '<https://evil.example/next>; rel="next"' }) as Record<string, string>,
        text: user ? '{"login":"x"}' : "[]",
      };
    });
    await courier.saveToken(TOKEN);
    await courier.listRepositories();
    expect(urls.every((url) => url.startsWith("https://api.github.com/"))).toBe(true);
  });

  it("belegt den Standard-Branch vor", async () => {
    const { courier, github } = setup();
    github.addRepo("c3wyn/wiki", { defaultBranch: "trunk", branches: ["alt", "trunk"] });
    await courier.saveToken(TOKEN);

    const result = await courier.selectRepository("c3wyn/wiki");

    expect(result).toEqual({ ok: true, value: { branch: "trunk", branches: ["alt", "trunk"] } });
    expect(await courier.state()).toMatchObject({ repo: "c3wyn/wiki", branch: "trunk" });
  });

  it("listet Branches über mehrere Ergebnisseiten", async () => {
    const { courier, github } = setup();
    github.pageSize = 1;
    github.addRepo("c3wyn/wiki", { branches: ["a", "b", "main"] });
    await courier.saveToken(TOKEN);
    expect(await courier.listBranches("c3wyn/wiki")).toEqual({ ok: true, value: ["a", "b", "main"] });
  });

  it("lehnt ein Repo ohne Commit ab und behält die bisherige Auswahl", async () => {
    const { courier, github } = setup();
    github.addRepo("c3wyn/wiki");
    github.addRepo("c3wyn/leer", { branches: [] });
    await courier.saveToken(TOKEN);
    await courier.selectRepository("c3wyn/wiki");

    const result = await courier.selectRepository("c3wyn/leer");

    expect(result).toEqual({ ok: false, problem: { kind: "emptyRepo" } });
    expect(await courier.state()).toMatchObject({ repo: "c3wyn/wiki", branch: "main" });
  });

  it("kommt mit unlesbaren Plugin-Daten zurecht", async () => {
    const { courier, saved } = setup();
    saved.data = { secretId: "NICHT GÜLTIG", repo: 5 };
    expect(await courier.state()).toMatchObject({ hasToken: false, repo: null, branch: null });
  });
});

describe("Fehlerarten", () => {
  const cases: [string, number, Record<string, string>, unknown, object][] = [
    ["401", 401, {}, {}, { kind: "auth" }],
    [
      "403 wegen fehlender Rechte",
      403,
      { "x-accepted-github-permissions": "contents=read; issues=read,contents=write" },
      { message: "Resource not accessible by personal access token" },
      {
        kind: "permission",
        accepted: [
          [{ name: "contents", level: "read" }],
          [
            { name: "issues", level: "read" },
            { name: "contents", level: "write" },
          ],
        ],
      },
    ],
    ["403 ohne Angabe", 403, {}, {}, { kind: "permission", accepted: [] }],
    ["404", 404, {}, {}, { kind: "notFound" }],
    [
      "primäres Rate-Limit",
      403,
      { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1798462800" },
      {},
      { kind: "rateLimit", retryAt: new Date(1798462800 * 1000) },
    ],
    [
      "sekundäres Rate-Limit mit retry-after",
      403,
      { "Retry-After": "60" },
      {},
      { kind: "rateLimit", retryAt: new Date("2026-12-28T12:01:00Z") },
    ],
    [
      "sekundäres Rate-Limit nur im Text",
      403,
      {},
      { message: "You have exceeded a secondary rate limit." },
      { kind: "rateLimit", retryAt: null },
    ],
    ["429", 429, {}, {}, { kind: "rateLimit", retryAt: null }],
    ["Serverfehler", 502, {}, "<html>", { kind: "server", status: 502 }],
    ["unerwarteter Status", 418, {}, {}, { kind: "unexpected", status: 418 }],
  ];

  it.each(cases)("erkennt %s", async (_name, status, headers, body, problem) => {
    const { courier, github } = setup();
    await courier.saveToken(TOKEN);
    github.respondAlways(status, headers, body);
    expect(await courier.listRepositories()).toEqual({ ok: false, problem });
  });

  it("nennt die fehlende Berechtigung beim Wählen eines Repos", async () => {
    const { courier, github } = setup();
    github.addToken(TOKEN, { contents: "none" });
    github.addRepo("c3wyn/wiki");
    await courier.saveToken(TOKEN);

    const result = await courier.selectRepository("c3wyn/wiki");

    expect(!result.ok && problemMessage(result.problem)).toContain("Contents: Read");
  });

  it("behandelt eine unlesbare Antwort als unerwartet", async () => {
    const { courier } = setup(async () => ({ status: 200, headers: {}, text: "<html>" }));
    const result = await courier.saveToken(TOKEN);
    expect(result.check).toEqual({ ok: false, problem: { kind: "unexpected", status: 200 } });
  });

  it("gibt für jede Fehlerart eine eigene Meldung aus", async () => {
    const messages = new Set<string>();
    const picked = ["401", "403 wegen fehlender Rechte", "404", "429", "Serverfehler"];
    for (const [name, status, headers, body] of cases) {
      if (!picked.includes(name)) continue;
      const { courier, github } = setup();
      await courier.saveToken(TOKEN);
      github.respondAlways(status, headers, body);
      const result = await courier.listRepositories();
      if (!result.ok) messages.add(problemMessage(result.problem));
    }
    const { courier, github } = setup();
    await courier.saveToken(TOKEN);
    github.offline = true;
    const offline = await courier.listRepositories();
    if (!offline.ok) messages.add(problemMessage(offline.problem));
    messages.add(problemMessage({ kind: "emptyRepo" }));

    expect(messages.size).toBe(picked.length + 2);
  });
});

describe("Der Token bleibt geheim", () => {
  it("taucht weder in Plugin-Daten noch in Meldungen oder Logs auf", async () => {
    const results: unknown[] = [];
    let fail = false;
    const { courier, github, saved } = setup(async (request) => {
      // Ein Transportfehler, dessen Text die Anfrage samt Token enthält.
      if (fail) throw new Error(`failed: ${JSON.stringify(request)}`);
      return github.transport(request);
    });
    github.addRepo("c3wyn/wiki");
    results.push(await courier.saveToken(TOKEN));
    results.push(await courier.selectRepository("c3wyn/wiki"));

    for (const status of [401, 403, 404, 429, 500]) {
      // GitHub-Antwort, die den Token zurückspiegelt.
      github.respondAlways(status, {}, { message: `bad ${TOKEN}` });
      results.push(await courier.checkToken(), await courier.listRepositories());
    }
    fail = true;
    results.push(await courier.checkToken(), await courier.saveToken(TOKEN));

    const messages = results.map((result) => JSON.stringify(result));
    for (const result of results as { ok?: boolean; problem?: never }[]) {
      if (result.problem) messages.push(problemMessage(result.problem));
    }
    expect(messages.join()).not.toContain(TOKEN);
    expect(JSON.stringify(saved.data)).not.toContain(TOKEN);
    expect(JSON.stringify(logged)).not.toContain(TOKEN);
  });

  it("meldet einen Fehler des sicheren Speichers ohne dessen Text", async () => {
    const github = new FakeGitHub();
    github.addToken(TOKEN);
    const courier = createRepoCourier({
      http: github.transport,
      secrets: {
        getSecret: () => null,
        setSecret: (_id, value) => {
          throw new Error(value);
        },
      },
      store: { load: async () => null, save: async () => {} },
      clock: { now: () => new Date() },
      vault: new MemoryVault(),
    });
    expect(await courier.saveToken(TOKEN)).toEqual({
      stored: false,
      check: { ok: false, problem: { kind: "storage" } },
    });
  });
});
