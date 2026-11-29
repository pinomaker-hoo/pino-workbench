import { isDeepStrictEqual } from "node:util";
import {
  assert,
  interpolate,
  jsonPath,
  redact,
  redactObject,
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
      name: step.name || `Request ${index + 1}`,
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
        "Only HTTP(S) URLs without embedded credentials are allowed",
      );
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
            assert(bytes <= 1_048_576, "Response exceeds 1 MB");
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
      const staged = {};
      for (const [name, path] of Object.entries(step.captures ?? {})) {
        const v = jsonPath(json, path);
        assert(v !== undefined, `Capture not found: ${path}`);
        assert(
          ["string", "number", "boolean"].includes(typeof v),
          `Capture ${name} must be scalar`,
        );
        staged[name] = String(v);
        secrets.push(String(v));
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
              ? "HTTP status"
              : `${check.type} ${check.path}`,
          op,
          pass,
          expected: expected ?? null,
          actual: actual ?? null,
        });
      }
      result.body = redact(text, secrets).slice(0, 16000);
      result.bodyTruncated = text.length > 16000;
      result.captured = Object.keys(staged);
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
          ? "Request timed out"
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
