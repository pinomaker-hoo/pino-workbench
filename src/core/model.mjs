// Large inputs are sent in chunks, so this is bounded by Orca's 1 MiB answer budget.
export const COLLECTION_LIMIT = 512 * 1024;
export const byteLength = (text) => new TextEncoder().encode(text).length;
export const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
export function assert(ok, message) {
  if (!ok) throw new Error(message);
}
export function record(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
export function pairs(v, label) {
  assert(record(v), `${label}: JSON 객체가 필요합니다.`);
  for (const [k, value] of Object.entries(v)) {
    assert(
      !["__proto__", "prototype", "constructor"].includes(k),
      `사용할 수 없는 이름입니다: ${k}`,
    );
    assert(
      typeof value === "string",
      `${label}.${k}: 값은 문자열이어야 합니다.`,
    );
  }
  return v;
}
export function validateCollection(c) {
  assert(record(c) && c.version === 1, "지원하지 않는 컬렉션 버전입니다.");
  assert(
    Array.isArray(c.scenarios) && c.scenarios.length <= 200,
    "시나리오는 최대 200개까지 저장할 수 있습니다.",
  );
  pairs(c.environments?.local ?? {}, "local");
  assert(
    record(c.environments) &&
      Object.keys(c.environments).length > 0 &&
      Object.keys(c.environments).length <= 100,
    "환경은 1~100개여야 합니다.",
  );
  for (const [name, vars] of Object.entries(c.environments)) {
    assert(
      /^[\w-]{1,64}$/.test(name) &&
        !["__proto__", "constructor", "prototype"].includes(name),
      "환경 이름이 올바르지 않습니다.",
    );
    pairs(vars, name);
  }
  const ids = new Set();
  for (const s of c.scenarios) {
    assert(
      typeof s.id === "string" && s.id && !ids.has(s.id),
      "시나리오 ID가 없거나 중복되었습니다.",
    );
    ids.add(s.id);
    assert(
      typeof s.name === "string" && s.name.trim(),
      "시나리오 이름을 입력하세요.",
    );
    assert(
      Array.isArray(s.steps) && s.steps.length > 0 && s.steps.length <= 100,
      "시나리오에는 요청이 1~100개 필요합니다.",
    );
    for (const step of s.steps) {
      assert(
        ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(
          step.method,
        ),
        "지원하지 않는 HTTP 메서드입니다.",
      );
      assert(
        typeof step.url === "string" && step.url,
        "요청 URL을 입력하세요.",
      );
      pairs(step.headers ?? {}, "headers");
      pairs(step.captures ?? {}, "captures");
      assert(
        Object.values(pairs(step.captureMasks ?? {}, "captureMasks")).every(
          (mode) => ["hide", "show"].includes(mode),
        ),
        "추출값 표시 설정은 hide 또는 show여야 합니다.",
      );
      assert(
        typeof (step.body ?? "") === "string",
        "본문은 텍스트여야 합니다.",
      );
      assert(
        Number.isInteger(step.timeoutMs ?? 15000) &&
          (step.timeoutMs ?? 15000) >= 100 &&
          (step.timeoutMs ?? 15000) <= 120000,
        "제한 시간은 100~120000 ms여야 합니다.",
      );
      assert(
        Array.isArray(step.checks ?? []),
        "검증은 JSON 배열이어야 합니다.",
      );
      for (const check of step.checks ?? []) {
        assert(
          ["status", "json", "header"].includes(check.type),
          "지원하지 않는 검증 유형입니다.",
        );
        assert(
          ["equals", "exists", "contains"].includes(check.op ?? "equals"),
          "지원하지 않는 검증 방식입니다.",
        );
        if (check.type !== "status")
          assert(typeof check.path === "string", "검증 경로를 입력하세요.");
      }
    }
  }
  assert(
    byteLength(JSON.stringify(c)) <= COLLECTION_LIMIT,
    "컬렉션이 512 KiB를 넘었습니다. 사용하지 않는 시나리오를 내보낸 뒤 삭제하세요.",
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
    assert(
      own(vars, key),
      `변수 {{${key}}}의 값이 없습니다. 환경변수를 설정하거나 앞 요청부터 실행하세요.`,
    );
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
    for (const encoded of [
      JSON.stringify(s).slice(1, -1),
      encodeURIComponent(s.replace(/[\ud800-\udfff]/gu, "\ufffd")),
    ])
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
const sensitive =
  /token|secret|passw|pwd|auth|session|cookie|jwt|credential|api[-_]?key|access|refresh|otp|\bpin\b/i;
export const isSensitiveName = (name) => sensitive.test(name);
// Short identifiers stay readable: masking "1" would corrupt every number in a response.
// Anything that could be a credential is masked unless the user explicitly chose "show".
export function shouldMaskCapture(name, path, value, mode) {
  if (mode) return mode === "hide";
  return (
    isSensitiveName(name) ||
    isSensitiveName(path) ||
    (typeof value === "string" && value.length >= 6)
  );
}
