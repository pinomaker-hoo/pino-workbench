import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  writeFile,
  rm,
  symlink,
  mkdir,
  realpath,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runTests, parseJS, planTargets } from "../src/tests/runner.mjs";
import { discover, sourceAt } from "../src/tests/explorer.mjs";
const modules = fileURLToPath(new URL("../node_modules", import.meta.url));
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "pino-runner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
for (const runner of ["jest", "vitest"])
  test(`${runner}: real passing, failing, skipped, selected and initialization failures`, async (t) => {
    const root = await fixture(t);
    await symlink(
      modules,
      path.join(root, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "pino-fixture",
        private: true,
        ...(runner === "vitest" ? { type: "module" } : {}),
      }),
    );
    const file = "math.test.js";
    await writeFile(
      path.join(root, file),
      (runner === "vitest"
        ? "import {describe,it,expect} from 'vitest';\n"
        : "") +
        "describe('math',()=>{it('adds',()=>expect(1+1).toBe(2));it('fails',()=>expect(1).toBe(2));it.skip('later',()=>{});});",
    );
    const files = await discover(root, runner);
    assert.equal(files.length, 1);
    assert.equal(files[0].cases.length, 3);
    assert.match((await sourceAt(root, file)).text, /adds/);
    const all = await runTests(root, runner);
    assert.equal(all.state, "failed", JSON.stringify(all));
    assert.equal(all.cases.filter((c) => c.state === "failed").length, 1);
    assert.equal(all.cases.filter((c) => c.state === "passed").length, 1);
    assert.equal(all.cases.filter((c) => c.state === "skipped").length, 1);
    const single = await runTests(root, runner, {
      file,
      name: "math adds",
      exact: true,
    });
    assert.equal(single.state, "passed", JSON.stringify(single));
    assert.equal(single.cases.filter((c) => c.state === "passed").length, 1);
    await writeFile(path.join(root, file), "throw new Error('broken suite');");
    const broken = await runTests(root, runner);
    assert.equal(broken.state, "failed");
    assert(broken.cases.some((c) => c.state === "failed") || broken.error);
  });
test("Go: real subtests, file selection, JSON events and build failure", async (t) => {
  const root = await fixture(t);
  await writeFile(
    path.join(root, "go.mod"),
    "module example.com/pino-fixture\n\ngo 1.22\n",
  );
  await writeFile(
    path.join(root, "math_test.go"),
    'package fixture\nimport "testing"\nfunc TestPass(t *testing.T) { t.Run("nested",func(t *testing.T){}) }\nfunc TestFail(t *testing.T){t.Fatal("expected two, got one")}\nfunc TestSkip(t *testing.T){t.Skip("later")}\n',
  );
  const updates = [];
  const all = await runTests(root, "go", { onUpdate: (r) => updates.push(r) });
  assert.equal(all.state, "failed", JSON.stringify(all));
  assert(
    all.cases.some((c) => c.name === "TestPass/nested" && c.state === "passed"),
  );
  assert(all.cases.some((c) => c.name === "TestFail" && c.state === "failed"));
  assert(updates.length > 3);
  const single = await runTests(root, "go", {
    file: "math_test.go",
    name: "TestPass/nested",
    exact: true,
    coverage: true,
  });
  assert.equal(single.state, "passed", JSON.stringify(single));
  assert(!single.cases.some((c) => c.name === "TestFail"));
  await writeFile(path.join(root, "math_test.go"), "invalid go");
  assert.equal((await runTests(root, "go")).state, "failed");
});
test("JS report normalizes full names, duration and failure details", () => {
  const rows = parseJS(
    {
      testResults: [
        {
          name: "/project/x.test.js",
          assertionResults: [
            {
              title: "checks",
              ancestorTitles: ["group"],
              status: "failed",
              duration: 12,
              failureMessages: ["Expected: 2\nReceived: 1"],
              location: { line: 8 },
            },
          ],
        },
      ],
    },
    "/project",
  );
  assert.deepEqual(rows[0], {
    file: "x.test.js",
    name: "group checks",
    group: "group",
    title: "checks",
    state: "failed",
    durationMs: 12,
    line: 8,
    message: "Expected: 2\nReceived: 1",
  });
});

test("monorepo: root runs resolve each package's own runner and keep root-relative files", async (t) => {
  const root = await realpath(await fixture(t));
  await writeFile(path.join(root, "package.json"), '{"private":true}');
  for (const name of ["a", "b"]) {
    const dir = path.join(root, "apps", name);
    await mkdir(path.join(dir, "src"), { recursive: true });
    await symlink(
      modules,
      path.join(dir, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await writeFile(
      path.join(dir, "package.json"),
      '{"type":"module","devDependencies":{"vitest":"*"}}',
    );
    await writeFile(
      path.join(dir, "src/x.test.js"),
      `import {it,expect} from 'vitest';it('${name}',()=>expect(1).toBe(1));`,
    );
  }
  const plan = await planTargets(root, "vitest");
  assert.deepEqual(
    plan.map((p) => path.relative(root, p.cwd).split(path.sep).join("/")),
    ["apps/a", "apps/b"],
  );
  const [target] = await planTargets(root, "vitest", [
    { file: "apps/b/src/x.test.js" },
  ]);
  const result = await runTests(root, "vitest", target);
  assert.equal(result.state, "passed", JSON.stringify(result));
  assert.equal(result.cases[0].file, "apps/b/src/x.test.js");
  await assert.rejects(runTests(root, "vitest"), /설치되어 있지 않습니다/);
});
