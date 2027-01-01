import { isDeepStrictEqual } from "node:util";
import {
  assert,
  interpolate,
  jsonPath,
  redact,
  redactObject,
  isSensitiveName,
  shouldMaskCapture,
} from "./model.mjs";
export async function runScenario(
  scenario,
  variables,
  { signal, onUpdate = () => {}, secretValues = [], fetcher = fetch } = {},
) {
  const vars = { ...variables },
    secrets = [...secretValues],
    results = [];
  for (const [index, step] of scenario.steps.entries()) {
    if (signal?.aborted) break;
    const started = performance.now();
    const result = {
      index,
      name: step.name || `요청 ${index + 1}`,
      state: "running",
      checks: [],
    };
    results.push(result);
    onUpdate(structuredClone(results));
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, step.timeoutMs ?? 15000);
    try {
      const url = new URL(interpolate(step.url, vars));
      assert(
        ["http:", "https:"].includes(url.protocol) &&
          !url.username &&
          !url.password,
        "계정 정보가 없는 HTTP(S) URL만 사용할 수 있습니다.",
      );
      const shown = new URL(url);
      for (const key of [...shown.searchParams.keys()])
        if (isSensitiveName(key)) shown.searchParams.set(key, "REDACTED");
      result.method = step.method;
      result.url = shown.href;
      const headers = Object.fromEntries(
        Object.entries(step.headers ?? {}).map(([k, v]) => [
          k,
          interpolate(v, vars),
        ]),
      );
      for (const [k, v] of Object.entries(headers))
        if (/authorization|cookie|api[-_]?key|token/i.test(k)) {
          secrets.push(v);
          if (/^Bearer /i.test(v)) secrets.push(v.slice(7));
        }
      const body = interpolate(step.body ?? "", vars);
      const response = await fetcher(url, {
        method: step.method,
        headers,
        body: ["GET", "HEAD"].includes(step.method)
          ? undefined
          : body || undefined,
        redirect: "manual",
        signal: controller.signal,
      });
      const reader = response.body?.getReader();
      let bytes = 0;
      const chunks = [];
      if (reader) {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.length;
            assert(bytes <= 1_048_576, "응답이 1 MB를 넘습니다.");
            chunks.push(Buffer.from(value));
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
      }
      const text = Buffer.concat(chunks).toString("utf8");
      let json;
      try {
        json = JSON.parse(text);
      } catch {}
      const staged = {},
        masked = new Set();
      for (const [name, path] of Object.entries(step.captures ?? {})) {
        const v = jsonPath(json, path);
        assert(
          v !== undefined,
          `응답에서 추출할 값을 찾을 수 없습니다: ${path}`,
        );
        assert(
          ["string", "number", "boolean"].includes(typeof v),
          `추출값 ${name}은(는) 문자열·숫자·불리언이어야 합니다.`,
        );
        staged[name] = String(v);
        if (shouldMaskCapture(name, path, v, step.captureMasks?.[name])) {
          masked.add(name);
          secrets.push(String(v));
        }
      }
      result.status = response.status;
      result.bytes = bytes;
      result.headers = Object.fromEntries(
        [...response.headers].map(([k, v]) => [
          k,
          /cookie|authorization|token|api-key/i.test(k)
            ? "[REDACTED]"
            : redact(v, secrets),
        ]),
      );
      for (const check of step.checks ?? []) {
        const actual =
          check.type === "status"
            ? response.status
            : check.type === "header"
              ? response.headers.get(check.path)
              : jsonPath(json, check.path);
        const expected =
          typeof check.value === "string"
            ? interpolate(check.value, vars)
            : check.value;
        const op = check.op ?? "equals";
        const pass =
          op === "exists"
            ? actual !== undefined && actual !== null
            : op === "contains"
              ? String(actual ?? "").includes(String(expected))
              : isDeepStrictEqual(actual, expected);
        result.checks.push({
          label:
            check.type === "status"
              ? "HTTP 상태"
              : `${check.type} ${check.path}`,
          op,
          pass,
          expected: expected ?? null,
          actual: actual ?? null,
        });
      }
      result.body = redact(text, secrets).slice(0, 16000);
      result.bodyTruncated = text.length > 16000;
      result.captured = Object.entries(staged).map(([name, value]) => ({
        name,
        value: masked.has(name) ? null : value.slice(0, 500),
      }));
      result.state = (
        result.checks.length
          ? result.checks.every((c) => c.pass)
          : response.status < 300
      )
        ? "passed"
        : "failed";
      if (result.state === "passed") Object.assign(vars, staged);
    } catch (error) {
      result.state = signal?.aborted ? "cancelled" : "failed";
      result.error = redact(
        controller.signal.aborted && !signal?.aborted
          ? "요청 제한 시간을 초과했습니다."
          : error.message,
        secrets,
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      result.durationMs = Math.round(performance.now() - started);
    }
    // Redact every string field, including assertions, before crossing into the panel.
    const safe = redactObject(result, secrets);
    for (const check of safe.checks) {
      for (const key of ["actual", "expected"]) {
        // redactObject only sees strings; a numeric secret must not leak here.
        if (
          typeof check[key] === "number" &&
          check.label !== "HTTP 상태" &&
          secrets.includes(String(check[key]))
        )
          check[key] = "[REDACTED]";
        const text = JSON.stringify(check[key]);
        if (text?.length > 2000)
          check[key] = text.slice(0, 2000) + "… [preview truncated]";
      }
    }
    results[index] = safe;
    onUpdate(structuredClone(results));
    if (safe.state !== "passed" && scenario.stopOnFailure !== false) break;
  }
  return results;
}
