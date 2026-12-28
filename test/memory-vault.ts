// Vault im Speicher. Verhält sich beim Anlegen wie Obsidian: Vorhandenes wird nicht ersetzt.
import type { VaultAccess } from "../src/core";

export class MemoryVault implements VaultAccess {
  readonly files = new Map<string, Uint8Array>();
  /** Liegen im Dateisystem, fehlen aber im Verzeichnis des Vaults. */
  readonly unindexed = new Set<string>();
  /** Jeder Schreibvorgang, für die Prüfung der Reihenfolge. */
  readonly writes: string[] = [];
  /** Schreiben dieser Pfade scheitert. */
  readonly locked = new Set<string>();

  /** Wie unter Windows: Groß- und Kleinschreibung treffen dieselbe Datei. */
  ignoresCase = false;

  put(path: string, content: string | Uint8Array): void {
    this.files.set(path, typeof content === "string" ? new TextEncoder().encode(content) : content);
  }

  text(path: string): string | undefined {
    const content = this.files.get(path);
    return content && new TextDecoder().decode(content);
  }

  paths(): string[] {
    return [...this.files.keys()].sort();
  }

  async list() {
    return [...this.files.keys()].filter((path) => !this.unindexed.has(path));
  }

  async listFolder(folder: string) {
    const prefix = folder ? `${folder}/` : "";
    return [...this.files.keys()]
      .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
      .map((path) => path.slice(prefix.length));
  }

  /** Dateisysteme von iOS unterscheiden NFC und NFD nicht. */
  private find(path: string): string | undefined {
    const key = (name: string) =>
      this.ignoresCase ? name.normalize("NFC").toLowerCase() : name.normalize("NFC");
    return [...this.files.keys()].find((name) => key(name) === key(path));
  }

  async read(path: string) {
    const found = this.find(path);
    return found === undefined ? null : new Uint8Array(this.files.get(found)!);
  }

  async create(path: string, content: Uint8Array) {
    if (this.find(path) !== undefined) throw new Error("File already exists.");
    this.write(path, path, content);
  }

  async overwrite(path: string, content: Uint8Array) {
    const found = this.find(path);
    if (found === undefined) throw new Error("File does not exist.");
    this.write(found, path, content);
  }

  private write(name: string, path: string, content: Uint8Array) {
    if (this.locked.has(path)) throw new Error("EPERM");
    this.files.set(name, new Uint8Array(content));
    this.writes.push(path);
  }
}
