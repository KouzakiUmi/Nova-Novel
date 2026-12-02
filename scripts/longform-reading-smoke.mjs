// 先构建 shared/server/web，然后运行 node scripts/longform-reading-smoke.mjs。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { DomainStore } from "../packages/server/dist/store.js";
import { SqliteKnowledgeService } from "../packages/server/dist/knowledge/index.js";

const browserPath = [process.env.NOVA_BROWSER, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium"].find(path => path && existsSync(path));
assert.ok(browserPath, "请通过 NOVA_BROWSER 指定本机 Chromium");
const Database = createRequire(new URL("../packages/server/package.json", import.meta.url))("better-sqlite3");
const dir = await mkdtemp(join(tmpdir(), "nova-longform-reading-"));
const databasePath = join(dir, "novel.sqlite");
const anchor = "沿岸的人把柳风的银扣收在窗台下面。";
const later = "三枚红印已经暴露了密信。";
const scenes = [
  { title: "离岸", body: "水声和昨晚一样。\n\n" + anchor },
  { title: "重逢", body: "渡口下起了雨。\n\n故人把小柳的行李寄放在茶铺。" },
  { title: "封信", body: "柳风收到了最后一封信。" + later },
];
let service, chrome, socket, base;
const token = randomUUID();

function seed() {
  const db = new Database(databasePath);
  try {
    const store = new DomainStore(db);
    const knowledge = new SqliteKnowledgeService(db);
    const example = store.getProject();
    const { project, revision } = store.importProject({ title: "渡口手记", chapters: [{ title: "潮落时", scenes }] });
    store.updateProject(example.projectId, { archived: true });
    const ids = { projectId: project.projectId, routeId: project.activeRouteId };
    const entityId = knowledge.addEntity({ ...ids, type: "character", name: "柳风", sourceKind: "author_setting", reviewState: "confirmed" });
    knowledge.addAlias(project.projectId, entityId, "小柳");
    let head = revision.revisionId;
    for (const scene of store.listScenes(project.projectId)) {
      head = store.saveScene(scene.sceneId, { baseRevisionId: head, patch: { storyTime: String(scene.narrationOrder), pov: entityId, entityIds: [entityId] } }).revision.revisionId;
    }
    const all = store.listScenes(project.projectId);
    knowledge.beginRevisionIndex(project.projectId, head, all.map(scene => scene.sceneId));
    for (const scene of all) knowledge.indexScene(scene, head);
    const evidence = knowledge.listSceneEvidence(project.projectId, all[0].sceneId, head).find(e => e.quote === anchor);
    assert.ok(evidence);
    knowledge.addFact({ ...ids, subjectId: entityId, predicate: "随身信物", value: "银扣", semanticType: "world_fact",
      sourceKind: "manuscript", reviewState: "confirmed", validFromOrder: 1, evidenceIds: [evidence.evidenceId] });
    return { head, projectId: project.projectId };
  } finally { db.close(); }
}

async function until(read, label) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await delay(80);
  }
  throw new Error("等待超时：" + label);
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, "exit");
  child.kill();
  await Promise.race([exit, delay(2500, undefined, { ref: false })]);
}

try {
  const { head, projectId } = seed();
  const childOptions = { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] };
  service = spawn(process.execPath, ["packages/server/dist/index.js"], { ...childOptions,
    env: { ...process.env, NOVA_NOVEL_PORT: "0", NOVA_NOVEL_HOST: "127.0.0.1", NOVA_NOVEL_DATA_DIR: dir, NOVA_NOVEL_DB_PATH: databasePath,
      NOVA_NOVEL_PAIR_TOKEN: token, NOVA_NOVEL_WEB_ROOT: resolve("packages/web/dist") } });
  let serviceOutput = "";
  service.stdout.on("data", data => { serviceOutput += data; });
  service.stderr.on("data", data => { serviceOutput += data; });
  base = await until(() => {
    if (service.exitCode !== null) throw new Error("测试服务已退出：" + serviceOutput.slice(-1600));
    return serviceOutput.match(/Nova Novel ready at (http:\/\/[^\s]+)/)?.[1];
  }, "本机服务");
  const profile = join(dir, "chromium");
  chrome = spawn(browserPath, ["--headless=new", "--disable-gpu", "--disable-background-networking", "--no-first-run",
    "--no-default-browser-check", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], { windowsHide: true, stdio: "ignore" });
  const port = await until(async () => {
    if (chrome.exitCode !== null) throw new Error("Chromium 已退出：" + chrome.exitCode);
    try { return (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]; }
    catch { return null; }
  }, "隔离浏览器");
  const tabs = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl);
  await once(socket, "open");
  let id = 0;
  const pending = new Map();
  const errors = [];
  const paths = [];
  socket.addEventListener("message", event => {
    const msg = JSON.parse(String(event.data));
    if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.text);
    if (msg.method === "Network.requestWillBeSent") paths.push(new URL(msg.params.request.url).pathname);
    if (!msg.id || !pending.has(msg.id)) return;
    const done = pending.get(msg.id); pending.delete(msg.id);
    clearTimeout(done.timer);
    if (msg.error) done.reject(new Error(msg.error.message));
    else done.resolve(msg.result);
  });
  const cdp = (method, params = {}) => new Promise((resolveResult, reject) => {
    const call = ++id;
    const timer = setTimeout(() => { pending.delete(call); reject(new Error("CDP 超时：" + method)); }, 12000);
    pending.set(call, { resolve: resolveResult, reject, timer });
    socket.send(JSON.stringify({ id: call, method, params }));
  });
  const evaluate = async expression => {
    const result = await cdp("Runtime.evaluate", { expression, userGesture: true, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const click = (selector, label = "") => until(() => evaluate(`(() => {
    const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length && !e.disabled && e.textContent.includes(${JSON.stringify(label)}));
    if (!node) return false;
    node.click(); return true;
  })()`), "点击 " + (label || selector));
  const selected = quote => until(() => evaluate(`getSelection().toString() === ${JSON.stringify(quote)} && !!getSelection().anchorNode?.parentElement.closest('.manuscript-editor')`), "编辑器选中原文 " + quote);
  await cdp("Runtime.enable");
  await cdp("Network.enable");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1450, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp("Page.navigate", { url: base + "/#pair=" + token });
  await click(".nav-section-toggle", "创作工具");
  await click(".nav-button", "元素");
  await click(".element-list button", "柳风");
  await click(".detail-tabs button", "正文反链");
  await click(".backlinks-filter input");
  await until(() => evaluate("document.querySelectorAll('.backlink-scene').length === 1"), "只看账本引用");
  await click('.backlink-scene button[aria-label="打开场景「离岸」"]');
  await selected(anchor);

  await click(".nav-button", "元素");
  await click(".detail-tabs button", "正文反链");
  await click('.backlink-scene button[aria-label="打开场景「重逢」"]');
  await selected("小柳");
  await click(".assistant-tabs button", "写前回顾");
  const brief = '[aria-label="写前回顾"].side-panel-content';
  await until(() => evaluate(`document.querySelector(${JSON.stringify(brief)})?.innerText.includes(${JSON.stringify(anchor)})`), "早先章节的证据");
  const text = await evaluate(`document.querySelector(${JSON.stringify(brief)}).innerText`);
  assert.ok(text.includes("随身信物") && text.includes("银扣"));
  assert.ok(!text.includes(later), "下一章的原文不得进入本场写前回顾");
  await click(brief + " blockquote button", "离岸");
  await selected(anchor);
  assert.ok(paths.includes("/api/context/query"));
  assert.ok(paths.some(path => path.endsWith("/backlinks")));
  assert.ok(!paths.includes("/api/generate"), "查阅应在模型未连接时独立完成");
  assert.deepEqual(errors, []);
  const response = await fetch(base + "/api/bootstrap?projectId=" + projectId, { headers: { "X-Nova-Novel-Token": token } });
  assert.equal(response.status, 200);
  const final = await response.json();
  assert.equal(final.branches.find(branch => branch.branchId === final.activeProject.activeBranchId).headRevisionId, head);
  console.log("PASS  Chromium：账本引文与别名均定位到选区；写前回顾显示早先证据，过滤未来文本，可跨场回查；作品版本未改变。");
  await cdp("Browser.close").catch(() => {});
} finally {
  socket?.close();
  await stop(chrome);
  await stop(service);
  assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
  assert.ok(resolve(dir).startsWith(resolve(tmpdir(), "nova-longform-reading-")));
  await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
}
