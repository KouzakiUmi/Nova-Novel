import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { ElementBacklinkPage } from "@nova-novel/shared";
import { createApp } from "../src/app.js";
import { readElementBacklinks } from "../src/element-backlinks.js";
import { DomainStore } from "../src/store.js";
import { SqliteKnowledgeService } from "../src/knowledge/index.js";

test("正文反链只引用当前段落，保留兼容来源并标明字面提及", async () => {
  const db = new Database(":memory:");
  const store = new DomainStore(db);
  const knowledge = new SqliteKnowledgeService(db);
  const { project, revision } = store.importProject({ title: "渡口", chapters: [
    { title: "上篇", scenes: [{ title: "离岸", body: "她解开了船上的绳结。\n\n绣针被收进了木匣。" }] },
    { title: "下篇", scenes: [{ title: "重逢", body: "门口站着小柳。" }] },
  ] });
  const projectId = project.projectId;
  const routeId = project.activeRouteId;
  const [first, second] = store.listScenes(projectId);
  assert.ok(first && second);
  for (const scene of [first, second]) knowledge.indexScene(scene, revision.revisionId);
  const [start, end] = [1, 2].map(ordinal => knowledge.listSceneEvidence(projectId, first.sceneId, revision.revisionId).find(e => e.blockId === first.sceneId + "_b" + ordinal)!);
  assert.ok(start && end);
  const entity = { projectId, routeId, type: "character" as const, name: "柳风", sourceKind: "author_setting" as const, reviewState: "confirmed" as const };
  const entityId = knowledge.addEntity(entity);
  knowledge.addAlias(projectId, entityId, "小柳");
  const other = knowledge.addEntity({ ...entity, name: "顾桥" });
  knowledge.addAlias(projectId, other, "小柳");
  const otherRoute = knowledge.addEntity({ ...entity, routeId: "different-route", name: "小柳" });
  knowledge.addFact({ projectId, routeId, subjectId: other, predicate: "交给", value: { entityId }, semanticType: "world_fact", reviewState: "confirmed", sourceKind: "manuscript", evidenceIds: [end.evidenceId] });
  knowledge.addEvent({ projectId, routeId, subjectId: entityId, kind: "item.receive", storyOrder: 1, reviewState: "confirmed", evidenceIds: [end.evidenceId] });
  knowledge.addFact({ projectId, routeId, subjectId: entityId, predicate: "旧设定", value: 1, semanticType: "belief", reviewState: "rejected", sourceKind: "manuscript", evidenceIds: [start.evidenceId] });
  knowledge.addFact({ projectId, routeId, subjectId: entityId, predicate: "作者改写", value: 1, semanticType: "belief", reviewState: "confirmed", sourceKind: "author_setting", evidenceIds: [start.evidenceId] });
  const server = createApp({
    store, knowledge,
    pi: { getConnection: () => ({ state: "unconfigured", mode: "embedded", detail: "", sendsDataTo: "" }), generate: async () => ({ text: "", completeness: "partial" }), cancel: async () => {} },
    workflow: { listDefinitions: () => [], listRuns: () => [], startRun: () => { throw new Error(); }, decide: () => { throw new Error(); }, cancel: () => { throw new Error(); } },
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}/api/elements/${entityId}/backlinks?projectId=${projectId}&revisionId=`;
    const result = await fetch(base + revision.revisionId);
    assert.equal(result.status, 200);
    const page = await result.json() as ElementBacklinkPage;
    assert.deepEqual(page.links.map(link => link.sceneTitle), ["离岸", "重逢"]);
    assert.deepEqual(page.links[0]?.citation, { excerpt: end.quote, quote: end.quote, blockId: end.blockId, paragraph: 2, count: 1 });
    assert.equal(page.links[0]?.mention, undefined);
    assert.equal(page.links[1]?.mention?.name, "小柳");
    assert.equal(page.links[1]?.citation, undefined);
    assert.equal((await (await fetch(base + revision.revisionId + "&cited=1")).json() as ElementBacklinkPage).links.length, 1);
    assert.deepEqual(readElementBacklinks(store, projectId, otherRoute, revision.revisionId, 0).links, []);
    assert.equal((await fetch(base + revision.revisionId + "&cursor=-1")).status, 400);
    const otherProject = store.createProject({ title: "另一部作品" });
    const foreignHead = store.getBranch(otherProject.activeBranchId).headRevisionId;
    assert.throws(() => readElementBacklinks(store, otherProject.projectId, entityId, foreignHead, 0), /没有该元素/);
    const renamed = store.saveScene(first.sceneId, { baseRevisionId: revision.revisionId, patch: { title: "第一班船" } });
    assert.equal((await fetch(base + revision.revisionId)).status, 409);
    assert.equal(readElementBacklinks(store, projectId, entityId, renamed.revision.revisionId, 0).links[0]?.citation?.paragraph, 2);
    const updateQuote = db.prepare("UPDATE kw_evidence SET quote=? WHERE evidence_id=?");
    updateQuote.run("损坏的旧索引", end.evidenceId);
    assert.deepEqual(readElementBacklinks(store, projectId, entityId, renamed.revision.revisionId, 0, true).links, []);
    updateQuote.run(end.quote, end.evidenceId);
    const moved = store.saveScene(first.sceneId, { baseRevisionId: renamed.revision.revisionId, patch: { storyTime: "3" } });
    assert.deepEqual(readElementBacklinks(store, projectId, entityId, moved.revision.revisionId, 0, true).links, []);
    const rewritten = store.saveScene(first.sceneId, { baseRevisionId: moved.revision.revisionId, patch: { body: "绣针被收进了木匣。", storyTime: "" } });
    assert.deepEqual(readElementBacklinks(store, projectId, entityId, rewritten.revision.revisionId, 0, true).links, []);
    knowledge.removeAlias(projectId, entityId, "小柳");
    assert.deepEqual(readElementBacklinks(store, projectId, entityId, rewritten.revision.revisionId, 0).links, []);
  } finally {
    await new Promise<void>(resolveClose => server.close(() => resolveClose()));
    db.close();
  }
});

test("从千章实存清单稀疏命中翻页，停在最后一章；响应大小有界", () => {
  const db = new Database(":memory:");
  try {
    const store = new DomainStore(db);
    const knowledge = new SqliteKnowledgeService(db);
    const chapters = Array.from({ length: 1000 }, (_, index) => {
      const title = "章 " + (index + 1);
      const hit = index % 47 === 0 || index === 999;
      return { title, scenes: [{ title, body: "海浪".repeat(80) + (hit ? "沈砚" : "") + "回声".repeat(90) }] };
    });
    const { project, revision } = store.importProject({ chapters: chapters.slice(0, 500) });
    const { revision: head } = store.appendImportedChapters({ projectId: project.projectId, baseRevisionId: revision.revisionId, chapters: chapters.slice(500) });
    const entityId = knowledge.addEntity({ projectId: project.projectId, routeId: project.activeRouteId, type: "character", name: "沈砚", sourceKind: "author_setting", reviewState: "confirmed" });
    const read = (cursor: number) => readElementBacklinks(store, project.projectId, entityId, head.revisionId, cursor);
    const first = read(0);
    assert.equal(first.links.length, 20);
    assert.ok(first.nextCursor !== null);
    assert.ok(first.links.every(link => link.mention?.excerpt.includes("沈砚") && link.mention.excerpt.length < 150));
    const next = read(first.nextCursor);
    assert.equal(next.links.length, 3);
    assert.equal(next.nextCursor, null);
    assert.equal(next.links.at(-1)?.chapterTitle, "章 1000");
    assert.equal(new Set([...first.links, ...next.links].map(link => link.sceneId)).size, 23);
  } finally { db.close(); }
});
