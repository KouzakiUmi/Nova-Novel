import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { DomainStore } from "../src/store.js";
import { SqliteKnowledgeService } from "../src/knowledge/index.js";
import { sha256 } from "../src/utils.js";

test("annotations preserve their range anchor and never rewrite manuscript revisions", () => {
  const db = new Database(":memory:");
  try {
    const store = new DomainStore(db);
    const project = store.getProject();
    const scene = store.listScenes(project.projectId)[0]!;
    const revisions = store.listRevisions(project.projectId).length;
    const baseText = scene.body.slice(0, 12);
    const annotation = store.createAnnotation({ projectId: project.projectId, sceneId: scene.sceneId, kind: "question", body: "这里为什么突然决定？", range: { from: 0, to: 12, baseText, textHash: sha256(baseText) } });
    assert.equal(annotation.status, "open");
    assert.equal(store.isAnnotationStale(annotation), false);
    assert.equal(store.listRevisions(project.projectId).length, revisions);
    const resolved = store.updateAnnotation(annotation.annotationId, { status: "resolved" });
    assert.equal(resolved.status, "resolved");
    assert.ok(resolved.resolvedAt);
    const reopened = store.updateAnnotation(annotation.annotationId, { status: "open" });
    assert.equal(reopened.status, "open");
    assert.equal(reopened.resolvedAt, undefined);
    store.saveScene(scene.sceneId, { baseRevisionId: scene.baseRevisionId, body: `已经发生变化${scene.body.slice(12)}` });
    assert.equal(store.isAnnotationStale(annotation), true);
    assert.equal(store.getAnnotation(annotation.annotationId).body, "这里为什么突然决定？");
  } finally { db.close(); }
});

test("回收伏笔须指定当前稿的场景，重新打开清除关联，操作不生成事实与修订", () => {
  const db = new Database(":memory:");
  try {
    const store = new DomainStore(db);
    const knowledge = new SqliteKnowledgeService(db);
    const { project, revision } = store.importProject({ chapters: [
      { title: "一", scenes: [{ title: "埋笔", body: "他摘下了银扣。" }] },
      { title: "二", scenes: [{ title: "回收", body: "银扣打开了木盒。" }] },
    ] });
    const { projectId } = project;
    const [source, target] = store.listScenes(projectId);
    assert.ok(source && target);
    const range = { from: 4, to: 6, baseText: "银扣", textHash: sha256("银扣") };
    const planted = store.createAnnotation({ projectId, sceneId: source.sceneId, kind: "foreshadow", body: "银扣的作用", range });
    assert.equal(store.isAnnotationStale(planted), false);
    assert.equal(planted.status, "open");
    assert.equal(planted.payoffSceneId, undefined);
    const update = (status: "open" | "resolved", payoffSceneId?: string) =>
      store.updateAnnotation(planted.annotationId, { status, ...(payoffSceneId !== undefined ? { payoffSceneId } : {}) });
    assert.throws(() => update("resolved"), /回收场景/);
    assert.throws(() => update("open", target.sceneId), /回收伏笔时/);
    const foreign = store.getProject();
    const foreignScene = store.listScenes(foreign.projectId)[0]!;
    assert.throws(() => update("resolved", foreignScene.sceneId), /同一条故事路线/);
    assert.throws(() => store.createAnnotation({ projectId: foreign.projectId, sceneId: source.sceneId, kind: "foreshadow", body: "错误来源" }), /不属于此作品/);
    const resolved = update("resolved", target.sceneId);
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.payoffSceneId, target.sceneId);
    assert.ok(resolved.resolvedAt);
    assert.equal(update("resolved", target.sceneId).resolvedAt, resolved.resolvedAt);
    assert.equal(store.updateAnnotation(planted.annotationId, { body: "金工匠打造的银扣" }).payoffSceneId, target.sceneId);
    assert.equal(update("open").payoffSceneId, undefined);
    assert.equal(store.getAnnotation(planted.annotationId).resolvedAt, undefined);
    const comment = store.createAnnotation({ projectId, sceneId: source.sceneId, kind: "comment", body: "普通评论" });
    assert.throws(() => store.updateAnnotation(comment.annotationId, { status: "resolved", payoffSceneId: target.sceneId }), /回收伏笔时/);
    assert.deepEqual(knowledge.listFacts(projectId), []);
    assert.equal(store.getBranch(project.activeBranchId).headRevisionId, revision.revisionId);
    const later = store.createScene(projectId, undefined, "只在另一稿");
    store.createBranch(projectId, { name: "另一分支", revisionId: revision.revisionId, activate: true });
    assert.throws(() => update("resolved", later.scene.sceneId), /同一条故事路线/);
    store.saveScene(source.sceneId, { baseRevisionId: revision.revisionId, body: "他什么也没带走。" });
    assert.equal(store.isAnnotationStale(planted), true);
    assert.equal(update("resolved", source.sceneId).payoffSceneId, source.sceneId);
  } finally { db.close(); }
});
