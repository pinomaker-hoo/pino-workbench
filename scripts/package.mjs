import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
const destination = path.resolve("dist/pino-workbench");
await rm(destination, { recursive: true, force: true });
await mkdir(destination, { recursive: true });
for (const entry of ["orca-plugin.json", "src", "ui", "assets", "LICENSE"]) {
  await cp(entry, path.join(destination, entry), {
    recursive: true,
    dereference: false,
  });
}
console.log(`Installable plugin: ${destination}`);
