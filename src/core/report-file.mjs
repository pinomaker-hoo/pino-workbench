import { assert } from "./model.mjs";

const names = {
  passed: "통과",
  failed: "실패",
  skipped: "건너뜀",
  running: "실행 중",
  cancelled: "중지",
};
const label = (state) => names[state] ?? state;
export function scopeLabel(scope) {
  return scope?.type === "step"
    ? `요청 ${scope.index + 1}만 실행`
    : scope?.type === "until"
      ? `요청 ${scope.index + 1}까지 실행`
      : "전체 실행";
}

/** A re-importable scenario plus the masked results of the run it produced. */
export function serializeReport({ scenario, run, tests, exportedAt }) {
  assert(run || tests, "내보낼 실행 결과가 없습니다.");
  return JSON.stringify(
    {
      format: "pino-report",
      version: 1,
      exportedAt,
      ...(scenario ? { scenario } : {}),
      ...(run ? { run } : {}),
      ...(tests ? { tests } : {}),
    },
    null,
    2,
  );
}

const inline = (value) =>
  String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[\\`*_[\]<>|]/g, "\\$&");
const json = (value) => inline(JSON.stringify(value));
function fence(text, language = "") {
  const longest = Math.max(
    2,
    ...[...String(text).matchAll(/`+/g)].map((m) => m[0].length),
  );
  const mark = "`".repeat(longest + 1);
  return `${mark}${language}\n${text}\n${mark}`;
}
function pretty(body) {
  try {
    return [JSON.stringify(JSON.parse(body), null, 2), "json"];
  } catch {
    return [body, ""];
  }
}
function summary(run) {
  const c = run.counts;
  return [
    `- 결과: **${label(run.state)}** (통과 ${c.passed} · 실패 ${c.failed} · 건너뜀 ${c.skipped})`,
    `- 실행 시각: ${new Date(run.startedAt).toISOString()}`,
    `- 소요 시간: ${((run.durationMs ?? 0) / 1000).toFixed(1)}초`,
    `- 환경: ${inline(run.environment)}`,
  ];
}

/** Human-readable report. Request headers and bodies are left out on purpose. */
export function markdownReport({ scenario, run, tests, exportedAt }) {
  assert(run || tests, "내보낼 실행 결과가 없습니다.");
  const out = [`# ${inline(scenario?.name ?? "테스트 실행 결과")}`, ""];
  if (run) {
    out.push("## API 시나리오", "", ...summary(run));
    out.push(`- 범위: ${scopeLabel(run.scope)}`);
    if (run.error) out.push(`- 오류: ${inline(run.error)}`);
    const total = run.plannedSteps ?? run.results.length;
    if (total > run.results.length)
      out.push(`- 실행하지 않은 요청: ${total - run.results.length}개`);
    out.push("", "| # | 요청 | 상태 | HTTP | 시간 |", "|---|---|---|---|---|");
    run.results.forEach((r, i) =>
      out.push(
        `| ${i + 1} | ${inline(r.name)} | ${label(r.state)} | ${r.status ?? "—"} | ${r.durationMs ?? 0} ms |`,
      ),
    );
    run.results.forEach((r, i) => {
      out.push("", `### ${i + 1}. ${inline(r.name)} — ${label(r.state)}`, "");
      if (r.url) out.push(fence(`${r.method} ${r.url}`, "http"), "");
      if (r.error) out.push(`오류: ${inline(r.error)}`, "");
      for (const c of r.checks ?? [])
        out.push(
          `- ${c.pass ? "✅" : "❌"} ${inline(c.label)} (${inline(c.op)}) — 실제 ${json(c.actual)}${c.op === "exists" ? "" : ` / 기대 ${json(c.expected)}`}`,
        );
      for (const c of r.captured ?? [])
        out.push(
          `- 추출 ${inline(c.name)}: ${c.value === null ? "(값 숨김)" : inline(c.value)}`,
        );
      if (r.body)
        out.push(
          "",
          "<details><summary>응답 본문</summary>",
          "",
          fence(...pretty(r.body)),
          "",
          ...(r.bodyTruncated ? ["응답 일부만 포함했습니다.", ""] : []),
          "</details>",
        );
    });
  }
  if (tests) {
    out.push("", `## 테스트 코드 (${inline(tests.runner)})`, "");
    out.push(...summary(tests));
    if (tests.error) out.push(`- 오류: ${inline(tests.error)}`);
    const failed = tests.cases.filter((c) => c.state === "failed");
    if (failed.length) out.push("", "### 실패한 테스트");
    for (const c of failed) {
      out.push("", `- ${inline(c.file || c.package)} — ${inline(c.name)}`, "");
      if (c.message) out.push(fence(c.message));
    }
    out.push("", "<details><summary>전체 테스트 목록</summary>", "");
    out.push("| 상태 | 테스트 | 파일 | 시간 |", "|---|---|---|---|");
    for (const c of tests.cases)
      out.push(
        `| ${label(c.state)} | ${inline(c.name)} | ${inline(c.file || c.package)} | ${c.durationMs ?? 0} ms |`,
      );
    out.push("", "</details>");
  }
  out.push("", `내보낸 시각: ${exportedAt} · Pino Workbench`, "");
  return out.join("\n");
}
