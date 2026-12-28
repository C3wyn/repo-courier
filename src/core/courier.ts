// Öffentlicher Zugang des Sync-Kerns. Kennt Obsidian nicht.

import { readData } from "./data";
import { createGitHub, type GitHub, type Repository } from "./github";
import { cleanDeviceName } from "./paths";
import type { Clock, DataStore, HttpTransport, PluginData, SecretStore, VaultAccess } from "./ports";
import { attempt, ProblemError, type Result } from "./problem";
import {
  type BaseChange,
  type ConfirmDeletions,
  createPlan,
  executePlan,
  hasAllFiles,
  type SyncPlan,
  type SyncReport,
  type Work,
} from "./sync";

const SECRET_PREFIX = "repo-courier-token-";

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
  | { status: "synced"; report: SyncReport };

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
  /** Erfüllt, sobald weder Übersicht noch Sync läuft. */
  whenIdle(): Promise<void>;
}

export function createRepoCourier(dependencies: Dependencies): RepoCourier {
  const { http, secrets, store, clock, vault, defaultDeviceName = "Gerät" } = dependencies;
  const plans = new WeakMap<SyncPlan, Work>();
  let syncing = false;
  let idle = Promise.resolve();
  let writing: Promise<unknown> = Promise.resolve();

  const load = async () => readData(await store.load());

  const readToken = (data: PluginData) =>
    (data.secretId && secrets.getSecret(data.secretId)) || null;

  const github = (token: string) => createGitHub(http, clock, token);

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
        return { ...data, secretId };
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
      return { ...data, repo, branch, base: same ? data.base : null };
    });
  }

  async function exclusively<T>(run: () => Promise<T>): Promise<T> {
    if (syncing) throw new ProblemError({ kind: "busy" });
    syncing = true;
    let release = () => {};
    idle = new Promise((resolve) => (release = resolve));
    try {
      return await run();
    } finally {
      syncing = false;
      release();
    }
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
      const probe = await attempt(() => github(token).login());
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
          const api = await connect();
          const { repo, branch } = await selection();
          const { plan, work } = await prepare(api, await api.head(repo, branch));
          plans.set(plan, work);
          return plan;
        }),
      ),

    runSync: (plan, onProgress, confirmDeletions) =>
      attempt(() =>
        exclusively(async () => {
          const api = await connect();
          const work = plans.get(plan);
          if (!work) throw new ProblemError({ kind: "planOutdated" });
          const options = { manual: true, ...(confirmDeletions && { confirmDeletions }) };
          return execute(api, plan, work, options, onProgress);
        }),
      ),

    sync: (options = {}) =>
      attempt(() =>
        exclusively(async (): Promise<SyncOutcome> => {
          const { base } = await load();
          if (!base) return { status: "needsOverview" };
          const api = await connect();
          const commit = await api.head(base.repo, base.branch);
          if (base.synced === commit && (await hasAllFiles(vault, base.files))) {
            return { status: "upToDate" };
          }
          const { plan, work } = await prepare(api, commit);
          return { status: "synced", report: await execute(api, plan, work, options) };
        }),
      ),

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
