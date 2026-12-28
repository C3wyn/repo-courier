// Alles, was der Sync-Kern von außen bekommt.

export interface HttpRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
}

/** Liefert jede HTTP-Antwort, auch Fehlerstatus. Wirft nur ohne Verbindung. */
export type HttpTransport = (request: HttpRequest) => Promise<HttpResponse>;

export interface SecretStore {
  getSecret(id: string): string | null;
  setSecret(id: string, secret: string): void;
}

/** Dauerhafter Zustand des Plugins (in Obsidian: data.json). */
export interface DataStore {
  load(): Promise<unknown>;
  save(data: PluginData): Promise<void>;
}

export interface PluginData {
  /** Name des Eintrags im sicheren Speicher, nie der Token selbst. */
  secretId: string | null;
  /** "besitzer/name" */
  repo: string | null;
  branch: string | null;
}

export interface Clock {
  now(): Date;
}
