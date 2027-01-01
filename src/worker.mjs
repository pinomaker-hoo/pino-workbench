import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import {
  assert,
  pairs,
  validateCollection,
  redactObject,
} from "./core/model.mjs";
import {
  loadCollection,
  saveCollection,
  repositoryScope,
} from "./core/project.mjs";
import { runScenario } from "./core/api.mjs";
import { discover, sourceAt, inside } from "./tests/explorer.mjs";
import { runTests, planTargets } from "./tests/runner.mjs";
const controllers = new Set();
const KEEP = { api: 20, tests: 5 };
const fileErrors = {
  ENOENT: "파일이나 폴더를 찾을 수 없습니다",
  ENOTDIR: "폴더가 아닙니다",
  EACCES: "접근 권한이 없습니다",
  EPERM: "접근 권한이 없습니다",
};
export default async function activate(orca) {
  let root = null,
    active = null,
    saveLock = Promise.resolve();
  const jobs = new Map();
  const call = (name, input = {}) => orca.host.call(name, input);
  // Worktrees often hold identical collections, so a revision hash alone cannot tell
  // that another panel switched the project. Panels state which root they mean.
  const requireRoot = (input) => {
    assert(root, "먼저 프로젝트 폴더를 연결하세요.");
    assert(
      !input?.root || input.root === root,
      "다른 패널에서 프로젝트가 변경되었습니다. 프로젝트를 다시 연결하세요.",
    );
    return root;
  };
  const secretKey = (scope, env, shared = false) =>
    (shared ? "repo-" : "env-") +
    createHash("sha256")
      .update(scope + "\0" + env)
      .digest("hex");
  const readKey = async (key) =>
    JSON.parse((await call("secrets.get", { key })).value || "{}");
  const secretStores = async (r, env) => {
    const scope = await repositoryScope(r);
    const localKey = secretKey(r, env),
      sharedKey = scope && secretKey(scope, env, true);
    return {
      localKey,
      sharedKey,
      local: await readKey(localKey),
      shared: sharedKey ? await readKey(sharedKey) : {},
    };
  };
  const secretRead = async (r, env) => {
    const { local, shared } = await secretStores(r, env);
    return { ...shared, ...local };
  };
  const secretList = async (r, env) => {
    const { local, shared, sharedKey } = await secretStores(r, env);
    return {
      canShare: !!sharedKey,
      items: [
        ...Object.keys(local).map((key) => ({ key, shared: false })),
        ...Object.keys(shared).map((key) => ({
          key,
          shared: true,
          overridden: Object.hasOwn(local, key),
        })),
      ],
    };
  };
  const requireKeyring = async () =>
    assert(
      (await call("secrets.protection")).status === "os-keyring",
      "OS 비밀 저장소를 사용할 수 없습니다. 평문으로 저장하지 않습니다.",
    );
  const connect = async (folder) => {
    const candidate = await realpath(folder);
    assert((await stat(candidate)).isDirectory(), "폴더 경로를 입력하세요.");
    const data = await loadCollection(candidate);
    root = candidate;
    await call("storage.set", { key: "project-root", value: root });
    return { root, ...data };
  };
  const activeWorkspace = async () => {
    const context = await call("workspace.readContext");
    if (!context?.workspaceId) return null;
    const { workspaces } = await call("workspace.list");
    const found = workspaces.find((w) => w.id === context.workspaceId);
    return found && (!found.hostId || found.hostId === "local") ? found : null;
  };
  // Inputs above Orca's 64 KiB request budget arrive as JSON text in chunks.
  const uploads = new Map();
  const unpack = (input) => {
    if (!input?.payload) return input;
    const upload = uploads.get(input.payload);
    assert(
      upload?.parts.length === upload?.total,
      "전송된 데이터가 완전하지 않습니다. 다시 시도하세요.",
    );
    uploads.delete(input.payload);
    return JSON.parse(upload.parts.join(""));
  };
  const handle = (name, fn) =>
    orca.panels.handle(name, async (input) => {
      let result;
      try {
        // Orca stops idle workers. Resume the project the open panel still shows,
        // but only if it is the one this plugin last connected.
        if (!root && input?.root && !name.startsWith("project.")) {
          const saved = (await call("storage.get", { key: "project-root" }))
            .value;
          if (saved === input.root) root ??= await realpath(saved);
        }
        result = await fn(input);
      } catch (error) {
        if (fileErrors[error.code])
          throw new Error(
            `${fileErrors[error.code]}${error.path ? `: ${error.path}` : "."}`,
          );
        throw error;
      }
      // Orca rejects answers holding `undefined`, so send exactly what JSON can carry.
      const text = JSON.stringify(result ?? null);
      assert(
        Buffer.byteLength(text) < 950000,
        "결과가 Orca 전송 한도를 넘습니다. 더 작은 폴더나 테스트 범위를 선택하세요.",
      );
      return JSON.parse(text);
    });
  handle("payload.put", ({ id, index, total, text }) => {
    assert(
      typeof id === "string" &&
        id.length <= 64 &&
        typeof text === "string" &&
        Number.isInteger(total) &&
        total > 0 &&
        total <= 64,
      "전송 데이터가 올바르지 않습니다.",
    );
    if (index === 0) {
      uploads.set(id, { total, parts: [] });
      while (uploads.size > 4) uploads.delete(uploads.keys().next().value);
    }
    const upload = uploads.get(id);
    assert(
      upload && upload.total === total && upload.parts.length === index,
      "전송 순서가 올바르지 않습니다. 다시 시도하세요.",
    );
    upload.parts.push(text);
    return { ok: true };
  });
  handle("project.open", async ({ path: input }) => {
    assert(!active, "실행 중에는 프로젝트를 변경할 수 없습니다.");
    assert(
      typeof input === "string" && input.trim(),
      "프로젝트 폴더 경로를 입력하세요.",
    );
    return connect(input.trim());
  });
  handle("project.restore", async () => {
    if (active) return { root, ...(await loadCollection(root)) };
    const saved = (await call("storage.get", { key: "project-root" })).value;
    if (!saved) return null;
    try {
      return await connect(saved);
    } catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
    }
    // The saved worktree was removed: follow the workspace the user is looking at.
    root = null;
    const workspace = await activeWorkspace().catch(() => null);
    if (workspace)
      try {
        return { ...(await connect(workspace.path)), replaced: saved };
      } catch (error) {
        return { root: null, unavailable: saved, reason: error.message };
      }
    return { root: null, unavailable: saved };
  });
  handle("project.active", async () => {
    assert(!active, "실행 중에는 프로젝트를 변경할 수 없습니다.");
    const workspace = await activeWorkspace();
    assert(
      workspace,
      "활성 로컬 Orca 프로젝트가 없습니다. 폴더 경로를 직접 입력하세요.",
    );
    return connect(workspace.path);
  });
  handle("project.context", async () => {
    const workspace = await activeWorkspace();
    if (!workspace) return { workspace: null };
    try {
      return { workspace: { path: await realpath(workspace.path) } };
    } catch {
      return { workspace: null };
    }
  });
  handle("collection.save", (raw) => {
    const input = unpack(raw);
    const r = requireRoot(input);
    const task = saveLock.then(() =>
      saveCollection(r, input.collection, input.revision),
    );
    saveLock = task.catch(() => {});
    return task;
  });
  handle("secrets.list", (input) =>
    secretList(requireRoot(input), input.environment),
  );
  handle("secrets.set", async (input) => {
    const { environment, key, value, remove = false, shared = false } = input;
    assert(!active, "실행 중에는 비밀값을 변경할 수 없습니다.");
    assert(/^[\w-]{1,64}$/.test(environment), "환경 이름이 올바르지 않습니다.");
    assert(
      /^[A-Za-z_][\w.-]{0,127}$/.test(key) &&
        !["__proto__", "constructor", "prototype"].includes(key),
      "비밀값 이름은 영문·숫자·밑줄·점·하이픈만 사용할 수 있습니다.",
    );
    assert(
      typeof value === "string" && value.length < 16000,
      "비밀값은 16,000자 미만의 텍스트여야 합니다.",
    );
    const r = requireRoot(input),
      stores = await secretStores(r, environment);
    assert(
      !shared || stores.sharedKey,
      "Git 저장소가 아니어서 워크트리와 공유할 수 없습니다.",
    );
    const values = shared ? stores.shared : stores.local;
    if (remove) delete values[key];
    else {
      await requireKeyring();
      values[key] = value;
    }
    await call("secrets.set", {
      key: shared ? stores.sharedKey : stores.localKey,
      value: JSON.stringify(values),
    });
    return secretList(r, environment);
  });
  handle("secrets.share", async (input) => {
    assert(!active, "실행 중에는 비밀값을 변경할 수 없습니다.");
    const r = requireRoot(input),
      { environment, key } = input,
      stores = await secretStores(r, environment);
    assert(
      stores.sharedKey,
      "Git 저장소가 아니어서 워크트리와 공유할 수 없습니다.",
    );
    assert(Object.hasOwn(stores.local, key), "비밀값을 찾을 수 없습니다.");
    await requireKeyring();
    stores.shared[key] = stores.local[key];
    delete stores.local[key];
    // Shared first: an interruption must duplicate the value, never lose it.
    await call("secrets.set", {
      key: stores.sharedKey,
      value: JSON.stringify(stores.shared),
    });
    await call("secrets.set", {
      key: stores.localKey,
      value: JSON.stringify(stores.local),
    });
    return secretList(r, environment);
  });
  // Names and lines only, in pages: a monorepo's case list exceeds one answer.
  let discovered = null;
  handle("tests.discover", async (input) => {
    const r = requireRoot(input),
      { runner, offset = 0 } = input;
    if (offset === 0)
      discovered = { root: r, runner, files: await discover(r, runner) };
    assert(
      discovered?.root === r && discovered.runner === runner,
      "탐색 결과가 바뀌었습니다. 다시 탐색하세요.",
    );
    const files = [];
    let size = 0,
      next = offset;
    while (next < discovered.files.length) {
      const { file, cases } = discovered.files[next];
      const row = { file, cases: cases.map((c) => [c.name, c.line]) };
      const bytes = Buffer.byteLength(JSON.stringify(row));
      if (files.length && size + bytes > 500000) break;
      files.push(row);
      size += bytes;
      next++;
    }
    if (next < discovered.files.length) return { files, next };
    discovered = null;
    return { files, next: null };
  });
  handle("source.read", (input) =>
    sourceAt(requireRoot(input), input.file, input.line),
  );
  handle("source.open", async (input) => {
    const { file } = input;
    const r = requireRoot(input);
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
  handle("run.start", async (raw) => {
    const input = unpack(raw);
    assert(!active, "이미 실행 중입니다. 중지하거나 완료를 기다리세요.");
    const r = requireRoot(input);
    assert(
      ["api", "tests"].includes(input.kind),
      "실행 종류가 올바르지 않습니다.",
    );
    const timeoutMs = input.timeoutMs ?? 120000;
    assert(
      Number.isInteger(timeoutMs) &&
        timeoutMs >= 1000 &&
        timeoutMs <= 3_600_000,
      "테스트 제한 시간은 1초~60분이어야 합니다.",
    );
    const { collection, environment = "local" } = input;
    validateCollection(collection);
    assert(
      Object.hasOwn(collection.environments, environment),
      "환경을 찾을 수 없습니다.",
    );
    // Reserve before awaiting secrets, so two simultaneous panels cannot launch two jobs.
    const id = randomUUID(),
      controller = new AbortController();
    active = id;
    controllers.add(controller);
    const job = {
      id,
      kind: input.kind,
      root: r,
      environment,
      state: "running",
      startedAt: Date.now(),
      results: [],
      cases: [],
    };
    jobs.set(id, job);
    const kept = [...jobs.values()].filter((j) => j.kind === job.kind);
    for (const old of kept.slice(0, -KEEP[job.kind])) jobs.delete(old.id);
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
          assert(scenario, "시나리오를 찾을 수 없습니다.");
          let selected = scenario;
          job.scenario = structuredClone(scenario);
          job.scope = { type: "all" };
          const limit = input.stepIndex ?? input.untilIndex;
          if (limit != null) {
            assert(
              Number.isInteger(limit) && scenario.steps[limit],
              "요청을 찾을 수 없습니다.",
            );
            selected = {
              ...scenario,
              steps:
                input.stepIndex != null
                  ? [scenario.steps[limit]]
                  : scenario.steps.slice(0, limit + 1),
            };
            job.scope = {
              type: input.stepIndex != null ? "step" : "until",
              index: limit,
            };
          }
          job.plannedSteps = selected.steps.length;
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
          job.runner = input.runner;
          const targets = input.targets ?? [];
          assert(
            targets.length <= 500,
            "한 번에 500개까지 실행할 수 있습니다.",
          );
          const plan = await planTargets(r, input.runner, targets);
          const combined = [],
            log = [],
            errors = [],
            commands = [],
            coverages = [];
          let hasFailure = false;
          const env = Object.fromEntries(
            Object.entries(variables).filter(([key]) =>
              /^[A-Za-z_][A-Za-z0-9_]*$/.test(key),
            ),
          );
          for (const [index, target] of plan.entries()) {
            if (controller.signal.aborted) break;
            const name =
              path.relative(r, target.cwd).split(path.sep).join("/") || ".";
            const progress = { index, total: plan.length, name };
            update({ progress });
            let result;
            try {
              result = await runTests(r, input.runner, {
                ...target,
                coverage: !!input.coverage,
                env,
                timeoutMs,
                signal: controller.signal,
                onUpdate: (part) =>
                  update({
                    command: part.command ?? job.command,
                    cases: [...combined, ...(part.cases ?? [])],
                  }),
              });
            } catch (error) {
              // One broken package must not hide the results of the others.
              hasFailure = true;
              errors.push(error.message);
              continue;
            }
            combined.push(...result.cases);
            log.push(result.log);
            commands.push(result.command);
            if (result.error)
              errors.push(
                plan.length > 1 ? `${name}: ${result.error}` : result.error,
              );
            if (result.coverage || result.coverageNote)
              coverages.push({
                name,
                coverage: result.coverage,
                note: result.coverageNote,
              });
            hasFailure ||= result.state === "failed";
            update({
              cases: combined,
              coverages,
              command: [...new Set(commands)].join("\n").slice(-20000),
              log: log.join("\n").slice(-100000),
            });
          }
          update({
            state: controller.signal.aborted
              ? "cancelled"
              : hasFailure
                ? "failed"
                : "passed",
            cases: combined,
            progress: null,
            error: [...new Set(errors)].join("\n").slice(0, 5000) || null,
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
  const count = (rows) =>
    Object.fromEntries(
      ["passed", "failed", "skipped", "running", "cancelled"].map((state) => [
        state,
        rows.filter((r) => r.state === state).length,
      ]),
    );
  const rowsOf = (job) => (job.kind === "api" ? job.results : job.cases);
  handle("run.active", () => ({ id: active }));
  handle("run.status", ({ id }) => {
    const job = jobs.get(id);
    // A restarted worker has no memory of the run; the panel must be able to unlock.
    if (!job) return { id, state: "expired" };
    const { scenario, root: _, ...rest } = job;
    const all = rowsOf(job);
    const copy = {
      ...rest,
      scenarioId: scenario?.id,
      total: all.length,
      counts: count(all),
      results: job.results.map((r) => ({
        ...r,
        body: r.body?.slice(0, 2000),
        bodyTruncated: r.bodyTruncated || (r.body?.length ?? 0) > 2000,
      })),
    };
    // Failures first, so a large run never hides them behind the display limit.
    let cases = job.cases.map((c, index) => ({ ...c, index }));
    if (cases.length > 500) {
      cases = [
        ...cases.filter((c) => c.state === "failed"),
        ...cases.filter((c) => c.state !== "failed"),
      ].slice(0, 500);
      copy.truncated = true;
    }
    copy.cases = cases.map((c) => ({
      ...c,
      message: c.message?.slice(0, 500),
    }));
    while (Buffer.byteLength(JSON.stringify(copy)) > 850000) {
      const key = copy.kind === "api" ? "results" : "cases";
      if (!copy[key].length) {
        copy.log = copy.log?.slice(0, 20000);
        break;
      }
      copy[key].length = Math.floor(copy[key].length * 0.8);
      copy.truncated = true;
    }
    return copy;
  });
  handle("run.list", (input) => {
    const r = requireRoot(input);
    return [...jobs.values()]
      .filter((j) => j.root === r && j.state !== "running")
      .reverse()
      .map((j) => ({
        id: j.id,
        kind: j.kind,
        state: j.state,
        startedAt: j.startedAt,
        environment: j.environment,
        runner: j.runner,
        scope: j.scope,
        scenarioId: j.scenario?.id,
        counts: count(rowsOf(j)),
      }));
  });
  // Full masked results in pages; the panel joins them for the save dialog.
  handle("run.export", (input) => {
    const r = requireRoot(input),
      { id, offset = 0 } = input,
      job = jobs.get(id);
    assert(
      job && job.root === r,
      "실행 기록이 만료되었습니다. 다시 실행하세요.",
    );
    assert(job.state !== "running", "실행이 끝난 뒤 내보낼 수 있습니다.");
    const relative = (value) => {
      if (typeof value === "string")
        return value.replaceAll(r + path.sep, "").replaceAll(r, ".");
      if (Array.isArray(value)) return value.map(relative);
      if (value && typeof value === "object")
        return Object.fromEntries(
          Object.entries(value).map(([k, v]) => [k, relative(v)]),
        );
      return value;
    };
    const all = rowsOf(job),
      rows = [];
    let size = 0,
      next = offset;
    while (next < all.length) {
      const row = relative(all[next]);
      const bytes = Buffer.byteLength(JSON.stringify(row));
      if (rows.length && size + bytes > 600000) break;
      rows.push(row);
      size += bytes;
      next++;
    }
    return {
      rows,
      next: next < all.length ? next : null,
      ...(offset === 0
        ? {
            scenario: job.scenario ?? null,
            run: {
              state: job.state,
              startedAt: job.startedAt,
              durationMs: job.durationMs,
              environment: job.environment,
              counts: count(all),
              error: relative(job.error ?? null),
              ...(job.kind === "api"
                ? { scope: job.scope, plannedSteps: job.plannedSteps }
                : { runner: job.runner }),
            },
          }
        : {}),
    };
  });
  handle("run.detail", ({ id, index }) => {
    const job = jobs.get(id);
    assert(job, "실행 기록이 만료되었습니다. 다시 실행하세요.");
    const row = rowsOf(job)[index];
    assert(row, "결과를 찾을 수 없습니다.");
    return structuredClone(row);
  });
  handle("run.cancel", ({ id }) => {
    if (id !== active) return { ok: false };
    for (const c of controllers) c.abort();
    return { ok: true };
  });
}
export function deactivate() {
  for (const c of controllers) c.abort();
  controllers.clear();
}
