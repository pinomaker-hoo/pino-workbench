import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import activate, { deactivate } from "../src/worker.mjs";
import { blankCollection } from "../src/core/model.mjs";
export async function mockHost() {
  const handlers = new Map(),
    storage = new Map(),
    secrets = new Map();
  const orca = {
    panels: { handle: (n, f) => handlers.set(n, f) },
    host: {
      call: async (n, p) => {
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
    storage,
    secrets,
    request: async (n, p = {}) => handlers.get(n)(p),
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
  assert.deepEqual(
    await host.request("secrets.keys", { environment: "local" }),
    ["token"],
  );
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
  assert.deepEqual(
    await host.request("secrets.keys", { environment: "local" }),
    ["localOnly"],
  );
  assert.deepEqual(
    await host.request("secrets.keys", { environment: "staging" }),
    ["stagingOnly"],
  );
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
