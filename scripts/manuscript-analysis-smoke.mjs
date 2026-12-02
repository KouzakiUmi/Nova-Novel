// On a built workspace, run node scripts/manuscript-analysis-smoke.mjs.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DomainStore } from "../packages/server/dist/store.js";
import { SqliteKnowledgeService } from "../packages/server/dist/knowledge/index.js";
import { withNovelBrowser } from "./isolated-chromium.mjs";

const Database = createRequire(new URL("../packages/server/package.json", import.meta.url))("better-sqlite3");
const firstParagraph = "熄灭的海灯照见了银扣，另一盏海灯也照到了银扣。";
const secondParagraph = "海灯照不远，渔人只听到晚钟。";
const duplicate = "泊星。";
const frozenQuote = "旧账本最后一段。";
const legacyBody = "旧稿起笔。\n\n东岸。\n \n" + duplicate + "\n　\n" + duplicate + "\n\t\n" + duplicate + "\n\n" + frozenQuote;

function seed(databasePath) {
  const db = new Database(databasePath);
  try {
    const store = new DomainStore(db);
    const knowledge = new SqliteKnowledgeService(db);
    const example = store.getProject();
    const chapters = Array.from({ length: 1000 }, (_, i) => ({
      title: "航海日志 " + (i + 1),
      scenes: [{ title: "行舟 " + (i + 1), body: i === 999 ? firstParagraph + "\n\n" + secondParagraph : "小船离开了江口。" }],
    }));
    chapters[998].scenes[0].body = legacyBody;
    const { project, revision } = store.importProject({ title: "千章海记", chapters: chapters.slice(0, 500) });
    const { revision: head } = store.appendImportedChapters({ projectId: project.projectId, baseRevisionId: revision.revisionId, chapters: chapters.slice(500) });
    store.updateProject(example.projectId, { archived: true });
    const scenes = store.listScenes(project.projectId, head.revisionId);
    const last = scenes.at(-1);
    // Include one accepted ledger source, without an AI provider or ingest run.
    knowledge.indexScene(last, head.revisionId);
    const ids = { projectId: project.projectId, routeId: project.activeRouteId };
    const entityId = knowledge.addEntity({ ...ids, type: "item", name: "银扣", sourceKind: "author_setting", reviewState: "confirmed" });
    const evidence = knowledge.listSceneEvidence(project.projectId, last.sceneId, head.revisionId).find(e => e.quote === firstParagraph);
    assert.ok(evidence);
    knowledge.addFact({ ...ids, subjectId: entityId, predicate: "所见", value: "海灯下", semanticType: "world_fact", reviewState: "confirmed", sourceKind: "manuscript", evidenceIds: [evidence.evidenceId] });
    const legacy = scenes.at(-2);
    knowledge.indexScene(legacy, head.revisionId);
    const frozen = knowledge.listSceneEvidence(project.projectId, legacy.sceneId, head.revisionId).find(e => e.quote === frozenQuote);
    assert.equal(frozen.blockId, legacy.sceneId + "_b3");
    knowledge.addFact({ ...ids, subjectId: entityId, predicate: "记载", value: "旧账本", semanticType: "world_fact", reviewState: "confirmed", sourceKind: "manuscript", evidenceIds: [frozen.evidenceId] });
    return { projectId: project.projectId, revisionId: head.revisionId };
  } finally { db.close(); }
}

await withNovelBrowser(seed, async ({ fixture, dir, base, token, cdp, evaluate, click, until, selected, errors, paths }) => {
  const has = expression => until(() => evaluate(expression), expression);
  const fill = async (label, value) => {
    const name = JSON.stringify(label);
    const field = `([...document.querySelectorAll('input,textarea,select')].find(node=>node.getAttribute('aria-label')===${name} || [...(node.labels??[])].some(l=>l.textContent.trim()===${name})))`;
    await has("!!" + field);
    await evaluate(`(() => {const node=${field};
      const proto=node.tagName==='SELECT'?HTMLSelectElement.prototype:node.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(node,${JSON.stringify(value)});
      node.dispatchEvent(new Event(node.tagName==='SELECT'?'change':'input',{bubbles:true}));
    })()`);
  };
  const tableValues = () => evaluate("[...document.querySelectorAll('.distribution-chart details tbody tr')].map(row=>row.cells[1].textContent)");
  await click("button", "分析已有正文");
  await has("document.querySelectorAll('.analysis-bar').length > 1");
  const columns = await evaluate("document.querySelectorAll('.analysis-bar').length");
  assert.ok(columns <= 48);
  await click(".distribution-chart details summary", "查看图表数据");
  assert.equal((await tableValues()).length, columns);
  await cdp("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
  await click(".distribution-chart button", "导出 SVG 图表");
  const exported = await until(async () => (await readdir(dir)).find(name => name.endsWith(".svg")), "下载 SVG");
  const svg = await readFile(join(dir, exported), "utf8");
  assert.match(svg, /<svg[^>]*xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.match(svg, /<title>[^<]*千章海记/);
  assert.match(svg, /1000|1,000/);

  await cdp("Emulation.setDeviceMetricsOverride", { width: 780, height: 780, deviceScaleFactor: 1, mobile: false });
  await has("window.innerWidth === 780");
  assert.ok(await evaluate("document.querySelector('.manuscript-analysis').scrollWidth <= document.querySelector('.manuscript-analysis').clientWidth + 1"), "窄窗口出现全页横向溢出");
  await cdp("Page.bringToFront");
  await evaluate("document.querySelector('.distribution-chart tbody tr:last-child button').focus()");
  assert.ok(await evaluate("document.activeElement.matches('.distribution-chart tbody tr:last-child button')"));
  const space = { key: " ", code: "Space", windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 };
  await cdp("Input.dispatchKeyEvent", { ...space, type: "keyDown", text: " " });
  await cdp("Input.dispatchKeyEvent", { ...space, type: "keyUp" });
  await has("Number(document.querySelector('.analysis-range input').value) > 1");
  assert.equal(await evaluate("document.querySelectorAll('.analysis-range input')[1].value"), "1000");

  await fill("起始章", "1000");
  await fill("结束章", "1000");
  await click("button", "应用范围");
  await has("document.querySelectorAll('.analysis-bar').length === 1");
  await click("button", "名称提及");
  await fill("自定义词", "海灯");
  await click("button", "查找提及");
  await has("document.querySelector('.analysis-bar title')?.textContent.includes('1 命中场数')");
  await click(".analysis-row-actions button", "定位引文");
  await selected("海灯");
  await click("button", "返回作品分析");
  assert.equal(await evaluate("document.querySelector('[aria-label=\"自定义词\"]').value"), "海灯");
  await click("button", "账本引证");
  await has("document.querySelector('.analysis-bar title')?.textContent.includes('1 有引证的场数')");
  await click(".analysis-row-actions button", "段落篇幅");
  await has("document.querySelectorAll('.scene-paragraphs .analysis-bar').length === 2");
  await click(".scene-paragraphs details summary", "查看图表数据");
  await click(".scene-paragraphs details tbody button", "第 2 段");
  await click(".scene-paragraphs .source-row", "第 2 段");
  await selected(secondParagraph);
  await click("button", "返回作品分析");
  await click("button", "词语共现");
  await fill("要比较的词语", "海灯，银扣，晚钟");
  await click("button", "生成共现矩阵");
  await has("!!document.querySelector('[aria-label=\"海灯与海灯：2段\"]')");
  await click('[aria-label="银扣与晚钟：0段"]');
  assert.equal(await evaluate("document.querySelectorAll('.term-matrix .source-row').length"), 0);
  await click('[aria-label="海灯与晚钟：1段"]');
  await click(".term-matrix .source-row", "晚钟");
  await selected(secondParagraph);
  await click("button", "返回作品分析");
  await has("!!document.querySelector('[aria-label=\"海灯与晚钟：1段\"]')");
  assert.ok(await evaluate("document.body.innerText.includes('行舟 1000')"));
  await fill("起始章", "999");
  await fill("结束章", "999");
  await click("button", "应用范围");
  await click("button", "账本引证");
  await has("document.querySelector('.analysis-detail h2')?.textContent.includes('999')");
  await click(".analysis-row-actions button", "定位引文");
  await selected(frozenQuote);
  await click("button", "返回作品分析");
  await click(".analysis-row-actions button", "段落篇幅");
  await has("document.querySelectorAll('.scene-paragraphs .analysis-bar').length === 6");
  await click(".scene-paragraphs details summary", "查看图表数据");
  await click(".scene-paragraphs details tbody button", "第 5 段");
  await click(".scene-paragraphs .source-row", "第 5 段");
  async function selectedThirdDuplicate() {
    await selected(duplicate);
    const priorBreaks = await evaluate("(()=>{const range=getSelection().getRangeAt(0).cloneRange();const node=range.startContainer;const p=(node.nodeType===1?node:node.parentElement).closest('p');range.setStart(p,0);return range.cloneContents().querySelectorAll('br').length;})()");
    assert.equal(priorBreaks, 6, "应选中第三次重复原句");
  }
  await selectedThirdDuplicate();
  await click("button", "返回作品分析");
  await click("button", "词语共现");
  await fill("要比较的词语", "东岸，泊星");
  await click("button", "生成共现矩阵");
  await has("!!document.querySelector('[aria-label=\"东岸与泊星：0段\"]')");
  await click('[aria-label="泊星与泊星：3段"]');
  await click(".term-matrix .source-row", "第 5 段");
  await selectedThirdDuplicate();
  await click("button", "返回作品分析");
  await click("button", "AI 提取与审阅");
  assert.ok(paths.includes("/api/manuscript-analysis"));
  assert.ok(!paths.some(path => ["/api/generate", "/api/ingest/start", "/api/ingest/plan"].includes(path)), "离线阅读意外触发了模型或提取");
  assert.deepEqual(errors, []);
  const response = await fetch(base + "/api/bootstrap?projectId=" + fixture.projectId, { headers: { "X-Nova-Novel-Token": token } });
  assert.equal(response.status, 200);
  const final = await response.json();
  assert.equal(final.branches.find(branch => branch.branchId === final.activeProject.activeBranchId).headRevisionId, fixture.revisionId);
  console.log("PASS  Chromium 1000 章分析。总览、SVG、780px 键盘选章、账本引证和词语矩阵通过。三种空白行均分段；两个图表都选中第三次重复原句，旧证据块仍可回查，阅读保持版本。");
});
