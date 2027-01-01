import {
  readFile,
  writeFile,
  rename,
  mkdir,
  realpath,
  lstat,
} from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { assert, blankCollection, validateCollection } from "./model.mjs";
import { inside } from "../tests/explorer.mjs";
export async function loadCollection(root) {
  try {
    const file = await inside(root, ".pino/collection.json");
    const text = await readFile(file, "utf8");
    assert(text.length <= 2_000_000, "컬렉션 파일이 2 MB를 넘습니다.");
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(
        ".pino/collection.json이 올바른 JSON이 아닙니다. 파일을 수정하거나 Git에서 복구한 뒤 다시 연결하세요.",
      );
    }
    return {
      collection: validateCollection(parsed),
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
    "다른 곳에서 컬렉션 파일이 변경되었습니다. 저장하지 않은 내용은 컬렉션 내보내기로 보관한 뒤 프로젝트를 다시 연결하세요.",
  );
  const text = JSON.stringify(collection, null, 2) + "\n",
    temp = path.join(dir, `.collection-${randomUUID()}.tmp`);
  await writeFile(temp, text, { flag: "wx", mode: 0o600 });
  await rename(temp, file);
  return { revision: createHash("sha256").update(text).digest("hex") };
}
// Worktrees of one repository share a common Git directory. The result is a stable
// identity for shared secrets, or null when the folder is not verifiably in a repository.
export async function repositoryScope(root) {
  root = await realpath(root);
  for (let dir = root; ; dir = path.dirname(dir)) {
    const marker = path.join(dir, ".git");
    let info;
    try {
      info = await lstat(marker);
    } catch {
      if (path.dirname(dir) === dir) return null;
      continue;
    }
    try {
      let common;
      if (info.isDirectory()) common = await realpath(marker);
      else if (info.isFile()) {
        const target = (await readFile(marker, "utf8")).match(
          /^gitdir:\s*(.+?)\s*$/m,
        )?.[1];
        const gitDir = await realpath(path.resolve(dir, target));
        common = await realpath(
          path.resolve(
            gitDir,
            (await readFile(path.join(gitDir, "commondir"), "utf8")).trim(),
          ),
        );
        // A copied or forged .git file must not unlock another repository's secrets:
        // Git itself records the worktree's own path on the other side.
        const back = (
          await readFile(path.join(gitDir, "gitdir"), "utf8")
        ).trim();
        if (
          path.dirname(gitDir) !== path.join(common, "worktrees") ||
          (await realpath(path.resolve(gitDir, back))) !==
            (await realpath(marker))
        )
          return null;
      } else return null;
      return common + "\0" + path.relative(dir, root).split(path.sep).join("/");
    } catch {
      return null;
    }
  }
}
