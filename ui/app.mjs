import {
  serializeScenario,
  parseScenario,
  appendScenario,
  scenarioFilename,
} from "../src/core/scenario-file.mjs";
import {
  blankCollection,
  validateCollection,
  pairs,
  byteLength,
  COLLECTION_LIMIT,
} from "../src/core/model.mjs";
import {
  serializeReport,
  markdownReport,
  scopeLabel,
} from "../src/core/report-file.mjs";
import { createRows } from "./rows.mjs";
import { esc } from "./html.mjs";
const $ = (id) => document.getElementById(id);
const state = {
  collection: blankCollection(),
  revision: null,
  root: null,
  scenario: 0,
  step: 0,
  environment: "local",
  dirty: false,
  files: [],
  selected: null,
  job: null,
  lastTests: null,
  secretKeys: [],
  tab: "api",
  busy: 0,
  running: false,
  expanded: new Map(),
};
const html = (id, value) => {
  // Polling redraws twice a second; untouched markup keeps focus and opened details.
  if ($(id).__html === value) return false;
  $(id).__html = value;
  $(id).innerHTML = value;
  return true;
};
const statusNames = {
  passed: "통과",
  failed: "실패",
  skipped: "건너뜀",
  running: "실행 중",
  cancelled: "중지",
};
const request = (name, input) => {
  if (!window.orca?.plugin?.request)
    throw new Error("Orca 1.4.274 이상에서 플러그인을 열어주세요.");
  return window.orca.plugin.request(name, input, { timeoutMs: 30000 });
};
async function rpc(name, input = {}) {
  const full =
    state.root && !name.startsWith("project.")
      ? { root: state.root, ...input }
      : input;
  const text = JSON.stringify(full);
  if (byteLength(text) < 48000) return request(name, full);
  // Orca caps one request at 64 KiB, so larger inputs travel in ordered chunks.
  const id = crypto.randomUUID(),
    parts = [];
  for (let i = 0; i < text.length; ) {
    let end = Math.min(text.length, i + 14000);
    if (/[\ud800-\udbff]/.test(text[end - 1])) end--;
    parts.push(text.slice(i, end));
    i = end;
  }
  for (const [index, part] of parts.entries())
    await request("payload.put", {
      id,
      index,
      total: parts.length,
      text: part,
    });
  return request(name, { payload: id, root: state.root });
}
let noticeTimer;
function notice(message, error = false) {
  clearTimeout(noticeTimer);
  $("notice").hidden = !message;
  $("notice-text").textContent = message;
  $("notice").classList.toggle("error", error);
  if (message && !error) noticeTimer = setTimeout(() => notice(""), 8000);
}
function ask(message, action = "확인") {
  return new Promise((resolve) => {
    const dialog = $("confirm-dialog");
    $("confirm-text").textContent = message;
    $("confirm-ok").textContent = action;
    let answer = false;
    $("confirm-ok").onclick = () => {
      answer = true;
      dialog.close();
    };
    $("confirm-cancel").onclick = () => dialog.close();
    dialog.onclose = () => resolve(answer);
    dialog.showModal();
    $("confirm-cancel").focus();
  });
}
const needsProject = new Set([
  "add-scenario",
  "save",
  "save-env",
  "save-secret",
  "add-environment",
  "delete-environment",
  "discover",
  "run-all",
  "rerun-failed",
  "import-scenario",
  "import",
  "export",
]);
const needsScenario = new Set([
  "scenario",
  "delete-scenario",
  "export-scenario",
  "export-report",
  "add-step",
  "send",
  "run-until",
  "run-scenario",
]);
function updateControls() {
  const locked = state.busy > 0 || state.running;
  for (const el of document.querySelectorAll("button,input,select,textarea")) {
    if (
      el.dataset.tab ||
      el.closest("dialog") ||
      ["cancel", "test-filter", "notice-close"].includes(el.id)
    )
      continue;
    el.disabled =
      locked ||
      el.dataset.done === "true" ||
      (needsProject.has(el.id) && !state.root) ||
      (needsScenario.has(el.id) && (!state.root || !scenario())) ||
      (el.id === "delete-step" && scenario()?.steps.length < 2) ||
      (el.id === "step-up" && state.step === 0) ||
      (el.id === "step-down" &&
        state.step === (scenario()?.steps.length ?? 0) - 1) ||
      (el.id === "secret-shared" && !state.canShare);
  }
  $("cancel").hidden = !state.running;
  $("export-results").hidden = !["passed", "failed", "cancelled"].includes(
    state.job?.state,
  );
}
function dirty() {
  state.dirty = true;
  $("save-state").textContent = "저장하지 않은 변경사항";
}
function bind(id, event, fn, busyText) {
  const el = $(id);
  el.addEventListener(event, async (e) => {
    const label = el.textContent;
    try {
      if (busyText) {
        state.busy++;
        el.textContent = busyText;
        el.setAttribute("aria-busy", "true");
        updateControls();
      }
      await fn(e);
    } catch (error) {
      notice(error.message, true);
    } finally {
      if (busyText) {
        state.busy--;
        el.textContent = label;
        el.removeAttribute("aria-busy");
        updateControls();
        if (document.activeElement === document.body && el.offsetParent)
          el.focus();
      }
    }
  });
}
const editors = Object.fromEntries(
  ["headers", "captures", "checks"].map((kind) => [
    kind,
    createRows({
      kind,
      textarea: $(kind),
      container: $(kind + "-rows"),
      toggle: $(kind + "-toggle"),
      onChange: (problem) => (problem ? notice(problem, true) : dirty()),
    }),
  ]),
);
function readVariables() {
  let vars;
  try {
    vars = JSON.parse($("variables").value);
  } catch {
    throw new Error("환경변수: JSON 형식이 올바르지 않습니다.");
  }
  return pairs(vars, "환경변수");
}
const scenario = () => state.collection.scenarios[state.scenario];
function readDraft() {
  if (scenario()) {
    const s = scenario(),
      step = s.steps[state.step];
    const { json: headers } = editors.headers.read("Headers"),
      { json: captures, masks } = editors.captures.read("응답 추출"),
      { json: checks } = editors.checks.read("검증");
    const { captureMasks: _, ...rest } = step;
    const next = {
      ...rest,
      ...(Object.keys(masks).length ? { captureMasks: masks } : {}),
      name: $("request-name").value,
      method: $("method").value,
      url: $("url").value,
      headers,
      body: $("body").value,
      captures,
      checks,
      timeoutMs: Number($("timeout").value),
    };
    const draft = structuredClone(state.collection);
    draft.scenarios[state.scenario] = {
      ...s,
      name: $("scenario-name").value,
      stopOnFailure: $("stop-on-failure").checked,
      steps: s.steps.map((v, i) => (i === state.step ? next : v)),
    };
    validateCollection(draft);
    state.collection = draft;
  }
  state.collection.environments[state.environment] = readVariables();
}
function renderCapacity() {
  const used = byteLength(JSON.stringify(state.collection)),
    ratio = used / COLLECTION_LIMIT;
  $("capacity").textContent = state.root
    ? `컬렉션 ${Math.ceil(used / 1024)} / ${COLLECTION_LIMIT / 1024} KiB`
    : "";
  $("capacity").className = ratio > 0.8 ? "failed" : "";
}
function renderEnvironments() {
  $("environment").innerHTML = Object.keys(state.collection.environments)
    .map((n) => `<option>${esc(n)}</option>`)
    .join("");
  $("environment").value = state.environment;
  $("variables").value = JSON.stringify(
    state.collection.environments[state.environment] ?? {},
    null,
    2,
  );
}
function renderApi() {
  $("scenario").innerHTML = state.collection.scenarios
    .map((s, i) => `<option value="${i}">${esc(s.name)}</option>`)
    .join("");
  $("scenario").value = state.scenario;
  const s = scenario();
  renderCapacity();
  $("empty-action").textContent = state.root
    ? "+ 첫 시나리오 만들기"
    : "현재 프로젝트 연결";
  $("api-empty").hidden = !!s;
  $("request-editor").hidden = !s;
  $("steps").innerHTML = s
    ? s.steps
        .map(
          (step, i) =>
            `<button data-step="${i}" class="${i === state.step ? "active" : ""}"><span class="method">${esc(step.method)}</span><span>${i + 1}. ${esc(step.name || "Request")}</span></button>`,
        )
        .join("")
    : "";
  if (!s) return updateControls();
  const step = s.steps[state.step];
  $("scenario-name").value = s.name;
  $("stop-on-failure").checked = s.stopOnFailure !== false;
  for (const [id, value] of Object.entries({
    "request-name": step.name ?? "",
    method: step.method,
    url: step.url,
    headers: JSON.stringify(step.headers ?? {}, null, 2),
    body: step.body ?? "",
    captures: JSON.stringify(step.captures ?? {}, null, 2),
    checks: JSON.stringify(step.checks ?? [], null, 2),
    timeout: step.timeoutMs ?? 15000,
  }))
    $(id).value = value;
  editors.headers.render();
  editors.captures.render(step.captureMasks);
  editors.checks.render();
  updateControls();
}
const newStep = () => ({
  name: "새 요청",
  method: "GET",
  url: "{{baseUrl}}/health",
  headers: {},
  body: "",
  captures: {},
  checks: [{ type: "status", op: "equals", value: 200 }],
  timeoutMs: 15000,
});
function renderSecrets({ items, canShare }) {
  state.canShare = canShare;
  $("secret-shared").checked = canShare;
  $("secret-list").innerHTML = items
    .map(
      (item) =>
        `<div class="secret"><code>${esc(item.key)}</code><span class="badge">${item.shared ? "저장소 공유" : "이 폴더"}</span><span class="hint">${item.overridden ? "이 폴더 값 사용 중" : "••••••••"}</span>${canShare && !item.shared ? `<button data-share="${esc(item.key)}">공유로 전환</button>` : ""}<button data-secret="${esc(item.key)}" data-shared="${item.shared}">삭제</button></div>`,
    )
    .join("");
  state.secrets = items;
  updateControls();
}
async function refreshSecrets() {
  if (!state.root) return;
  renderSecrets(await rpc("secrets.list", { environment: state.environment }));
}
function projectForm(open) {
  $("project-form").hidden = !open;
  $("change-project").setAttribute("aria-expanded", String(open));
  $("change-project").textContent = open ? "접기" : "변경";
}
// Orca tells the panel which workspace is focused; the worker resolves its folder.
let lastWorkspace = "";
async function checkWorkspace() {
  const { workspace } = await rpc("project.context");
  const different =
    !!state.root && !!workspace && !inFolder(state.root, workspace.path);
  $("workspace-notice").hidden = !different;
  if (different)
    $("workspace-text").textContent =
      `Orca는 ${folderName(workspace.path)} 작업 중이지만 Pino는 ${folderName(state.root)}에 연결되어 있습니다.`;
}
const folderName = (folder) => folder.split(/[\\/]/).filter(Boolean).pop();
const inFolder = (child, parent) =>
  child === parent ||
  child.startsWith(parent + "/") ||
  child.startsWith(parent + "\\");
async function setProject(data) {
  if (!data) return;
  if (!data.root) {
    $("root").value = "";
    throw new Error(
      `이전 프로젝트 폴더를 찾을 수 없습니다: ${data.unavailable}. 삭제된 워크트리라면 현재 프로젝트를 연결하세요.${data.reason ? ` (${data.reason})` : ""}`,
    );
  }
  Object.assign(state, {
    root: data.root,
    collection: data.collection,
    revision: data.revision,
    expanded: new Map(),
    scenario: 0,
    step: 0,
    dirty: false,
    files: [],
    selected: null,
    lastTests: null,
    job: null,
  });
  state.environment = Object.keys(state.collection.environments)[0] || "local";
  history.clear();
  $("root").value = state.root;
  $("connection").textContent = "연결됨";
  $("connection").className = "badge passed";
  $("project-summary").hidden = false;
  $("project-name").textContent = folderName(state.root);
  $("project-path").textContent = state.root;
  projectForm(false);
  $("save-state").textContent = "저장됨";
  renderApi();
  renderEnvironments();
  renderTree();
  $("test-detail").innerHTML =
    '<div class="empty">테스트를 탐색하거나 실행하세요.</div>';
  html("summary", "");
  html(
    "result-content",
    '<div class="empty">실행 결과가 여기에 표시됩니다.</div>',
  );
  $("run-state").textContent = "대기";
  $("run-state").className = "badge";
  await refreshSecrets();
  notice(
    data.replaced
      ? `이전 프로젝트(${folderName(data.replaced)})가 삭제되어 현재 작업 중인 ${folderName(state.root)}에 연결했습니다.`
      : "프로젝트를 연결했습니다.",
  );
  await checkWorkspace().catch(() => {});
}
async function confirmDiscard() {
  return (
    !state.dirty || ask("저장하지 않은 변경사항을 버릴까요?", "변경사항 버리기")
  );
}
async function save() {
  readDraft();
  if (!state.root) throw new Error("먼저 프로젝트를 연결하세요.");
  const result = await rpc("collection.save", {
    collection: state.collection,
    revision: state.revision,
  });
  state.revision = result.revision;
  state.dirty = false;
  $("save-state").textContent = "저장됨";
  renderApi();
  notice(".pino/collection.json에 저장했습니다. 비밀값은 포함하지 않습니다.");
}
bind(
  "open-project",
  "click",
  async () => {
    if (await confirmDiscard())
      await setProject(await rpc("project.open", { path: $("root").value }));
  },
  "연결 중…",
);
const connectActive = async () => {
  if (await confirmDiscard()) await setProject(await rpc("project.active"));
};
bind("active-project", "click", connectActive, "연결 중…");
bind("switch-workspace", "click", connectActive, "전환 중…");
bind("change-project", "click", () => projectForm($("project-form").hidden));
bind("notice-close", "click", () => notice(""));
bind("empty-action", "click", () =>
  state.root ? addScenario() : connectActive(),
);
// Menu: close after choosing, on Escape and on an outside click.
$("file-menu").addEventListener("click", (e) => {
  if (e.target.closest("button")) $("file-menu").open = false;
});
$("file-menu").addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  $("file-menu").open = false;
  $("file-menu").querySelector("summary").focus();
});
document.addEventListener("click", (e) => {
  if (!e.target.closest("#file-menu")) $("file-menu").open = false;
});
for (const b of document.querySelectorAll("[data-tab]"))
  b.addEventListener("click", () => {
    state.tab = b.dataset.tab;
    for (const tab of document.querySelectorAll("[data-tab]"))
      tab.classList.toggle("active", tab === b);
    for (const id of ["api", "tests", "environments"])
      $(id).hidden = id !== state.tab;
  });
for (const id of [
  "scenario-name",
  "request-name",
  "method",
  "url",
  "headers",
  "body",
  "captures",
  "checks",
  "timeout",
  "stop-on-failure",
  "variables",
])
  bind(id, "input", dirty);
bind("scenario", "change", () => {
  const next = Number($("scenario").value);
  try {
    readDraft();
    state.scenario = next;
    state.step = 0;
    renderApi();
  } catch (e) {
    $("scenario").value = state.scenario;
    throw e;
  }
});
bind("steps", "click", (e) => {
  const b = e.target.closest("[data-step]");
  if (b) {
    readDraft();
    state.step = Number(b.dataset.step);
    renderApi();
  }
});
bind("add-scenario", "click", addScenario);
function addScenario() {
  readDraft();
  state.collection.scenarios.push({
    id: crypto.randomUUID(),
    name: "새 시나리오",
    stopOnFailure: true,
    steps: [newStep()],
  });
  state.scenario = state.collection.scenarios.length - 1;
  state.step = 0;
  dirty();
  renderApi();
}
bind("delete-scenario", "click", async () => {
  if (
    scenario() &&
    (await ask(`“${scenario().name}” 시나리오를 삭제할까요?`, "삭제"))
  ) {
    state.collection.scenarios.splice(state.scenario, 1);
    state.scenario = 0;
    state.step = 0;
    dirty();
    renderApi();
  }
});
bind("add-step", "click", () => {
  readDraft();
  if (!scenario()) throw new Error("시나리오를 먼저 만드세요.");
  scenario().steps.push(newStep());
  state.step = scenario().steps.length - 1;
  dirty();
  renderApi();
});
bind("delete-step", "click", () => {
  if (scenario()?.steps.length > 1) {
    // The removed request may be invalid, so keep only the scenario-level edits.
    scenario().name = $("scenario-name").value.trim() || scenario().name;
    scenario().stopOnFailure = $("stop-on-failure").checked;
    scenario().steps.splice(state.step, 1);
    state.step = Math.min(state.step, scenario().steps.length - 1);
    dirty();
    renderApi();
  } else notice("시나리오에는 요청이 하나 이상 필요합니다.");
});
for (const [id, delta] of [
  ["step-up", -1],
  ["step-down", 1],
])
  bind(id, "click", () => {
    readDraft();
    const steps = scenario().steps,
      next = state.step + delta;
    if (next >= 0 && next < steps.length) {
      [steps[next], steps[state.step]] = [steps[state.step], steps[next]];
      state.step = next;
      dirty();
      renderApi();
    }
  });
bind("save", "click", save, "저장 중…");
bind("save-env", "click", save, "저장 중…");
bind("environment", "change", async () => {
  const next = $("environment").value;
  try {
    readDraft();
    state.environment = next;
    renderEnvironments();
    await refreshSecrets();
  } catch (e) {
    $("environment").value = state.environment;
    throw e;
  }
});
bind("add-environment", "click", async () => {
  readDraft();
  const name = $("new-environment").value.trim();
  if (
    !/^[\w-]{1,64}$/.test(name) ||
    Object.hasOwn(state.collection.environments, name) ||
    ["__proto__", "prototype", "constructor"].includes(name)
  )
    throw new Error(
      "중복되지 않는 영문·숫자·밑줄·하이픈 환경 이름을 입력하세요.",
    );
  state.collection.environments[name] = {};
  state.environment = name;
  dirty();
  renderEnvironments();
  await refreshSecrets();
});
bind("delete-environment", "click", async () => {
  if (Object.keys(state.collection.environments).length < 2)
    throw new Error("환경은 하나 이상 필요합니다.");
  if (
    !(await ask(
      "이 환경의 공유 변수를 삭제할까요? 로컬 비밀값은 개별 삭제할 수 있습니다.",
      "환경 삭제",
    ))
  )
    return;
  delete state.collection.environments[state.environment];
  state.environment = Object.keys(state.collection.environments)[0];
  dirty();
  renderEnvironments();
  await refreshSecrets();
});
bind("save-secret", "click", async () => {
  const shared = $("secret-shared").checked;
  renderSecrets(
    await rpc("secrets.set", {
      environment: state.environment,
      key: $("secret-key").value.trim(),
      value: $("secret-value").value,
      shared,
    }),
  );
  $("secret-value").value = "";
  notice(
    shared
      ? "비밀값을 암호화해 저장했습니다. 같은 저장소의 모든 워크트리에서 사용합니다."
      : "비밀값을 암호화해 저장했습니다.",
  );
});
bind("secret-list", "click", async (e) => {
  const share = e.target.closest("[data-share]"),
    remove = e.target.closest("[data-secret]");
  if (share) {
    const key = share.dataset.share;
    if (
      state.secrets.some((s) => s.shared && s.key === key) &&
      !(await ask(
        `이미 공유 중인 ${key} 값을 이 폴더의 값으로 바꿀까요?`,
        "바꾸기",
      ))
    )
      return;
    renderSecrets(
      await rpc("secrets.share", { environment: state.environment, key }),
    );
    notice(`${key}을(를) 같은 저장소의 워크트리와 공유합니다.`);
  } else if (remove) {
    const shared = remove.dataset.shared === "true",
      key = remove.dataset.secret;
    if (
      !(await ask(
        shared
          ? `${key}을(를) 삭제하면 같은 저장소의 모든 워크트리에서 사라집니다. 삭제할까요?`
          : `비밀값 ${key}을(를) 삭제할까요?`,
        "삭제",
      ))
    )
      return;
    renderSecrets(
      await rpc("secrets.set", {
        environment: state.environment,
        key,
        value: "",
        remove: true,
        shared,
      }),
    );
  }
});
bind("import-scenario", "click", () => $("scenario-file").click());
bind("scenario-file", "change", async () => {
  const input = $("scenario-file"),
    file = input.files[0];
  if (!file) return;
  try {
    if (file.size > 2_000_000)
      throw new Error("최대 2 MB까지 가져올 수 있습니다.");
    const imported = parseScenario(await file.text());
    readDraft();
    state.collection = appendScenario(
      state.collection,
      imported,
      crypto.randomUUID(),
    );
    state.scenario = state.collection.scenarios.length - 1;
    state.step = 0;
    dirty();
    renderApi();
    notice(
      `“${imported.name}” 시나리오를 추가했습니다. 저장을 눌러 프로젝트에 반영하세요. 환경변수는 현재 환경에서 설정하세요.`,
    );
  } finally {
    input.value = "";
  }
});
bind("export-scenario", "click", async () => {
  if (!scenario()) throw new Error("내보낼 시나리오를 먼저 선택하세요.");
  readDraft();
  const data = serializeScenario(scenario());
  if (!window.orca?.files?.saveAs)
    throw new Error("Orca 데스크탑에서 내보내기를 사용하세요.");
  const result = await window.orca.files.saveAs({
    suggestedName: scenarioFilename(scenario().name),
    mimeType: "application/json",
    data,
  });
  notice(
    result.status === "saved"
      ? "시나리오를 내보냈습니다. 환경변수 값과 로컬 비밀값은 포함하지 않습니다."
      : "내보내기를 취소했습니다.",
  );
});
bind("import", "click", () => {
  $("import-file").click();
});
bind("import-file", "change", async () => {
  const file = $("import-file").files[0];
  if (!file) return;
  try {
    if (file.size > 2_000_000)
      throw new Error("최대 2 MB까지 가져올 수 있습니다.");
    let parsed;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      throw new Error("JSON 파일이 아니거나 내용이 손상되었습니다.");
    }
    const c = validateCollection(parsed);
    if (!(await confirmDiscard())) return;
    state.collection = c;
    state.scenario = 0;
    state.step = 0;
    state.environment = Object.keys(c.environments)[0];
    dirty();
    renderApi();
    renderEnvironments();
    await refreshSecrets();
    notice("가져왔습니다. 저장을 눌러 프로젝트에 반영하세요.");
  } finally {
    $("import-file").value = "";
  }
});
bind("export", "click", async () => {
  readDraft();
  const data = JSON.stringify(validateCollection(state.collection), null, 2);
  if (!window.orca?.files?.saveAs)
    throw new Error("Orca 데스크탑에서 내보내기를 사용하세요.");
  const result = await window.orca.files.saveAs({
    suggestedName: "pino-collection.json",
    mimeType: "application/json",
    data,
  });
  notice(
    result.status === "saved" ? "내보냈습니다." : "내보내기를 취소했습니다.",
  );
});
// --- Scenario + results export ---
const exporting = { token: 0, data: null };
// Finished runs are also kept here (memory only): Orca may stop the idle worker.
const KEEP_RUNS = { api: 20, tests: 1 };
const history = new Map();
async function remember(id, root) {
  const data = await fetchRun(id);
  if (root !== state.root) return;
  history.set(id, data);
  const kind = (d) => (d.scenario ? "api" : "tests");
  const same = [...history].filter(([, d]) => kind(d) === kind(data));
  for (const [old] of same.slice(0, -KEEP_RUNS[kind(data)]))
    history.delete(old);
}
function runText(run) {
  const c = run.counts;
  return `${new Date(run.startedAt).toLocaleTimeString("ko-KR")} · ${scopeLabel(run.scope)} · ${statusNames[run.state]} (통과 ${c.passed}, 실패 ${c.failed}) · ${run.environment}`;
}
async function openExport(includeTests) {
  const known = await rpc("run.list").catch(() => []);
  const runs = [
      ...known,
      ...[...history]
        .filter(([id]) => !known.some((r) => r.id === id))
        .map(([id, d]) => ({
          ...d.run,
          id,
          kind: d.scenario ? "api" : "tests",
          scenarioId: d.scenario?.id,
        })),
    ].sort((a, b) => b.startedAt - a.startedAt),
    api = runs.filter(
      (r) => r.kind === "api" && r.scenarioId === scenario()?.id,
    ),
    tests = runs.find((r) => r.kind === "tests");
  if (!api.length && !tests)
    throw new Error("내보낼 실행 기록이 없습니다. 시나리오를 먼저 실행하세요.");
  $("export-run").innerHTML =
    api
      .map((r) => `<option value="${esc(r.id)}">${esc(runText(r))}</option>`)
      .join("") +
    `<option value="">${api.length ? "포함하지 않음" : "이 시나리오의 실행 기록 없음"}</option>`;
  // A later single-request check should not displace the last complete run.
  $("export-run").value =
    (api.find((r) => r.scope.type === "all") ?? api[0])?.id ?? "";
  $("export-tests").dataset.id = tests?.id ?? "";
  $("export-tests").checked = !!tests && (includeTests || !api.length);
  $("export-tests-label").hidden = !tests;
  $("export-tests-text").textContent = tests
    ? `최근 테스트 코드 결과 포함 (${tests.runner} · 통과 ${tests.counts.passed}, 실패 ${tests.counts.failed})`
    : "";
  $("export-dialog").showModal();
  await prepareExport();
}
async function fetchRun(id) {
  if (history.has(id)) return history.get(id);
  const first = await rpc("run.export", { id });
  const rows = [...first.rows];
  for (let next = first.next; next !== null; ) {
    const page = await rpc("run.export", { id, offset: next });
    rows.push(...page.rows);
    next = page.next;
  }
  return { ...first, rows };
}
// Loaded before the click: Orca's save dialog requires a fresh user gesture.
async function prepareExport() {
  const token = ++exporting.token,
    runId = $("export-run").value,
    testsId = $("export-tests").checked ? $("export-tests").dataset.id : "";
  exporting.data = null;
  $("export-save").disabled = true;
  if (!runId && !testsId) {
    $("export-note").textContent = "내보낼 실행 기록을 선택하세요.";
    return;
  }
  $("export-note").textContent = "결과를 준비하고 있습니다…";
  try {
    const api = runId ? await fetchRun(runId) : null,
      tests = testsId ? await fetchRun(testsId) : null;
    if (token !== exporting.token) return;
    exporting.data = {
      scenario: api?.scenario ?? null,
      run: api ? { ...api.run, results: api.rows } : null,
      tests: tests ? { ...tests.run, cases: tests.rows } : null,
      exportedAt: new Date().toISOString(),
    };
    $("export-note").textContent = api
      ? "실행 당시의 시나리오와 결과를 담습니다. 비밀값은 가려지지만, 응답 본문과 요청에 직접 적은 값은 포함될 수 있으니 공유 전에 확인하세요."
      : "비밀값은 가려집니다. 테스트 실패 메시지는 공유 전에 확인하세요.";
    $("export-save").disabled = false;
  } catch (e) {
    if (token === exporting.token) $("export-note").textContent = e.message;
  }
}
bind("export-report", "click", () => openExport(false));
bind("export-results", "click", () => openExport(state.job?.kind === "tests"));
bind("export-run", "change", prepareExport);
bind("export-tests", "change", prepareExport);
bind("export-cancel", "click", () => $("export-dialog").close());
bind("export-save", "click", async () => {
  const data = exporting.data;
  if (!data) return;
  const markdown = $("export-format").value === "markdown";
  try {
    if (!window.orca?.files?.saveAs)
      throw new Error("Orca 데스크탑에서 내보내기를 사용하세요.");
    const result = await window.orca.files.saveAs({
      suggestedName: scenarioFilename(
        data.scenario?.name ?? "test-results",
        markdown ? "report.md" : "report.json",
      ),
      mimeType: markdown ? "text/markdown" : "application/json",
      data: markdown ? markdownReport(data) : serializeReport(data),
    });
    $("export-dialog").close();
    notice(
      result.status === "saved"
        ? "실행 결과를 내보냈습니다."
        : "내보내기를 취소했습니다.",
    );
  } catch (e) {
    // The page notice is behind the modal, so report inside it.
    $("export-note").textContent = e.message;
  }
});

function setRunning(running) {
  state.running = running;
  updateControls();
}
async function start(input) {
  readDraft();
  if (!state.root) throw new Error("먼저 프로젝트를 연결하세요.");
  setRunning(true);
  notice("");
  try {
    const { id } = await rpc("run.start", {
      ...input,
      // Only what this run needs; the rest of the collection stays in the panel.
      collection: {
        version: 1,
        environments: {
          [state.environment]: state.collection.environments[state.environment],
        },
        scenarios: input.kind === "api" ? [scenario()] : [],
      },
      environment: state.environment,
    });
    state.job = { id, state: "running", kind: input.kind };
    await poll();
  } catch (e) {
    setRunning(false);
    throw e;
  }
}
let pollFailures = 0;
async function poll() {
  const id = state.job.id;
  let job;
  try {
    job = await rpc("run.status", { id });
    pollFailures = 0;
  } catch (e) {
    if (++pollFailures < 5) {
      notice(
        `실행 상태를 확인하지 못했습니다. 다시 시도합니다. ${e.message}`,
        true,
      );
      setTimeout(poll, 2000);
      return;
    }
    pollFailures = 0;
    state.job = null;
    setRunning(false);
    notice(
      `실행 상태를 확인할 수 없어 화면 잠금을 풀었습니다. 패널을 다시 열면 진행 중인 실행에 다시 연결합니다. ${e.message}`,
      true,
    );
    return;
  }
  if (job.state === "expired") {
    state.job = null;
    $("run-state").textContent = "중단됨";
    $("run-state").className = "badge cancelled";
    setRunning(false);
    notice(
      "Orca가 플러그인을 다시 시작해 실행이 중단되었습니다. 다시 실행하세요.",
      true,
    );
    return;
  }
  state.job = job;
  if (job.kind === "tests") state.lastTests = job;
  renderResults(job);
  if (job.kind === "tests") renderTree();
  if (job.state === "running") {
    setTimeout(poll, 500);
    return;
  }
  setRunning(false);
  remember(id, state.root).catch(() => {});
  if (job.error) notice(job.error, true);
  if (job.kind === "tests" && state.selected) {
    const c = job.cases.find(
      (c) =>
        c.file === state.selected.file &&
        (c.name === state.selected.name || c.title === state.selected.name),
    );
    if (c)
      await selectTest(c.file, c.name, c.line || 1, true).catch((e) =>
        notice(e.message, true),
      );
  }
}
bind("send", "click", () =>
  start({ kind: "api", scenarioId: scenario()?.id, stepIndex: state.step }),
);
bind("run-until", "click", () =>
  start({ kind: "api", scenarioId: scenario()?.id, untilIndex: state.step }),
);
bind("run-scenario", "click", () =>
  start({ kind: "api", scenarioId: scenario()?.id }),
);
bind("cancel", "click", async () => {
  if (state.job) await rpc("run.cancel", { id: state.job.id });
});
const testOptions = () => ({
  kind: "tests",
  runner: $("runner").value,
  coverage: $("coverage").checked,
  timeoutMs: Number($("test-timeout").value),
});
bind("run-all", "click", () => start(testOptions()));
bind("rerun-failed", "click", () => {
  const failed =
    state.lastTests?.cases.filter(
      (c) =>
        c.state === "failed" && c.file && c.name !== "Suite initialization",
    ) ?? [];
  if (!failed.length)
    throw new Error(
      "재실행할 실패 케이스가 없습니다. 초기화·컴파일 오류는 전체 실행으로 확인하세요.",
    );
  return start({
    ...testOptions(),
    targets: failed.map((c) => ({ file: c.file, name: c.name, exact: true })),
  });
});
bind(
  "discover",
  "click",
  async () => {
    const files = [],
      runner = $("runner").value;
    for (let offset = 0; offset !== null; ) {
      const page = await rpc("tests.discover", { runner, offset });
      files.push(...page.files);
      offset = page.next;
    }
    state.files = files.map(({ file, cases }) => ({
      file,
      cases: cases.map(([name, line]) => ({ name, line, estimated: true })),
    }));
    renderTree();
    notice(
      `테스트 파일 ${files.length}개, 케이스 후보 ${files.reduce((sum, f) => sum + f.cases.length, 0)}개를 찾았습니다.`,
    );
  },
  "탐색 중…",
);
bind("runner", "change", () => {
  state.files = [];
  state.lastTests = null;
  state.selected = null;
  renderTree();
  $("test-detail").innerHTML =
    '<div class="empty">선택한 러너로 테스트를 탐색하세요.</div>';
});
bind("test-filter", "input", renderTree);
const TREE_LIMIT = 400;
function renderTree() {
  const query = $("test-filter").value.trim().toLowerCase();
  const byFile = new Map(
    state.files.map((f) => [
      f.file,
      f.cases.map((c) => ({ ...c, file: f.file, state: "discovered" })),
    ]),
  );
  const actual = Map.groupBy
    ? Map.groupBy(state.lastTests?.cases ?? [], (c) => c.file)
    : (state.lastTests?.cases ?? []).reduce(
        (m, c) => m.set(c.file, [...(m.get(c.file) ?? []), c]),
        new Map(),
      );
  for (const [file, cases] of actual) if (file) byFile.set(file, cases);
  const total = [...byFile.values()].reduce((n, c) => n + c.length, 0);
  let out = "",
    rows = 0,
    hiddenFiles = 0;
  for (const [file, entries] of byFile) {
    const fileMatches = file.toLowerCase().includes(query);
    const filtered = entries.filter(
      (c) => fileMatches || c.name.toLowerCase().includes(query),
    );
    if (query && !fileMatches && !filtered.length) continue;
    if (rows >= TREE_LIMIT) {
      hiddenFiles++;
      continue;
    }
    rows++;
    const failed = entries.filter((c) => c.state === "failed").length,
      open =
        state.expanded.get(file) ??
        (total <= 50 || failed > 0 || (query && !fileMatches));
    out += `<button class="tree-file" data-file="${esc(file)}" aria-expanded="${!!open}"><span>${open ? "▾" : "▸"}</span><span class="grow">${esc(file)}</span>${failed ? `<span class="badge failed">실패 ${failed}</span>` : `<span class="hint">${entries.length}</span>`}</button>`;
    if (!open) continue;
    let group = "";
    const room = Math.max(0, TREE_LIMIT - rows);
    for (const c of filtered.slice(0, room)) {
      rows++;
      if (c.group && c.group !== group) {
        group = c.group;
        out += `<div class="tree-group">${esc(group)}</div>`;
      }
      out += `<button class="tree-case ${state.selected?.file === file && state.selected?.name === c.name ? "active" : ""}" data-file="${esc(file)}" data-name="${esc(c.name)}" data-line="${c.line || 1}" data-exact="${!c.estimated}"><span class="status-dot ${esc(c.state)}"></span><span>${esc(c.title || c.name)}</span></button>`;
    }
    if (filtered.length > room)
      out += `<p class="hint">이 파일의 ${filtered.length - room}개 케이스는 검색해서 확인하세요.</p>`;
  }
  if (hiddenFiles)
    out += `<p class="hint">파일 ${hiddenFiles}개가 더 있습니다. 검색으로 범위를 좁히세요.</p>`;
  const focused = document.activeElement?.closest?.("#test-tree [data-file]");
  const { file, name } = focused?.dataset ?? {};
  if (
    html(
      "test-tree",
      out ||
        '<div class="empty">테스트가 없습니다.<br>탐색하거나 전체 실행하세요.</div>',
    )
  ) {
    updateControls();
    if (focused)
      [...$("test-tree").querySelectorAll("[data-file]")]
        .find((b) => b.dataset.file === file && b.dataset.name === name)
        ?.focus();
  }
}
async function selectTest(file, name, line = 1, exact = false) {
  state.selected = { file, name, line, exact };
  const source = await rpc("source.read", { file, line });
  let c = state.lastTests?.cases.find(
    (c) => c.file === file && c.name === name,
  );
  if (c) {
    c = await rpc("run.detail", { id: state.lastTests.id, index: c.index });
  }
  $("test-detail").className = "";
  $("test-detail").innerHTML =
    `<div class="row"><div class="grow"><h2>${esc(name || file.split("/").pop())}</h2><p class="hint">${esc(file)}:${line}</p></div><button id="open-source">코드 열기</button><button id="run-selected" class="primary">▶ 선택 실행</button></div>${c ? `<span class="badge ${esc(c.state)}">${statusNames[c.state] ?? c.state}</span> <span class="duration">${c.durationMs} ms</span>${c.message ? `${failureDiff(c.message)}<pre>${esc(c.message)}</pre>` : ""}` : ""}<pre>${source.text
      .split("\n")
      .map(
        (text, i) =>
          `<span class="code-line ${source.start + i === line ? "focus" : ""}"><span class="line-number">${source.start + i}</span>${esc(text)}</span>`,
      )
      .join("")}</pre>`;
  bind("open-source", "click", () => rpc("source.open", { file }));
  bind("run-selected", "click", () =>
    start({
      ...testOptions(),
      targets: [{ file, name, exact }],
    }),
  );
  updateControls();
  renderTree();
}
bind("test-tree", "click", (e) => {
  const b = e.target.closest("[data-file]");
  if (b?.classList.contains("tree-file")) {
    state.expanded.set(
      b.dataset.file,
      b.getAttribute("aria-expanded") !== "true",
    );
    renderTree();
  }
  if (b)
    return selectTest(
      b.dataset.file,
      b.dataset.name,
      Number(b.dataset.line) || 1,
      b.dataset.exact === "true",
    );
});
bind("result-content", "click", async (e) => {
  const detail = e.target.closest("[data-api-index]");
  if (detail) {
    const row = await rpc("run.detail", {
      id: state.job.id,
      index: Number(detail.dataset.apiIndex),
    });
    detail.parentElement.querySelector("[data-response-body]").textContent =
      row.body ?? "";
    detail.textContent = row.bodyTruncated
      ? "상세 응답 (16,000자 제한)"
      : "상세 응답 표시됨";
    detail.dataset.done = "true";
    updateControls();
    return;
  }
  const b = e.target.closest("[data-result-index]");
  if (b) {
    document.querySelector('[data-tab="tests"]').click();
    const c = state.lastTests.cases[Number(b.dataset.resultIndex)];
    if (c.file) return selectTest(c.file, c.name, c.line || 1, true);
  }
});
function renderResults(job) {
  $("run-state").textContent = statusNames[job.state] ?? job.state;
  $("run-state").className = `badge ${job.state}`;
  const rows = job.kind === "api" ? (job.results ?? []) : (job.cases ?? []),
    counts =
      job.counts ??
      Object.fromEntries(
        ["passed", "failed", "skipped", "running", "cancelled"].map((s) => [
          s,
          rows.filter((r) => r.state === s).length,
        ]),
      );
  html(
    "summary",
    `<div class="stats">${[
      ["passed", "통과"],
      ["failed", "실패"],
      ["skipped", "건너뜀"],
      ["running", "실행 중"],
    ]
      .map(
        ([s, n]) =>
          `<div class="stat ${s}"><strong>${counts[s]}</strong><span>${n}</span></div>`,
      )
      .join(
        "",
      )}<div class="stat"><strong>${((job.durationMs ?? Date.now() - job.startedAt) / 1000).toFixed(1)}<small>s</small></strong><span>전체 시간</span></div></div><div class="progress" aria-label="테스트 결과 비율">${["passed", "failed", "skipped"].map((s) => `<span class="${s}" style="width:${(100 * counts[s]) / Math.max(job.total ?? rows.length, 1)}%"></span>`).join("")}</div>${job.progress?.total > 1 ? `<p class="hint">패키지 ${job.progress.index + 1} / ${job.progress.total} 실행 중: ${esc(job.progress.name)}</p>` : ""}`,
  );
  const max = Math.max(1, ...rows.map((r) => r.durationMs || 0));
  let out = job.error ? `<p class="failed">${esc(job.error)}</p>` : "";
  if (job.truncated)
    out +=
      '<p class="hint">결과 목록 일부만 표시합니다(최대 500개, 실패 우선). 결과 내보내기에는 전체 목록이 포함됩니다. 전체 통계는 상단에 표시됩니다. 파일·요청별 실행으로 상세 결과를 확인하세요.</p>';
  if (job.kind === "api")
    out += rows
      .map(
        (r, i) =>
          `<details class="result-row" ${r.state === "failed" ? "open" : ""}><summary><span class="status-dot ${r.state}"></span><span class="name">${esc(r.name)}</span><span class="badge">${r.status ?? "—"}</span><span class="duration">${r.durationMs ?? 0} ms · ${r.bytes ?? 0} B</span></summary><div class="bar"><span style="width:${(100 * (r.durationMs || 0)) / max}%"></span></div>${r.url ? `<p class="hint mono">${esc(r.method)} ${esc(r.url)}</p>` : ""}${r.error ? `<p class="failed">${esc(r.error)}</p>` : ""}${(r.checks ?? []).map((c) => `<div class="assertion ${c.pass ? "passed" : "failed"}"><span>${c.pass ? "✓" : "×"} ${esc(c.label)} (${esc(c.op)})</span><span>${esc(JSON.stringify(c.actual))} / 기대: ${esc(JSON.stringify(c.expected))}</span></div>`).join("")}${r.captured?.length ? `<p class="hint">추출됨: ${r.captured.map((c) => `${esc(c.name)}${c.value === null ? " (값 숨김)" : ` = ${esc(c.value)}`}`).join(", ")}</p>` : ""}<details><summary>응답 헤더</summary><pre>${esc(JSON.stringify(r.headers ?? {}, null, 2))}</pre></details>${r.bodyTruncated ? '<p class="hint">응답 미리보기는 2,000자로 제한됩니다. 검증은 전체 응답(최대 1 MB)으로 수행했습니다.</p>' : ""}<button data-api-index="${i}">상세 응답 보기</button><pre data-response-body>${esc(r.body ?? "")}</pre></details>`,
      )
      .join("");
  else
    out += `<table class="result-table"><thead><tr><th>상태</th><th>테스트</th><th>실행 시간</th></tr></thead><tbody>${rows.map((r, i) => `<tr><td class="${r.state}">${statusNames[r.state] ?? r.state}</td><td><button data-result-index="${i}">${esc(r.name)}</button><div class="hint">${esc(r.file || r.package)}</div></td><td>${r.durationMs || 0} ms<div class="bar"><span style="width:${(100 * (r.durationMs || 0)) / max}%"></span></div></td></tr>`).join("")}</tbody></table>${(job.coverages ?? []).map((c) => (c.coverage ? `<details open><summary>커버리지${job.coverages.length > 1 ? ` · ${esc(c.name)}` : ""}</summary>${coverageView(c.coverage)}</details>` : `<p class="hint">${esc(c.name)}: ${esc(c.note)}</p>`)).join("")}<details ${job.error ? "open" : ""}><summary>실행 명령 · 로그</summary><pre>${esc(job.command ?? "")}\n${esc(job.log ?? "")}</pre></details>`;
  $("result-content").className = "";
  if (
    html(
      "result-content",
      out || '<div class="empty">실행을 준비하고 있습니다…</div>',
    )
  )
    updateControls();
}
window.addEventListener("beforeunload", (e) => {
  if (state.dirty || state.job?.state === "running") {
    e.preventDefault();
    e.returnValue = "";
  }
});
window.orca?.on?.("theme", ({ colorScheme }) => {
  if (["light", "dark"].includes(colorScheme))
    document.documentElement.style.colorScheme = colorScheme;
});
renderEnvironments();
renderApi();
try {
  await setProject(await rpc("project.restore"));
  const { id } = await rpc("run.active");
  if (id) {
    state.job = { id, state: "running" };
    setRunning(true);
    await poll();
  }
} catch (e) {
  notice(e.message, true);
}
updateControls();
// Each subscriber first gets the current context, later ones on every workspace switch.
window.orca?.on?.("workspace.changed", ({ context }) => {
  const id = context?.workspaceId ?? "";
  if (id === lastWorkspace) return;
  lastWorkspace = id;
  checkWorkspace().catch(() => {});
});

function failureDiff(message) {
  const expected = message.match(
      /^\s*Expected(?: pattern| substring)?:\s*(.+)$/m,
    )?.[1],
    actual = message.match(/^\s*Received(?: string)?:\s*(.+)$/m)?.[1];
  return expected && actual
    ? `<div class="failure-diff"><div class="passed"><small>EXPECTED</small><code>${esc(expected)}</code></div><div class="failed"><small>ACTUAL</small><code>${esc(actual)}</code></div></div>`
    : "";
}
function coverageView(coverage) {
  const rows = coverage.packages
    ? coverage.packages.map((pct, i) => [`패키지 ${i + 1}`, pct])
    : Object.entries(coverage)
        .filter(([, v]) => typeof v?.pct === "number")
        .map(([k, v]) => [k, v.pct]);
  return rows.length
    ? rows
        .map(
          ([name, pct]) =>
            `<div class="coverage-row"><span>${esc(name)}</span><div class="bar"><span style="width:${Math.max(0, Math.min(100, pct))}%"></span></div><strong>${pct}%</strong></div>`,
        )
        .join("")
    : '<p class="hint">측정 가능한 커버리지 데이터가 없습니다.</p>';
}
