// Vorhandene Ordner des Vaults für Pfade von GitHub wiederfinden. Intern.

import { findName } from "./paths";
import type { VaultAccess } from "./ports";

/**
 * Liefert den Pfad mit den Ordnernamen, die es lokal schon gibt, auch in anderer Schreibweise oder
 * Normalform. Fehlende Ordner und der Dateiname bleiben, wie sie sind. Wirft, wenn sich ein Ordner
 * nicht lesen lässt. Jeder Ordner wird nur einmal gelesen.
 */
export function folderResolver(vault: VaultAccess) {
  const listings = new Map<string, Promise<string[]>>();
  const subfolders = (folder: string) => {
    const listing = listings.get(folder) ?? vault.listSubfolders(folder);
    listings.set(folder, listing);
    return listing;
  };
  const resolve = async (path: string): Promise<string> => {
    const names = path.split("/");
    const file = names.pop()!;
    let folder = "";
    for (const name of names) {
      const found = findName(await subfolders(folder), name) ?? name;
      folder = folder ? `${folder}/${found}` : found;
    }
    return folder ? `${folder}/${file}` : file;
  };
  return { resolve, subfolders };
}
