import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { ExtractedLedgerBundle } from "@nova-novel/shared";
import { DomainStore } from "../src/store.js";
import { IngestRunner } from "../src/ingest.js";

function empty(sceneId: string, revisionId: string): ExtractedLedgerBundle {
  return { sceneId, revisionId, newElements: [], factProposals: [], eventProposals: [], artifactId: "test-artifact", taskId: "test-task", filteredOutCount: 0 };
}

test("重启自动暂停进行中的运行；旧文件逐一迁移，坏文件与缺失来源不会妨碍启动", async () => {
  const dir = mkdtempSync(join(tmpdir(), "novel-ingest-"));
  const db = new Database(":memory:");
  try {
    const store = new DomainStore(db);
    const project = store.getProject();
    const rev = store.getBranch(project.activeBranchId).headRevisionId;
    const scene = store.listScenes(project.projectId, rev)[0]!;
    const old = { runId: randomUUID(), projectId: project.projectId, status: "running", title: "旧作品", queue: [scene.sceneId], titles: {}, done: [], failed: [], bundles: [], createdAt: "2026-01-01", updatedAt: "2026-01-01" };
    writeFileSync(join(dir, old.runId + ".json"), JSON.stringify(old));
    writeFileSync(join(dir, randomUUID() + ".json"), "{");
    const lost = randomUUID();
    const candidate = { ...empty(scene.sceneId, "missing-revision"), newElements: [{ name: "钥匙", type: "item", aliases: [], summary: "", evidenceId: "old", quote: "原文", proposalId: "key" }] };
    writeFileSync(join(dir, lost + ".json"), JSON.stringify({ ...old, runId: lost, status: "review", done: [scene.sceneId], bundles: [candidate] }));

    const calls: string[] = [];
    const assist = { extractLedgerFromScene: async (input: { sceneId: string }) => {
      calls.push(input.sceneId);
      return empty(input.sceneId, rev);
    }, applyExtractedLedger: () => { throw new Error("失效来源不能入库"); } };
    const runner = new IngestRunner(store, assist, dir, () => {});
    assert.equal(runner.summary(old.runId).status, "paused");
    assert.throws(() => runner.decide(lost, scene.sceneId, ["key"]), /原稿已变更/);
    assert.equal(runner.summary(lost).failed, 1);
    assert.equal(runner.skipFailure(lost, scene.sceneId).status, "done");
    assert.deepEqual(calls, []);
    db.prepare("UPDATE ingest_jobs SET status='running' WHERE run_id=?").run(old.runId);
    const reopened = new IngestRunner(store, assist, dir, () => {});
    assert.equal(reopened.list(project.projectId).length, 2);
    assert.equal(reopened.summary(old.runId).status, "paused");
    reopened.resume(old.runId);
    await setImmediate();
    assert.equal(reopened.summary(old.runId).status, "done");
    assert.deepEqual(calls, [scene.sceneId]);
    assert.deepEqual(reopened.commit(old.runId, "legacy-empty"), { elements: 0, facts: 0, events: 0 });
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("等待模型时暂停或结束，迟到响应只能完成当前场，不能启动下一场或复活任务", async () => {
  const db = new Database(":memory:");
  try {
    const store = new DomainStore(db);
    const { project, revision } = store.importProject({ title: "暂停测试", chapters: [{ title: "章", scenes: [{ title: "一", body: "一" }, { title: "二", body: "二" }] }] });
    let release = () => {};
    const calls: string[] = [];
    const runner = new IngestRunner(store, {
      extractLedgerFromScene: async ({ sceneId }) => {
        calls.push(sceneId);
        await new Promise<void>(resolve => { release = resolve; });
        return empty(sceneId, revision.revisionId);
      },
      applyExtractedLedger: () => { throw new Error("不应调用"); },
    }, join(tmpdir(), randomUUID()), () => {});
    let manifestReads = 0;
    const getManifest = store.getManifest.bind(store);
    store.getManifest = id => { manifestReads++; return getManifest(id); };
    const scope = runner.scope(project.projectId);
    const running = runner.start(project.projectId, project.title);
    assert.equal(scope, 2);
    assert.equal(runner.cancel(running.runId).status, "paused");
    release();
    await setImmediate();
    assert.equal(calls.length, 1);
    assert.equal(runner.summary(running.runId).extracted, 1);
    runner.resume(running.runId);
    assert.equal(calls.length, 2);
    runner.discard(running.runId);
    release();
    await setImmediate();
    const discarded = runner.summary(running.runId);
    assert.equal(discarded.status, "discarded");
    assert.equal(discarded.extracted, 1);
    assert.equal(runner.list(project.projectId).length, 0);
    assert.equal(manifestReads, 1, "统计、启动和逐场检查复用不可变修订");
  } finally { db.close(); }
});
