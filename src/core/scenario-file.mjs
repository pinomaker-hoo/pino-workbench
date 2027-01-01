import { assert, record, validateCollection } from "./model.mjs";

function validateScenario(scenario) {
  assert(record(scenario), "시나리오 데이터가 필요합니다.");
  assert(
    scenario.stopOnFailure === undefined ||
      typeof scenario.stopOnFailure === "boolean",
    "중단 설정은 boolean이어야 합니다.",
  );
  assert(
    Array.isArray(scenario.steps) &&
      scenario.steps.every(
        (step) =>
          record(step) &&
          (step.name === undefined || typeof step.name === "string"),
      ),
    "요청 제목은 문자열이어야 합니다.",
  );
  validateCollection({
    version: 1,
    environments: { local: {} },
    scenarios: [scenario],
  });
  return scenario;
}

export function serializeScenario(scenario) {
  return JSON.stringify(
    {
      format: "pino-scenario",
      version: 1,
      scenario: validateScenario(scenario),
    },
    null,
    2,
  );
}

export function parseScenario(text) {
  assert(
    new TextEncoder().encode(text).length <= 2_000_000,
    "최대 2 MB까지 가져올 수 있습니다.",
  );
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error("JSON 파일이 아니거나 내용이 손상되었습니다.");
  }
  assert(
    record(file) &&
      ["pino-scenario", "pino-report"].includes(file.format) &&
      file.version === 1,
    "Pino 시나리오 파일(version 1)을 선택하세요. 전체 컬렉션은 컬렉션 가져오기를 사용하세요.",
  );
  assert(file.scenario, "이 결과 파일에는 시나리오가 포함되어 있지 않습니다.");
  return validateScenario(file.scenario);
}

export function appendScenario(collection, scenario, newId) {
  assert(
    typeof newId === "string" &&
      newId &&
      newId !== scenario.id &&
      !collection.scenarios.some((s) => s.id === newId),
    "새 시나리오 ID가 필요합니다.",
  );
  const next = structuredClone(collection);
  next.scenarios.push({
    ...structuredClone(validateScenario(scenario)),
    id: newId,
  });
  return validateCollection(next);
}

export function scenarioFilename(name, suffix = "scenario.json") {
  const safe = name
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/[. ]+$/g, "")
    .trim()
    .slice(0, 60)
    .replace(/[. ]+$/g, "");
  return `pino-${safe || "scenario"}.${suffix}`;
}
