// Öffentlicher Zugang des Sync-Kerns. Kennt Obsidian nicht.

import { readData } from "./data";
import { createGitHub, type GitHub, type Repository } from "./github";
import { cleanDeviceName, two } from "./paths";
import type {
  Clock,
  DataStore,
  HttpTransport,
  PluginData,
  SecretStore,
  StoredStatus,
  VaultAccess,
} from "./ports";
import { attempt, type Problem, ProblemError, type Result } from "./problem";
import {
  type BaseChange,
  type ConfirmDeletions,
  createPlan,
  executePlan,
  hasAllFiles,
  type Skipped,
  type SyncPlan,
  type SyncReport,
  type Work,
} from "./sync";
import {
  type ConflictCopy,
  emptyStatus,
  errorStatus,
  readDate,
  reportStatus,
  sameSkipped,
  scanLocal,
  toProblem,
  upToDateStatus,
} from "./status";

const SECRET_PREFIX = "repo-courier-token-";
/** So lange vor Ablauf des Tokens wird gewarnt. */
const WARN_BEFORE_MS = 7 * 24 * 60 * 60 * 1000;

export interface Dependencies {
  http: HttpTransport;
  secrets: SecretStore;
  store: DataStore;
  clock: Clock;
  vault: VaultAccess;
  /** Vorschlag der Plattform, solange kein Gerätename eingestellt ist. */
  defaultDeviceName?: string;
}

export interface ConnectionState {
  hasToken: boolean;
  repo: string | null;
  branch: string | null;
  deviceName: string;
}

export interface TokenInfo {
  login: string;
}

export interface SaveTokenResult {
  /** Falsch, wenn der bisherige Token unverändert geblieben ist. */
  stored: boolean;
  check: Result<TokenInfo>;
}

export type SyncOutcome =
  /** Für dieses Repo und diesen Branch wurde noch keine Übersicht bestätigt. */
  | { status: "needsOverview" }
  | { status: "upToDate" }
  | {
      status: "synced";
      report: SyncReport;
      /** Dieselben Dateien wurden schon beim vorigen Sync übersprungen. */
      skippedKnown: boolean;
    };

/** Alles, was die Statusansicht zeigt. */
export interface StatusOverview {
  repo: string | null;
  branch: string | null;
  /** Falsch: Die erste Übersicht fehlt, es gibt nichts zu vergleichen. */
  confirmed: boolean;
  lastSync: Date | null;
  lastError: { time: Date; problem: Problem } | null;
  token: { expires: Date; soon: boolean } | null;
  conflictCopies: ConflictCopy[];
  pendingDeletions: string[];
  skipped: Skipped[];
  deferred: string[];
  failed: { path: string; problem: Problem }[];
  remoteEmpty: boolean;
  /** Lokal geändert; wird nicht hochgeladen. */
  changed: string[];
  localOnly: string[];
  /** Lokal gelöscht; kommt beim nächsten Sync zurück. */
  deleted: string[];
}

export interface SyncOptions {
  /** Von Hand gestartet: fragt auch nach bereits abgelehnten Löschungen. */
  manual?: boolean;
  confirmDeletions?: ConfirmDeletions;
}

export interface RepoCourier {
  state(): Promise<ConnectionState>;
  /** Speichert den Token, sofern GitHub ihn nicht ablehnt, und prüft ihn. */
  saveToken(input: string): Promise<SaveTokenResult>;
  /** Prüft den Token und, falls ein Repo gewählt ist, den Zugriff darauf. */
  checkToken(): Promise<Result<TokenInfo>>;
  listRepositories(): Promise<Result<Repository[]>>;
  listBranches(repo: string): Promise<Result<string[]>>;
  /** Wählt ein Repo samt Standard-Branch. Bei einem Fehler bleibt die alte Auswahl. */
  selectRepository(repo: string): Promise<Result<{ branch: string; branches: string[] }>>;
  selectBranch(branch: string): Promise<Result<void>>;
  /** Unzulässige Zeichen werden entfernt. Eine leere Eingabe stellt den Vorschlag wieder her. */
  setDeviceName(name: string): Promise<Result<void>>;
  /** Erstellt die Übersicht, ohne etwas zu ändern. */
  planSync(): Promise<Result<SyncPlan>>;
  /** Führt eine bestätigte Übersicht aus `planSync` aus. */
  runSync(
    plan: SyncPlan,
    onProgress?: (done: number, total: number) => void,
    confirmDeletions?: ConfirmDeletions,
  ): Promise<Result<SyncReport>>;
  /** Gleicht ohne Übersicht ab, sofern die erste schon bestätigt ist. */
  sync(options?: SyncOptions): Promise<Result<SyncOutcome>>;
  /** Vergleicht den Vault mit der Basis, auch ohne Verbindung. */
  status(): Promise<Result<StatusOverview>>;
  /** Ablaufdatum, wenn jetzt gewarnt werden soll: ab 7 Tagen davor, einmal je Kalendertag. */
  tokenWarning(): Promise<Date | null>;
  /** Erfüllt, sobald weder Übersicht noch Sync läuft. */
  whenIdle(): Promise<void>;
}

export function createRepoCourier(dependencies: Dependencies): RepoCourier {
  const { http, secrets, store, clock, vault, defaultDeviceName = "Gerät" } = dependencies;
  const plans = new WeakMap<SyncPlan, Work>();
  let syncing = false;
  let idle = Promise.resolve();
  /** Erfüllt, sobald kein Status mehr den Vault liest. */
  let reading: Promise<unknown> = Promise.resolve();
  let writing: Promise<unknown> = Promise.resolve();

  const load = async () => readData(await store.load());

  const readToken = (data: PluginData) =>
    (data.secretId && secrets.getSecret(data.secretId)) || null;

  const github = (token: string) =>
    createGitHub(http, clock, token, (expires) => noteExpiry(token, expires));

  /** Ein Nebenbefund: Lässt er sich nicht speichern, läuft alles Übrige weiter. */
  async function noteExpiry(token: string, expires: Date): Promise<void> {
    try {
      const data = await load();
      const tokenExpires = expires.toISOString();
      if (data.tokenExpires === tokenExpires || readToken(data) !== token) return;
      await change((current) => ({ ...current, tokenExpires }));
    } catch {
      // Beim nächsten Mal erneut.
    }
  }

  /** Schreibt den Status fort. Das Speichern darf den Sync nie scheitern lassen. */
  function note(
    { repo, branch }: { repo: string; branch: string },
    apply: (status: StoredStatus) => StoredStatus,
  ): Promise<void> {
    return change((data) => {
      if (data.repo !== repo || data.branch !== branch) return data;
      return { ...data, status: apply(data.status ?? emptyStatus(repo, branch)) };
    }).catch(() => {});
  }

  async function noteReport(plan: SyncPlan, report: SyncReport): Promise<boolean> {
    let skippedKnown = false;
    await note(plan, (status) => {
      skippedKnown = sameSkipped(status.skipped, report.skipped);
      return reportStatus(status, report, clock.now());
    });
    return skippedKnown;
  }

  /** Vermerkt, woran eine Übersicht oder ein Sync gescheitert ist. */
  async function recordingFailure<T>(
    target: { repo: string; branch: string },
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const problem: Problem =
        error instanceof ProblemError ? error.problem : { kind: "unexpected", status: null };
      if (problem.kind !== "planOutdated") {
        await note(target, (status) => errorStatus(status, problem, clock.now()));
      }
      throw error;
    }
  }

  function expiry(data: PluginData): { expires: Date; soon: boolean } | null {
    const expires = readToken(data) === null ? null : readDate(data.tokenExpires);
    if (!expires) return null;
    return { expires, soon: expires.getTime() - clock.now().getTime() <= WARN_BEFORE_MS };
  }

  async function connect() {
    const token = readToken(await load());
    if (!token) throw new ProblemError({ kind: "noToken" });
    return github(token);
  }

  /** Lesen und Speichern am Stück, damit sich Änderungen nicht gegenseitig überschreiben. */
  function change(apply: (data: PluginData) => PluginData): Promise<void> {
    const next = writing.then(async () => store.save(apply(await load())));
    writing = next.catch(() => {});
    return next;
  }

  async function storeToken(token: string): Promise<void> {
    try {
      await change((data) => {
        const secretId = data.secretId ?? newSecretId();
        secrets.setSecret(secretId, token);
        return { ...data, secretId, tokenExpires: null, tokenWarned: null };
      });
    } catch {
      throw new ProblemError({ kind: "storage" });
    }
  }

  const checkToken = () =>
    attempt(async () => {
      const api = await connect();
      const login = await api.login();
      const { repo } = await load();
      if (repo) await api.branches(repo);
      return { login };
    });

  const deviceName = (data: PluginData) =>
    cleanDeviceName(data.deviceName ?? "") || cleanDeviceName(defaultDeviceName) || "Gerät";

  /** Speichert die Auswahl. Ein Wechsel verwirft die Basis, auch wenn man später zurückwechselt. */
  function select(repo: string | null, branch: string): Promise<void> {
    return change((data) => {
      const same = data.repo === repo && data.branch === branch;
      const kept = same ? { base: data.base, status: data.status } : { base: null, status: null };
      return { ...data, repo, branch, ...kept };
    });
  }

  async function exclusively<T>(run: () => Promise<T>): Promise<T> {
    if (syncing) throw new ProblemError({ kind: "busy" });
    syncing = true;
    let release = () => {};
    idle = new Promise((resolve) => (release = resolve));
    try {
      // Ein laufender Status speichert Editoren und liest Dateien: erst danach wird geschrieben.
      await reading;
      return await run();
    } finally {
      syncing = false;
      release();
    }
  }

  /** Wartet auf Übersicht oder Sync und hält neue so lange zurück, bis er fertig ist. */
  async function between<T>(run: () => Promise<T>): Promise<T> {
    while (syncing) await idle;
    const result = run();
    reading = Promise.allSettled([reading, result]);
    return result;
  }

  async function selection() {
    const data = await load();
    const { repo, branch } = data;
    if (!repo || !branch) throw new ProblemError({ kind: "noRepo" });
    return { data, repo, branch };
  }

  async function prepare(api: GitHub, commit: string) {
    const { data, repo, branch } = await selection();
    const entries = await api.tree(repo, commit);
    return createPlan(vault, entries, data.base?.files ?? null, {
      repo,
      branch,
      commit,
      device: deviceName(data),
      time: clock.now(),
    });
  }

  async function execute(
    api: GitHub,
    plan: SyncPlan,
    work: Work,
    options: SyncOptions,
    onProgress: (done: number, total: number) => void = () => {},
  ): Promise<SyncReport> {
    const current = (data: PluginData) => {
      if (data.repo !== plan.repo || data.branch !== plan.branch) {
        throw new ProblemError({ kind: "planOutdated" });
      }
      return data;
    };
    const save = async (changes: BaseChange) => {
      try {
        await change((data) => applyToBase(current(data), changes));
      } catch (error) {
        if (error instanceof ProblemError && error.problem.kind === "planOutdated") throw error;
        throw new ProblemError({ kind: "state" });
      }
    };
    // Die Übersicht darf nicht mehr zu einem anderen Repo oder Branch gehören.
    const data = current(await load());
    return executePlan({
      vault,
      github: api,
      plan,
      work,
      manual: options.manual ?? false,
      declined: data.base?.declined ?? null,
      save,
      assertCurrent: async () => void current(await load()),
      onProgress,
      confirmDeletions: options.confirmDeletions,
    });
  }

  return {
    async state() {
      const data = await load();
      const { repo, branch } = data;
      return { hasToken: readToken(data) !== null, repo, branch, deviceName: deviceName(data) };
    },

    async saveToken(input) {
      const token = input.trim();
      // Andere Zeichen kann ein Token nicht enthalten und ein HTTP-Header nicht tragen.
      if (!/^[\x21-\x7e]+$/.test(token)) {
        return { stored: false, check: { ok: false, problem: { kind: "auth" } } };
      }
      // Ohne Vermerk zum Ablauf: Noch ist dieser Token nicht gespeichert.
      const probe = await attempt(() => createGitHub(http, clock, token).login());
      if (!probe.ok && probe.problem.kind === "auth") return { stored: false, check: probe };

      const saved = await attempt(() => storeToken(token));
      if (!saved.ok) return { stored: false, check: saved };
      if (!probe.ok) return { stored: true, check: probe };
      return { stored: true, check: await checkToken() };
    },

    checkToken,

    listRepositories: () => attempt(async () => (await connect()).repositories()),

    listBranches: (repo) => attempt(async () => (await connect()).branches(repo)),

    selectRepository: (repo) =>
      attempt(async () => {
        const api = await connect();
        const { fullName, defaultBranch } = await api.repository(repo);
        const branches = await api.branches(fullName);
        await select(fullName, defaultBranch);
        return { branch: defaultBranch, branches };
      }),

    selectBranch: (branch) =>
      attempt(async () => {
        await select((await load()).repo, branch);
      }),

    setDeviceName: (name) =>
      attempt(async () => {
        await change((data) => ({ ...data, deviceName: cleanDeviceName(name) || null }));
      }),

    planSync: () =>
      attempt(() =>
        exclusively(async () => {
          const create = async () => {
            const api = await connect();
            const { repo, branch } = await selection();
            const { plan, work } = await prepare(api, await api.head(repo, branch));
            plans.set(plan, work);
            return plan;
          };
          const { repo, branch } = await load();
          return repo && branch ? recordingFailure({ repo, branch }, create) : create();
        }),
      ),

    runSync: (plan, onProgress, confirmDeletions) =>
      attempt(() =>
        exclusively(async () => {
          const report = await recordingFailure(plan, async () => {
            const api = await connect();
            const work = plans.get(plan);
            if (!work) throw new ProblemError({ kind: "planOutdated" });
            const options = { manual: true, ...(confirmDeletions && { confirmDeletions }) };
            return execute(api, plan, work, options, onProgress);
          });
          await noteReport(plan, report);
          return report;
        }),
      ),

    sync: (options = {}) =>
      attempt(() =>
        exclusively(async (): Promise<SyncOutcome> => {
          const { base } = await load();
          if (!base) return { status: "needsOverview" };
          return recordingFailure(base, async () => {
            const api = await connect();
            const commit = await api.head(base.repo, base.branch);
            if (base.synced === commit && (await hasAllFiles(vault, base.files))) {
              await note(base, (status) => upToDateStatus(status, clock.now()));
              return { status: "upToDate" };
            }
            const { plan, work } = await prepare(api, commit);
            const report = await execute(api, plan, work, options);
            return { status: "synced", report, skippedKnown: await noteReport(plan, report) };
          });
        }),
      ),

    status: () =>
      attempt(() => between(async () => {
        const data = await load();
        const { repo, branch, base, status } = data;
        const local = base ? await scanLocal(vault, base.files) : null;
        const stored = status?.skipped ?? [];
        const unreadable = (local?.unreadable ?? [])
          .filter((path) => !stored.some((skipped) => skipped.path === path))
          .map((path) => ({ path, reason: "unreadable" as const }));
        const failed = (status?.failed ?? []).map(({ path, problem }) => ({
          path,
          problem: toProblem(problem),
        }));
        // Was schon als übersprungen oder offen genannt ist, ist nicht „nur auf dem Gerät“.
        const listed = new Set(
          [...stored, ...failed].map(({ path }) => path).concat(status?.deferred ?? []),
        );
        const gone = new Set(local?.deleted ?? []);
        const lastError = status?.lastError;
        return {
          repo,
          branch,
          confirmed: base !== null,
          lastSync: status?.lastSync ? new Date(status.lastSync) : null,
          lastError: lastError
            ? { time: new Date(lastError.time), problem: toProblem(lastError.problem) }
            : null,
          token: expiry(data),
          conflictCopies: local?.conflictCopies ?? [],
          pendingDeletions: (status?.pendingDeletions ?? []).filter((path) => !gone.has(path)),
          skipped: [...stored, ...unreadable],
          deferred: status?.deferred ?? [],
          failed,
          remoteEmpty: status?.remoteEmpty ?? false,
          changed: local?.changed ?? [],
          localOnly: (local?.localOnly ?? []).filter((path) => !listed.has(path)),
          deleted: local?.deleted ?? [],
        };
      })),

    async tokenWarning() {
      const data = await load();
      const token = expiry(data);
      const now = clock.now();
      // Ein abgelaufener Token meldet sich schon als Fehler beim Sync.
      if (!token?.soon || token.expires <= now) return null;
      const today = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
      if (data.tokenWarned === today) return null;
      await change((current) => ({ ...current, tokenWarned: today })).catch(() => {});
      return token.expires;
    },

    whenIdle: () => idle,
  };
}

function applyToBase(data: PluginData, changes: BaseChange): PluginData {
  const { repo, branch } = data as PluginData & { repo: string; branch: string };
  const files = Object.fromEntries([
    ...Object.entries(data.base?.files ?? {}),
    ...(changes.set ?? []),
  ]);
  for (const path of changes.remove ?? []) delete files[path];
  const synced = changes.synced === undefined ? data.base?.synced : changes.synced;
  const declined = changes.declined === undefined ? data.base?.declined : changes.declined;
  const base = {
    repo,
    branch,
    files,
    ...(synced ? { synced } : {}),
    ...(declined ? { declined } : {}),
  };
  return { ...data, base };
}

/** Zufälliger Teil je Vault, weil sich Vaults auf Mobile den Speicher offenbar teilen. */
function newSecretId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return SECRET_PREFIX + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
