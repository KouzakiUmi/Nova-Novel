import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { ManuscriptLedgerPage } from "@nova-novel/shared";
import { createApp } from "../src/app.js";
import { SqliteKnowledgeService } from "../src/knowledge/index.js";
import { DomainStore } from "../src/store.js";

test("关系与事件图只接受所选章当前有据的已审阅记录，作者设定、同段提及和同名纯文本各自保留", async () => {
  const db = new Database(":memory:");
  const store = new DomainStore(db);
  const knowledge = new SqliteKnowledgeService(db);
  const { project, revision } = store.importProject({ chapters: [
    { title: "渡口", scenes: [{ title: "雨", body: "阿九见到小谢和程叔。\n\n程叔把渡船交给阿九。" }] },
    { title: "旧事", scenes: [{ title: "雪", body: "阿九担任程叔的船长。" }] },
  ] });
  const projectId = project.projectId, routeId = project.activeRouteId;
  const [a, b] = store.listScenes(projectId);
  const base = { projectId, routeId, reviewState: "confirmed" as const, sourceKind: "manuscript" as const };
  for (const scene of [a!, b!]) knowledge.indexScene(scene, revision.revisionId);
  const [intro, dock] = knowledge.listSceneEvidence(projectId, a!.sceneId, revision.revisionId).sort((x,y) => x.blockId!.localeCompare(y.blockId!));
  const [past] = knowledge.listSceneEvidence(projectId, b!.sceneId, revision.revisionId);
  const [nine, xie, cheng] = ["阿九", "小谢", "程叔"].map(name => knowledge.addEntity({ ...base, name, type: "character" })) as [string,string,string];
  const relation = { ...base, subjectId: nine, predicate: "船长", value: { entityId: cheng }, semanticType: "world_fact" as const, evidenceIds: [past!.evidenceId, dock!.evidenceId] };
  const linked = knowledge.addFact(relation);
  knowledge.addFact({ ...relation, semanticType: "rumor" });
  knowledge.addFact({ ...relation, reviewState: "candidate" });
  knowledge.addFact({ ...relation, value: "小谢" });
  knowledge.addFact({ ...relation, sourceKind: "author_setting" });
  const event = { ...base, subjectId: nine, kind: "上船", storyTime: "十年后", fromValue: "岸", toValue: "船", sceneId: a!.sceneId, evidenceIds: [dock!.evidenceId] };
  const first = knowledge.addEvent(event);
  const next = knowledge.addEvent({ ...event, storyTime: "十年前", sceneId: b!.sceneId, evidenceIds: [past!.evidenceId] });
  knowledge.addEvent({ ...event, sourceKind: "author_setting", evidenceIds: [] });
  knowledge.addEvent({ ...event, evidenceIds: ["missing-proof"] });
  knowledge.addEvent({ ...event, sceneId: b!.sceneId, evidenceIds: [intro!.evidenceId] }); // 指定场和证据不匹配
  const server = createApp({ store, knowledge,
    workflow: { listDefinitions: () => [], listRuns: () => [], startRun: () => { throw new Error(); }, cancel: () => { throw new Error(); }, decide: () => { throw new Error(); } },
    pi: { getConnection: () => ({ state: "unconfigured", mode: "embedded", detail: "", sendsDataTo: "" }), generate: () => { throw new Error(); }, cancel: async () => {} },
  });
  try {
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const addr = server.address(); assert.ok(addr && typeof addr !== "string");
    const get = (kind: string, extra: Record<string,string> = {}) => fetch("http://127.0.0.1:" + addr.port + "/api/manuscript-ledger?" + new URLSearchParams({ projectId, revisionId: revision.revisionId, routeId, kind, ...extra }));
    async function read(kind: string, extra?: Record<string,string>) {
      const response = await get(kind, extra);
      const value = await response.json();
      assert.equal(response.status, 200, JSON.stringify(value)); return value as ManuscriptLedgerPage;
    }
    const rel = await read("relations", { entityId: cheng });
    assert.equal(rel.total, 1);
    assert.equal(rel.authorSettingCount, 1);
    assert.deepEqual(rel.relations.map(row => [row.factId, row.subjectId, row.targetId, row.citation.blockId]), [[linked, nine, cheng, dock!.blockId]]);
    assert.equal((await read("relations", { entityId: xie })).total, 0);
    const late = await read("relations", { fromChapter: "2", toChapter: "2" });
    assert.equal(late.relations[0]?.citation.quote, past!.quote);
    const timeline = await read("events");
    assert.equal(timeline.total, 2);
    assert.equal(timeline.authorSettingCount, 1);
    assert.deepEqual(timeline.events.map(row => [row.eventId, row.storyTime, row.citation.chapterNumber]), [[first, "十年后", 1],[next, "十年前", 2]]);
    assert.equal((await read("events", { entityId: cheng })).total, 0);
    assert.equal((await get("events", { entityId: "foreign" })).status, 404);
    assert.equal((await get("other")).status, 400);
    assert.equal((await get("events", { offset: "-1" })).status, 400);
    for (let n = 0; n < 42; n++) knowledge.addFact({ ...relation, predicate: "有据关系" + n });
    const page = await read("relations");
    assert.equal(page.relations.length, 40);
    assert.equal(page.nextOffset, 40);
    const last = await read("relations", { offset: "40" });
    assert.equal(last.relations.length, 3);
    assert.equal(last.nextOffset, null);
    assert.equal(new Set([...page.relations, ...last.relations].map(r => r.factId)).size, 43);
    const edited = store.saveScene(a!.sceneId, { baseRevisionId: revision.revisionId, body: "渡口已迁走。" });
    assert.equal((await get("relations")).status, 409);
    const fresh = { revisionId: edited.revision.revisionId, fromChapter: "1", toChapter: "1" };
    assert.equal((await read("relations", fresh)).total, 0);
    assert.equal((await read("events", fresh)).total, 0);
    assert.equal((await read("events", fresh)).authorSettingCount, 1);
  } finally { await new Promise<void>(done => server.close(() => done())); db.close(); }
});

test("旧事件库升级；人工改写后保留历史引文并退出正文图，独立来源能在作品备份中往返", async () => {
  const db = new Database(":memory:");
  const store = new DomainStore(db);
  new SqliteKnowledgeService(db);
  db.exec("ALTER TABLE kw_world_events DROP COLUMN source_kind");
  const knowledge = new SqliteKnowledgeService(db);
  const { project, revision } = store.importProject({ chapters: [{ title: "桥", scenes: [{ title: "过河", body: "船停在东岸。" }] }] });
  const { projectId, activeRouteId: routeId } = project;
  const [scene] = store.listScenes(projectId);
  knowledge.indexScene(scene!, revision.revisionId);
  const [proof] = knowledge.listSceneEvidence(projectId, scene!.sceneId, revision.revisionId);
  const subjectId = knowledge.addEntity({ projectId, routeId, name: "渡船", type: "item", sourceKind: "author_setting", reviewState: "confirmed" });
  const eventId = knowledge.addEvent({ projectId, routeId, subjectId, sceneId: scene!.sceneId, kind: "item.move_location", toValue: "东岸", storyOrder: 1, reviewState: "confirmed", evidenceIds: [proof!.evidenceId] });
  db.prepare("UPDATE kw_world_events SET source_kind=NULL WHERE event_id=?").run(eventId);
  const server = createApp({ store, knowledge,
    workflow: { listDefinitions: () => [], listRuns: () => [], startRun: () => { throw new Error(); }, cancel: () => { throw new Error(); }, decide: () => { throw new Error(); } },
    pi: { getConnection: () => ({ state: "unconfigured", mode: "embedded", detail: "", sendsDataTo: "" }), generate: () => { throw new Error(); }, cancel: async () => {} },
  });
  try {
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const addr = server.address(); assert.ok(addr && typeof addr !== "string");
    const base = "http://127.0.0.1:" + addr.port;
    const call = async (path: string, method = "GET", input?: unknown) => {
      const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, ...(input ? { body: JSON.stringify(input) } : {}) });
      const value = await res.json(); assert.ok(res.ok, JSON.stringify(value)); return value;
    };
    const ledger = () => call("/api/manuscript-ledger?" + new URLSearchParams({ projectId, routeId, revisionId: revision.revisionId, kind: "events" }));
    assert.equal((await ledger()).total, 1);
    const patch = (fields: unknown) => call("/api/elements/" + subjectId + "/events/" + eventId, "PATCH", { projectId, ...(fields as object) });
    await patch({ reviewState: "rejected" });
    await patch({ reviewState: "confirmed" });
    assert.equal((await ledger()).total, 1);
    const { event } = await patch({ toValue: "西岸" });
    assert.equal(event.sourceKind, "author_setting");
    assert.deepEqual(event.evidenceIds, [proof!.evidenceId]);
    assert.equal((await ledger()).total, 0);
    assert.equal((await ledger()).authorSettingCount, 1);
    const state = knowledge.getWorldState(projectId, routeId, 1, revision.revisionId).entries.find(entry => entry.subjectId === subjectId);
    assert.equal(state?.location, "西岸");
    assert.deepEqual(state?.evidenceQuotes, []);
    const backup = await call("/api/export/backup?projectId=" + projectId);
    const restored = await call("/api/import/backup", "POST", { backup });
    assert.equal(restored.snapshot.events[0].sourceKind, "author_setting");
    assert.equal(restored.snapshot.events[0].evidenceIds.length, 1);
    delete backup.events[0].sourceKind;
    const old = await call("/api/import/backup", "POST", { backup });
    assert.equal(old.snapshot.events[0].sourceKind, "manuscript", "旧备份沿用证据归属规则");
  } finally { await new Promise<void>(done => server.close(() => done())); db.close(); }
});
