// Copies the built plugin into a vault: node scripts/install.mjs "<path to vault>"
// Run `npm run build` first. Copies main.js and manifest.json only; data.json (your settings) is left alone.

import { copyFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const vault = process.argv[2];

if (!vault) {
  console.error('Usage: node scripts/install.mjs "<path to vault>"');
  process.exit(1);
}
const isDir = async (p) => (await stat(p).catch(() => null))?.isDirectory() ?? false;
if (!(await isDir(path.join(vault, ".obsidian")))) {
  console.error(`No .obsidian folder in "${vault}". Is that the vault's root folder?`);
  process.exit(1);
}
if (!(await stat(path.join(root, "main.js")).catch(() => null))) {
  console.error("main.js not found. Run `npm run build` first.");
  process.exit(1);
}

const target = path.join(vault, ".obsidian", "plugins", "whoop-sync");
await mkdir(target, { recursive: true });
for (const file of ["main.js", "manifest.json"]) await copyFile(path.join(root, file), path.join(target, file));
console.log(`Installed to ${target}. In Obsidian: Settings → Community plugins → reload the list, then enable WHOOP Sync.`);
