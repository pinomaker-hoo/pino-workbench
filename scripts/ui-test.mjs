import { chromium, expect } from "@playwright/test";
import http from "node:http";
import {
  mkdtemp,
  readFile,
  writeFile,
  rm,
  symlink,
  mkdir,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import activate, { deactivate } from "../src/worker.mjs";
const repo = fileURLToPath(new URL("../", import.meta.url)),
  root = await mkdtemp(path.join(tmpdir(), "pino-ui-"));
const handlers = new Map(),
  storage = new Map(),
  secrets = new Map(),
  opened = [];
let focusedPath = null;
// "app" or "design" runs one independent half, so both can run in parallel.
const only = process.argv[2];
assert([undefined, "app", "design"].includes(only), "Unknown UI test part");
const orca = {
  panels: { handle: (n, f) => handlers.set(n, f) },
  host: {
    call: async (n, p) => {
      if (n === "secrets.protection") return { status: "os-keyring" };
      if (n === "workspace.readContext") return { workspaceId: "fixture" };
      if (n === "workspace.list")
        return {
          workspaces: [
            { id: "fixture", path: focusedPath ?? root, hostId: "local" },
          ],
        };
      if (n === "editor.open") {
        opened.push(p);
        return { opened: true };
      }
      const map = n.startsWith("secrets.") ? secrets : storage;
      if (n.endsWith(".get")) return { value: map.get(p.key) ?? null };
      if (n.endsWith(".set")) {
        map.set(p.key, p.value);
        return { ok: true };
      }
      throw new Error("Unexpected API " + n);
    },
  },
};
await activate(orca);
await mkdir(path.join(repo, "artifacts"), { recursive: true });
await symlink(
  path.join(repo, "node_modules"),
  path.join(root, "node_modules"),
  process.platform === "win32" ? "junction" : "dir",
);
await writeFile(
  path.join(root, "package.json"),
  '{"name":"pino-ui-fixture","private":true}',
);
await writeFile(
  path.join(root, "checkout.test.js"),
  "describe('Checkout',()=>{it('creates an order',()=>expect(2+2).toBe(4));it('rejects invalid amount',()=>expect(400).toBe(422));it.skip('supports coupons',()=>{});});",
);
let apiCalls = 0;
const api = http.createServer((req, res) => {
  apiCalls++;
  if (req.url === "/slow") {
    setTimeout(() => res.end("{}"), 5000).unref();
    return;
  }
  res.setHeader("content-type", "application/json");
  if (req.url === "/login") res.end('{"token":"fixture-token"}');
  else {
    if (req.headers.authorization !== "Bearer fixture-token")
      res.statusCode = 401;
    res.end(JSON.stringify({ id: 42, token: req.headers.authorization }));
  }
});
await new Promise((r) => api.listen(0, "127.0.0.1", r));
const baseUrl = `http://127.0.0.1:${api.address().port}`;
const server = http.createServer(async (req, res) => {
  try {
    const file = path.resolve(
      repo,
      "." + new URL(req.url, "http://localhost").pathname,
    );
    if (!file.startsWith(repo)) throw Error("path");
    const data = await readFile(file);
    res.setHeader(
      "Content-Type",
      file.endsWith(".html")
        ? "text/html"
        : file.endsWith(".css")
          ? "text/css"
          : file.endsWith(".png")
            ? "image/png"
            : "text/javascript",
    );
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
let browser;
const errors = [];
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.PINO_CHROMIUM
      ? { executablePath: process.env.PINO_CHROMIUM }
      : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1180, height: 900 },
    colorScheme: "light",
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.exposeFunction("__pinoRequest", async (name, input) => {
    const handler = handlers.get(name);
    if (!handler) throw Error("Unknown request " + name);
    return handler(input ?? {});
  });
  await page.addInitScript(() => {
    window.orca = {
      on: (name, handler) => {
        if (name === "workspace.changed") window.__workspaceChanged = handler;
      },
      plugin: { request: (n, p) => window.__pinoRequest(n, p) },
      files: {
        saveAs: async (input) => {
          window.__exported = input;
          return { status: "saved" };
        },
      },
    };
  });
  if (only !== "design") {
    await page.goto(`http://127.0.0.1:${server.address().port}/ui/index.html`);
    await expect(page.locator("#connection")).toHaveText("미연결");
    for (const id of ["save", "add-scenario", "delete-scenario", "run-all"])
      await expect(page.locator("#" + id)).toBeDisabled();
    await expect(page.locator("#root")).toHaveAttribute(
      "placeholder",
      "/path/to/project 또는 C:\\project",
    );
    await page.setViewportSize({ width: 400, height: 900 });
    await page.screenshot({
      path: path.join(repo, "artifacts/disconnected-compact.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1180, height: 900 });
    await page.locator("#empty-action").click();
    await expect(page.locator("#connection")).toHaveText("연결됨");
    await expect(page.locator("#project-form")).toBeHidden();
    await page.locator("#empty-action").click();
    await page.locator("#scenario-name").fill("Checkout flow");
    await page.locator("#request-name").fill("로그인");
    await page.locator("#url").fill("{{baseUrl}}/login");
    // Table editing: conflicting rows block saving without losing the draft.
    const captures = page.locator("#captures-rows");
    await captures.getByRole("button", { name: "+ 추출" }).click();
    await captures.getByLabel("변수 이름").fill("token");
    await captures.getByLabel("응답 경로").fill("$.token");
    await captures.getByRole("button", { name: "+ 추출" }).click();
    await captures.getByLabel("변수 이름").nth(1).fill("token");
    await captures.getByLabel("응답 경로").nth(1).fill("$.other");
    await page.locator("#save").click();
    await expect(page.locator("#notice")).toContainText("중복");
    await expect(captures.getByLabel("응답 경로").nth(1)).toHaveValue(
      "$.other",
    );
    await captures.getByRole("button", { name: "2번째 항목 삭제" }).click();
    await page.locator("#captures-toggle").click();
    await expect(page.locator("#captures")).toHaveValue(
      JSON.stringify({ token: "$.token" }, null, 2),
    );
    await page.getByRole("button", { name: "환경변수", exact: true }).click();
    await page.locator("#variables").fill(JSON.stringify({ baseUrl }));
    await page.locator("#secret-key").fill("apiKey");
    await page.locator("#secret-value").fill("private-ui-secret");
    await page
      .getByRole("button", { name: "비밀값 저장", exact: true })
      .click();
    await expect(page.locator("#secret-list")).toContainText("apiKey");
    await expect(page.locator("#secret-value")).toHaveValue("");
    await page.locator("#new-environment").fill("staging");
    await page.getByRole("button", { name: "환경 추가", exact: true }).click();
    await expect(page.locator("#environment")).toHaveValue("staging");
    await expect(page.locator("#secret-list")).not.toContainText("apiKey");
    await page
      .locator("#variables")
      .fill('{"baseUrl":"https://staging.example.test"}');
    await page.locator("#environment").selectOption("local");
    await expect(page.locator("#variables")).toHaveValue(
      JSON.stringify({ baseUrl }, null, 2),
    );
    await expect(page.locator("#secret-list")).toContainText("apiKey");

    await page.getByRole("button", { name: "API", exact: true }).click();
    await page.getByTitle("요청 추가").click();
    await page.locator("#request-name").fill("주문 조회");
    await page.locator("#url").fill("{{baseUrl}}/orders");
    await page.locator("#headers-toggle").click();
    await page.locator("#headers").fill('{"Authorization":"Bearer {{token}}"}');
    await page.locator("#checks-toggle").click();
    await page
      .locator("#checks")
      .fill(
        '[{"type":"status","value":200},{"type":"json","path":"$.id","value":42}]',
      );
    // Invalid draft is preserved and blocks navigation/save.
    await page.locator("#headers").fill("{invalid");
    await page.locator("#headers-toggle").click();
    await expect(page.locator("#headers")).toBeVisible();
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.locator("#notice")).toHaveClass(/error/);
    await expect(page.locator("#headers")).toHaveValue("{invalid");
    await page.locator("#headers").fill('{"Authorization":"Bearer {{token}}"}');
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.locator("#save-state")).toHaveText("저장됨");
    const saved = await readFile(
      path.join(root, ".pino/collection.json"),
      "utf8",
    );
    assert(!saved.includes("private-ui-secret"));
    await page
      .getByRole("button", { name: "▶ 시나리오 실행", exact: true })
      .click();
    await expect(page.locator("#run-state")).toHaveText("통과", {
      timeout: 15000,
    });
    assert.equal(apiCalls, 2);
    // Running only the second request lacks its token; "up to here" supplies it.
    await page.locator("#send").click();
    await expect(page.locator("#run-state")).toHaveText("실패");
    await expect(page.locator("#result-content")).toContainText(
      "값이 없습니다",
    );
    assert.equal(apiCalls, 2);
    await page.locator("#run-until").click();
    await expect(page.locator("#run-state")).toHaveText("통과");
    assert.equal(apiCalls, 4);
    await expect(page.locator("#result-content")).not.toContainText(
      "fixture-token",
    );
    await page.locator(".result-row").nth(1).locator("summary").first().click();
    await expect(page.locator("#result-content")).toContainText("REDACTED");
    await page
      .locator(".result-row")
      .nth(1)
      .getByRole("button", { name: "상세 응답 보기", exact: true })
      .click();
    await expect(page.locator(".result-row").nth(1)).toContainText(
      "상세 응답 표시됨",
    );

    await page.screenshot({
      path: path.join(repo, "artifacts/api-light.png"),
      fullPage: true,
    });
    // Scenario + actual results, in both formats.
    await page.locator("#file-menu summary").click();
    await page.locator("#export-report").click();
    await expect(page.locator("#export-save")).toBeEnabled();
    await expect(page.locator("#export-run option")).toHaveCount(4);
    await expect(page.locator("#export-run option:checked")).toContainText(
      "전체 실행",
    );
    await page.screenshot({
      path: path.join(repo, "artifacts/export-dialog.png"),
    });
    await page.locator("#export-save").click();
    await expect(page.locator("#export-dialog")).toBeHidden();
    const report = await page.evaluate(() => window.__exported);
    const reportData = JSON.parse(report.data);
    assert.equal(reportData.scenario.steps.length, 2);
    assert.equal(reportData.run.results.length, 2);
    assert.equal(reportData.run.results[1].checks[1].actual, 42);
    assert.match(reportData.run.results[1].url, /\/orders$/);
    assert(!/fixture-token|private-ui-secret/.test(report.data));
    // Orca stops idle workers: results and the connection must survive in the panel.
    deactivate();
    await activate(orca);
    await page.locator("#export-results").click();
    await page.locator("#export-format").selectOption("markdown");
    await expect(page.locator("#export-save")).toBeEnabled();
    await page.locator("#export-save").click();
    await expect(page.locator("#export-dialog")).toBeHidden();
    const markdown = await page.evaluate(() => window.__exported);
    assert.match(markdown.suggestedName, /\.report\.md$/);
    assert.match(markdown.data, /^# Checkout flow/);
    assert(!/fixture-token|private-ui-secret/.test(markdown.data));
    await page.locator("#file-menu summary").click();
    await page.screenshot({ path: path.join(repo, "artifacts/menu.png") });
    await page.keyboard.press("Escape");
    await expect(page.locator("#export")).toBeHidden();
    await page.locator("#file-menu summary").click();
    await page
      .getByRole("button", { name: "컬렉션 내보내기", exact: true })
      .click();
    assert(
      !(await page.evaluate(() => window.__exported.data)).includes(
        "private-ui-secret",
      ),
    );
    await page.locator("#scenario-name").fill("결제 시나리오 / 공유");
    await page.locator("#file-menu summary").click();
    await page.locator("#export-scenario").click();
    const exported = await page.evaluate(() => window.__exported);
    const payload = JSON.parse(exported.data);
    assert.equal(payload.scenario.name, "결제 시나리오 / 공유");
    assert.equal(payload.scenario.steps.length, 2);
    assert.equal(payload.environments, undefined);
    assert(!exported.suggestedName.includes("/"));
    const upload = {
      name: "scenario.json",
      mimeType: "application/json",
      buffer: Buffer.from(exported.data),
    };
    await page.locator("#scenario-name").fill("Checkout flow");
    await page.locator("#scenario-file").setInputFiles(upload);
    await expect(page.locator("#scenario option")).toHaveCount(2);
    await expect(page.locator("#scenario-name")).toHaveValue(
      payload.scenario.name,
    );
    await page
      .locator("#scenario-file")
      .setInputFiles({ ...upload, buffer: Buffer.from('{"version":99}') });
    await expect(page.locator("#notice")).toContainText("Pino 시나리오 파일");
    await expect(page.locator("#scenario option")).toHaveCount(2);
    // A results report also restores its scenario.
    await page
      .locator("#scenario-file")
      .setInputFiles({ ...upload, buffer: Buffer.from(report.data) });
    await expect(page.locator("#scenario option")).toHaveCount(3);
    await page.locator("#save").click();
    await expect(page.locator("#save-state")).not.toHaveText(
      "저장하지 않은 변경사항",
    );
    await page.reload();
    await expect(page.locator("#scenario option")).toHaveCount(3);
    await expect(page.locator("#scenario-name")).toHaveValue("Checkout flow");
    // Switching the Orca workspace only offers to follow it.
    const other = path.join(root, "other-worktree");
    await mkdir(other);
    focusedPath = other;
    await page.waitForFunction(() => window.__workspaceChanged);
    await page.evaluate(() =>
      window.__workspaceChanged({ context: { workspaceId: "other" } }),
    );
    await expect(page.locator("#workspace-notice")).toContainText(
      "other-worktree",
    );
    await page.locator("#url").fill("{{baseUrl}}/edited");
    await page.locator("#switch-workspace").click();
    await page.locator("#confirm-cancel").click();
    await expect(page.locator("#url")).toHaveValue("{{baseUrl}}/edited");
    await page.locator("#switch-workspace").click();
    await page.locator("#confirm-ok").click();
    await expect(page.locator("#project-name")).toHaveText("other-worktree");
    await expect(page.locator("#workspace-notice")).toBeHidden();
    // A removed project folder recovers on the next open.
    await rm(other, { recursive: true });
    focusedPath = root;
    await page.reload();
    await expect(page.locator("#notice")).toContainText("삭제되어");
    await expect(page.locator("#scenario option")).toHaveCount(3);
    // Reopening the panel during a run reattaches; a vanished run unlocks it.
    await page.locator("#url").fill(baseUrl + "/slow");
    await page.locator("#save").click();
    await expect(page.locator("#save-state")).toHaveText("저장됨");
    await page.locator("#send").click();
    await expect(page.locator("#cancel")).toBeVisible();
    await page.reload();
    await expect(page.locator("#cancel")).toBeVisible();
    const realStatus = handlers.get("run.status");
    handlers.set("run.status", ({ id }) => ({ id, state: "expired" }));
    await expect(page.locator("#run-state")).toHaveText("중단됨");
    await expect(page.locator("#save")).toBeEnabled();
    handlers.set("run.status", realStatus);
    await handlers.get("run.cancel")(await handlers.get("run.active")());
    // Single execution and cancellation do not need a prior scenario run.
    await page.locator("#url").fill(baseUrl + "/slow");
    await page.getByRole("button", { name: "요청 실행", exact: true }).click();
    await expect(page.locator("#cancel")).toBeVisible();
    await page.locator("#cancel").click();
    await expect(page.locator("#run-state")).toHaveText("중지", {
      timeout: 10000,
    });
    await page.getByRole("button", { name: "Tests", exact: true }).click();
    await page
      .getByRole("button", { name: "테스트 탐색", exact: true })
      .click();
    await expect(page.locator("#test-tree")).toContainText("creates an order");
    await page
      .getByRole("button", { name: "▶ 전체 실행", exact: true })
      .click();
    await expect(page.locator("#run-state")).toHaveText("실패", {
      timeout: 20000,
    });
    await expect(page.locator("#summary")).toContainText("통과");
    await expect(page.locator("#result-content")).toContainText(
      "rejects invalid amount",
    );
    await page
      .locator("#test-tree")
      .getByRole("button", { name: "rejects invalid amount", exact: true })
      .click();
    await expect(page.locator("#test-detail")).toContainText("Expected: 422");
    await page.getByRole("button", { name: "코드 열기", exact: true }).click();
    await expect.poll(() => opened.length).toBe(1);
    await page.locator("#export-results").click();
    await expect(page.locator("#export-tests")).toBeChecked();
    await expect(page.locator("#export-save")).toBeEnabled();
    await page.locator("#export-save").click();
    await expect(page.locator("#export-dialog")).toBeHidden();
    const testReport = await page.evaluate(() => window.__exported.data);
    assert.match(testReport, /rejects invalid amount/);
    assert(!testReport.includes(root), "Absolute project paths stay private");
    await page.screenshot({
      path: path.join(repo, "artifacts/tests-light.png"),
      fullPage: true,
    });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.evaluate(() =>
      Promise.all(document.getAnimations().map((a) => a.finished)),
    );
    await page.screenshot({
      path: path.join(repo, "artifacts/tests-dark.png"),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "실패 재실행", exact: true })
      .click();
    await expect(page.locator("#cancel")).toBeVisible();
    await expect(page.locator("#cancel")).toBeHidden({ timeout: 20000 });
    await expect(page.locator("#run-state")).toHaveText("실패");
    await page
      .locator("#test-tree")
      .getByRole("button", { name: "creates an order", exact: true })
      .click();
    await page
      .getByRole("button", { name: "▶ 선택 실행", exact: true })
      .click();
    await expect(page.locator("#cancel")).toBeHidden({ timeout: 20000 });
    await expect(page.locator("#run-state")).toHaveText("통과");
    await page.locator("#test-filter").fill("no matches");
    await expect(page.locator("#test-tree")).toContainText("테스트가 없습니다");
    await page.locator("#test-filter").fill("");
    for (const width of [1180, 720, 480, 360]) {
      await page.setViewportSize({ width, height: 900 });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        `horizontal overflow at ${width}`,
      );
    }
    await page.screenshot({
      path: path.join(repo, "artifacts/tests-compact.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "API", exact: true }).click();
    for (const width of [720, 480, 360]) {
      await page.setViewportSize({ width, height: 900 });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        `API overflow at ${width}`,
      );
    }
    await page.setViewportSize({ width: 400, height: 900 });
    await page.screenshot({
      path: path.join(repo, "artifacts/api-compact.png"),
      fullPage: true,
    });
  }
  if (only !== "app") {
    await page.goto(
      `http://127.0.0.1:${server.address().port}/ui/design-system.html`,
    );
    await page.setViewportSize({ width: 1180, height: 900 });
    await expect(
      page.getByRole("heading", {
        name: "명확하게 보고, 확신하며 실행하세요.",
      }),
    ).toBeVisible();
    assert(
      await page
        .locator("img")
        .evaluateAll((images) =>
          images.every((i) => i.complete && i.naturalWidth > 0),
        ),
      "Brand assets must load",
    );
    await page
      .getByRole("button", { name: "▶ 시나리오 실행", exact: true })
      .click();
    await expect(page.locator("#demo-result")).toContainText("시나리오 실행");
    await page.getByRole("tab", { name: "API", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(
      page.getByRole("tab", { name: "Tests", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    for (const theme of ["light", "dark"]) {
      await page.locator("#theme").selectOption(theme);
      const contrast = await page.evaluate(() => {
        const rgb = (v) =>
          v
            .match(/[\d.]+/g)
            .slice(0, 3)
            .map(Number);
        const luminance = (v) =>
          rgb(v)
            .map((x) => {
              x /= 255;
              return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
            })
            .reduce((a, x, i) => a + x * [0.2126, 0.7152, 0.0722][i], 0);
        const probe = document.createElement("span");
        document.body.append(probe);
        const scores = [];
        for (const [fg, bg] of [
          ["--color-text", "--color-surface"],
          ["--color-muted", "--color-surface"],
          ["--color-on-action", "--color-action"],
          ["--color-success", "--color-success-bg"],
          ["--color-danger", "--color-danger-bg"],
        ]) {
          probe.style.color = `var(${fg})`;
          probe.style.backgroundColor = `var(${bg})`;
          const computed = getComputedStyle(probe),
            a = luminance(computed.color),
            b = luminance(computed.backgroundColor);
          scores.push({
            fg,
            ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
          });
        }
        probe.remove();
        return scores;
      });
      for (const c of contrast)
        assert(c.ratio >= 4.5, `${theme} ${c.fg}: ${c.ratio} contrast`);
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((a) => a.finished)),
      );
      await page.screenshot({
        path: path.join(repo, `artifacts/design-system-${theme}.png`),
        fullPage: true,
      });
    }
    for (const width of [720, 360]) {
      await page.setViewportSize({ width, height: 900 });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        `Design system overflow at ${width}`,
      );
    }
    await page.goto(
      pathToFileURL(path.join(repo, "ui/design-system.html")).href,
    );
    await page.locator("#theme").selectOption("dark");
    await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
    await expect(page.locator(".color-card small").first()).not.toHaveText("");
  }
  assert.deepEqual(errors, []);
  if (only !== "design")
    console.log(
      "UI app: connection recovery, workspace switch, API chain, table/JSON editing, save/reload, secrets, scenario/result export, cancel, reattach, test discovery/all/selected/failed rerun, filters, light/dark and 360/480/720/1180px passed. Orca host boundary mocked.",
    );
  if (only !== "app")
    console.log(
      "UI design system: assets, theme switching, keyboard tabs, text contrast and 360/720px passed.",
    );
} finally {
  deactivate();
  await browser?.close();
  api.closeAllConnections();
  server.closeAllConnections();
  await Promise.all([
    new Promise((r) => api.close(r)),
    new Promise((r) => server.close(r)),
  ]);
  await rm(root, { recursive: true, force: true });
}
