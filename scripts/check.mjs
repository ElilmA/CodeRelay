import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();

function walk(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(fullPath) : [fullPath];
  });
}

const jsFiles = ["src", "test", "scripts"]
  .flatMap((directory) => walk(path.join(root, directory)))
  .filter((file) => file.endsWith(".js") || file.endsWith(".mjs"));

for (const file of jsFiles) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout);
    process.exit(1);
  }
}

const requiredWebFiles = [
  "index.html",
  "styles.css",
  "app.js",
  "api.js",
  "approval-ui.js",
  "composer.js",
  "model.js",
  "timeline.js",
  "ui.js",
  "manifest.webmanifest",
  "sw.js",
  "icon.svg",
];
for (const filename of requiredWebFiles) {
  if (!fs.existsSync(path.join(root, "src", "web", filename))) {
    throw new Error(`Missing PWA asset: ${filename}`);
  }
}

JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
JSON.parse(fs.readFileSync(path.join(root, "src", "web", "manifest.webmanifest"), "utf8"));

const webSource = requiredWebFiles
  .filter((filename) => filename.endsWith(".js") || filename.endsWith(".html"))
  .map((filename) => fs.readFileSync(path.join(root, "src", "web", filename), "utf8"))
  .join("\n");
for (const forbidden of [/\.innerHTML\s*=/, /\.outerHTML\s*=/, /\beval\s*\(/, /new\s+Function\s*\(/]) {
  if (forbidden.test(webSource)) throw new Error(`Forbidden browser rendering pattern: ${forbidden}`);
}

console.log(`Checked ${jsFiles.length} JavaScript files and ${requiredWebFiles.length} PWA assets.`);
