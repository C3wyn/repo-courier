// Öffentlicher Zugang des Sync-Kerns. Kennt Obsidian nicht.

import { readData } from "./data";
import { createGitHub, type Repository } from "./github";
import { cleanDeviceName } from "./paths";
import type { Clock, DataStore, HttpTransport, PluginData, SecretStore, VaultAccess } from "./ports";
import { attempt, ProblemError, type Result } from "./problem";
import { createPlan, executePlan, type SyncPlan, type SyncReport, type Work } from "./sync";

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
  ): Promise<Result<SyncReport>>;
}

export function createRepoCourier(dependencies: Dependencies): RepoCourier {
  const { http, secrets, store, clock, vault, defaultDeviceName = "Gerät" } = dependencies;
  const plans = new WeakMap<SyncPlan, Work>();
  let syncing = false;

  const load = async () => readData(await store.load());

  const readToken = (data: PluginData) =>
    (data.secretId && secrets.getSecret(data.secretId)) || null;

  const github = (token: string) => createGitHub(http, clock, token);

  async function connect() {
    const token = readToken(await load());
    if (!token) throw new ProblemError({ kind: "noToken" });
    return github(token);
  }

  async function storeToken(token: string): Promise<void> {
    try {
      const data = await load();
      const secretId = data.secretId ?? newSecretId();
      secrets.setSecret(secretId, token);
      await store.save({ ...data, secretId });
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
  async function select(repo: string | null, branch: string): Promise<void> {
    const data = await load();
    const same = data.repo === repo && data.branch === branch;
    await store.save({ ...data, repo, branch, base: same ? data.base : null });
  }

  async function exclusively<T>(run: () => Promise<T>): Promise<T> {
    if (syncing) throw new ProblemError({ kind: "busy" });
    syncing = true;
    try {
      return await run();
    } finally {
      syncing = false;
    }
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
        await store.save({ ...(await load()), deviceName: cleanDeviceName(name) || null });
      }),

    planSync: () =>
      attempt(() =>
        exclusively(async () => {
          const api = await connect();
          const data = await load();
          const { repo, branch } = data;
          if (!repo || !branch) throw new ProblemError({ kind: "noRepo" });
          const commit = await api.head(repo, branch);
          const entries = await api.tree(repo, commit);
          const { plan, work } = await createPlan(vault, entries, data.base?.files ?? null, {
            repo,
            branch,
            commit,
            device: deviceName(data),
            time: clock.now(),
          });
          plans.set(plan, work);
          return plan;
        }),
      ),

    runSync: (plan, onProgress = () => {}) =>
      attempt(() =>
        exclusively(async () => {
          const api = await connect();
          const work = plans.get(plan);
          if (!work) throw new ProblemError({ kind: "planOutdated" });

          const saveBase = async (entries: [string, string][]) => {
            let data: PluginData;
            try {
              data = await load();
            } catch {
              throw new ProblemError({ kind: "state" });
            }
            const { repo, branch } = plan;
            if (data.repo !== repo || data.branch !== branch) {
              throw new ProblemError({ kind: "planOutdated" });
            }
            const files = Object.fromEntries([
              ...Object.entries(data.base?.files ?? {}),
              ...entries,
            ]);
            try {
              await store.save({ ...data, base: { repo, branch, files } });
            } catch {
              throw new ProblemError({ kind: "state" });
            }
          };

          // Die Übersicht darf nicht mehr zu einem anderen Repo oder Branch gehören.
          const { repo, branch } = await load();
          if (repo !== plan.repo || branch !== plan.branch) {
            throw new ProblemError({ kind: "planOutdated" });
          }
          return executePlan(vault, api, plan, work, saveBase, onProgress);
        }),
      ),
  };
}

/** Zufälliger Teil je Vault, weil sich Vaults auf Mobile den Speicher offenbar teilen. */
function newSecretId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return SECRET_PREFIX + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
