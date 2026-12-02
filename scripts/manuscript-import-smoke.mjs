// 先构建 shared/server/web。临时手稿只写入隔离数据库。
import assert from "node:assert/strict";
import { withNovelBrowser } from "./isolated-chromium.mjs";

const title = "渡河手记-" + Date.now();
const chapters = Array.from({ length: 1000 }, (_, i) => {
  const heading = i === 500 ? "第500章" : `第${i + 1}章`;
  const scenes = i === 1 ? Array.from({ length: 502 }, (_, s) => `第${s + 1}场\n\n长章证据${s + 1}。`).join("\n\n") : `记载第${i + 1}个决定。`;
  return heading + "\n\n" + scenes;
});
await withNovelBrowser(() => undefined, async ({ base, token, evaluate, click, until, errors }) => {
  const read = path => fetch(base + path, { headers: { "X-Nova-Novel-Token": token } }).then(response => response.json());
  const wait = (expression, label) => until(() => evaluate(expression), label, 30000);
  const setValue = (selector, value) => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),"value").set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event("input",{bubbles:true}));})()`);
  const before = await read("/api/bootstrap");
  await click("button", "导入已有小说");
  await evaluate(`{
    const original = window.fetch.bind(window);
    const dropped = new Set();
    window.importRequests = [];
    window.fetch = async (input, init) => {
      const path = new URL(typeof input === "string" ? input : input.url, location.href).pathname;
      const response = await original(input, init);
      if (path === "/api/import" || path === "/api/import/append") {
        const body = JSON.parse(init.body);
        window.importRequests.push({ path, key: body.idempotencyKey, scenes: body.chapters.reduce((n,c)=>n+c.scenes.length,0), receiptOnly: body.includeSnapshot === false });
        if (response.ok && !dropped.has(path)) { dropped.add(path); throw new TypeError("测试：已写入服务器，响应丢失"); }
      }
      return response;
    };
  }`);
  const dialog = "[aria-label=导入已有小说]";
  await setValue(dialog + " input[data-autofocus]", title);
  await setValue(dialog + " textarea", chapters.join("\n\n"));
  await click(dialog + " button", "分析并预览分章");
  await wait("document.querySelector('.import-preview-summary')?.textContent.includes('1000 章 · 1501 场')", "看到全书预览");
  assert.equal(await evaluate("document.querySelectorAll('.import-chapter-head').length"), 20);
  assert.equal(await evaluate("document.querySelectorAll('.ingest-option')[1].disabled"), true);
  await click(dialog + " button", "仅分章入库");
  await click(dialog + " button", "重试当前批次");
  await wait("window.importRequests.some(r=>r.path.endsWith('append')) && !!document.querySelector('.import-dialog [role=alert]')", "追加回执丢失");
  await click(dialog + " button", "重试当前批次");
  await wait("document.querySelector('.import-dialog header h2')?.textContent==='书稿已导入'", "完成页");
  assert.ok(await evaluate("document.querySelector('.import-dialog header').textContent.includes('1000 章、1501 场')"));
  const requests = await evaluate("window.importRequests");
  assert.deepEqual(requests.map(r => r.scenes), [500, 500, 500, 500, 500, 1]);
  assert.equal(requests[0].key, requests[1].key);
  assert.equal(requests[2].key, requests[3].key);
  assert.equal(new Set(requests.map(r => r.key)).size, 4);
  assert.ok(requests.every(r => r.receiptOnly));
  await click(dialog + " button", "打开作品分析");
  await wait("!document.querySelector('.import-dialog') && document.querySelector('.breadcrumbs')?.textContent.includes('作品分析')", "从完成页进入作品分析");
  const after = await read("/api/bootstrap");
  assert.equal(after.projects.length, before.projects.length + 1);
  const project = after.projects.find(p => p.title === title);
  const current = await read("/api/bootstrap?projectId=" + project.projectId);
  assert.equal(current.chapters.length, 1000);
  assert.equal(current.scenes.length, 1501);
  assert.equal(current.chapters.filter(c => c.title === "第500章").length, 2);
  assert.equal(current.scenes.filter(s => s.chapterId === current.chapters[1].chapterId).at(-1)?.body, "长章证据502。");
  assert.equal(current.scenes.at(-1).body, "记载第1000个决定。");
  assert.equal(current.revisions.length, 4);
  assert.deepEqual(errors, []);
  console.log("PASS Chromium 导入 1,000 章、1,501 场。预览显示 20 章，双重回执丢失后四批仅写入一次，跨批巨章与相邻同名章保留，尾句完整，可离线进入作品分析。");
});
