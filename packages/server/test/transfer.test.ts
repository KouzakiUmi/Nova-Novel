import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { WorkspaceSnapshot } from "@nova-novel/shared";
import { DomainStore } from "../src/store.js";
import { exportBackup, exportMarkdown, parseManuscript, summarizeManuscript, sliceManuscript, sliceByChapterPattern, headingCandidates } from "../src/transfer.js";
import { chunkImportUnits, flattenImportChapters, planImportBatches } from "@nova-novel/shared";
import { planManuscriptIngest } from "../src/agent/ingest-planner.js";

test("import previews measure mixed prose in the same words as the manuscript reader", () => {
  const { chapters } = parseManuscript("第一章\n\n见字，Hello world！ 2026\n\n第二章\n\n再见。");
  assert.equal(summarizeManuscript(chapters, false).wordCount, 7);
});

test("markdown manuscript import creates chapters and scenes with one initial revision", () => {
  const db = new Database(":memory:");
  try {
    const store = new DomainStore(db);
    const parsed = parseManuscript("# 第一章\n\n## 第一场\n\n正文甲\n\n---\n\n## 第二场\n\n正文乙\n\n# 第二章\n\n## 第三场\n\n正文丙");
    assert.equal(parsed.chapters.length, 2);
    assert.equal(parsed.chapters[0]?.scenes.length, 2);
    assert.equal(parsed.chapters[0]?.scenes[0]?.body, "正文甲");
    assert.equal(parsed.chapters[0]?.scenes[1]?.body, "正文乙");
    assert.equal(parsed.chapters[1]?.scenes[0]?.body, "正文丙");
    const imported = store.importProject({ title: "导入测试", chapters: parsed.chapters });
    assert.equal(imported.project.title, "导入测试");
    assert.equal(store.listChapters(imported.project.projectId).length, 2);
    assert.equal(store.listScenes(imported.project.projectId).length, 3);
    assert.equal(store.listScenes(imported.project.projectId).map(scene => scene.narrationOrder).join(","), "1,2,3");
    assert.equal(store.listRevisions(imported.project.projectId).length, 1);
    assert.equal(store.listRevisions(imported.project.projectId)[0]?.name, "导入作品");
    const snapshot = {
      activeProject: imported.project,
      chapters: store.listChapters(imported.project.projectId),
      scenes: store.listScenes(imported.project.projectId),
      branches: [], routes: [], elements: [], facts: [], events: [], evidence: [], notes: [], annotations: [], characterArcs: [], authoringDraft: {}, revisions: [], workflows: [], workflowRuns: [], storyGraph: {}, tasks: [], connection: {},
    } as unknown as WorkspaceSnapshot;
    const markdown = exportMarkdown(snapshot);
    const roundtrip = parseManuscript(markdown);
    assert.equal(roundtrip.chapters.length, 2);
    assert.equal(roundtrip.chapters[0]?.scenes[0]?.body, "正文甲");
    assert.equal(roundtrip.chapters[1]?.scenes[0]?.body, "正文丙");
    const backupObject = exportBackup(snapshot);
    assert.ok(!("workflows" in backupObject));
    const backup = JSON.stringify(backupObject);
    assert.ok(!backup.includes("apiKey"));
    assert.ok(!backup.includes("NOVA_NOVEL_PAIR_TOKEN"));
  } finally { db.close(); }
});

test("plain chinese novel splits by 第X章 headings without markdown", () => {
  const text = "第一章 雨夜\n\n阿禾把最后一只鞋楦收进纸箱。\n\n第二章 旧收据\n\n柜台底下卡着一张收据。\n\n***\n\n她翻过来，背面写着一行小字。\n\n楔子\n\n很多年以前，铺子还亮着灯。";
  const parsed = parseManuscript(text);
  assert.equal(parsed.chapters.length, 3);
  assert.equal(parsed.chapters[0]?.title, "第一章 雨夜");
  assert.equal(parsed.chapters[1]?.title, "第二章 旧收据");
  assert.equal(parsed.chapters[1]?.scenes.length, 2, "*** 分场");
  assert.equal(parsed.chapters[2]?.title, "楔子");
  assert.equal(parsed.chapters[0]?.scenes[0]?.body, "阿禾把最后一只鞋楦收进纸箱。");
  const preview = summarizeManuscript(parsed.chapters, false);
  assert.equal(preview.chapterCount, 3);
  assert.equal(preview.sceneCount, 4);
  assert.ok(preview.wordCount > 0);
});

test("chapter-like sentences inside prose are not treated as headings", () => {
  const text = "第一章 雨夜\n\n他想起第三章里那句没说完的话，仍觉得不安。\n\n第二章 晴天\n\n雨停了。";
  const parsed = parseManuscript(text);
  assert.equal(parsed.chapters.length, 2);
  assert.ok(parsed.chapters[0]?.scenes[0]?.body.includes("第三章里那句没说完的话"));
});

test("abbreviated ch-XX headings split and strong candidates survive loose cap", () => {
  const text = "第1章 开始\n\n正文一\n\nch-18 战后的休整\n\n正文二\n\nch.19 新的旅程\n\n正文三";
  const parsed = parseManuscript(text);
  assert.equal(parsed.chapters.length, 3);
  assert.equal(parsed.chapters[1]?.title, "ch-18 战后的休整");
  assert.equal(parsed.chapters[2]?.scenes[0]?.body, "正文三");
  const longBook = Array.from({ length: 200 }, (_, i) => `ch-${i + 1}\n\n短句${i}\n\n${"正文。".repeat(20)}`).join("\n\n");
  const candidates = headingCandidates(longBook);
  const headings = candidates.filter(candidate => candidate.text.startsWith("ch-"));
  assert.equal(headings.length, 200, "全部 ch-XX 标题都在候选中");
  const sliced = sliceManuscript(longBook, headings.map(candidate => ({ line: candidate.line, level: "chapter" as const })));
  assert.equal(sliced?.length, 200, "长书后半部分同样可分章");
});

test("append imported chapters extends the same project with CAS protection", () => {
  const db = new Database(":memory:");
  try {
    const store = new DomainStore(db);
    const imported = store.importProject({ title: "分批导入", chapters: parseManuscript("第1章 开始\n\n正文一").chapters });
    const head = imported.revision.revisionId;
    const appended = store.appendImportedChapters({ projectId: imported.project.projectId, baseRevisionId: head, chapters: parseManuscript("第2章 继续\n\n正文二").chapters });
    assert.equal(store.listChapters(imported.project.projectId).length, 2);
    assert.equal(store.listScenes(imported.project.projectId).length, 2);
    assert.equal(store.listScenes(imported.project.projectId)[1]?.narrationOrder, 2);
    assert.equal(store.listRevisions(imported.project.projectId).length, 2);
    assert.throws(() => store.appendImportedChapters({ projectId: imported.project.projectId, baseRevisionId: head, chapters: parseManuscript("第3章 冲突\n\n正文三").chapters }), /已改变/);
    assert.equal(store.listChapters(imported.project.projectId).length, 2, "过期批次不会写入");
    assert.ok(appended.revision.revisionId);
  } finally { db.close(); }
});

test("markdown front matter, toc and ### chapter headings are handled", () => {
  const text = "# 书名\n\n- 作者：某人\n- 来源：https://example.com\n\n---\n\n## 目录\n\n### 分组\n\n1. [第1章](#ch-1)\n\n### 番外1 · 月圆\n\n正文甲\n\n### 第1章 标题。\n\n正文乙";
  const parsed = parseManuscript(text);
  assert.deepEqual(parsed.chapters.map(chapter => chapter.title), ["番外1 · 月圆", "第1章 标题。"]);
  assert.equal(parsed.chapters[0]?.scenes[0]?.body, "正文甲");
  assert.equal(parsed.chapters[1]?.scenes[0]?.body, "正文乙");
});

test("agent supplied chapter pattern slices deterministically", () => {
  const text = "第1章 A\n\n正文一\n\n第2章 B\n\n正文二";
  const chapters = sliceByChapterPattern(text, "^第\\d+章");
  assert.equal(chapters?.length, 2);
  assert.equal(chapters?.[1]?.scenes[0]?.body, "正文二");
  assert.equal(sliceByChapterPattern(text, "(["), null);
});

test("unnumbered short-line chapters fall back to structure inference", () => {
  const text = "雨夜\n\n他说了一句话。\n\n旧收据\n\n她又翻了一遍。\n\n晴天\n\n雨停了。";
  const parsed = parseManuscript(text);
  assert.equal(parsed.chapters.length, 3);
  assert.deepEqual(parsed.chapters.map(chapter => chapter.title), ["雨夜", "旧收据", "晴天"]);
});

test("AI decisions slice original text and ignore hallucinated line numbers", async () => {
  const text = "雨夜\n\n阿禾收铺。\n\n旧收据\n\n柜台底下卡着一张收据。";
  const candidates = headingCandidates(text);
  assert.ok(candidates.some(candidate => candidate.text === "雨夜"));
  const decisions = [{ line: 0, level: "chapter" as const, title: "第一章 雨夜" }, { line: 9999, level: "chapter" as const }, { line: 4, level: "chapter" as const, title: "第二章 旧收据" }];
  const chapters = sliceManuscript(text, decisions);
  assert.equal(chapters?.length, 2);
  assert.equal(chapters?.[0]?.title, "第一章 雨夜");
  assert.equal(chapters?.[0]?.scenes[0]?.body, "阿禾收铺。");
  assert.equal(chapters?.[1]?.scenes[0]?.body, "柜台底下卡着一张收据。");
});

test("ingest planner returns analysis and validated options with local fallback", async () => {
  const digest = { chapterCount: 1, sceneCount: 1, wordCount: 3, titles: ["第1章 A"], head: "正文一", middle: "正文一", tail: "正文一", opening: "第1章 A\n\n正文一" };
  const plan = await planManuscriptIngest(digest, { complete: async () => JSON.stringify({ analysis: "单章短篇", chapterPattern: "^第\d+章", options: [{ id: "standard", title: "分章 + 知识提取", detail: "逐场提取", steps: ["分章"], estimatedCalls: 1, recommended: true, extract: true }] }) });
  assert.equal(plan?.analysis, "单章短篇");
  assert.equal(plan?.chapterPattern, "^第\d+章");
  assert.equal(plan?.options[0]?.extract, true);
  const fallback = await planManuscriptIngest(digest, { complete: async () => "无法判定" });
  assert.equal(fallback, null);
});

test("import chunking splits oversized scenes and respects UTF-8 byte batches", () => {
  const big = "段落一\n\n" + "字".repeat(4_200_000);
  const units = flattenImportChapters([{ title: "第一章", scenes: [{ title: "场1", body: big }] }]);
  assert.ok(units.length >= 2, "单场景超限应按字符预拆");
  const batches = chunkImportUnits(units);
  const encoder = new TextEncoder();
  for (const batch of batches) assert.ok(encoder.encode(JSON.stringify(batch)).length <= 4 * 1024 * 1024 + 4096, "每批应在字节上限附近");
  const flat = batches.flat();
  assert.equal(flat.reduce((sum, chapter) => sum + chapter.scenes.length, 0), units.length);
  assert.equal(flat[0]?.title, "第一章");
  assert.ok(flat.some(chapter => chapter.title.includes("（续）")), "跨批的章应标记续");
  const small = flattenImportChapters([{ title: "第一章", scenes: [{ title: "场1", body: "甲" }, { title: "场2", body: "乙" }] }, { title: "第二章", scenes: [{ title: "场1", body: "丙" }] }]);
  const merged = chunkImportUnits(small);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0]?.map(chapter => chapter.scenes.length), [2, 1], "小章节应保持场分组");
});

test("local parsing keeps the last chapter and last scene beyond the single HTTP batch limit", () => {
  const source = Array.from({ length: 1000 }, (_, i) => `第${i + 1}章\n\n正文${i + 1}。`).join("\n\n");
  for (const chapters of [parseManuscript(source).chapters, sliceByChapterPattern(source, "^第\\d+章")!]) {
    assert.equal(chapters.length, 1000);
    assert.equal(chapters.at(-1)?.scenes[0]?.body, "正文1000。");
    assert.deepEqual(planImportBatches(flattenImportChapters(chapters)).map(b => b.sceneCount), [500, 500]);
  }
  const longChapter = parseManuscript("第1章\n" + Array.from({ length: 502 }, (_, i) => `第${i + 1}场\n\n内容${i + 1}。`).join("\n\n")).chapters;
  assert.equal(longChapter[0]?.scenes.at(-1)?.body, "内容502。");
  const duplicate = { title: "第1章", scenes: [{ title: "另起一章", body: "> 这封信属于真正的正文。" }] };
  const plan = planImportBatches(flattenImportChapters([...longChapter, duplicate]));
  assert.deepEqual(plan.map(b => [b.continueLastChapter, b.sceneCount]), [[false, 500], [true, 3]]);
  assert.deepEqual(plan[1]?.chapters.map(c => [c.title, c.scenes.length]), [["第1章", 2], ["第1章", 1]]);
  assert.equal(parseManuscript("# 第1章\n\n" + duplicate.scenes[0]!.body).chapters[0]?.scenes[0]?.body, duplicate.scenes[0]!.body);
});

test("remaining Markdown keeps custom chapter and scene names and the author's paragraph indentation", () => {
  const chapters = [{ title: "霜灯", scenes: [{ title: "月下旧信", body: "　　屋前无人。\n\n> 借灯一夜。" }] }];
  assert.deepEqual(parseManuscript("# 霜灯\n\n## 月下旧信\n\n　　屋前无人。\n\n> 借灯一夜。\n").chapters, chapters);
});
