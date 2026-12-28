// Gemeinsamer Aufbau für Tests am öffentlichen Zugang des Sync-Kerns.
import {
  createRepoCourier,
  type HttpTransport,
  type PluginData,
  type SyncPlan,
  type SyncReport,
  type VaultAccess,
} from "../src/core";
import { FakeGitHub, type FakeFile } from "./fake-github";
import { MemoryVault } from "./memory-vault";

export const TOKEN = "github_pat_11SECRETSECRETSECRET_geheim";
export const REPO = "c3wyn/wiki";
export const COPY = "(Konflikt iPhone 2026-12-28 1430)";
export const bytes = (text: string) => new TextEncoder().encode(text);

/** Zählt alle Schreibschritte und lässt den Vorgang nach dem gewählten Schritt „sterben“. */
class Crash {
  after = Infinity;
  steps = 0;
  get dead() {
    return this.steps >= this.after;
  }
  alive() {
    if (this.dead) throw new Error("App beendet");
  }
  async write(run: () => Promise<void>) {
    this.alive();
    await run();
    this.steps++;
    this.alive();
  }
}

export async function setup(files: Record<string, FakeFile> = {}) {
  const github = new FakeGitHub();
  github.addToken(TOKEN);
  github.addRepo(REPO, { branches: ["main", "entwurf"] });
  await github.commit(REPO, files);
  const vault = new MemoryVault();
  const secrets = new Map<string, string>();
  const state: { data: PluginData | null } = { data: null };
  const crash = new Crash();
  const clock = { time: new Date(2026, 11, 28, 14, 30) };
  const hooks: { beforeRequest?: (url: string) => void } = {};
  const transport: HttpTransport = (request) => {
    hooks.beforeRequest?.(request.url);
    return github.transport(request);
  };

  /** Ein neuer Start des Plugins auf demselben Gerät. */
  const open = (defaultDeviceName = "iPhone") => {
    const guarded: VaultAccess = {
      list: async () => (crash.alive(), vault.list()),
      listFolder: async (folder) => (crash.alive(), vault.listFolder(folder)),
      read: async (path) => (crash.alive(), vault.read(path)),
      listSubfolders: async (folder) => (crash.alive(), vault.listSubfolders(folder)),
      createFolder: (path) => crash.write(() => vault.createFolder(path)),
      create: (path, content) => crash.write(() => vault.create(path, content)),
      overwrite: (path, content) => crash.write(() => vault.overwrite(path, content)),
      saveEditors: async (path) => (crash.alive(), vault.saveEditors(path)),
      trash: async (path) => {
        let moved = false;
        await crash.write(async () => void (moved = await vault.trash(path)));
        return moved;
      },
    };
    return createRepoCourier({
      http: transport,
      secrets: {
        getSecret: (id) => secrets.get(id) ?? null,
        setSecret: (id, value) => void secrets.set(id, value),
      },
      store: {
        load: async () => (crash.alive(), structuredClone(state.data)),
        save: (data) => crash.write(async () => void (state.data = structuredClone(data))),
      },
      clock: { now: () => clock.time },
      vault: guarded,
      defaultDeviceName,
    });
  };

  const courier = open();
  await courier.saveToken(TOKEN);
  await courier.selectRepository(REPO);
  github.requests.length = 0;
  crash.steps = 0;

  const plan = async (using = courier): Promise<SyncPlan> => {
    const result = await using.planSync();
    if (!result.ok) throw new Error(result.problem.kind);
    return result.value;
  };
  const run = async (shown: SyncPlan, using = courier): Promise<SyncReport> => {
    const result = await using.runSync(shown);
    if (!result.ok) throw new Error(result.problem.kind);
    return result.value;
  };
  const sync = async () => run(await plan());
  const base = () => state.data?.base?.files ?? null;
  const blobRequests = () => github.requests.filter((r) => r.url.includes("/git/blobs/")).length;

  return { github, vault, state, crash, clock, hooks, courier, open, plan, run, sync, base, blobRequests };
}
