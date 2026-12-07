// Copies the sql.js (SQLite compiled to WebAssembly) runtime into /public so the
// browser can load it as a static asset. Runs automatically on `npm install`.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "sql.js", "dist");
const dest = join(root, "public", "sqljs");

if (!existsSync(src)) {
  console.warn("[copy-sqljs] sql.js not installed yet, skipping");
  process.exit(0);
}
mkdirSync(dest, { recursive: true });
for (const f of ["sql-wasm.js", "sql-wasm.wasm"]) {
  copyFileSync(join(src, f), join(dest, f));
}
console.log("[copy-sqljs] copied sql.js runtime to public/sqljs");
