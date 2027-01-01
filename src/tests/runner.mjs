import { readFile, mkdtemp, rm, stat, access } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { runProcess } from "../core/process.mjs";
import { assert } from "../core/model.mjs";
import { inside, discover } from "./explorer.mjs";
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function parseJS(report, root) {
  assert(
    Array.isArray(report.testResults),
    "테스트 결과 보고서 형식이 올바르지 않습니다.",
  );
  const cases = [];
  for (const suite of report.testResults) {
    const file = path
      .relative(root, suite.name ?? suite.testFilePath ?? "")
      .split(path.sep)
      .join("/");
    for (const c of suite.assertionResults ?? [])
      cases.push({
        file,
        name: c.fullName || [...(c.ancestorTitles ?? []), c.title].join(" "),
        group: (c.ancestorTitles ?? []).join(" › "),
        title: c.title,
        state:
          c.status === "passed"
            ? "passed"
            : c.status === "failed"
              ? "failed"
              : "skipped",
        durationMs: c.duration ?? 0,
        line: c.location?.line ?? 1,
        message: (c.failureMessages ?? []).join("\n"),
      });
    if (
      !suite.assertionResults?.length &&
      (suite.message || suite.status === "failed")
    )
      cases.push({
        file,
        name: "Suite initialization",
        state: "failed",
        durationMs: 0,
        line: 1,
        message:
          suite.message || "테스트를 실행하기 전에 파일 초기화가 실패했습니다.",
      });
  }
  return cases;
}
export function goParser(files, moduleName, prefix = "") {
  const rows = new Map();
  return {
    push(line) {
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        return;
      }
      if (!e.Test) return;
      const id = `${e.Package}/${e.Test}`;
      const packageRel =
        e.Package === moduleName
          ? ""
          : e.Package?.startsWith(moduleName + "/")
            ? e.Package.slice(moduleName.length + 1)
            : "";
      const source = files.find(
        (f) =>
          path.posix.dirname(f.file) === (packageRel || ".") &&
          f.cases.some((c) => c.name === e.Test.split("/")[0]),
      );
      const row = rows.get(id) ?? {
        file: source ? path.posix.join(prefix, source.file) : "",
        package: e.Package,
        name: e.Test,
        group: e.Package,
        title: e.Test,
        state: "running",
        line:
          source?.cases.find((c) => c.name === e.Test.split("/")[0])?.line ?? 1,
        durationMs: 0,
        message: "",
      };
      if (e.Action === "output")
        row.message = (row.message + (e.Output ?? "")).slice(-100000);
      if (["pass", "fail", "skip"].includes(e.Action)) {
        row.state = { pass: "passed", fail: "failed", skip: "skipped" }[
          e.Action
        ];
        row.durationMs = Math.round((e.Elapsed ?? 0) * 1000);
      }
      rows.set(id, row);
    },
    snapshot() {
      return [...rows.values()];
    },
  };
}
const exists = (file) =>
  access(file).then(
    () => true,
    () => false,
  );
const extensions = ["js", "ts", "mjs", "mts", "cjs", "cts", "json"];
async function packageSupport(dir, runner) {
  if (runner === "go")
    return (await exists(path.join(dir, "go.mod"))) ? "declared" : null;
  const manifest = path.join(dir, "package.json");
  let pkg = null;
  try {
    pkg = JSON.parse(await readFile(manifest, "utf8"));
  } catch {
    return null;
  }
  if (
    pkg?.dependencies?.[runner] ||
    pkg?.devDependencies?.[runner] ||
    (runner === "jest" && pkg?.jest)
  )
    return "declared";
  for (const ext of extensions)
    if (await exists(path.join(dir, `${runner}.config.${ext}`)))
      return "declared";
  try {
    createRequire(manifest).resolve(`${runner}/package.json`);
    return "resolvable";
  } catch {
    return null;
  }
}
/** Finds which package directory each target must run in, so monorepos work from the root. */
export async function planTargets(root, runner, targets = []) {
  assert(
    ["jest", "vitest", "go"].includes(runner),
    "지원하지 않는 러너입니다.",
  );
  root = await inside(root);
  const cache = new Map();
  const support = (dir) => {
    if (!cache.has(dir)) cache.set(dir, packageSupport(dir, runner));
    return cache.get(dir);
  };
  const packageFor = async (file) => {
    let fallback = null;
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
      const found = await support(dir);
      if (found === "declared") return dir;
      if (found) fallback ??= dir;
      if (dir === root || path.dirname(dir) === dir) return fallback;
    }
  };
  if (targets.length)
    return Promise.all(
      targets.map(async (target) => ({
        ...target,
        cwd:
          (target.file &&
            (await packageFor(await inside(root, target.file)))) ||
          root,
      })),
    );
  if ((await support(root)) === "declared") return [{ cwd: root }];
  const dirs = new Set();
  for (const { file } of await discover(root, runner)) {
    const dir = await packageFor(path.join(root, file));
    if (dir) dirs.add(dir);
  }
  return dirs.size ? [...dirs].sort().map((cwd) => ({ cwd })) : [{ cwd: root }];
}
export async function runTests(
  root,
  runner,
  {
    file,
    name,
    exact = false,
    coverage = false,
    signal,
    onUpdate = () => {},
    env = {},
    timeoutMs = 120000,
    cwd,
  } = {},
) {
  assert(
    ["jest", "vitest", "go"].includes(runner),
    "지원하지 않는 러너입니다.",
  );
  root = await inside(root);
  cwd = cwd ? await inside(root, cwd) : root;
  const prefix = path.relative(root, cwd).split(path.sep).join("/");
  const selected = file ? await inside(root, file) : null;
  const temp = await mkdtemp(path.join(tmpdir(), "pino-test-"));
  const output = path.join(temp, "report.json");
  const started = performance.now();
  let result;
  try {
    let command, args, parser;
    if (runner === "go") {
      const moduleName = (
        await readFile(path.join(cwd, "go.mod"), "utf8").catch(() => "")
      ).match(/^module\s+(\S+)/m)?.[1];
      assert(moduleName, "go.mod가 있는 Go 모듈 폴더가 필요합니다.");
      parser = goParser(await discover(cwd, "go"), moduleName, prefix);
      command = "go";
      args = ["test", "-json", "-count=1"];
      if (coverage) args.push("-cover");
      if (name)
        args.push(
          "-run",
          name
            .split("/")
            .map((s) => "^" + escape(s) + "$")
            .join("/"),
        );
      else if (selected) {
        const files = await discover(cwd, "go");
        const cases =
          files.find((f) => path.resolve(cwd, f.file) === selected)?.cases ??
          [];
        assert(
          cases.length,
          "선택한 Go 파일에서 최상위 테스트를 찾지 못했습니다.",
        );
        args.push(
          "-run",
          "^(" + cases.map((c) => escape(c.name)).join("|") + ")$",
        );
      }
      args.push(
        selected
          ? "./" +
              path
                .relative(cwd, path.dirname(selected))
                .split(path.sep)
                .join("/")
          : "./...",
      );
    } else {
      const require = createRequire(path.join(cwd, "package.json"));
      let pkg;
      try {
        pkg = require.resolve(`${runner}/package.json`);
      } catch {
        throw new Error(
          `${prefix || "프로젝트 루트"}에 ${runner}가 설치되어 있지 않습니다. 의존성을 설치하거나 다른 러너를 선택하세요.`,
        );
      }
      const metadata = JSON.parse(await readFile(pkg, "utf8"));
      const bin =
        typeof metadata.bin === "string" ? metadata.bin : metadata.bin[runner];
      assert(bin, `${runner} 실행 파일을 찾을 수 없습니다.`);
      command = process.env.PINO_NODE_BINARY || "node";
      args = [path.resolve(path.dirname(pkg), bin)];
      if (runner === "jest")
        args.push(
          "--runInBand",
          "--json",
          "--testLocationInResults",
          `--outputFile=${output}`,
        );
      else args.push("run", "--reporter=json", `--outputFile=${output}`);
      if (selected)
        args.push(
          ...(runner === "jest" ? ["--runTestsByPath", selected] : [selected]),
        );
      if (name)
        args.push(
          "--testNamePattern",
          exact ? "^" + escape(name) + "$" : escape(name),
        );
      if (coverage)
        args.push(
          "--coverage",
          ...(runner === "jest"
            ? [
                `--coverageDirectory=${temp}`,
                "--coverageReporters=json-summary",
              ]
            : [
                `--coverage.reportsDirectory=${temp}`,
                "--coverage.reporter=json-summary",
              ]),
        );
    }
    onUpdate({
      state: "running",
      cases: [],
      command: [command, ...args].join(" "),
    });
    const proc = await runProcess(command, args, {
      cwd,
      keepTail: runner !== "go",
      env,
      signal,
      timeoutMs,
      onLine: (line) => {
        if (parser) {
          parser.push(line);
          onUpdate({ state: "running", cases: parser.snapshot() });
        }
      },
    });
    let cases = parser?.snapshot() ?? [],
      reportError = "";
    if (!parser && !proc.cancelled) {
      try {
        assert(
          (await stat(output)).size < 64_000_000,
          "결과 보고서가 64 MB를 넘습니다.",
        );
        cases = parseJS(JSON.parse(await readFile(output, "utf8")), root);
      } catch (e) {
        reportError =
          e.code === "ENOENT"
            ? "테스트 결과 보고서가 생성되지 않았습니다. 로그를 확인하세요."
            : `테스트 결과를 읽을 수 없습니다: ${e.message}`;
      }
    }
    if (proc.cancelled)
      cases = cases.map((c) =>
        c.state === "running" ? { ...c, state: "cancelled" } : c,
      );
    result = {
      state: proc.cancelled
        ? "cancelled"
        : proc.code === 0 &&
            !proc.error &&
            !reportError &&
            cases.length > 0 &&
            cases.every((c) => ["passed", "skipped"].includes(c.state))
          ? "passed"
          : "failed",
      cases,
      durationMs: Math.round(performance.now() - started),
      exitCode: proc.code,
      log: (proc.stderr + "\n" + (parser ? "" : proc.stdout)).slice(-100000),
      error:
        (proc.error === "timed out"
          ? `테스트 제한 시간(${Math.round(timeoutMs / 1000)}초)을 넘어 중단했습니다.`
          : proc.error && "테스트 로그가 8 MB를 넘어 중단했습니다.") ||
        reportError ||
        (proc.code !== 0
          ? "테스트가 실패로 종료되었습니다."
          : !cases.length
            ? "실행된 테스트가 없습니다."
            : null),
      command: [command, ...args].join(" "),
    };
    if (coverage && !proc.cancelled) {
      if (runner === "go")
        result.coverage = {
          packages: [
            ...proc.stdout.matchAll(/coverage: ([\d.]+)% of statements/g),
          ].map((m) => Number(m[1])),
        };
      else
        try {
          result.coverage = JSON.parse(
            await readFile(path.join(temp, "coverage-summary.json"), "utf8"),
          ).total;
        } catch {
          result.coverageNote =
            "커버리지 보고서가 생성되지 않았습니다. 프로젝트의 coverage provider를 확인하세요.";
        }
    }
    onUpdate(result);
    return result;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
