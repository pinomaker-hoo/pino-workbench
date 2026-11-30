import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  mkdtemp,
  rm,
  readFile,
  writeFile,
  symlink,
  mkdir,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { runScenario } from "../src/core/api.mjs";
import {
  blankCollection,
  validateCollection,
  interpolate,
  redactObject,
} from "../src/core/model.mjs";
import { loadCollection, saveCollection } from "../src/core/project.mjs";
import { runProcess } from "../src/core/process.mjs";
const step = (url, extra = {}) => ({
  name: "Request",
  method: "GET",
  url,
  headers: {},
  captures: {},
  checks: [],
  ...extra,
});
async function server(t, handler) {
  const s = http.createServer(handler);
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  t.after(() => {
    s.closeAllConnections();
    return new Promise((r) => s.close(r));
  });
  return `http://127.0.0.1:${s.address().port}`;
}
test("real HTTP chain captures, interpolates, asserts and masks secrets", async (t) => {
  const url = await server(t, (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/login")
      res.end(JSON.stringify({ token: "secret-value" }));
    else {
      assert.equal(req.headers.authorization, "Bearer secret-value");
      res.end(
        JSON.stringify({ id: 3, authorization: req.headers.authorization }),
      );
    }
  });
  const rows = await runScenario(
    {
      steps: [
        step(url + "/login", { captures: { token: "$.token" } }),
        step(url + "/items", {
          headers: { authorization: "Bearer {{token}}" },
          checks: [
            { type: "status", value: 200 },
            { type: "json", path: "id", value: 3 },
          ],
        }),
      ],
    },
    {},
  );
  assert.deepEqual(
    rows.map((r) => r.state),
    ["passed", "passed"],
  );
  assert(!JSON.stringify(rows).includes("secret-value"));
  assert.equal(rows[1].checks[1].actual, 3);
});
test("failed assertion stops chain; continue mode explicitly executes next step", async (t) => {
  let calls = 0;
  const url = await server(t, (_, r) => {
    calls++;
    r.end("{}");
  });
  const scenario = {
    steps: [step(url, { checks: [{ type: "status", value: 201 }] }), step(url)],
  };
  assert.equal((await runScenario(scenario, {})).length, 1);
  assert.equal(calls, 1);
  assert.equal(
    (await runScenario({ ...scenario, stopOnFailure: false }, {})).length,
    2,
  );
  assert.equal(calls, 3);
});
test("missing variables and captures fail; redirects never forward credentials", async (t) => {
  let calls = 0;
  const url = await server(t, (req, r) => {
    calls++;
    r.writeHead(302, { location: "/destination" });
    r.end("{}");
  });
  const rows = await runScenario(
    {
      steps: [
        step(url, {
          headers: { authorization: "secret" },
          checks: [{ type: "status", value: 200 }],
        }),
      ],
    },
    {},
  );
  assert.equal(calls, 1);
  assert.equal(rows[0].status, 302);
  assert.equal(rows[0].state, "failed");
  const missing = await runScenario({ steps: [step("{{missing}}")] }, {});
  assert.match(missing[0].error, /Missing variable/);
  const capture = await runScenario(
    { steps: [step(url, { captures: { id: "$.missing" } })] },
    {},
  );
  assert.match(capture[0].error, /Capture not found/);
});
test("API cancellation, timeout and response limit are real", async (t) => {
  const url = await server(t, (req, r) => {
    if (req.url === "/large") r.end("x".repeat(1_048_577));
    else setTimeout(() => r.end("{}"), 400).unref();
  });
  const controller = new AbortController();
  const running = runScenario(
    { steps: [step(url)] },
    {},
    { signal: controller.signal },
  );
  setTimeout(() => controller.abort(), 30);
  assert.equal((await running)[0].state, "cancelled");
  assert.match(
    (await runScenario({ steps: [step(url, { timeoutMs: 100 })] }, {}))[0]
      .error,
    /timed out/,
  );
  assert.match(
    (await runScenario({ steps: [step(url + "/large")] }, {}))[0].error,
    /exceeds/,
  );
});
test("collection revision guards edits, rejects traversal symlinks and preserves corruption", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "pino-store-"));
  const outside = await mkdtemp(path.join(tmpdir(), "pino-outside-"));
  t.after(() =>
    Promise.all([
      rm(root, { recursive: true, force: true }),
      rm(outside, { recursive: true, force: true }),
    ]),
  );
  const c = blankCollection();
  const { revision } = await saveCollection(root, c, null);
  assert.equal((await loadCollection(root)).revision, revision);
  await assert.rejects(saveCollection(root, c, null), /changed on disk/);
  await writeFile(path.join(root, ".pino/collection.json"), "broken");
  await assert.rejects(loadCollection(root));
  assert.equal(
    await readFile(path.join(root, ".pino/collection.json"), "utf8"),
    "broken",
  );
  await rm(path.join(root, ".pino"), { recursive: true });
  await symlink(
    outside,
    path.join(root, ".pino"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(saveCollection(root, c, null), /escapes/);
});
test("invalid config and undefined variables fail instead of silently executing", () => {
  assert.throws(() => interpolate("{{missing}}", {}), /Missing/);
  assert.throws(
    () =>
      validateCollection({
        ...blankCollection(),
        scenarios: [
          {
            id: "a",
            name: "A",
            steps: [step("https://example.com", { method: "BAD" })],
          },
        ],
      }),
    /method/,
  );
  assert.deepEqual(redactObject({ body: "token 1", status: 201 }, ["1"]), {
    body: "token [REDACTED]",
    status: 201,
  });
});
test("process cancellation and timeout end real child processes", async () => {
  const controller = new AbortController();
  const running = runProcess(
    process.execPath,
    ["-e", "setInterval(()=>{},100)"],
    { signal: controller.signal },
  );
  setTimeout(() => controller.abort(), 50);
  assert.equal((await running).cancelled, true);
  assert.equal(
    (
      await runProcess(process.execPath, ["-e", "setInterval(()=>{},100)"], {
        timeoutMs: 50,
      })
    ).error,
    "timed out",
  );
});

test("scenario files preserve titles/settings and append with isolated IDs", async () => {
  const { serializeScenario, parseScenario, appendScenario, scenarioFilename } =
    await import("../src/core/scenario-file.mjs");
  const source = {
    id: "original",
    name: "결제 / 시나리오",
    stopOnFailure: false,
    steps: [
      step("{{baseUrl}}/orders", {
        name: "주문 생성",
        method: "POST",
        body: '{"id":"{{id}}"}',
        headers: { Authorization: "Bearer {{token}}" },
        captures: { id: "$.id" },
        checks: [{ type: "status", value: 201 }],
        timeoutMs: 3000,
      }),
    ],
  };
  const collection = blankCollection();
  collection.scenarios.push(source);
  const before = structuredClone(collection);
  const parsed = parseScenario(serializeScenario(source));
  assert.deepEqual(parsed, source);
  const next = appendScenario(collection, parsed, "copy");
  assert.deepEqual(collection, before);
  assert.deepEqual(next.scenarios[1], { ...source, id: "copy" });
  assert.deepEqual(next.environments, collection.environments);
  next.scenarios[1].steps[0].name = "changed";
  assert.equal(source.steps[0].name, "주문 생성");
  assert.throws(() => appendScenario(collection, parsed, "original"));
  assert.throws(() => parseScenario(JSON.stringify(collection)));
  assert.throws(() => parseScenario('{"format":"pino-scenario","version":2}'));
  assert.throws(() => serializeScenario({ ...source, steps: [] }));
  assert.throws(() => serializeScenario({ ...source, stopOnFailure: "false" }));
  assert.throws(() =>
    appendScenario(
      {
        ...collection,
        scenarios: Array.from({ length: 200 }, (_, i) => ({
          ...source,
          id: String(i),
        })),
      },
      parsed,
      "new",
    ),
  );
  assert.equal(JSON.parse(serializeScenario(source)).environments, undefined);
  assert.equal(
    scenarioFilename(source.name),
    "pino-결제 - 시나리오.scenario.json",
  );
});
