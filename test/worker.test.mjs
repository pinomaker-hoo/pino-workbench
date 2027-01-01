import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  mkdtemp,
  rm,
  readFile,
  writeFile,
  mkdir,
  realpath,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import activate, { deactivate } from "../src/worker.mjs";
import { blankCollection } from "../src/core/model.mjs";
const keys = async (host, input) =>
  (await host.request("secrets.list", input)).items.map((i) => i.key);
async function finish(host, id) {
  for (;;) {
    const job = await host.request("run.status", { id });
    if (job.state !== "running") return job;
    await new Promise((r) => setTimeout(r, 20));
  }
}
export async function mockHost() {
  const handlers = new Map(),
    storage = new Map(),
    secrets = new Map(),
    workspace = { path: null };
  const orca = {
    panels: { handle: (n, f) => handlers.set(n, f) },
    host: {
      call: async (n, p) => {
        if (n === "workspace.readContext")
          return workspace.path ? { workspaceId: "w" } : null;
        if (n === "workspace.list")
          return { workspaces: [{ id: "w", path: workspace.path }] };
        const map = n.startsWith("secrets.") ? secrets : storage;
        if (n === "secrets.protection") return { status: "os-keyring" };
        if (n.endsWith(".get")) return { value: map.get(p.key) ?? null };
        if (n.endsWith(".set")) {
          map.set(p.key, p.value);
          return { ok: true };
        }
        throw new Error("Unexpected host method " + n);
      },
    },
  };
  await activate(orca);
  return {
    handlers,
    restart: () => activate(orca),
    storage,
    secrets,
    workspace,
    request: async (n, p = {}) => {
      const answer = await handlers.get(n)(p);
      // The real host refuses non-JSON answers, such as undefined properties.
      assert.deepEqual(answer, JSON.parse(JSON.stringify(answer)));
      return answer;
    },
  };
}
test("worker secrets stay out of shared collections and run results; concurrent starts refused", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "pino-worker-"));
  t.after(() => {
    deactivate();
    return rm(root, { recursive: true, force: true });
  });
  const host = await mockHost();
  await host.request("project.open", { path: root });
  await host.request("secrets.set", {
    environment: "local",
    key: "token",
    value: "sensitive",
  });
  const c = blankCollection();
  c.scenarios = [
    {
      id: "one",
      name: "one",
      steps: [{ method: "GET", url: "{{missing}}", checks: [] }],
    },
  ];
  await host.request("collection.save", { collection: c, revision: null });
  assert(
    !(
      await readFile(path.join(root, ".pino/collection.json"), "utf8")
    ).includes("sensitive"),
  );
  const first = host.request("run.start", {
    kind: "api",
    collection: c,
    scenarioId: "one",
  });
  await assert.rejects(
    host.request("run.start", {
      kind: "api",
      collection: c,
      scenarioId: "one",
    }),
    /이미 실행/,
  );
  const { id } = await first;
  let result;
  for (let i = 0; i < 40; i++) {
    result = await host.request("run.status", { id });
    if (result.state !== "running") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(result.state, "failed");
  assert(!JSON.stringify(result).includes("sensitive"));
  assert.deepEqual(await keys(host, { environment: "local" }), ["token"]);
});

test("environment secrets are isolated and unavailable keychain refuses plaintext fallback", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "pino-secret-"));
  t.after(() => {
    deactivate();
    return rm(root, { recursive: true, force: true });
  });
  const host = await mockHost();
  await host.request("project.open", { path: root });
  await host.request("secrets.set", {
    environment: "local",
    key: "localOnly",
    value: "local-token",
  });
  await host.request("secrets.set", {
    environment: "staging",
    key: "stagingOnly",
    value: "staging-token",
  });
  assert.deepEqual(await keys(host, { environment: "local" }), ["localOnly"]);
  assert.deepEqual(await keys(host, { environment: "staging" }), [
    "stagingOnly",
  ]);
  const blocked = new Map();
  await activate({
    panels: { handle: (n, f) => blocked.set(n, f) },
    host: {
      call: async (n) =>
        n === "secrets.protection"
          ? { status: "unavailable" }
          : n.endsWith(".get")
            ? { value: null }
            : { ok: true },
    },
  });
  await blocked.get("project.open")({ path: root });
  await assert.rejects(
    blocked.get("secrets.set")({
      environment: "local",
      key: "token",
      value: "never-plaintext",
    }),
    /평문으로 저장하지 않습니다/,
  );
});

async function tempRoot(t) {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "pino-worker-")),
  );
  t.after(() => {
    deactivate();
    return rm(root, { recursive: true, force: true });
  });
  return root;
}
test("a removed worktree falls back to the focused workspace", async (t) => {
  const root = await tempRoot(t),
    host = await mockHost(),
    gone = path.join(root, "gone");
  host.storage.set("project-root", gone);
  assert.deepEqual(await host.request("project.restore"), {
    root: null,
    unavailable: gone,
  });
  await assert.rejects(
    host.request("tests.discover", { runner: "jest" }),
    /연결/,
  );
  host.workspace.path = root;
  const restored = await host.request("project.restore");
  assert.equal(restored.root, root);
  assert.equal(restored.replaced, gone);
  assert.equal(host.storage.get("project-root"), root);
  await assert.rejects(
    host.request("project.open", { path: gone }),
    /찾을 수 없습니다.*gone/,
  );
});

test("large collections are saved in chunks and a stale panel cannot write elsewhere", async (t) => {
  const root = await tempRoot(t),
    host = await mockHost();
  await host.request("project.open", { path: root });
  const collection = blankCollection();
  collection.scenarios = Array.from({ length: 60 }, (_, i) => ({
    id: String(i),
    name: `한글 시나리오 ${i}`,
    steps: [{ method: "POST", url: "{{baseUrl}}", body: "가".repeat(1000) }],
  }));
  const text = JSON.stringify({ root, collection, revision: null });
  assert(Buffer.byteLength(text) > 150_000);
  const parts = text.match(/[\s\S]{1,14000}/g);
  for (const [index, part] of parts.entries())
    await host.request("payload.put", {
      id: "p",
      index,
      total: parts.length,
      text: part,
    });
  await host.request("collection.save", { payload: "p" });
  const saved = await host.request("project.open", { path: root });
  assert.deepEqual(saved.collection, collection);
  await host.request("payload.put", { id: "q", index: 0, total: 2, text: "{" });
  await assert.rejects(
    async () => host.request("collection.save", { payload: "q" }),
    /완전하지/,
  );
  await assert.rejects(
    async () =>
      host.request("collection.save", {
        root: "/other",
        collection,
        revision: saved.revision,
      }),
    /다른 패널/,
  );
});

test("runs up to a request, exports masked results, and reports expired runs", async (t) => {
  const root = await tempRoot(t),
    host = await mockHost();
  const api = http.createServer((req, res) => {
    res.end(JSON.stringify({ id: 5, key: "private-value", url: req.url }));
  });
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  t.after(() => api.close());
  await host.request("project.open", { path: root });
  await host.request("secrets.set", {
    environment: "local",
    key: "apiKey",
    value: "private-value",
  });
  const collection = blankCollection();
  collection.environments.local.baseUrl = `http://127.0.0.1:${api.address().port}`;
  const request = (url, extra) => ({ method: "GET", url, ...extra });
  collection.scenarios = [
    {
      id: "one",
      name: "one",
      steps: [
        request("{{baseUrl}}/a", { captures: { id: "$.id" } }),
        request("{{baseUrl}}/b/{{id}}"),
        request("{{baseUrl}}/c"),
      ],
    },
  ];
  const { id } = await host.request("run.start", {
    kind: "api",
    collection,
    scenarioId: "one",
    untilIndex: 1,
  });
  const job = await finish(host, id);
  assert.equal(job.state, "passed", JSON.stringify(job));
  assert.equal(job.results.length, 2);
  assert.match(job.results[1].url, /\/b\/5$/);
  assert.equal(job.scenario, undefined);
  const [listed] = await host.request("run.list");
  assert.deepEqual(listed.scope, { type: "until", index: 1 });
  const out = await host.request("run.export", { id });
  assert.equal(out.rows.length, 2);
  assert.equal(out.next, null);
  assert.equal(out.scenario.steps.length, 3);
  assert(!JSON.stringify(out).includes("private-value"));
  assert.deepEqual(await host.request("run.status", { id: "lost" }), {
    id: "lost",
    state: "expired",
  });
  assert.deepEqual(await host.request("run.cancel", { id: "lost" }), {
    ok: false,
  });
});

test("shared secrets reach sibling worktrees; folder values win and can be promoted", async (t) => {
  const root = await tempRoot(t),
    host = await mockHost();
  // The minimum layout Git writes for a linked worktree.
  const meta = path.join(root, "main/.git/worktrees/linked"),
    linked = path.join(root, "linked"),
    main = path.join(root, "main");
  await mkdir(meta, { recursive: true });
  await mkdir(linked);
  await writeFile(path.join(linked, ".git"), `gitdir: ${meta}\n`);
  await writeFile(path.join(meta, "commondir"), "../..\n");
  await writeFile(path.join(meta, "gitdir"), path.join(linked, ".git") + "\n");
  const environment = "local";
  await host.request("project.open", { path: main });
  await host.request("secrets.set", { environment, key: "token", value: "a" });
  await host.request("project.open", { path: linked });
  assert.deepEqual(await keys(host, { environment }), []);
  await host.request("project.open", { path: main });
  await host.request("secrets.share", { environment, key: "token" });
  await host.request("project.open", { path: linked });
  assert.deepEqual(await host.request("secrets.list", { environment }), {
    canShare: true,
    items: [{ key: "token", shared: true, overridden: false }],
  });
});

test("discovery pages large case lists without losing files", async (t) => {
  const root = await tempRoot(t),
    host = await mockHost();
  await host.request("project.open", { path: root });
  const body = Array.from(
    { length: 1500 },
    (_, i) => `it('${"한글 테스트 이름 ".repeat(8)}${i}',()=>{});`,
  ).join("\n");
  for (let i = 0; i < 4; i++)
    await writeFile(path.join(root, `f${i}.test.js`), body);
  const files = [];
  let pages = 0;
  for (let offset = 0; offset !== null; pages++) {
    const page = await host.request("tests.discover", {
      runner: "jest",
      offset,
    });
    files.push(...page.files);
    offset = page.next;
  }
  assert(pages > 1);
  assert.equal(new Set(files.map((f) => f.file)).size, 4);
  assert(files.every((f) => f.cases.length === 1500));
});

test("a worker restarted after idling resumes only the panel's last project", async (t) => {
  const root = await tempRoot(t),
    host = await mockHost();
  await host.request("project.open", { path: root });
  await host.restart();
  await assert.rejects(
    host.request("secrets.list", { root: "/other", environment: "local" }),
    /연결하세요/,
  );
  const list = await host.request("secrets.list", {
    root,
    environment: "local",
  });
  assert.deepEqual(list.items, []);
});
