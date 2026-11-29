import { readFile, access, readdir } from "node:fs/promises";
import Ajv from "ajv/dist/2020.js";
import { spawnSync } from "node:child_process";
const manifest = JSON.parse(await readFile("orca-plugin.json", "utf8"));
const schema = JSON.parse(
  await readFile("scripts/orca-plugin.v2.schema.json", "utf8"),
);
const ajv = new Ajv({ strict: false });
const validate = ajv.compile(schema);
if (!validate(manifest))
  throw new Error(JSON.stringify(validate.errors, null, 2));
for (const f of [
  manifest.main,
  ...manifest.contributes.panels.map((p) => p.entry),
])
  await access(f);
async function check(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = dir + "/" + e.name;
    if (e.isDirectory()) await check(p);
    else if (p.endsWith(".mjs")) {
      const r = spawnSync(process.execPath, ["--check", p], {
        encoding: "utf8",
      });
      if (r.status !== 0) throw new Error(r.stderr);
    }
  }
}
await check("src");
await check("ui");
await check("scripts");
console.log("Official Orca manifest JSON Schema and JavaScript syntax: passed");
