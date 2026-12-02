import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { DomainStore } from "../src/store.js";

test("an import retry replays the committed receipt, even when its branch has advanced", () => {
  const db = new Database(":memory:");
  try {
    const store = new DomainStore(db);
    const chapter = (body: string) => ({ title: "同题", scenes: [{ title: "一场", body }] });
    const first = { title: "旧书", chapters: [chapter("卷首。")], idempotencyKey: "first" };
    const { project, revision } = store.importProject(first);
    const second = { projectId: project.projectId, baseRevisionId: revision.revisionId,
      chapters: [chapter("原章末场。"), chapter("同名新章。")], idempotencyKey: "second", continueLastChapter: true };
    const appended = store.appendImportedChapters(second);
    const reopened = new DomainStore(db);
    assert.deepEqual(reopened.importProject(first), { project, revision });
    assert.deepEqual(reopened.appendImportedChapters(second), appended);
    assert.equal(store.listChapters(project.projectId).length, 2);
    const scenes = store.listScenes(project.projectId);
    assert.deepEqual(scenes.map(scene => scene.body), ["卷首。", "原章末场。", "同名新章。"]);
    assert.equal(scenes[0]!.chapterId, scenes[1]!.chapterId);
    assert.notEqual(scenes[1]!.chapterId, scenes[2]!.chapterId);
    assert.throws(() => store.importProject({ ...first, title: "另一本" }), /批次编号/);
    assert.throws(() => store.appendImportedChapters({ ...second, continueLastChapter: false }), /批次编号/);
    const third = { ...second, baseRevisionId: appended.revision.revisionId, idempotencyKey: "third", chapters: [{ ...chapter("新场。"), title: "错章" }] };
    assert.throws(() => store.appendImportedChapters(third), /末章/);
    assert.equal(store.listRevisions(project.projectId).length, 2);
    store.appendImportedChapters({ ...third, chapters: [chapter("卷尾。")] });
    assert.equal(store.listRevisions(project.projectId).length, 3);
    assert.equal(store.listProjects().filter(p => p.title === "旧书").length, 1);
  } finally { db.close(); }
});
