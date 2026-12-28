// Nachgebildetes GitHub auf HTTP-Ebene. Spätere Tickets ergänzen weitere Routen in `route`.
import type { HttpRequest, HttpResponse, HttpTransport } from "../src/core";

export const API = "https://api.github.com";

export interface FakeRepo {
  fullName: string;
  defaultBranch: string;
  /** Leer bedeutet: Repo ohne Commit. */
  branches: string[];
  private: boolean;
}

export interface FakeEntry {
  path: string;
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string;
}

/** Text, Bytes oder ein besonderer Eintrag: symbolischer Link oder Submodul. */
export type FakeFile = string | Uint8Array | { symlink: string } | { submodule: string };

export interface FakeToken {
  login: string;
  contents: "none" | "read" | "write";
  /** Repos, auf die der Token zugreifen darf. */
  repos: string[];
}

export class FakeGitHub {
  readonly requests: HttpRequest[] = [];
  offline = false;
  /** Obergrenze je Ergebnisseite, um mehrere Seiten mit wenigen Daten zu erzeugen. */
  pageSize = 100;
  private readonly tokens = new Map<string, FakeToken>();
  private readonly repos = new Map<string, FakeRepo>();
  private forced: HttpResponse | null = null;
  private readonly heads = new Map<string, string>();
  private readonly commits = new Map<string, string>();
  private readonly trees = new Map<string, FakeEntry[]>();
  private readonly blobs = new Map<string, Uint8Array>();
  private counter = 0;
  /** GitHub kürzt die Dateiliste sehr großer Repos. */
  truncated = false;
  /** Verfälscht den Inhalt eines Blobs bei der Auslieferung. */
  corrupt = new Set<string>();
  /** Diese Blobs beantwortet GitHub mit einem Serverfehler. */
  broken = new Set<string>();

  /** Neuer Commit, dessen Stand genau aus `files` besteht. Liefert den Commit-SHA. */
  async commit(fullName: string, files: Record<string, FakeFile>, branch = "main"): Promise<string> {
    const entries: FakeEntry[] = [];
    const folders = new Set<string>();
    for (const [path, file] of Object.entries(files)) {
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/"));
      if (typeof file === "object" && "submodule" in file) {
        entries.push({ path, mode: "160000", type: "commit", sha: file.submodule });
        continue;
      }
      const link = typeof file === "object" && "symlink" in file;
      const content = link ? file.symlink : (file as string | Uint8Array);
      const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
      const sha = await blobSha(bytes);
      this.blobs.set(sha, bytes);
      entries.push({ path, mode: link ? "120000" : "100644", type: "blob", sha });
    }
    for (const path of folders) {
      entries.push({ path, mode: "040000", type: "tree", sha: this.nextSha() });
    }
    const tree = this.nextSha();
    const commit = this.nextSha();
    this.trees.set(tree, entries);
    this.commits.set(commit, tree);
    this.heads.set(`${fullName}:${branch}`, commit);
    return commit;
  }

  private nextSha(): string {
    return (++this.counter).toString(16).padStart(40, "0");
  }

  addToken(token: string, options: Partial<FakeToken> = {}): void {
    this.tokens.set(token, { login: "c3wyn", contents: "write", repos: [], ...options });
  }

  /** Legt ein Repo an und gibt allen bekannten Token Zugriff darauf. */
  addRepo(fullName: string, options: Partial<FakeRepo> = {}): void {
    this.repos.set(fullName, {
      fullName,
      defaultBranch: "main",
      branches: ["main"],
      private: true,
      ...options,
    });
    for (const token of this.tokens.values()) token.repos.push(fullName);
  }

  /** Jede folgende Anfrage erhält genau diese Antwort. */
  respondAlways(status: number, headers: Record<string, string> = {}, body: unknown = {}): void {
    this.forced = json(status, body, headers);
  }

  readonly transport: HttpTransport = async (request) => {
    this.requests.push(request);
    if (this.offline) throw new Error("net::ERR_INTERNET_DISCONNECTED");
    return this.forced ?? this.route(request);
  };

  private route(request: HttpRequest): HttpResponse {
    const url = new URL(request.url);
    const auth = request.headers["Authorization"]?.replace(/^Bearer /, "") ?? "";
    const token = this.tokens.get(auth);
    if (url.origin !== API) throw new Error(`Unerwartetes Ziel: ${url.origin}`);
    if (!token) return json(401, { message: "Bad credentials" });
    if (request.method !== "GET") return json(404, { message: "Not Found" });

    if (url.pathname === "/user") return json(200, { login: token.login });
    if (url.pathname === "/user/repos") {
      const visible = [...this.repos.values()]
        .filter((repo) => token.repos.includes(repo.fullName))
        .sort((a, b) => a.fullName.localeCompare(b.fullName));
      return this.page(url, visible.map(repoJson));
    }

    const match = /^\/repos\/([^/]+\/[^/]+)(\/branches|\/git\/.+)?$/.exec(url.pathname);
    const repo = match && this.repos.get(match[1]!);
    if (!match || !repo || !token.repos.includes(repo.fullName)) {
      return json(404, { message: "Not Found" });
    }
    if (!match[2]) return json(200, repoJson(repo));
    if (token.contents === "none") {
      return json(
        403,
        { message: "Resource not accessible by personal access token" },
        { "x-accepted-github-permissions": "contents=read" },
      );
    }
    if (match[2] === "/branches") {
      return this.page(url, repo.branches.map((name) => ({ name })));
    }
    return this.gitData(url, repo, match[2].slice("/git/".length));
  }

  private gitData(url: URL, repo: FakeRepo, path: string): HttpResponse {
    const [kind, ...rest] = path.split("/");
    const id = rest.join("/");
    const missing = json(404, { message: "Not Found" });
    if (kind === "ref") {
      if (repo.branches.length === 0) return json(409, { message: "Git Repository is empty." });
      const branch = decodeURIComponent(id.replace(/^heads\//, ""));
      const sha = this.heads.get(`${repo.fullName}:${branch}`);
      return sha ? json(200, { object: { sha, type: "commit" } }) : missing;
    }
    if (kind === "commits") {
      const tree = this.commits.get(id);
      return tree ? json(200, { sha: id, tree: { sha: tree } }) : missing;
    }
    if (kind === "trees") {
      const entries = this.trees.get(id);
      if (!entries || url.searchParams.get("recursive") !== "1") return missing;
      return json(200, { sha: id, tree: entries, truncated: this.truncated });
    }
    if (kind === "blobs") {
      if (this.broken.has(id)) return json(502, {});
      const bytes = this.blobs.get(id);
      if (!bytes) return missing;
      const sent = this.corrupt.has(id) ? bytes.slice(1) : bytes;
      let binary = "";
      for (const byte of sent) binary += String.fromCharCode(byte);
      // Wie GitHub mit Zeilenumbrüchen.
      const content = btoa(binary).replace(/.{60}/g, "$&\n");
      return json(200, { sha: id, encoding: "base64", content });
    }
    return missing;
  }

  private page(url: URL, items: unknown[]): HttpResponse {
    const size = Math.min(Number(url.searchParams.get("per_page") ?? 30), this.pageSize);
    const page = Number(url.searchParams.get("page") ?? 1);
    const headers: Record<string, string> = {};
    if (page * size < items.length) {
      const next = new URL(url);
      next.searchParams.set("page", String(page + 1));
      headers["link"] = `<${next.href}>; rel="next", <${next.href}>; rel="last"`;
    }
    return json(200, items.slice((page - 1) * size, page * size), headers);
  }
}

export async function blobSha(content: Uint8Array): Promise<string> {
  const header = new TextEncoder().encode(`blob ${content.length}\0`);
  const bytes = new Uint8Array([...header, ...content]);
  const digest = await crypto.subtle.digest("SHA-1", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function repoJson(repo: FakeRepo) {
  return { full_name: repo.fullName, default_branch: repo.defaultBranch, private: repo.private };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse {
  return { status, headers, text: JSON.stringify(body) };
}
