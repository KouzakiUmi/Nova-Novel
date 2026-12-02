import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { DomainStore } from "../src/store.js";
import { SqliteKnowledgeService } from "../src/knowledge/index.js";
import { sha256 } from "../src/utils.js";

test("chapter and scene structure changes are versioned and respect revision CAS", () => {
  const db = new Database(":memory:");
  try {
    const store = new DomainStore(db);
    const project = store.getProject();
    const firstScene = store.listScenes(project.projectId)[0]!;
    const added = store.addChapter(project.projectId, "第二章 · 寻找");
    assert.equal(added.chapter.title, "第二章 · 寻找");
    assert.equal(store.listChapters(project.projectId).length, 2);
    const renamed = store.renameChapter(added.chapter.chapterId, "第二章 · 寻找旧主人", store.getBranch(project.activeBranchId).headRevisionId);
    assert.equal(store.listChapters(project.projectId, renamed.revisionId).at(-1)?.title, "第二章 · 寻找旧主人");
    const created = store.createScene(project.projectId, added.chapter.chapterId, "门外的陌生人");
    assert.equal(created.scene.chapterId, added.chapter.chapterId);
    assert.equal(created.scene.status, "planned");
    const moved = store.moveScene(firstScene.sceneId, added.chapter.chapterId, 2, store.getBranch(project.activeBranchId).headRevisionId);
    const scenes = store.listScenes(project.projectId, moved.revisionId);
    assert.equal(scenes.find(scene => scene.sceneId === firstScene.sceneId)?.chapterId, added.chapter.chapterId);
    assert.equal(scenes.find(scene => scene.sceneId === firstScene.sceneId)?.narrationOrder, 2);
    assert.equal(scenes.find(scene => scene.sceneId === created.scene.sceneId)?.narrationOrder, 1);
    const staleBase = moved.parentRevisionIds[0]!;
    assert.throws(() => store.moveScene(created.scene.sceneId, added.chapter.chapterId, 3, staleBase), (error: unknown) => error instanceof Error && "status" in error && error.status === 409);
  } finally { db.close(); }
});

test("移动后的场序按全书排列，旧版章内场序在读取时校准，不修改历史清单", () => {
  const db = new Database(":memory:");
  try {
    const store = new DomainStore(db);
    const kb = new SqliteKnowledgeService(db);
    const { project, revision } = store.importProject({ chapters: ["一", "二", "三"].map(title => ({
      title, scenes: [{ title, body: "铜钥匙留在" + title + "号仓库。" }],
    })) });
    const { projectId, activeBranchId: branchId, activeRouteId: routeId } = project;
    const old = store.getManifest(revision.revisionId);
    const third = old.scenes[2]!;
    third.narrationOrder = 1;
    const legacy = { ...revision, revisionId: "revision_legacy", parentRevisionIds: [revision.revisionId] };
    old.storyGraph.revisionId = legacy.revisionId;
    for (const scene of old.scenes) scene.baseRevisionId = legacy.revisionId;
    const oldBytes = JSON.stringify(old);
    // 模拟升级前的数据库：不可变清单和可重建的索引中都是 [1, 2, 1]。
    const raw = db.prepare("SELECT b.json FROM revisions r JOIN blobs b ON b.blob_id=r.manifest_blob_id WHERE r.revision_id=?");
    db.prepare("INSERT INTO blobs(blob_id,sha256,json) VALUES(?,?,?)").run("blob_legacy", sha256(oldBytes), oldBytes);
    db.prepare("INSERT INTO revisions(revision_id,project_id,branch_id,manifest_blob_id,json) VALUES(?,?,?,?,?)").run(legacy.revisionId, projectId, branchId, "blob_legacy", JSON.stringify(legacy));
    store.createBranch(projectId, { revisionId: legacy.revisionId, name: "升级前的稿件", activate: true });
    for (const scene of old.scenes) kb.indexScene(scene, legacy.revisionId);
    const visible = (revisionId: string, narrationOrder: number) => kb.queryContext({
      projectId, branchId, revisionId, routeId, query: "铜钥匙", purpose: "scene_writing", narrationOrder,
    }).evidence.map(item => item.sceneId);
    assert.deepEqual(store.listScenes(projectId).map(scene => scene.narrationOrder), [1, 2, 3]);
    assert.deepEqual(visible(legacy.revisionId, 1), [old.scenes[0]!.sceneId]);
    assert.ok(visible(legacy.revisionId, 3).includes(third.sceneId));
    const next = store.moveScene(old.scenes[1]!.sceneId, third.chapterId, 2, legacy.revisionId);
    const scenes = store.listScenes(projectId);
    assert.deepEqual(scenes.map(scene => [scene.title, scene.narrationOrder]), [["一", 1], ["三", 2], ["二", 3]]);
    for (const scene of scenes) kb.indexScene(scene, next.revisionId);
    assert.deepEqual(visible(next.revisionId, 1), [scenes[0]!.sceneId]);
    assert.deepEqual(raw.get(legacy.revisionId), { json: oldBytes });
  } finally { db.close(); }
});
