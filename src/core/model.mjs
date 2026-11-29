export const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
export function assert(ok, message) {
  if (!ok) throw new Error(message);
}
export function record(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
export function pairs(v, label) {
  assert(record(v), `${label}: JSON object required`);
  for (const [k, value] of Object.entries(v)) {
    assert(
      !["__proto__", "prototype", "constructor"].includes(k),
      `Invalid key: ${k}`,
    );
    assert(typeof value === "string", `${label}.${k}: string required`);
  }
  return v;
}
export function validateCollection(c) {
  assert(record(c) && c.version === 1, "Unsupported collection version");
  assert(
    Array.isArray(c.scenarios) && c.scenarios.length <= 200,
    "At most 200 scenarios",
  );
  pairs(c.environments?.local ?? {}, "local");
  assert(
    record(c.environments) &&
      Object.keys(c.environments).length > 0 &&
      Object.keys(c.environments).length <= 100,
    "1–100 environments required",
  );
  for (const [name, vars] of Object.entries(c.environments)) {
    assert(
      /^[\w-]{1,64}$/.test(name) &&
        !["__proto__", "constructor", "prototype"].includes(name),
      "Invalid environment name",
    );
    pairs(vars, name);
  }
  const ids = new Set();
  for (const s of c.scenarios) {
    assert(
      typeof s.id === "string" && s.id && !ids.has(s.id),
      "Unique scenario IDs required",
    );
    ids.add(s.id);
    assert(
      typeof s.name === "string" && s.name.trim(),
      "Scenario name required",
    );
    assert(
      Array.isArray(s.steps) && s.steps.length > 0 && s.steps.length <= 100,
      "Scenario needs 1–100 steps",
    );
    for (const step of s.steps) {
      assert(
        ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(
          step.method,
        ),
        "Invalid HTTP method",
      );
      assert(typeof step.url === "string" && step.url, "Request URL required");
      pairs(step.headers ?? {}, "headers");
      pairs(step.captures ?? {}, "captures");
      assert(typeof (step.body ?? "") === "string", "Body must be text");
      assert(
        Number.isInteger(step.timeoutMs ?? 15000) &&
          (step.timeoutMs ?? 15000) >= 100 &&
          (step.timeoutMs ?? 15000) <= 120000,
        "Timeout: 100–120000 ms",
      );
      assert(Array.isArray(step.checks ?? []), "Checks must be an array");
      for (const check of step.checks ?? []) {
        assert(
          ["status", "json", "header"].includes(check.type),
          "Unknown assertion",
        );
        assert(
          ["equals", "exists", "contains"].includes(check.op ?? "equals"),
          "Unknown assertion operator",
        );
        if (check.type !== "status")
          assert(typeof check.path === "string", "Assertion path required");
      }
    }
  }
  assert(
    new TextEncoder().encode(JSON.stringify(c)).length <= 40_960,
    "Collection exceeds 40 KiB; split into smaller project collections",
  );
  return c;
}
export function blankCollection() {
  return {
    version: 1,
    environments: { local: { baseUrl: "http://localhost:3000" } },
    scenarios: [],
  };
}
export function interpolate(text, vars) {
  return String(text).replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key) => {
    assert(own(vars, key), `Missing variable: ${key}`);
    return String(vars[key]);
  });
}
export function jsonPath(value, path) {
  if (path === "$" || path === "") return value;
  const parts = String(path)
    .replace(/^\$\.?/, "")
    .replace(/\[(\d+)\]/g, ".$1")
    .split(".");
  for (const key of parts) {
    if (value == null || !own(Object(value), key)) return undefined;
    value = value[key];
  }
  return value;
}
export function redact(value, secrets) {
  let text = typeof value === "string" ? value : JSON.stringify(value);
  for (const s of [
    ...new Set(secrets.filter((x) => typeof x === "string" && x.length)),
  ].sort((a, b) => b.length - a.length)) {
    text = text.split(s).join("[REDACTED]");
    const encoded = JSON.stringify(s).slice(1, -1);
    if (encoded !== s) text = text.split(encoded).join("[REDACTED]");
  }
  return text;
}
export function redactObject(value, secrets) {
  if (typeof value === "string") return redact(value, secrets);
  if (Array.isArray(value)) return value.map((v) => redactObject(v, secrets));
  if (record(value))
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, redactObject(v, secrets)]),
    );
  return value;
}
