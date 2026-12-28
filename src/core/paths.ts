// Regeln für Pfade und für die Namen von Konfliktkopien.

/** Vergleichsform: Umlaute in NFC und NFD sind derselbe Pfad. */
export const pathKey = (path: string) => path.normalize("NFC");

/** Zwei Pfade mit gleicher Faltung können auf manchen Geräten dieselbe Datei treffen. */
export const foldKey = (path: string) =>
  pathKey(path).replace(/[\u00a0\u202f]/g, " ").toLowerCase();

/** Würde außerhalb des Vaults oder an anderer Stelle landen als angegeben. */
export const isUnsafePath = (path: string) =>
  path.includes("\\") || path.split("/").some((part) => part === "" || part === "." || part === "..");

/** Der Name, der für `wanted` steht: gleich, in anderer Normalform oder anderer Schreibweise. */
export const findName = (names: string[], wanted: string) =>
  names.find((name) => name === wanted) ??
  names.find((name) => pathKey(name) === pathKey(wanted)) ??
  names.find((name) => foldKey(name) === foldKey(wanted));

export const isHiddenPath = (path: string) => path.split("/").some((part) => part.startsWith("."));

/** Macht aus einem Gerätenamen einen Teil eines Dateinamens, der auf iOS und Windows erlaubt ist. */
export function cleanDeviceName(name: string): string {
  const cleaned = name
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|#^[\]]/g, " ")
    .replace(/\s+/g, " ");
  return Array.from(cleaned).slice(0, 40).join("").replace(/^[ .]+|[ .]+$/g, "");
}

function splitPath(path: string) {
  const slash = path.lastIndexOf("/");
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  return {
    folder: path.slice(0, Math.max(slash, 0)),
    stem: dot > 0 ? name.slice(0, dot) : name,
    extension: dot > 0 ? name.slice(dot) : "",
  };
}

export const folderOf = (path: string) => splitPath(path).folder;

/** Zweistellig, für Datum und Uhrzeit. */
export const two = (value: number) => String(value).padStart(2, "0");

/** `Notiz (Konflikt iPhone 2026-12-28 1430).md`, ab `number` 2 mit angehängter Nummer. */
export function conflictPath(path: string, device: string, time: Date, number: number): string {
  const { folder, stem, extension } = splitPath(path);
  const stamp =
    `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())} ` +
    `${two(time.getHours())}${two(time.getMinutes())}`;
  const suffix = number > 1 ? ` ${number}` : "";
  const name = `${stem} (Konflikt ${device} ${stamp}${suffix})${extension}`;
  return folder ? `${folder}/${name}` : name;
}

/** Ist `name` eine Konfliktkopie der Datei `path`, gleich von welchem Gerät und Zeitpunkt? */
export function isConflictCopyName(name: string, path: string): boolean {
  const { stem, extension } = splitPath(pathKey(path));
  const candidate = pathKey(name);
  const start = `${stem} (Konflikt `;
  if (!candidate.startsWith(start) || !candidate.endsWith(extension)) return false;
  const rest = candidate.slice(start.length, candidate.length - extension.length);
  return /^.+ \d{4}-\d{2}-\d{2} \d{4}( \d+)?\)$/.test(rest);
}
