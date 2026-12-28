// Nachgebildetes GitHub auf HTTP-Ebene. Spätere Tickets ergänzen weitere Routen
// (Commits, Trees, Blobs) in `route`.
import type { HttpRequest, HttpResponse, HttpTransport } from "../src/core";

export const API = "https://api.github.com";

export interface FakeRepo {
  fullName: string;
  defaultBranch: string;
  /** Leer bedeutet: Repo ohne Commit. */
  branches: string[];
  private: boolean;
}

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

    const match = /^\/repos\/([^/]+\/[^/]+)(\/branches)?$/.exec(url.pathname);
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
    return this.page(url, repo.branches.map((name) => ({ name })));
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

function repoJson(repo: FakeRepo) {
  return { full_name: repo.fullName, default_branch: repo.defaultBranch, private: repo.private };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse {
  return { status, headers, text: JSON.stringify(body) };
}
