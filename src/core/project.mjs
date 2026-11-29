import { readFile, writeFile, rename, mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { assert, blankCollection, validateCollection } from "./model.mjs";
import { inside } from "../tests/explorer.mjs";
export async function loadCollection(root) {
  try {
    const file = await inside(root, ".pino/collection.json");
    const text = await readFile(file, "utf8");
    assert(text.length <= 2_000_000, "Collection exceeds 2 MB");
    return {
      collection: validateCollection(JSON.parse(text)),
      revision: createHash("sha256").update(text).digest("hex"),
    };
  } catch (e) {
    if (e.code === "ENOENT")
      return { collection: blankCollection(), revision: null };
    throw e;
  }
}
export async function saveCollection(root, collection, revision) {
  validateCollection(collection);
  root = await realpath(root);
  const dir = path.join(root, ".pino");
  await mkdir(dir, { recursive: true });
  await inside(root, ".pino");
  const file = path.join(dir, "collection.json");
  let current = null;
  try {
    await inside(root, ".pino/collection.json");
    current = await readFile(file, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  assert(
    (current === null
      ? null
      : createHash("sha256").update(current).digest("hex")) === revision,
    "Collection changed on disk. Reload before saving.",
  );
  const text = JSON.stringify(collection, null, 2) + "\n",
    temp = path.join(dir, `.collection-${randomUUID()}.tmp`);
  await writeFile(temp, text, { flag: "wx", mode: 0o600 });
  await rename(temp, file);
  return { revision: createHash("sha256").update(text).digest("hex") };
}
