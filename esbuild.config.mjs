import { build, context } from "esbuild";

const watch = process.argv.includes("--watch");

const options = {
  entryPoints: ["src/obsidian/main.ts"],
  outfile: "main.js",
  bundle: true,
  // "browser" lässt den Build scheitern, sobald ein Node-Modul importiert wird.
  platform: "browser",
  format: "cjs",
  target: "es2021",
  external: ["obsidian", "@codemirror/*", "@lezer/*"],
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  logLevel: "info",
};

if (watch) await (await context(options)).watch();
else await build(options);
