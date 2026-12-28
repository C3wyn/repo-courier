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
  /** `null`: der Vorschlag der Plattform gilt. */
  deviceName: string | null;
  base: SyncBase | null;
}

/** Letzter gemeinsamer Stand von Gerät und GitHub. */
export interface SyncBase {
  repo: string;
  branch: string;
  /** Pfad in NFC → Git-Blob-SHA. */
  files: Record<string, string>;
  /** Zuletzt vollständig abgeglichener Commit. Fehlt er, wird der Stand neu gelesen. */
  synced?: string;
  /** Abgelehnte Löschungen (Basispfade, sortiert). */
  declined?: string[];
}

/**
 * Zugriff auf die Dateien des Vaults. Pfade sind relativ zum Vault, getrennt mit „/“.
 * Inhalte werden nur als Bytes gelesen und geschrieben.
 */
export interface VaultAccess {
  /** Die dem Vault bekannten Dateien. Die Liste kann unvollständig sein. */
  list(): Promise<string[]>;
  /** Dateinamen eines Ordners laut Dateisystem, `""` ist der Vault selbst. */
  listFolder(folder: string): Promise<string[]>;
  /** Inhalt laut Dateisystem, `null`, wenn dort nichts liegt. */
  read(path: string): Promise<Uint8Array | null>;
  /** Legt eine neue Datei samt fehlender Ordner an. Scheitert, wenn es sie schon gibt. */
  create(path: string, content: Uint8Array): Promise<void>;
  /** Ersetzt den Inhalt einer vorhandenen Datei. */
  overwrite(path: string, content: Uint8Array): Promise<void>;
  /**
   * Speichert offene Editoren, ohne Pfad alle.
   * `false`: Ein Editor zeigt weiterhin anderen Text, als in der Datei steht.
   */
  saveEditors(path?: string): Promise<boolean>;
  /**
   * Verschiebt eine Datei in den Ordner `.trash` des Vaults.
   * `false`: Der Vault kennt die Datei nicht, sie bleibt liegen.
   */
  trash(path: string): Promise<boolean>;
}

export interface Clock {
  now(): Date;
}
