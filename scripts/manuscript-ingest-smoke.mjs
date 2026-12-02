// Run after pnpm build. All services, credentials, manuscript data and the browser profile are local test fixtures.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { DomainStore } from "../packages/server/dist/store.js";
import { withNovelBrowser } from "./isolated-chromium.mjs";

const Database = createRequire(new URL("../packages/server/package.json", import.meta.url))("better-sqlite3");
const quote = "那张旧收据一直放在铁盒里，今天阿禾把它取了出来。";
function seed(path) {
  const db = new Database(path);
  try {
    const store = new DomainStore(db);
    const example = store.getProject();
    const result = store.importProject({ title: "收据簿", chapters: [
      { title: "初到", scenes: [{ title: "到埠", body: "两个人提着行李走到了镇上。" }] },
      { title: "重开柜台", scenes: [{ title: "取件", body: quote + "\n\n阿禾推开门，等着雨停。" }] },
    ] });
    store.updateProject(example.projectId, { archived: true });
    return result.project.projectId;
  } finally { db.close(); }
}

const fake = spawn(process.execPath, ["scripts/fake-openai.mjs"], {
  windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, FAKE_OPENAI_PORT: "0" },
});
try {
  const [ready] = await once(fake.stdout, "data", { signal: AbortSignal.timeout(15000) });
  const baseUrl = String(ready).match(/http:\/\/127\.0\.0\.1:\d+\/v1/)?.[0];
  assert.ok(baseUrl);
  await withNovelBrowser(seed, async ({ base, token, fixture: projectId, cdp, click, evaluate, until, errors, selected }) => {
    async function api(path, input) {
      const res = await fetch(base + path, { method: input ? "POST" : "GET", headers: { "X-Nova-Novel-Token": token, "Content-Type": "application/json" }, ...(input ? { body: JSON.stringify(input) } : {}) });
      const value = await res.json();
      assert.ok(res.ok, JSON.stringify(value.error));
      return value;
    }
    const snapshot = () => api("/api/bootstrap?projectId=" + projectId);
    await api("/api/agent/providers", { providerId: "local-fixture", name: "隔离模型替身", api: "openai-completions", apiKey: "fixture-only",
      baseUrl, models: [{ id: "writer", contextWindow: 32768, maxTokens: 4096 }] });
    const initial = await snapshot();
    assert.equal(initial.connection.state, "connected");
    await cdp("Page.reload");
    await click("button", "分析已有正文");
    await click(".analysis-range input");
    await evaluate("(() => { const el=document.querySelector('.analysis-range input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'2'); el.dispatchEvent(new Event('input',{bubbles:true})); })()");
    await click("button", "应用范围");
    await click("button", "AI 提取与审阅");
    await until(() => evaluate("document.querySelector('.ingest-review')?.innerText.includes('1 场有正文')"), "冻结第二章的单一场景");
    await click(".ingest-review button", "开始提取");
    await until(() => evaluate("document.querySelector('.ingest-proposals q')?.textContent"), "提取候选");
    assert.equal((await snapshot()).facts.length, 0);
    await cdp("Page.reload");
    await click("button", "分析已有正文");
    await click("button", "AI 提取与审阅");
    await until(() => evaluate("document.querySelectorAll('.ingest-proposal').length === 5"), "重新打开逐项审阅");
    assert.ok(await evaluate("Array.from(document.querySelectorAll('.ingest-proposal q')).every(q => q.textContent === " + JSON.stringify(quote) + ")"));
    await click(".ingest-proposal", "元素 · 铁盒");
    await click(".ingest-proposal", "元素 · 旧收据");
    await click(".ingest-proposal", "存放于");
    await click(".ingest-proposal", "事件 · 旧收据");
    await click(".ingest-review button", "采用勾选的 4 项");
    await until(() => evaluate("document.querySelector('.ingest-review')?.innerText.includes('本次提取已结束')"), "入账");
    const after = await snapshot();
    assert.equal(after.facts.length, 1);
    assert.equal(after.facts[0].predicate, "存放于");
    assert.equal(after.events.length, 1);
    assert.deepEqual(after.elements.map(e => e.name).sort(), ["旧收据", "铁盒"].sort());
    assert.deepEqual(after.scenes.map(s => s.body), initial.scenes.map(s => s.body));
    const runs = await api("/api/ingest/runs?projectId=" + projectId);
    assert.equal(runs.runs.length, 1);
    assert.equal(runs.runs[0].total, 1);
    await click("button", "账本引证");
    await until(() => evaluate("Array.from(document.querySelectorAll('.analysis-bar title')).at(-1)?.textContent.includes('1 有引证的场数')"), "当前账本图表");
    await click(".distribution-chart summary");
    await click(".distribution-chart td button", "重开柜台");
    await click(".analysis-row-actions button", "定位引文");
    await selected(quote);
    await click("button", "返回作品分析");
    await click("button", "关系与事件");
    await until(() => evaluate("document.querySelector('.ledger-diagram .matrix-evidence h3')?.textContent === '旧收据 → 存放于 → 铁盒'"), "已采用关系入图");
    await click(".ledger-diagram .matrix-evidence button", "定位原文");
    await selected(quote);
    await click("button", "返回作品分析");
    await click("button", "事件时间线");
    await until(() => evaluate("document.querySelector('.ledger-diagram .matrix-evidence h3')?.textContent.includes('被阿禾翻出查看')"), "已采用事件入图");
    await click(".ledger-diagram .matrix-evidence button", "定位原文");
    await selected(quote);
    assert.deepEqual(errors, []);
    console.log("PASS: Pi SDK → local model fixture → chapter-scoped review after reload → selected relationship and event → both diagrams → original passage");
  });
} finally {
  if (fake.exitCode === null && fake.signalCode === null) {
    const exited = once(fake, "exit");
    fake.kill();
    await exited;
  }
}
