import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { mkdtemp, writeFile, symlink, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
const cli =
  process.env.ORCA_CLI_COMMAND ||
  (process.platform === "linux" ? "orca-ide" : "orca");
const exec = promisify(execFile),
  repo = fileURLToPath(new URL("../", import.meta.url)),
  plugin = path.join(repo, "dist/pino-workbench");
const rpc = async (name, input = {}) => {
  const { stdout } = await exec(
    cli,
    [
      "plugin",
      "dev",
      "request",
      plugin,
      name,
      "--data",
      JSON.stringify(input),
      "--json",
    ],
    { cwd: repo, maxBuffer: 2000000 },
  );
  const out = JSON.parse(stdout);
  assert(out.ok, JSON.stringify(out.error));
  return out.result.result;
};
const root = await realpath(
  await mkdtemp(path.join(tmpdir(), "pino-orca-smoke-")),
);
const previous = await rpc("project.restore");
let secretWritten = false;
let activeRun = null;
let count = 0;
const server = http.createServer((req, res) => {
  count++;
  res.setHeader("content-type", "application/json");
  if (req.url === "/login") res.end('{"accessToken":"pino-fixture-access"}');
  else {
    if (
      req.headers.authorization !== "Bearer pino-fixture-access" ||
      req.headers["x-api-key"] !== "pino-fixture-secret"
    ) {
      res.writeHead(401);
      res.end("{}");
      return;
    }
    res.end('{"ok":true}');
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const collection = {
  version: 1,
  environments: {
    local: { baseUrl: `http://127.0.0.1:${server.address().port}` },
  },
  scenarios: [
    {
      id: "smoke",
      name: "Orca smoke",
      steps: [
        {
          name: "Login",
          method: "GET",
          url: "{{baseUrl}}/login",
          captures: { token: "$.accessToken" },
          checks: [{ type: "status", value: 200 }],
        },
        {
          name: "Verify",
          method: "GET",
          url: "{{baseUrl}}/verify",
          headers: {
            Authorization: "Bearer {{token}}",
            "X-Api-Key": "{{apiKey}}",
          },
          checks: [{ type: "json", path: "ok", value: true }],
        },
      ],
    },
  ],
};
async function finish(input) {
  const { id } = await rpc("run.start", {
    ...input,
    collection,
    environment: "local",
  });
  activeRun = id;
  for (let i = 0; i < 120; i++) {
    const job = await rpc("run.status", { id });
    if (job.state !== "running") {
      activeRun = null;
      return job;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw Error("Smoke run did not finish");
}
try {
  await writeFile(
    path.join(root, "package.json"),
    '{"name":"pino-smoke","private":true}',
  );
  await symlink(
    path.join(repo, "node_modules"),
    path.join(root, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await writeFile(
    path.join(root, "smoke.test.js"),
    "test('Orca worker runs tests',()=>expect(2+2).toBe(4));",
  );
  await rpc("project.open", { path: root });
  await rpc("secrets.set", {
    environment: "local",
    key: "apiKey",
    value: "pino-fixture-secret",
  });
  secretWritten = true;
  const api = await finish({ kind: "api", scenarioId: "smoke" });
  assert.equal(api.state, "passed", JSON.stringify(api));
  assert.equal(count, 2);
  assert(!JSON.stringify(api).includes("pino-fixture-access"));
  assert(!JSON.stringify(api).includes("pino-fixture-secret"));
  const { files } = await rpc("tests.discover", { runner: "jest" });
  assert.equal(files.length, 1);
  const report = await rpc("run.export", { id: api.id });
  assert.equal(report.rows.length, 2);
  assert(!/pino-fixture-(access|secret)/.test(JSON.stringify(report)));
  const tests = await finish({ kind: "tests", runner: "jest" });
  assert.equal(tests.state, "passed", JSON.stringify(tests));
  assert.equal(tests.cases.filter((c) => c.state === "passed").length, 1);
  console.log(
    "Real Orca worker: API chain, encrypted fixture secret roundtrip, redaction, discovery and Jest execution passed.",
  );
} finally {
  try {
    if (activeRun) {
      await rpc("run.cancel", { id: activeRun });
      for (let i = 0; i < 30; i++) {
        if ((await rpc("run.status", { id: activeRun })).state !== "running")
          break;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    if (secretWritten)
      await rpc("secrets.set", {
        environment: "local",
        key: "apiKey",
        value: "",
        remove: true,
      });
    await rpc("project.open", { path: previous?.root ?? repo });
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await rm(root, { recursive: true, force: true });
  }
}
