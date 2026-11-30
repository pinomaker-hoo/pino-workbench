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
} from "../src/core/model.mjs";
const $ = (id) => document.getElementById(id),
  esc = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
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
};
const statusNames = {
  passed: "통과",
  failed: "실패",
  skipped: "건너뜀",
  running: "실행 중",
  cancelled: "중지",
};
const rpc = (name, input = {}) => {
  if (new TextEncoder().encode(JSON.stringify(input)).length > 60000)
    throw new Error(
      "Orca 요청 크기 제한입니다. 시나리오 또는 변수를 줄여주세요.",
    );
  if (!window.orca?.plugin?.request)
    throw new Error("Orca 1.4.274 이상에서 플러그인을 열어주세요.");
  return window.orca.plugin.request(name, input, { timeoutMs: 30000 });
};
function notice(message, error = false) {
  $("notice").hidden = !message;
  $("notice").textContent = message;
  $("notice").classList.toggle("error", error);
}
function dirty() {
  state.dirty = true;
  $("save-state").textContent = "저장하지 않은 변경사항";
}
function bind(id, event, fn) {
  $(id).addEventListener(event, async (e) => {
    try {
      await fn(e);
    } catch (error) {
      notice(error.message, true);
    }
  });
}
const scenario = () => state.collection.scenarios[state.scenario];
function readDraft() {
  if (scenario()) {
    const s = scenario(),
      step = s.steps[state.step];
    const headers = JSON.parse($("headers").value),
      captures = JSON.parse($("captures").value),
      checks = JSON.parse($("checks").value);
    const next = {
      ...step,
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
  const vars = JSON.parse($("variables").value);
  pairs(vars, "환경변수");
  state.collection.environments[state.environment] = vars;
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
  if (!s) return;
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
async function refreshSecrets() {
  if (!state.root) return;
  state.secretKeys = await rpc("secrets.keys", {
    environment: state.environment,
  });
  $("secret-list").innerHTML = state.secretKeys
    .map(
      (k) =>
        `<div class="secret"><code>${esc(k)}</code><span class="hint">••••••••</span><button data-secret="${esc(k)}">삭제</button></div>`,
    )
    .join("");
}
async function setProject(data) {
  if (!data) return;
  Object.assign(state, data, {
    scenario: 0,
    step: 0,
    dirty: false,
    files: [],
    selected: null,
    lastTests: null,
    job: null,
  });
  state.environment = Object.keys(state.collection.environments)[0] || "local";
  $("root").value = state.root;
  $("connection").textContent = "연결됨";
  $("save-state").textContent = "저장됨";
  renderApi();
  renderEnvironments();
  renderTree();
  $("test-detail").innerHTML =
    '<div class="empty">테스트를 탐색하거나 실행하세요.</div>';
  $("summary").innerHTML = "";
  $("result-content").innerHTML =
    '<div class="empty">실행 결과가 여기에 표시됩니다.</div>';
  await refreshSecrets();
  notice("프로젝트를 연결했습니다.");
}
function confirmDiscard() {
  return !state.dirty || confirm("저장하지 않은 변경사항을 버릴까요?");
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
bind("open-project", "click", async () => {
  if (confirmDiscard())
    await setProject(await rpc("project.open", { path: $("root").value }));
});
bind("active-project", "click", async () => {
  if (confirmDiscard()) await setProject(await rpc("project.active"));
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
bind("add-scenario", "click", () => {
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
});
bind("delete-scenario", "click", () => {
  if (scenario() && confirm("시나리오를 삭제할까요?")) {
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
    scenario().steps.splice(state.step, 1);
    state.step = 0;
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
bind("save", "click", save);
bind("save-env", "click", save);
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
    !confirm(
      "이 환경의 공유 변수를 삭제할까요? 로컬 비밀값은 개별 삭제할 수 있습니다.",
    )
  )
    return;
  delete state.collection.environments[state.environment];
  state.environment = Object.keys(state.collection.environments)[0];
  dirty();
  renderEnvironments();
  await refreshSecrets();
});
bind("save-secret", "click", async () => {
  await rpc("secrets.set", {
    environment: state.environment,
    key: $("secret-key").value,
    value: $("secret-value").value,
  });
  $("secret-value").value = "";
  await refreshSecrets();
  notice("비밀값을 암호화해 저장했습니다.");
});
bind("secret-list", "click", async (e) => {
  const b = e.target.closest("[data-secret]");
  if (b) {
    await rpc("secrets.set", {
      environment: state.environment,
      key: b.dataset.secret,
      value: "",
      remove: true,
    });
    await refreshSecrets();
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
    const c = validateCollection(JSON.parse(await file.text()));
    if (!confirmDiscard()) return;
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
function busy(running) {
  for (const el of document.querySelectorAll("button,input,select,textarea")) {
    if (!el.dataset.tab && !["cancel", "test-filter"].includes(el.id))
      el.disabled = running;
  }
  $("cancel").hidden = !running;
}
async function start(input) {
  readDraft();
  if (!state.root) throw new Error("먼저 프로젝트를 연결하세요.");
  busy(true);
  notice("");
  try {
    const { id } = await rpc("run.start", {
      ...input,
      collection: state.collection,
      environment: state.environment,
    });
    state.job = { id, state: "running", kind: input.kind };
    await poll();
  } catch (e) {
    busy(false);
    throw e;
  }
}
async function poll() {
  try {
    const job = await rpc("run.status", { id: state.job.id });
    state.job = job;
    if (job.kind === "tests") state.lastTests = job;
    renderResults(job);
    if (job.kind === "tests") renderTree();
    if (job.state === "running") setTimeout(poll, 500);
    else {
      busy(false);
      if (job.kind === "tests" && state.selected) {
        const c = job.cases.find(
          (c) =>
            c.file === state.selected.file &&
            (c.name === state.selected.name || c.title === state.selected.name),
        );
        if (c) await selectTest(c.file, c.name, c.line || 1, true);
      }
      if (job.error) notice(job.error, true);
    }
  } catch (e) {
    notice(
      `실행 상태 확인 실패: ${e.message}. 중지 버튼으로 취소할 수 있습니다.`,
      true,
    );
    setTimeout(poll, 2000);
  }
}
bind("send", "click", () =>
  start({ kind: "api", scenarioId: scenario()?.id, stepIndex: state.step }),
);
bind("run-scenario", "click", () =>
  start({ kind: "api", scenarioId: scenario()?.id }),
);
bind("cancel", "click", async () => {
  if (state.job) await rpc("run.cancel", { id: state.job.id });
});
bind("run-all", "click", () =>
  start({
    kind: "tests",
    runner: $("runner").value,
    coverage: $("coverage").checked,
  }),
);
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
    kind: "tests",
    runner: $("runner").value,
    coverage: $("coverage").checked,
    targets: failed.map((c) => ({ file: c.file, name: c.name, exact: true })),
  });
});
bind("discover", "click", async () => {
  state.files = await rpc("tests.discover", { runner: $("runner").value });
  renderTree();
  notice(`${state.files.length}개 테스트 파일을 찾았습니다.`);
});
bind("runner", "change", () => {
  state.files = [];
  state.lastTests = null;
  state.selected = null;
  renderTree();
  $("test-detail").innerHTML =
    '<div class="empty">선택한 러너로 테스트를 탐색하세요.</div>';
});
bind("test-filter", "input", renderTree);
function renderTree() {
  const query = $("test-filter").value.toLowerCase();
  const cases = state.lastTests?.cases ?? [];
  const files = [
    ...new Set([
      ...state.files.map((f) => f.file),
      ...cases.map((c) => c.file).filter(Boolean),
    ]),
  ];
  let html = "";
  for (const file of files) {
    const actual = cases.filter((c) => c.file === file),
      found = state.files.find((f) => f.file === file);
    const entries = actual.length
      ? actual
      : (found?.cases ?? []).map((c) => ({ ...c, file, state: "discovered" }));
    const filtered = entries.filter((c) =>
      `${file} ${c.name}`.toLowerCase().includes(query),
    );
    if (query && !file.toLowerCase().includes(query) && !filtered.length)
      continue;
    html += `<button class="tree-file" data-file="${esc(file)}">▾ ${esc(file)}</button>`;
    let group = "";
    for (const c of filtered) {
      if (c.group && c.group !== group) {
        group = c.group;
        html += `<div class="tree-group">${esc(group)}</div>`;
      }
      html += `<button class="tree-case ${state.selected?.file === file && state.selected?.name === c.name ? "active" : ""}" data-file="${esc(file)}" data-name="${esc(c.name)}" data-line="${c.line || 1}" data-exact="${!c.estimated}"><span class="status-dot ${esc(c.state)}"></span><span>${esc(c.title || c.name)}</span></button>`;
    }
  }
  $("test-tree").innerHTML =
    html ||
    '<div class="empty">테스트가 없습니다.<br>탐색하거나 전체 실행하세요.</div>';
}
async function selectTest(file, name, line = 1, exact = false) {
  state.selected = { file, name, line, exact };
  const source = await rpc("source.read", { file, line });
  let c = state.lastTests?.cases.find(
    (c) => c.file === file && c.name === name,
  );
  if (c) {
    const index = state.lastTests.cases.indexOf(c);
    c = await rpc("run.detail", { id: state.lastTests.id, index });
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
      kind: "tests",
      runner: $("runner").value,
      coverage: $("coverage").checked,
      targets: [{ file, name, exact }],
    }),
  );
  if (state.job?.state === "running") busy(true);
  renderTree();
}
bind("test-tree", "click", (e) => {
  const b = e.target.closest("[data-file]");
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
    detail.disabled = true;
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
  $("summary").innerHTML = `<div class="stats">${[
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
    )}<div class="stat"><strong>${((job.durationMs ?? Date.now() - job.startedAt) / 1000).toFixed(1)}<small>s</small></strong><span>전체 시간</span></div></div><div class="progress" aria-label="테스트 결과 비율">${["passed", "failed", "skipped"].map((s) => `<span class="${s}" style="width:${(100 * counts[s]) / Math.max(job.total ?? rows.length, 1)}%"></span>`).join("")}</div>`;
  const max = Math.max(1, ...rows.map((r) => r.durationMs || 0));
  let html = job.error ? `<p class="failed">${esc(job.error)}</p>` : "";
  if (job.truncated)
    html +=
      '<p class="hint">결과 목록 일부만 표시합니다(최대 500개 케이스). 전체 통계는 상단에 표시됩니다. 파일·요청별 실행으로 상세 결과를 확인하세요.</p>';
  if (job.kind === "api")
    html += rows
      .map(
        (r, i) =>
          `<details class="result-row" ${r.state === "failed" ? "open" : ""}><summary><span class="status-dot ${r.state}"></span><span class="name">${esc(r.name)}</span><span class="badge">${r.status ?? "—"}</span><span class="duration">${r.durationMs ?? 0} ms · ${r.bytes ?? 0} B</span></summary><div class="bar"><span style="width:${(100 * (r.durationMs || 0)) / max}%"></span></div>${r.error ? `<p class="failed">${esc(r.error)}</p>` : ""}${(r.checks ?? []).map((c) => `<div class="assertion ${c.pass ? "passed" : "failed"}"><span>${c.pass ? "✓" : "×"} ${esc(c.label)} (${esc(c.op)})</span><span>${esc(JSON.stringify(c.actual))} / 기대: ${esc(JSON.stringify(c.expected))}</span></div>`).join("")}${r.captured?.length ? `<p class="hint">추출됨: ${r.captured.map(esc).join(", ")} (값 숨김)</p>` : ""}<details><summary>응답 헤더</summary><pre>${esc(JSON.stringify(r.headers ?? {}, null, 2))}</pre></details>${r.bodyTruncated ? '<p class="hint">응답 미리보기는 2,000자로 제한됩니다. 검증은 전체 응답(최대 1 MB)으로 수행했습니다.</p>' : ""}<button data-api-index="${i}">상세 응답 보기</button><pre data-response-body>${esc(r.body ?? "")}</pre></details>`,
      )
      .join("");
  else
    html += `<table class="result-table"><thead><tr><th>상태</th><th>테스트</th><th>실행 시간</th></tr></thead><tbody>${rows.map((r, i) => `<tr><td class="${r.state}">${statusNames[r.state] ?? r.state}</td><td><button data-result-index="${i}">${esc(r.name)}</button><div class="hint">${esc(r.file || r.package)}</div></td><td>${r.durationMs || 0} ms<div class="bar"><span style="width:${(100 * (r.durationMs || 0)) / max}%"></span></div></td></tr>`).join("")}</tbody></table>${job.coverage ? `<details open><summary>커버리지</summary>${coverageView(job.coverage)}</details>` : ""}${job.coverageNote ? `<p class="hint">${esc(job.coverageNote)}</p>` : ""}<details ${job.error ? "open" : ""}><summary>실행 명령 · 로그</summary><pre>${esc(job.command ?? "")}\n${esc(job.log ?? "")}</pre></details>`;
  $("result-content").className = "";
  $("result-content").innerHTML =
    html || '<div class="empty">실행을 준비하고 있습니다…</div>';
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
} catch (e) {
  notice(e.message, true);
}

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
    ? coverage.packages.map((pct, i) => [`Package ${i + 1}`, pct])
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
