// Öffentlicher Zugang des Sync-Kerns. Kennt Obsidian nicht.

import { createGitHub, type Repository } from "./github";
import type { Clock, DataStore, HttpTransport, PluginData, SecretStore } from "./ports";
import { attempt, ProblemError, type Result } from "./problem";

const SECRET_PREFIX = "repo-courier-token-";

export interface Dependencies {
  http: HttpTransport;
  secrets: SecretStore;
  store: DataStore;
  clock: Clock;
}

export interface ConnectionState {
  hasToken: boolean;
  repo: string | null;
  branch: string | null;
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
}

export function createRepoCourier({ http, secrets, store, clock }: Dependencies): RepoCourier {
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

  return {
    async state() {
      const data = await load();
      return { hasToken: readToken(data) !== null, repo: data.repo, branch: data.branch };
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
        await store.save({ ...(await load()), repo: fullName, branch: defaultBranch });
        return { branch: defaultBranch, branches };
      }),

    selectBranch: (branch) =>
      attempt(async () => {
        await store.save({ ...(await load()), branch });
      }),
  };
}

/** Zufälliger Teil je Vault, weil sich Vaults auf Mobile den Speicher offenbar teilen. */
function newSecretId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return SECRET_PREFIX + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function readData(raw: unknown): PluginData {
  const data = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const text = (value: unknown, pattern: RegExp) =>
    typeof value === "string" && pattern.test(value) ? value : null;
  return {
    secretId: text(data["secretId"], /^[a-z0-9-]+$/),
    repo: text(data["repo"], /^[^/]+\/[^/]+$/),
    branch: text(data["branch"], /./),
  };
}
