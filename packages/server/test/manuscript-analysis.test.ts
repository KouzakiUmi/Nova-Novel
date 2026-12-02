import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import Database from "better-sqlite3";
import { countWords, type ManuscriptAnalysis } from "@nova-novel/shared";
import { createApp } from "../src/app.js";
import { analyzeManuscript } from "../src/manuscript-analysis.js";
import { DomainStore } from "../src/store.js";
import { SqliteKnowledgeService } from "../src/knowledge/index.js";

test("本地分析区分正文提及、作者设定和仍有效的账本引文，按章回查真实选区", async () => {
  const db = new Database(":memory:");
  const store = new DomainStore(db);
  const knowledge = new SqliteKnowledgeService(db);
  const { project, revision } = store.importProject({ title: "河上的信", chapters: [
    { title: "离岸", scenes: [{ title: "雨声", body: "雨落。\n\n柳风又名小柳，小柳拾到银扣。" }, { title: "关门", body: "他关上窗。" }] },
    { title: "离岸", scenes: [{ title: "夜航", body: "渔船带走小柳。\n\n银扣留下。" }] },
  ] });
  const projectId = project.projectId;
  const routeId = project.activeRouteId;
  const chapters = store.listChapters(projectId);
  const scenes = store.listScenes(projectId);
  for (const scene of scenes) knowledge.indexScene(scene, revision.revisionId);
  const confirmed = { projectId, routeId, reviewState: "confirmed" as const, sourceKind: "author_setting" as const };
  const person = knowledge.addEntity({ ...confirmed, type: "character", name: "柳风" });
  const other = knowledge.addEntity({ ...confirmed, type: "character", name: "另一人" });
  for (const id of [person, other]) knowledge.addAlias(projectId, id, "小柳");
  const proofs = knowledge.listSceneEvidence(projectId, scenes[0]!.sceneId, revision.revisionId);
  const source = proofs.find(e => e.blockId === scenes[0]!.sceneId + "_b2")!;
  const fact = { ...confirmed, subjectId: person, semanticType: "world_fact" as const, predicate: "携带物", value: "银扣", evidenceIds: [source.evidenceId] };
  knowledge.addFact({ ...fact, sourceKind: "manuscript" });
  knowledge.addEvent({ ...confirmed, sourceKind: "manuscript", subjectId: person, kind: "item.receive", storyOrder: 1, evidenceIds: [source.evidenceId] });
  knowledge.addFact({ ...fact, evidenceIds: proofs.map(e => e.evidenceId) }); // 编辑为作者设定后仍可保留历史引用。
  knowledge.addFact({ ...fact, sourceKind: "manuscript", reviewState: "candidate", evidenceIds: proofs.map(e => e.evidenceId) });
  const server = createApp({
    store, knowledge,
    pi: { getConnection: () => ({ state: "unconfigured", mode: "embedded", detail: "", sendsDataTo: "" }), generate: async () => { throw new Error("统计不应接模型"); }, cancel: async () => {} },
    workflow: { listDefinitions: () => [], listRuns: () => [], startRun: () => { throw new Error(); }, decide: () => { throw new Error(); }, cancel: () => { throw new Error(); } },
  });
  try {
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const get = (extra: Record<string, string> = {}) => fetch(`http://127.0.0.1:${address.port}/api/manuscript-analysis?` +
      new URLSearchParams({ projectId, routeId, revisionId: revision.revisionId, ...extra }));
    const response = await get({ entityId: person, drillChapterId: chapters[0]!.chapterId });
    assert.equal(response.status, 200);
    const result = await response.json() as ManuscriptAnalysis;
    assert.deepEqual(result.totals, { sceneCount: 3, wordCount: countWords(scenes.map(s => s.body).join("\n")), mentionSceneCount: 2, citedSceneCount: 1, citedParagraphCount: 1 });
    assert.deepEqual(result.match, { terms: ["柳风", "小柳"], ambiguousTerms: ["小柳"] });
    assert.equal(result.authorSettingCount, 1);
    assert.deepEqual(result.bins.map(b => [b.firstTitle, b.mentionSceneCount, b.citedParagraphCount]), [["离岸", 1, 1], ["离岸", 1, 0]]);
    assert.equal(result.detail?.scenes[0]?.citation?.blockId, source.blockId);
    assert.equal(result.detail?.scenes[0]?.citation?.quote, source.quote);
    assert.equal(result.detail?.scenes[0]?.mention?.quote, "柳风");
    assert.equal(result.detail?.scenes[0]?.mention?.blockId, source.blockId);
    const byWord = await (await get({ keyword: "银扣", fromChapter: "2", toChapter: "2" })).json() as ManuscriptAnalysis;
    assert.equal(byWord.totalChapters, 2);
    assert.equal(byWord.totals.mentionSceneCount, 1);
    assert.equal(byWord.totals.citedSceneCount, 0);
    assert.equal(byWord.detail?.scenes[0]?.mention?.blockId, scenes[2]!.sceneId + "_b2");
    assert.equal((await get({ keyword: "银扣", entityId: person })).status, 400);
    assert.equal((await get({ fromChapter: "2", toChapter: "1" })).status, 400);
    assert.equal((await get({ fromChapter: "0" })).status, 400);
    assert.equal((await get({ drillChapterId: chapters[1]!.chapterId, toChapter: "1" })).status, 400);
    assert.equal((await get({ routeId: "wrong" })).status, 400);
    assert.equal((await get({ entityId: "foreign" })).status, 404);
    assert.equal(store.getBranch(project.activeBranchId).headRevisionId, revision.revisionId);
    const renamed = store.saveScene(scenes[0]!.sceneId, { baseRevisionId: revision.revisionId, patch: { title: "改标题" } });
    const inherited = await (await get({ revisionId: renamed.revision.revisionId })).json() as ManuscriptAnalysis;
    assert.equal(inherited.totals.citedParagraphCount, 1);
    const changed = store.saveScene(scenes[0]!.sceneId, { baseRevisionId: renamed.revision.revisionId, body: "他关上门。" });
    assert.equal((await get()).status, 409);
    const latest = await (await get({ revisionId: changed.revision.revisionId, entityId: person })).json() as ManuscriptAnalysis;
    assert.equal(latest.totals.mentionSceneCount, 1);
    assert.equal(latest.totals.citedParagraphCount, 0);
    assert.equal(latest.authorSettingCount, 1);
  } finally {
    await new Promise<void>(done => server.close(() => done()));
    db.close();
  }
});

test("千章无账本作品统计保留空章与末场，图表和单章详情分别有界", () => {
  const db = new Database(":memory:");
  try {
    const store = new DomainStore(db);
    new SqliteKnowledgeService(db);
    const chapters = Array.from({ length: 1000 }, (_, i) => ({ title: "章 " + (i + 1), scenes: [{ title: "起", body: "铃声。" }] }));
    chapters[999]!.scenes = Array.from({ length: 41 }, (_, i) => ({ title: "结 " + i, body: i === 40 ? "完稿时的铃声。" : "" }));
    const { project, revision } = store.importProject({ chapters: chapters.slice(0, 500) });
    const second = store.appendImportedChapters({ projectId: project.projectId, baseRevisionId: revision.revisionId, chapters: chapters.slice(500, 900) });
    const end = store.appendImportedChapters({ projectId: project.projectId, baseRevisionId: second.revision.revisionId, chapters: chapters.slice(900) });
    const empty = store.addChapter(project.projectId, "尚未开写");
    const query = (extra: Record<string, string> = {}) => analyzeManuscript(store, new URLSearchParams({
      projectId: project.projectId, routeId: project.activeRouteId, revisionId: empty.revision.revisionId, keyword: "铃声", ...extra,
    }));
    const full = query();
    assert.equal(full.totalChapters, 1001);
    assert.ok(full.bins.length <= 48);
    assert.equal(full.bins.at(-1)?.lastTitle, "尚未开写");
    assert.equal(full.totals.mentionSceneCount, 1000);
    assert.equal(full.totals.citedSceneCount, 0);
    assert.equal(full.authorSettingCount, 0);
    assert.equal(full.detail, undefined);
    assert.equal(full.bins.reduce((n, b) => n + b.wordCount, 0), full.totals.wordCount);
    const initial = query({ fromChapter: "1000", toChapter: "1000" });
    assert.equal(initial.detail?.scenes.length, 20);
    assert.equal(initial.detail?.nextOffset, 20);
    const last = query({ fromChapter: "1000", toChapter: "1000", offset: "40" }).detail!;
    assert.equal(last.nextOffset, null);
    assert.equal(last.scenes[0]?.title, "结 40");
    assert.equal(last.scenes[0]?.mention?.quote, "铃声");
    const blank = query({ fromChapter: "1001", toChapter: "1001" });
    assert.equal(blank.totals.sceneCount, 0);
    assert.equal(blank.detail!.scenes.length, 0);
    assert.throws(() => query({ revisionId: end.revision.revisionId }), /新版本/);
  } finally { db.close(); }
});
