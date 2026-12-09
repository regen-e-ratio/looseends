// Every back-office page must check for an admin itself (see requireAdmin in src/lib/admin.ts): a navigation request
// can render a page without its layout, so the layout's check alone would let anyone read the page.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const missing = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/^(page|route)\.tsx?$/.test(name) && !/await requireAdmin\(\)/.test(readFileSync(path, "utf8"))) missing.push(path);
  }
})("src/app/admin");

if (missing.length) {
  console.error(`These back-office pages don't call requireAdmin():\n${missing.map((p) => `  ${p}`).join("\n")}`);
  process.exit(1);
}
console.log("admin guard: every back-office page calls requireAdmin()");
