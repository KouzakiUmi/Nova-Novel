import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const root = resolve(process.argv[2] ?? `artifacts/annotations-${randomUUID()}`);
await mkdir(root, { recursive: true });
const serverUrl = process.env.SERVER_URL ?? "http://127.0.0.1:43110";
const cdpPort = Number(process.env.CDP_PORT ?? 9222);
const consoleErrors = [];
const events = [];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, label, attempts = 120) { for (let i = 0; i < attempts; i++) { const value = await fn(); if (value) return value; await wait(100); } throw new Error(`等待超时：${label}`); }
const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const target = targets.find(item => item.type === "page") ?? targets[0];
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); });
let nextId = 1;
const pending = new Map();
ws.addEventListener("message", event => {
  const message = JSON.parse(event.data);
  if (message.id) { const entry = pending.get(message.id); if (entry) { pending.delete(message.id); message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result); } }
  else { events.push(message); if (message.method === "Runtime.exceptionThrown" || message.method === "Log.entryAdded" && message.params?.entry?.level === "error") consoleErrors.push(message); }
});
function send(method, params = {}) { return new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); }); }
async function evaluate(expression) { const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result?.value; }
async function waitBody(text) { return until(() => evaluate(`document.body?.innerText.includes(${JSON.stringify(text)})`), text); }
async function clickText(text) { const clicked = await evaluate(`(()=>{const e=[...document.querySelectorAll('button')].find(x=>x.textContent.includes(${JSON.stringify(text)}));if(e){e.click();return true}return false})()`); assert.ok(clicked, `找不到按钮：${text}`); }
async function setNative(selector, value) { await evaluate(`(()=>{const i=document.querySelector(${JSON.stringify(selector)});const proto=i instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(i,${JSON.stringify(value)});i.dispatchEvent(new Event('input',{bubbles:true}));})()`); }
async function openBoard() {
  await evaluate(`[...document.querySelectorAll(".nav-button")].find(b => b.textContent === "故事").click()`);
  await clickText("伏笔");
  await until(() => evaluate("!!document.querySelector('.foreshadow-board')"), "伏笔列表");
}
async function selectOpeningPassage() {
  await evaluate("(()=>{const editor=document.querySelector('.manuscript-editor');editor.focus();const node=editor.querySelector('p')?.firstChild;if(!node)throw new Error('no text');const range=document.createRange();range.setStart(node,0);range.setEnd(node,Math.min(12,node.textContent.length));const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);editor.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));document.dispatchEvent(new Event('selectionchange',{bubbles:true}));})()");
  await until(() => evaluate("Boolean(document.querySelector('.selection-toolbar'))"), "选区工具栏");
  await evaluate("document.querySelector('.selection-toolbar button:last-child').click()");
  await until(() => evaluate("Boolean(document.querySelector('textarea[aria-label=批注内容]'))"), "选区批注");
}

try {
  await send("Page.enable"); await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }); await send("Runtime.enable"); await send("Log.enable"); await send("Log.clear"); await send("Runtime.discardConsoleEntries");
  await send("Page.navigate", { url: serverUrl });
  await waitBody("创作起步");
  await clickText("写作");
  await selectOpeningPassage();
  await setNative('textarea[aria-label="批注内容"]', "这里为什么突然决定？先保留疑问。");
  await clickText("保存批注");
  await waitBody("这里为什么突然决定？先保留疑问。");
  await clickText("标为解决");
  await evaluate("document.querySelector('select[aria-label=\"筛选批注\"]').value='resolved';document.querySelector('select[aria-label=\"筛选批注\"]').dispatchEvent(new Event('change',{bubbles:true}))");
  await waitBody("重新打开");
  await clickText("重新打开");
  const bootstrap = await (await fetch(`${serverUrl}/api/bootstrap`)).json();
  const scene = bootstrap.scenes[0];
  const save = await fetch(`${serverUrl}/api/scenes/${scene.sceneId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ baseRevisionId: scene.baseRevisionId, body: `这段原文已经改变。${scene.body.slice(12)}` }) });
  assert.equal(save.status, 200);
  await send("Page.reload", { ignoreCache: true });
  await waitBody("创作起步");
  await clickText("写作");
  await clickText("批注");
  await waitBody("原文已变化，请重新确认这段批注");
  const screenshot = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(join(root, "annotation-stale.png"), Buffer.from(screenshot.data, "base64"));
  const before = await (await fetch(`${serverUrl}/api/bootstrap`)).json();
  const appendResponse = await fetch(`${serverUrl}/api/import/append`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: before.activeProject.projectId, baseRevisionId: before.scenes[0].baseRevisionId, chapters: [{ title: "次章 · 秋分", scenes: [{ title: "信笺重现", body: "旧信再次出现在窗前。" }] }] }),
  });
  assert.equal(appendResponse.status, 201);
  const appended = await appendResponse.json();
  const destination = appended.snapshot.scenes.at(-1);
  const setup = appended.snapshot.scenes[0];
  await send("Page.reload", { ignoreCache: true });
  await waitBody("创作起步");
  await clickText("写作");
  await until(() => evaluate("!!document.querySelector('.manuscript-editor p')"), "写作正文");
  await selectOpeningPassage();
  await evaluate("(()=>{const select=document.querySelector('[aria-label=批注类型]'); select.value='foreshadow';select.dispatchEvent(new Event('change',{bubbles:true}))})()");
  await setNative('textarea[aria-label="批注内容"]', "留意这封旧信");
  await clickText("保存伏笔");
  await waitBody("选择回收场");
  await clickText("记录整场想法");
  await setNative('textarea[aria-label="批注内容"]', "未定的承诺");
  await clickText("保存伏笔");
  await until(() => evaluate("document.querySelectorAll('.annotation-body').length >= 3"), "保存整场伏笔");
  await openBoard();
  await waitBody("待回收 2");
  await waitBody("关联整场");
  await setNative('[aria-label="查找伏笔"]', "旧信");
  await waitBody("原文锚点有效");
  await clickText("选择回收场");
  await setNative('[aria-label="搜索回收场"]', "信笺重现");
  await evaluate("document.querySelector('.payoff-option input').click()");
  await clickText("确认回收");
  await waitBody("已回收 1");
  await clickText("已回收 1");
  await waitBody("回收 ·");
  await clickText("回收 ·");
  await until(() => evaluate("document.querySelector('.scene-title-block h1')?.textContent === '信笺重现'"), "回到回收场");
  await openBoard();
  await clickText("已回收 1");
  await clickText("埋设 ·");
  await until(() => evaluate(`document.querySelector('.scene-title-block h1')?.textContent === ${JSON.stringify(setup.title)}`), "回到埋设场");
  const accepted = await (await fetch(`${serverUrl}/api/bootstrap`)).json();
  const resolved = accepted.annotations.find(a => a.kind === "foreshadow" && a.body === "留意这封旧信");
  assert.equal(resolved.payoffSceneId, destination.sceneId);
  assert.equal(accepted.scenes[0].baseRevisionId, appended.revision.revisionId);
  const revise = await fetch(`${serverUrl}/api/scenes/${setup.sceneId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ baseRevisionId: appended.revision.revisionId, body: "新增段落。" + setup.body }) });
  assert.equal(revise.status, 200);
  await send("Page.reload", { ignoreCache: true });
  await waitBody("创作起步");
  await openBoard();
  await clickText("已回收 1");
  await waitBody("原文锚点已变化");
  await clickText("重新打开伏笔");
  await waitBody("待回收 2");
  const reopened = await (await fetch(`${serverUrl}/api/bootstrap`)).json();
  const actual = reopened.annotations.find(a => a.annotationId === resolved.annotationId);
  assert.equal(actual.status, "open");
  assert.equal(actual.payoffSceneId, undefined);
  assert.equal(reopened.scenes.find(s => s.sceneId === destination.sceneId).body, destination.body);
  assert.equal(consoleErrors.length, 0);
  const report = { passed: true, annotationCreated: true, resolvedAndReopened: true, staleAfterBodyChange: true, anchoredAndWholeSceneForeshadow: true, followedBothScenes: true, payoffClearedOnReopen: true, consoleErrors: consoleErrors.length };
  await writeFile(join(root, "report.json"), JSON.stringify({ ...report, events }, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await writeFile(join(root, "failure.json"), JSON.stringify({ error: String(error), consoleErrors, events: events.slice(-30) }, null, 2));
  throw error;
} finally { ws.close(); }
