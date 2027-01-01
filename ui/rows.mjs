// Key/value table over a JSON textarea. The textarea stays the single source of truth;
// rows that cannot be expressed as JSON keep their text and report an error instead.
import { esc } from "./html.mjs";

const option = (value, label, current) =>
  `<option value="${value}" ${value === current ? "selected" : ""}>${label}</option>`;
const field = (name, value, label, placeholder = "") =>
  `<input data-field="${name}" value="${esc(value)}" aria-label="${label}" placeholder="${esc(placeholder)}" spellcheck="false" />`;

// Strings that look like JSON keep their quotes, so "200" and 200 stay distinguishable.
export function showValue(value) {
  if (value === undefined) return "";
  if (typeof value !== "string") return JSON.stringify(value);
  try {
    JSON.parse(value);
    return JSON.stringify(value);
  } catch {
    return value;
  }
}
export function readValue(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const kinds = {
  headers: {
    add: "+ 헤더",
    empty: { key: "", value: "" },
    from: (json) =>
      Object.entries(json).map(([key, value]) => ({ key, value })),
    html: (r) =>
      field("key", r.key, "헤더 이름", "Authorization") +
      field("value", r.value, "헤더 값", "Bearer {{token}}"),
  },
  captures: {
    add: "+ 추출",
    empty: { key: "", value: "", mask: "" },
    from: (json, masks) =>
      Object.entries(json).map(([key, value]) => ({
        key,
        value,
        mask: masks[key] ?? "",
      })),
    html: (r) =>
      field("key", r.key, "변수 이름", "token") +
      field("value", r.value, "응답 경로", "$.accessToken") +
      `<select data-field="mask" aria-label="추출값 표시" title="자동: 토큰·비밀번호와 6자 이상 문자열을 숨깁니다.">${option("", "자동", r.mask)}${option("hide", "숨김", r.mask)}${option("show", "표시", r.mask)}</select>`,
  },
  checks: {
    add: "+ 검증",
    empty: { type: "json", path: "", op: "equals", value: "" },
    from: (json) =>
      json.map((check) => ({
        original: check,
        type: check.type,
        path: check.path ?? "",
        op: check.op ?? "equals",
        value: showValue(check.value),
      })),
    html: (r) =>
      `<select data-field="type" aria-label="검증 대상">${option("status", "상태 코드", r.type)}${option("json", "JSON", r.type)}${option("header", "헤더", r.type)}</select>` +
      (r.type === "status"
        ? ""
        : field(
            "path",
            r.path,
            "검증 경로",
            r.type === "json" ? "$.data.id" : "content-type",
          )) +
      `<select data-field="op" aria-label="검증 방식">${option("equals", "같음", r.op)}${option("contains", "포함", r.op)}${option("exists", "존재", r.op)}</select>` +
      (r.op === "exists" ? "" : field("value", r.value, "기대값", "200")),
  },
};

/** Returns { json, masks } or throws with the row's problem. */
export function rowsToJson(kind, rows) {
  if (kind === "checks")
    return {
      json: rows.map((r) => {
        // Untouched checks are saved exactly as they were, keeping Git diffs small.
        if (r.original && !r.changed) return r.original;
        const { path: _path, value: _value, ...rest } = r.original ?? {};
        if (r.type !== "status" && !r.path.trim())
          throw new Error("검증 경로를 입력하세요.");
        return {
          ...rest,
          type: r.type,
          ...(r.type === "status" ? {} : { path: r.path.trim() }),
          op: r.op,
          ...(r.op === "exists" ? {} : { value: readValue(r.value) }),
        };
      }),
    };
  const json = {},
    masks = {};
  for (const r of rows) {
    const key = r.key.trim();
    if (!key && !r.value) continue;
    if (!key) throw new Error("이름이 비어 있는 항목이 있습니다.");
    if (Object.hasOwn(json, key))
      throw new Error(`이름이 중복되었습니다: ${key}`);
    if (["__proto__", "constructor", "prototype"].includes(key))
      throw new Error(`사용할 수 없는 이름입니다: ${key}`);
    json[key] = r.value;
    if (r.mask) masks[key] = r.mask;
  }
  return { json, masks };
}

export function createRows({ kind, textarea, container, toggle, onChange }) {
  const spec = kinds[kind];
  let rows = [],
    masks = {},
    table = true,
    error = "";
  const message = document.createElement("p");
  message.className = "failed hint";
  message.setAttribute("role", "alert");
  function draw() {
    container.innerHTML =
      rows
        .map(
          (r, i) =>
            `<div class="kv-row ${kind}" data-row="${i}">${spec.html(r)}<button data-remove="${i}" class="subtle" aria-label="${i + 1}번째 항목 삭제">×</button></div>`,
        )
        .join("") + `<button data-add class="subtle">${spec.add}</button>`;
    container.append(message);
    message.textContent = error;
  }
  function show() {
    container.hidden = !table;
    textarea.hidden = table;
    toggle.textContent = table ? "JSON으로 편집" : "표로 편집";
  }
  function commit() {
    try {
      const result = rowsToJson(kind, rows);
      textarea.value = JSON.stringify(result.json, null, 2);
      masks = result.masks ?? {};
      error = "";
    } catch (e) {
      error = e.message;
    }
    message.textContent = error;
    onChange();
  }
  container.addEventListener("input", (e) => {
    const name = e.target.dataset.field,
      row = rows[e.target.closest("[data-row]")?.dataset.row];
    if (!name || !row) return;
    row[name] = e.target.value;
    row.changed = true;
    commit();
    if (["type", "op"].includes(name)) {
      const index = rows.indexOf(row);
      draw();
      container
        .querySelector(`[data-row="${index}"] [data-field="${name}"]`)
        ?.focus();
    }
  });
  container.addEventListener("click", (e) => {
    const remove = e.target.closest("[data-remove]");
    if (remove) rows.splice(Number(remove.dataset.remove), 1);
    else if (e.target.closest("[data-add]")) rows.push({ ...spec.empty });
    else return;
    // An empty new check row is incomplete; validate once the user types.
    if (remove) commit();
    draw();
    if (!remove)
      container.querySelector(`[data-row="${rows.length - 1}"] input`)?.focus();
  });
  const load = () => {
    rows = spec.from(JSON.parse(textarea.value), masks);
    error = "";
    draw();
  };
  toggle.addEventListener("click", () => {
    if (!table) {
      try {
        load();
      } catch {
        error = "";
        onChange("JSON 형식을 먼저 수정하세요. 입력한 내용은 그대로 있습니다.");
        return;
      }
      table = true;
    } else {
      if (error) return onChange(error);
      table = false;
    }
    show();
  });
  return {
    render(nextMasks = {}) {
      masks = { ...nextMasks };
      load();
      show();
    },
    /** Throws while the table holds something the JSON does not. */
    read(label) {
      if (table) {
        try {
          const result = rowsToJson(kind, rows);
          return { json: result.json, masks: result.masks ?? {} };
        } catch (e) {
          throw new Error(`${label}: ${e.message}`);
        }
      }
      let json;
      try {
        json = JSON.parse(textarea.value);
      } catch {
        throw new Error(`${label}: JSON 형식이 올바르지 않습니다.`);
      }
      return {
        json,
        masks: Object.fromEntries(
          Object.entries(masks).filter(([k]) => Object.hasOwn(json ?? {}, k)),
        ),
      };
    },
  };
}
