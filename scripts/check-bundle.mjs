// Prüft das fertige Bundle: auf iOS gibt es weder Node noch Electron.
import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";

const bundle = readFileSync(new URL("../main.js", import.meta.url), "utf8");
const problems = [];

for (const [, name] of bundle.matchAll(/\b(?:require|import)\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) {
  const bare = name.replace(/^node:/, "").split("/")[0];
  if (name.startsWith("node:") || bare === "electron" || builtinModules.includes(bare)) {
    problems.push(`Import von ${name}`);
  }
}
for (const [label, pattern] of [
  ["Buffer", /\bBuffer\b/],
  ["process", /\bprocess\./],
  ["fetch", /\bfetch\(/],
]) {
  if (pattern.test(bundle)) problems.push(`Verwendung von ${label}`);
}

if (problems.length > 0) {
  console.error(`Bundle nicht mobil tauglich:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log("Bundle geprüft: keine Node- oder Electron-Module, kein fetch, Buffer oder process.");
