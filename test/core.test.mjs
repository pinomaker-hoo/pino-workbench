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
import {
  loadCollection,
  saveCollection,
  repositoryScope,
} from "../src/core/project.mjs";
import { serializeReport, markdownReport } from "../src/core/report-file.mjs";
import { rowsToJson, kinds } from "../ui/rows.mjs";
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
  assert.match(missing[0].error, /missing.*값이 없습니다/);
  const capture = await runScenario(
    { steps: [step(url, { captures: { id: "$.missing" } })] },
    {},
  );
  assert.match(capture[0].error, /추출할 값을 찾을 수 없습니다/);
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
    /제한 시간을 초과/,
  );
  assert.match(
    (await runScenario({ steps: [step(url + "/large")] }, {}))[0].error,
    /1 MB를 넘습니다/,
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
  await assert.rejects(saveCollection(root, c, null), /변경되었습니다/);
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
  await assert.rejects(saveCollection(root, c, null), /프로젝트 밖/);
});
test("invalid config and undefined variables fail instead of silently executing", () => {
  assert.throws(() => interpolate("{{missing}}", {}), /값이 없습니다/);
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
    /메서드/,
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

test("short identifiers stay readable while credentials are masked", async (t) => {
  const url = await server(t, (_, r) =>
    r.end(
      JSON.stringify({
        id: 1,
        total: 1100,
        pin: 7788,
        token: "abc",
        uuid: "0f9e-user-id",
        note: "pin 7788 token abc uuid 0f9e-user-id",
      }),
    ),
  );
  const [auto] = await runScenario(
    {
      steps: [
        step(url + "/?token=abc&x=1", {
          captures: {
            id: "$.id",
            pin: "$.pin",
            token: "$.token",
            uuid: "$.uuid",
          },
          checks: [{ type: "json", path: "pin", value: 7788 }],
        }),
      ],
    },
    {},
  );
  assert.equal(auto.state, "passed");
  const text = JSON.stringify(auto);
  assert.match(auto.body, /"total":1100/);
  assert(!text.includes("7788") && !text.includes("abc"), text);
  assert(!text.includes("0f9e-user-id"));
  assert.deepEqual(auto.captured[0], { name: "id", value: "1" });
  assert.deepEqual(auto.captured[2], { name: "token", value: null });
  const [chosen] = await runScenario(
    {
      steps: [
        step(url, {
          captures: { id: "$.id", uuid: "$.uuid" },
          captureMasks: { id: "hide", uuid: "show" },
        }),
      ],
    },
    {},
  );
  assert.match(chosen.body, /0f9e-user-id/);
  assert.equal(chosen.captured[0].value, null);
});

test("secrets are shared only by genuine worktrees of one repository", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "pino-git-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const main = path.join(base, "main"),
    linked = path.join(base, "linked"),
    forged = path.join(base, "forged");
  await mkdir(path.join(main, "app"), { recursive: true });
  const git = async (...args) => {
    const r = await runProcess("git", args, { cwd: main });
    assert.equal(r.code, 0, r.stderr);
  };
  await git("init", "-q");
  await writeFile(path.join(main, "app/a.txt"), "a");
  await git("add", ".");
  await git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "x",
  );
  await git("worktree", "add", "-q", linked);
  assert(await repositoryScope(main));
  assert.equal(await repositoryScope(main), await repositoryScope(linked));
  assert.equal(
    await repositoryScope(path.join(main, "app")),
    await repositoryScope(path.join(linked, "app")),
  );
  assert.notEqual(
    await repositoryScope(main),
    await repositoryScope(path.join(main, "app")),
  );
  await mkdir(forged);
  await writeFile(
    path.join(forged, ".git"),
    await readFile(path.join(linked, ".git"), "utf8"),
  );
  assert.equal(await repositoryScope(forged), null);
});

test("reports keep the scenario importable and Markdown content inert", async () => {
  const { parseScenario } = await import("../src/core/scenario-file.mjs");
  const scenario = {
    id: "s",
    name: "주문 | <b>흐름</b>",
    steps: [
      step("{{baseUrl}}", { headers: { Authorization: "Bearer literal" } }),
    ],
  };
  const counts = { passed: 0, failed: 1, skipped: 0 };
  const run = {
    state: "failed",
    startedAt: 0,
    durationMs: 1200,
    environment: "local",
    counts,
    scope: { type: "until", index: 0 },
    plannedSteps: 2,
    results: [
      {
        name: "a|b",
        state: "failed",
        method: "GET",
        url: "http://x.test/",
        status: 500,
        durationMs: 3,
        checks: [
          {
            label: "HTTP 상태",
            op: "equals",
            pass: false,
            actual: 500,
            expected: 200,
          },
        ],
        captured: [{ name: "token", value: null }],
        body: "```\n</details>",
      },
    ],
  };
  const tests = {
    ...run,
    runner: "vitest",
    cases: [{ file: "a.test.ts", name: "t", state: "failed", message: "boom" }],
  };
  const data = { scenario, run, tests, exportedAt: "2027-01-01T00:00:00.000Z" };
  const file = serializeReport(data);
  assert.deepEqual(parseScenario(file), scenario);
  assert.equal(JSON.parse(file).run.results[0].status, 500);
  const md = markdownReport(data);
  assert.match(md, /a\\\|b/);
  assert.match(md, /요청 1까지 실행/);
  assert.match(md, /실행하지 않은 요청: 1개/);
  assert(md.includes("````\n```\n</details>\n````"), md);
  assert(!md.includes("<b>") && !md.includes("Bearer literal"));
  assert.match(md, /boom/);
  assert.throws(() => serializeReport({ scenario }), /실행 결과가 없습니다/);
  assert.throws(
    () => parseScenario(serializeReport({ tests, exportedAt: "" })),
    /시나리오가 포함되어/,
  );
});

test("table rows round-trip types and never drop conflicting input", () => {
  const checks = [
    { type: "status", value: 200 },
    { value: "200", path: "a", type: "json", note: "kept" },
    { type: "json", path: "b", op: "exists" },
  ];
  assert.deepEqual(
    rowsToJson("checks", kinds.checks.from(checks)).json,
    checks,
  );
  const edited = kinds.checks
    .from(checks)
    .map((r) => ({ ...r, changed: true }));
  assert.deepEqual(
    rowsToJson("checks", edited).json.map((c) => c.value),
    [200, "200", undefined],
  );
  assert.throws(
    () =>
      rowsToJson("headers", [
        { key: "a", value: "1" },
        { key: "a", value: "2" },
      ]),
    /중복/,
  );
  assert.deepEqual(
    rowsToJson("captures", [{ key: "id", value: "$.id", mask: "show" }]),
    { json: { id: "$.id" }, masks: { id: "show" } },
  );
});
