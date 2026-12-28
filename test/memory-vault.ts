// Vault im Speicher. Verhält sich beim Anlegen wie Obsidian: Vorhandenes wird nicht ersetzt.
import type { VaultAccess } from "../src/core";

export class MemoryVault implements VaultAccess {
  readonly files = new Map<string, Uint8Array>();
  /** Ausdrücklich angelegte, also auch leere Ordner. */
  readonly folders = new Set<string>();
  /** Liegen im Dateisystem, fehlen aber im Verzeichnis des Vaults. */
  readonly unindexed = new Set<string>();
  /** Jeder Schreibvorgang, für die Prüfung der Reihenfolge. */
  readonly writes: string[] = [];
  /** Schreiben dieser Pfade scheitert. */
  readonly locked = new Set<string>();

  /** Text, der in offenen Editoren steht und noch nicht in der Datei. */
  readonly editors = new Map<string, string>();
  /** Diese Editoren lassen sich nicht speichern. */
  readonly stuck = new Set<string>();
  /** Inhalt des Ordners `.trash`. */
  readonly trashed = new Map<string, Uint8Array>();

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
    return this.children([...this.files.keys()], folder);
  }

  private fold(path: string): string {
    return this.ignoresCase ? path.normalize("NFC").toLowerCase() : path.normalize("NFC");
  }

  /** Namen direkt in `folder`, gefunden wie vom Dateisystem. */
  private children(paths: string[], folder: string): string[] {
    const depth = folder ? folder.split("/").length : 0;
    const names = paths
      .map((path) => path.split("/"))
      .filter((parts) => parts.length === depth + 1)
      .filter((parts) => this.fold(parts.slice(0, depth).join("/")) === this.fold(folder))
      .map((parts) => parts[depth]!);
    return [...new Set(names)];
  }

  /** Dateisysteme von iOS unterscheiden NFC und NFD nicht. */
  private find(path: string): string | undefined {
    return [...this.files.keys()].find((name) => this.fold(name) === this.fold(path));
  }

  async read(path: string) {
    const found = this.find(path);
    return found === undefined ? null : new Uint8Array(this.files.get(found)!);
  }

  /** Alle Ordner, auch die, die sich nur aus Dateipfaden ergeben. */
  allFolders(): string[] {
    const found = new Set(this.folders);
    for (const path of [...this.files.keys(), ...this.folders]) {
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) found.add(parts.slice(0, i).join("/"));
    }
    return [...found].sort();
  }

  async listSubfolders(folder: string) {
    return this.children(this.allFolders(), folder);
  }

  async createFolder(path: string) {
    if (this.locked.has(path)) throw new Error("EPERM");
    if (this.find(path) !== undefined) throw new Error("File already exists.");
    if (this.allFolders().includes(path)) return;
    this.folders.add(path);
    this.writes.push(path);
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

  async saveEditors(path?: string) {
    let all = true;
    for (const [open, text] of [...this.editors]) {
      if (path !== undefined && open.normalize("NFC") !== path.normalize("NFC")) continue;
      if (this.stuck.has(open)) {
        all = false;
        continue;
      }
      this.put(open, text);
      this.editors.delete(open);
    }
    return all;
  }

  async trash(path: string) {
    const content = this.files.get(path);
    if (content === undefined || this.unindexed.has(path)) return false;
    if (this.locked.has(path)) throw new Error("EPERM");
    this.files.delete(path);
    this.trashed.set(path, content);
    return true;
  }

  private write(name: string, path: string, content: Uint8Array) {
    if (this.locked.has(path)) throw new Error("EPERM");
    this.files.set(name, new Uint8Array(content));
    this.writes.push(path);
  }
}
