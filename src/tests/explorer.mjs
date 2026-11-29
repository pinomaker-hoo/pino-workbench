import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { assert } from "../core/model.mjs";
const ignored = new Set([
  "node_modules",
  ".git",
  ".pino",
  "vendor",
  "dist",
  "build",
  ".next",
  "coverage",
  ".dart_tool",
]);
export async function inside(root, file = ".") {
  const base = await realpath(root),
    target = await realpath(path.resolve(base, file));
  const rel = path.relative(base, target);
  assert(
    !rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel),
    "Path escapes project",
  );
  return target;
}
export async function discover(root, runner) {
  assert(["jest", "vitest", "go"].includes(runner), "Unsupported runner");
  root = await realpath(root);
  const files = [];
  let visited = 0;
  async function walk(dir, depth = 0) {
    if (depth > 20) return;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (++visited > 30000)
        throw new Error(
          "Project scan exceeds 30,000 entries; choose a smaller project root",
        );
      if (entry.isSymbolicLink() || ignored.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
        continue;
      }
      if (
        !(runner === "go"
          ? /_test\.go$/.test(entry.name)
          : /\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name) ||
            (full.split(path.sep).includes("__tests__") &&
              /\.[cm]?[jt]sx?$/.test(entry.name)))
      )
        continue;
      if ((await stat(full)).size > 1_000_000) continue;
      const source = await readFile(full, "utf8");
      const cases = [];
      const regex =
        runner === "go"
          ? /^func\s+(Test\w+)\s*\(/gm
          : /\b(?:test|it)(?:\.(?:skip|only|todo))?\s*\(\s*(['"`])([^'"`\n]+)\1/g;
      let match;
      while ((match = regex.exec(source))) {
        const name = runner === "go" ? match[1] : match[2];
        if (name.includes("${")) continue;
        cases.push({
          name,
          line: source.slice(0, match.index).split("\n").length,
          estimated: true,
        });
      }
      files.push({
        file: path.relative(root, full).split(path.sep).join("/"),
        cases,
      });
    }
  }
  await walk(root);
  return files.sort((a, b) => a.file.localeCompare(b.file));
}
export async function sourceAt(root, file, line = 1) {
  const target = await inside(root, file);
  assert((await stat(target)).size <= 1_000_000, "Source file exceeds 1 MB");
  const lines = (await readFile(target, "utf8")).split("\n");
  line = Math.max(1, Number(line) || 1);
  const start = Math.max(1, line - 8);
  return {
    file,
    start,
    line,
    text: lines.slice(start - 1, Math.min(lines.length, line + 35)).join("\n"),
  };
}
