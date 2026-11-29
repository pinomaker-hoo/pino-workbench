import { readFile, mkdtemp, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { runProcess } from "../core/process.mjs";
import { assert } from "../core/model.mjs";
import { inside, discover } from "./explorer.mjs";
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function parseJS(report, root) {
  assert(Array.isArray(report.testResults), "Invalid test runner JSON report");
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
        message: suite.message || "Suite failed before any test ran",
      });
  }
  return cases;
}
export function goParser(files, moduleName) {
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
        file: source?.file ?? "",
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
  } = {},
) {
  assert(["jest", "vitest", "go"].includes(runner), "Unsupported test runner");
  root = await inside(root);
  const selected = file ? await inside(root, file) : null;
  const temp = await mkdtemp(path.join(tmpdir(), "pino-test-"));
  const output = path.join(temp, "report.json");
  const started = performance.now();
  let result;
  try {
    let command, args, parser;
    if (runner === "go") {
      const moduleName = (
        await readFile(path.join(root, "go.mod"), "utf8")
      ).match(/^module\s+(\S+)/m)?.[1];
      assert(moduleName, "Go module root required");
      parser = goParser(await discover(root, "go"), moduleName);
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
        const files = await discover(root, "go");
        const cases =
          files.find((f) => path.resolve(root, f.file) === selected)?.cases ??
          [];
        assert(cases.length, "No top-level tests found in selected Go file");
        args.push(
          "-run",
          "^(" + cases.map((c) => escape(c.name)).join("|") + ")$",
        );
      }
      args.push(
        selected
          ? "./" +
              path
                .relative(root, path.dirname(selected))
                .split(path.sep)
                .join("/")
          : "./...",
      );
    } else {
      const require = createRequire(path.join(root, "package.json"));
      let pkg;
      try {
        pkg = require.resolve(`${runner}/package.json`);
      } catch {
        throw new Error(
          `${runner} is not installed in this project. Install project dependencies first.`,
        );
      }
      const metadata = JSON.parse(await readFile(pkg, "utf8"));
      const bin =
        typeof metadata.bin === "string" ? metadata.bin : metadata.bin[runner];
      assert(bin, `Cannot locate ${runner} executable`);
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
      cwd: root,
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
        assert((await stat(output)).size < 8_000_000, "Test report too large");
        cases = parseJS(JSON.parse(await readFile(output, "utf8")), root);
      } catch (e) {
        reportError = `No usable test report: ${e.message}`;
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
        proc.error ||
        reportError ||
        (proc.code !== 0
          ? "Test runner exited unsuccessfully"
          : !cases.length
            ? "No tests found"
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
            "Coverage report was not produced. Check the project coverage provider.";
        }
    }
    onUpdate(result);
    return result;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
