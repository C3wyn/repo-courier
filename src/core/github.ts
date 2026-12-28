// Zugriff auf die REST-API von GitHub. Intern, nach außen nicht sichtbar.

import type { Clock, HttpResponse, HttpTransport } from "./ports";
import { type Permission, type Problem, ProblemError } from "./problem";

const API = "https://api.github.com";

export interface Repository {
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

export interface TreeEntry {
  path: string;
  mode: string;
  /** "blob", "tree" oder "commit" (Submodul) */
  type: string;
  sha: string;
}

export type GitHub = ReturnType<typeof createGitHub>;

export function createGitHub(
  http: HttpTransport,
  clock: Clock,
  token: string,
  /** Erhält das Ablaufdatum des Tokens, sooft GitHub es mitschickt. */
  onExpiry: (expires: Date) => Promise<void> = async () => {},
) {
  async function get(url: string, extraHeaders: Record<string, string> = {}) {
    let response: HttpResponse;
    try {
      response = await http({
        method: "GET",
        url,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          ...extraHeaders,
        },
      });
    } catch {
      throw new ProblemError({ kind: "offline" });
    }
    const headers = lowerCaseKeys(response.headers);
    const expires = parseExpiration(headers["github-authentication-token-expiration"]);
    if (expires) await onExpiry(expires);
    if (response.status >= 400) {
      throw new ProblemError(classify(response.status, headers, response.text, clock));
    }
    try {
      return { body: JSON.parse(response.text) as unknown, headers, status: response.status };
    } catch {
      throw new ProblemError({ kind: "unexpected", status: response.status });
    }
  }

  async function getAllPages(path: string): Promise<Record<string, unknown>[]> {
    const items: Record<string, unknown>[] = [];
    let url: string | undefined = `${API}${path}`;
    while (url) {
      const { body, headers, status }: Awaited<ReturnType<typeof get>> = await get(url);
      if (!Array.isArray(body)) throw new ProblemError({ kind: "unexpected", status });
      items.push(...(body as Record<string, unknown>[]));
      const next: string | undefined = /<([^>]+)>;\s*rel="next"/.exec(headers["link"] ?? "")?.[1];
      // Der Token darf nur an die API von GitHub gehen.
      url = next?.startsWith(`${API}/`) ? next : undefined;
    }
    return items;
  }

  const repoPath = (fullName: string) =>
    `/repos/${fullName.split("/").map(encodeURIComponent).join("/")}`;

  async function getObject(url: string, headers?: Record<string, string>) {
    const { body, status } = await get(url, headers);
    const unexpected = () => new ProblemError({ kind: "unexpected", status });
    if (typeof body !== "object" || body === null) throw unexpected();
    return { body: body as Record<string, unknown>, unexpected };
  }

  const objectSha = (value: unknown) => (value as { sha?: unknown } | null | undefined)?.sha;

  return {
    /** Commit an der Spitze des Branches, an allen Caches vorbei. */
    async head(fullName: string, branch: string): Promise<string> {
      const ref = branch.split("/").map(encodeURIComponent).join("/");
      const unique = `${clock.now().getTime()}-${Math.random().toString(36).slice(2)}`;
      const { body, unexpected } = await getObject(
        `${API}${repoPath(fullName)}/git/ref/heads/${ref}?nocache=${unique}`,
        { "Cache-Control": "no-cache" },
      );
      const sha = objectSha(body["object"]);
      if (typeof sha !== "string") throw unexpected();
      return sha;
    },
    /** Alle Einträge im Stand eines Commits. Ein gekürzter Tree ist unbrauchbar. */
    async tree(fullName: string, commit: string): Promise<TreeEntry[]> {
      const base = `${API}${repoPath(fullName)}/git`;
      const found = await getObject(`${base}/commits/${commit}`);
      const sha = objectSha(found.body["tree"]);
      if (typeof sha !== "string") throw found.unexpected();
      const { body, unexpected } = await getObject(`${base}/trees/${sha}?recursive=1`);
      if (body["truncated"] !== false) {
        if (body["truncated"] === true) throw new ProblemError({ kind: "truncatedTree" });
        throw unexpected();
      }
      if (!Array.isArray(body["tree"])) throw unexpected();
      return (body["tree"] as Record<string, unknown>[]).map((entry) => ({
        path: String(entry["path"]),
        mode: String(entry["mode"]),
        type: String(entry["type"]),
        sha: String(entry["sha"]),
      }));
    },
    async blob(fullName: string, sha: string): Promise<Uint8Array> {
      const { body, unexpected } = await getObject(`${API}${repoPath(fullName)}/git/blobs/${sha}`);
      const { content, encoding } = body;
      if (encoding !== "base64" || typeof content !== "string") throw unexpected();
      const binary = atob(content.replace(/\s/g, ""));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes;
    },
    async login(): Promise<string> {
      const { body } = await get(`${API}/user`);
      return String((body as { login?: unknown }).login);
    },
    async repositories(): Promise<Repository[]> {
      return (await getAllPages("/user/repos?per_page=100&sort=full_name")).map(toRepository);
    },
    async repository(fullName: string): Promise<Repository> {
      const { body } = await get(`${API}${repoPath(fullName)}`);
      return toRepository(body as Record<string, unknown>);
    },
    /** Ein Repo ohne Commit hat keinen Branch. */
    async branches(fullName: string): Promise<string[]> {
      const items = await getAllPages(`${repoPath(fullName)}/branches?per_page=100`);
      if (items.length === 0) throw new ProblemError({ kind: "emptyRepo" });
      return items.map((item) => String(item["name"]));
    },
  };
}

/**
 * „2027-01-27 09:15:00 UTC“ oder mit Versatz wie „+0100“. Von Hand zerlegt, weil Safari
 * solche Texte nicht mit `new Date` liest. `null`: unlesbar.
 */
function parseExpiration(value: string | undefined): Date | null {
  const match =
    /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d) ?(?:UTC|GMT|Z|([+-])(\d\d):?(\d\d))$/.exec(
      value?.trim() ?? "",
    );
  if (!match) return null;
  const [, year, month, day, hour, minute, second, sign, offsetHours, offsetMinutes] = match;
  const local = Date.UTC(+year!, +month! - 1, +day!, +hour!, +minute!, +second!);
  // Überläufe wie der 30. Februar ergeben ein anderes Datum.
  const read = new Date(local).toISOString().slice(0, 19);
  if (read !== `${year}-${month}-${day}T${hour}:${minute}:${second}`) return null;
  const offset = sign ? (+offsetHours! * 60 + +offsetMinutes!) * (sign === "-" ? -1 : 1) : 0;
  return new Date(local - offset * 60_000);
}

function toRepository(item: Record<string, unknown>): Repository {
  return {
    fullName: String(item["full_name"]),
    defaultBranch: String(item["default_branch"]),
    private: item["private"] === true,
  };
}

function lowerCaseKeys(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
}

function classify(
  status: number,
  headers: Record<string, string>,
  text: string,
  clock: Clock,
): Problem {
  if (status === 401) return { kind: "auth" };
  if (status === 404) return { kind: "notFound" };
  // „Git Repository is empty.“
  if (status === 409) return { kind: "emptyRepo" };
  if (status >= 500) return { kind: "server", status };

  // GitHub meldet Rate-Limits mit 429 oder mit 403, je nach Art an anderen Merkmalen.
  const limited =
    status === 429 ||
    (status === 403 &&
      (headers["retry-after"] !== undefined ||
        headers["x-ratelimit-remaining"] === "0" ||
        /rate limit/i.test(text)));
  if (limited) return { kind: "rateLimit", retryAt: retryAt(headers, clock) };

  if (status === 403) {
    return { kind: "permission", accepted: parsePermissions(headers) };
  }
  return { kind: "unexpected", status };
}

function retryAt(headers: Record<string, string>, clock: Clock): Date | null {
  const seconds = Number(headers["retry-after"]);
  if (seconds > 0) return new Date(clock.now().getTime() + seconds * 1000);
  const reset = Number(headers["x-ratelimit-reset"]);
  if (headers["x-ratelimit-remaining"] === "0" && reset > 0) return new Date(reset * 1000);
  return null;
}

/** Format: "contents=read; issues=read,contents=write" */
function parsePermissions(headers: Record<string, string>): Permission[][] {
  return (headers["x-accepted-github-permissions"] ?? "")
    .split(";")
    .map((alternative) =>
      alternative
        .split(",")
        .map((entry) => entry.trim().split("="))
        .filter((parts) => parts.length === 2)
        .map(([name, level]) => ({ name: name!, level: level! })),
    )
    .filter((alternative) => alternative.length > 0);
}
