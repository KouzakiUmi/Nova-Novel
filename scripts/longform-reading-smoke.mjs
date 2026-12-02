// 先构建 shared/server/web，然后运行 node scripts/longform-reading-smoke.mjs。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { DomainStore } from "../packages/server/dist/store.js";
import { SqliteKnowledgeService } from "../packages/server/dist/knowledge/index.js";
import { withNovelBrowser } from "./isolated-chromium.mjs";

const Database = createRequire(new URL("../packages/server/package.json", import.meta.url))("better-sqlite3");
const anchor = "沿岸的人把柳风的银扣收在窗台下面。";
const later = "三枚红印已经暴露了密信。";
const scenes = [
  { title: "离岸", body: "水声和昨晚一样。\n\n" + anchor },
  { title: "重逢", body: ["渡口下起了雨。", "故人把小柳的行李寄放在茶铺。", ...Array.from({ length: 35 }, (_, i) => `远山的雾气未散，石阶上留下第 ${i + 1} 道湿痕。`)].join("\n\n") },
  { title: "封信", body: "柳风收到了最后一封信。" + later },
];

function seed(databasePath) {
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

await withNovelBrowser(seed, async ({ fixture: { head, projectId }, base, token, cdp, evaluate, click, until, selected, errors, paths }) => {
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
  const writingScroll = await evaluate("(()=>{const paper=document.querySelector('.paper-scroll');paper.scrollTop=380;return paper.scrollTop;})()");
  assert.ok(writingScroll >= 350, "出发位置应已滚离页首：" + JSON.stringify(await evaluate("['.paper-scroll','.editor-stage','.editor-workspace','.manuscript-editor'].map(s => {const e=document.querySelector(s);return [s,e.clientHeight,e.scrollHeight]})")));
  await click(brief + " blockquote button", "离岸");
  await selected(anchor);
  await click(".assistant-tabs button", "写前回顾");
  await click(brief + " blockquote button", "离岸");
  await click(".reading-return button", "返回写作处");
  await selected("小柳");
  assert.equal(await evaluate("document.querySelector('.paper-scroll').scrollTop"), writingScroll);
  assert.equal(await evaluate("!!document.querySelector('.reading-return')"), false);
  await click(".assistant-tabs button", "写前回顾");
  await click(brief + " blockquote button", "离岸");
  await selected(anchor);
  await click(".nav-button", "资料");
  await click(".research-query button", "检索证据");
  await click(".research-ledger summary", "查阅本次检索范围内的账本记录");
  await evaluate(`(()=>{const field=document.querySelector('.research-ledger input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'随身信物');field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until(() => evaluate("document.querySelector('.research-ledger')?.innerText.includes('银扣')"), "筛选随身信物");
  await click(".nav-button", "写作");
  assert.equal(await evaluate("!!document.querySelector('.reading-return')"), false);
  assert.ok(paths.includes("/api/context/query"));
  assert.ok(paths.some(path => path.endsWith("/backlinks")));
  assert.ok(!paths.includes("/api/generate"), "查阅应在模型未连接时独立完成");
  assert.deepEqual(errors, []);
  const response = await fetch(base + "/api/bootstrap?projectId=" + projectId, { headers: { "X-Nova-Novel-Token": token } });
  assert.equal(response.status, 200);
  const final = await response.json();
  assert.equal(final.branches.find(branch => branch.branchId === final.activeProject.activeBranchId).headRevisionId, head);
  // Reading on its own kept the revision stable. Now change the source explicitly during a same-scene visit.
  await click(".assistant-tabs button", "写前回顾");
  await click(brief + " blockquote button", "离岸");
  await until(() => evaluate("!!document.querySelector('.reading-return button') && !getSelection().isCollapsed"), "场内查阅");
  await cdp("Input.insertText", { text: "作者临时修订这处证据。" });
  await click(".reading-return button", "返回写作处");
  await until(() => evaluate("document.body.innerText.includes('正文已有变化') && getSelection().isCollapsed"), "原稿变化后保留新文字");
  assert.ok(await evaluate("document.querySelector('.manuscript-editor').innerText.includes('作者临时修订这处证据。')"));
  console.log("PASS  Chromium 阅读回归。连续查引文后返回重逢，恢复小柳选区及 " + writingScroll + "px 纸面滚动。资料页可筛选随身信物，普通导航清理返回点。查阅保持版本，新改正文得到保留并提示重新定位。");
});
