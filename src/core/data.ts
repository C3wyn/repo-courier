// Liest die gespeicherten Plugin-Daten und verwirft alles Unbrauchbare.

import type { PluginData, SyncBase } from "./ports";
import { readDate, readStatus, record } from "./status";

export function readData(raw: unknown): PluginData {
  const data = record(raw);
  const text = (value: unknown, pattern: RegExp) =>
    typeof value === "string" && pattern.test(value) ? value : null;
  const repo = text(data["repo"], /^[^/]+\/[^/]+$/);
  const branch = text(data["branch"], /./);
  return {
    secretId: text(data["secretId"], /^[a-z0-9-]+$/),
    repo,
    branch,
    deviceName: text(data["deviceName"], /./),
    base: readBase(data["base"], repo, branch),
    status: readStatus(data["status"], repo, branch),
    tokenExpires: readDate(data["tokenExpires"])?.toISOString() ?? null,
    tokenWarned: text(data["tokenWarned"], /^\d{4}-\d{2}-\d{2}$/),
  };
}

/** Die Basis gilt nur für ihr Repo und ihren Branch. Ist ein Eintrag unlesbar, gilt keine. */
function readBase(raw: unknown, repo: string | null, branch: string | null): SyncBase | null {
  const base = record(raw);
  if (!repo || !branch || base["repo"] !== repo || base["branch"] !== branch) return null;
  const files = base["files"];
  if (typeof files !== "object" || files === null) return null;
  const readable = Object.values(files).every(
    (sha) => typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha),
  );
  if (!readable) return null;

  // Beide Angaben fehlen in Daten aus 0.1.0. Sind sie unbrauchbar, zählt nur die Basis.
  const { synced, declined } = base;
  return {
    repo,
    branch,
    files: files as Record<string, string>,
    ...(typeof synced === "string" && /^[0-9a-f]{40}$/.test(synced) ? { synced } : {}),
    ...(Array.isArray(declined) && declined.every((path) => typeof path === "string")
      ? { declined: declined as string[] }
      : {}),
  };
}
