import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import {
  assert,
  pairs,
  validateCollection,
  redactObject,
} from "./core/model.mjs";
import { loadCollection, saveCollection } from "./core/project.mjs";
import { runScenario } from "./core/api.mjs";
import { discover, sourceAt, inside } from "./tests/explorer.mjs";
import { runTests } from "./tests/runner.mjs";
const controllers = new Set();
export default async function activate(orca) {
  let root = null,
    active = null,
    saveLock = Promise.resolve();
  const jobs = new Map();
  const call = (name, input = {}) => orca.host.call(name, input);
  const requireRoot = () => {
    assert(root, "먼저 프로젝트 폴더를 연결하세요.");
    return root;
  };
  const secretKey = (r, env) =>
    "env-" +
    createHash("sha256")
      .update(r + "\0" + env)
      .digest("hex");
  const secretRead = async (r, env) =>
    JSON.parse(
      (await call("secrets.get", { key: secretKey(r, env) })).value || "{}",
    );
  const handle = (name, fn) =>
    orca.panels.handle(name, async (input) => {
      const result = await fn(input);
      assert(
        Buffer.byteLength(JSON.stringify(result)) < 950000,
        "Result exceeds Orca transport limit; select a smaller project or test scope.",
      );
      return result;
    });
  handle("project.open", async ({ path: input }) => {
    assert(!active, "실행 중에는 프로젝트를 변경할 수 없습니다.");
    const candidate = await realpath(input);
    assert(
      (await stat(candidate)).isDirectory(),
      "Project path must be a directory",
    );
    const data = await loadCollection(candidate);
    root = candidate;
    await call("storage.set", { key: "project-root", value: root });
    return { root, ...data };
  });
  handle("project.restore", async () => {
    const saved = (await call("storage.get", { key: "project-root" })).value;
    if (!saved) return null;
    const candidate = await realpath(saved);
    const data = await loadCollection(candidate);
    root = candidate;
    return { root, ...data };
  });
  handle("project.active", async () => {
    assert(!active, "실행 중에는 프로젝트를 변경할 수 없습니다.");
    const context = await call("workspace.readContext");
    const list = await call("workspace.list");
    const workspace = list.workspaces.find(
      (w) => w.id === context?.workspaceId,
    );
    assert(
      workspace && (!workspace.hostId || workspace.hostId === "local"),
      "활성 로컬 Orca 프로젝트가 없습니다. 폴더 경로를 직접 입력하세요.",
    );
    const candidate = await realpath(workspace.path);
    const data = await loadCollection(candidate);
    root = candidate;
    await call("storage.set", { key: "project-root", value: root });
    return { root, ...data };
  });
  handle("collection.save", (input) => {
    const r = requireRoot();
    const task = saveLock.then(() =>
      saveCollection(r, input.collection, input.revision),
    );
    saveLock = task.catch(() => {});
    return task;
  });
  handle("collection.reload", () => loadCollection(requireRoot()));
  handle("secrets.keys", async ({ environment }) =>
    Object.keys(await secretRead(requireRoot(), environment)),
  );
  handle("secrets.set", async ({ environment, key, value, remove = false }) => {
    assert(!active, "실행 중에는 비밀값을 변경할 수 없습니다.");
    assert(/^[\w-]{1,64}$/.test(environment), "Invalid environment");
    assert(
      /^[A-Za-z_][\w.-]{0,127}$/.test(key) &&
        !["__proto__", "constructor", "prototype"].includes(key),
      "Invalid secret name",
    );
    assert(
      typeof value === "string" && value.length < 16000,
      "Secret must be text under 16,000 characters",
    );
    const r = requireRoot(),
      values = await secretRead(r, environment);
    if (remove) delete values[key];
    else values[key] = value;
    if (!remove)
      assert(
        (await call("secrets.protection")).status === "os-keyring",
        "OS 비밀 저장소를 사용할 수 없습니다. 평문으로 저장하지 않습니다.",
      );
    await call("secrets.set", {
      key: secretKey(r, environment),
      value: JSON.stringify(values),
    });
    return { keys: Object.keys(values) };
  });
  handle("tests.discover", ({ runner }) => discover(requireRoot(), runner));
  handle("source.read", ({ file, line }) =>
    sourceAt(requireRoot(), file, line),
  );
  handle("source.open", async ({ file }) => {
    const r = requireRoot();
    const target = await inside(r, file);
    const list = await call("workspace.list");
    let workspace;
    for (const w of list.workspaces) {
      if (w.hostId && w.hostId !== "local") continue;
      try {
        if ((await realpath(w.path)) === r) {
          workspace = w;
          break;
        }
      } catch {}
    }
    assert(workspace, "이 폴더를 Orca 프로젝트로 먼저 여세요.");
    return call("editor.open", { workspaceId: workspace.id, path: target });
  });
  handle("run.start", async (input) => {
    assert(!active, "이미 실행 중입니다. 중지하거나 완료를 기다리세요.");
    const r = requireRoot();
    assert(["api", "tests"].includes(input.kind), "Invalid run kind");
    const { collection, environment = "local" } = input;
    validateCollection(collection);
    assert(
      Object.hasOwn(collection.environments, environment),
      "Unknown environment",
    );
    // Reserve before awaiting secrets, so two simultaneous panels cannot launch two jobs.
    const id = randomUUID(),
      controller = new AbortController();
    active = id;
    controllers.add(controller);
    const job = {
      id,
      kind: input.kind,
      state: "running",
      startedAt: Date.now(),
      results: [],
      cases: [],
    };
    jobs.set(id, job);
    while (jobs.size > 5) jobs.delete(jobs.keys().next().value);
    let secrets, variables;
    try {
      secrets = await secretRead(r, environment);
      pairs(secrets, "secrets");
      variables = { ...collection.environments[environment], ...secrets };
    } catch (e) {
      active = null;
      controllers.delete(controller);
      jobs.delete(id);
      throw e;
    }
    const safe = (value) => redactObject(value, Object.values(secrets));
    const update = (patch) => Object.assign(job, safe(patch));
    void (async () => {
      try {
        if (input.kind === "api") {
          const scenario = collection.scenarios.find(
            (s) => s.id === input.scenarioId,
          );
          assert(scenario, "Scenario not found");
          let selected = scenario;
          if (input.stepIndex != null) {
            assert(
              Number.isInteger(input.stepIndex) &&
                scenario.steps[input.stepIndex],
              "Step not found",
            );
            selected = {
              ...scenario,
              steps: [scenario.steps[input.stepIndex]],
            };
          }
          const results = await runScenario(selected, variables, {
            signal: controller.signal,
            secretValues: Object.values(secrets),
            onUpdate: (results) => update({ results }),
          });
          update({
            results,
            state: controller.signal.aborted
              ? "cancelled"
              : results.length === selected.steps.length &&
                  results.every((r) => r.state === "passed")
                ? "passed"
                : "failed",
          });
        } else {
          const targets = input.targets?.length ? input.targets : [{}];
          assert(targets.length <= 500, "Too many targets");
          let combined = [],
            log = [],
            hasFailure = false;
          const env = Object.fromEntries(
            Object.entries(variables).filter(([key]) =>
              /^[A-Za-z_][A-Za-z0-9_]*$/.test(key),
            ),
          );
          for (const target of targets) {
            if (controller.signal.aborted) break;
            const result = await runTests(r, input.runner, {
              ...target,
              coverage: !!input.coverage,
              env,
              signal: controller.signal,
              onUpdate: (part) =>
                update({
                  ...part,
                  state: "running",
                  cases: [...combined, ...(part.cases ?? [])],
                }),
            });
            combined.push(...result.cases);
            log.push(result.log);
            hasFailure ||= result.state !== "passed";
            update({
              ...result,
              state: "running",
              cases: combined,
              log: log.join("\n"),
            });
          }
          update({
            state: controller.signal.aborted
              ? "cancelled"
              : hasFailure
                ? "failed"
                : "passed",
            cases: combined,
          });
        }
      } catch (error) {
        update({
          state: controller.signal.aborted ? "cancelled" : "failed",
          error: error.message,
        });
      } finally {
        job.durationMs = Date.now() - job.startedAt;
        active = null;
        controllers.delete(controller);
      }
    })();
    return { id };
  });
  handle("run.status", ({ id }) => {
    const job = jobs.get(id);
    assert(job, "Run expired; start a new run");
    const copy = structuredClone(job);
    const rows = job.kind === "api" ? job.results : job.cases;
    copy.total = rows.length;
    copy.counts = Object.fromEntries(
      ["passed", "failed", "skipped", "running", "cancelled"].map((s) => [
        s,
        rows.filter((r) => r.state === s).length,
      ]),
    );
    if (copy.cases?.length > 500) {
      copy.cases = copy.cases.slice(0, 500);
      copy.truncated = true;
    }
    copy.cases = copy.cases?.map((c) => ({
      ...c,
      message: c.message?.slice(0, 500),
    }));
    copy.results = copy.results?.map((r) => ({
      ...r,
      body: r.body?.slice(0, 2000),
      bodyTruncated: r.bodyTruncated || (r.body?.length ?? 0) > 2000,
    }));
    while (Buffer.byteLength(JSON.stringify(copy)) > 850000) {
      const key = copy.kind === "api" ? "results" : "cases";
      if (!copy[key].length) {
        copy.log = copy.log?.slice(0, 20000);
        break;
      }
      copy[key].pop();
      copy.truncated = true;
    }
    return copy;
  });
  handle("run.detail", ({ id, index }) => {
    const job = jobs.get(id);
    assert(job, "Run expired");
    const row = job.kind === "api" ? job.results[index] : job.cases[index];
    assert(row, "Result not found");
    return structuredClone(row);
  });
  handle("run.cancel", ({ id }) => {
    assert(id === active, "No matching active run");
    for (const c of controllers) c.abort();
    return { ok: true };
  });
}
export function deactivate() {
  for (const c of controllers) c.abort();
  controllers.clear();
}
