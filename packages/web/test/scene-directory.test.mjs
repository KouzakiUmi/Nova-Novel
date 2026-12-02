import test from "node:test";
import assert from "node:assert/strict";
import { createManuscriptCounter, currentDirectoryPage, DIRECTORY_PAGE_SIZE, directoryRows, filterDirectory, indexDirectory } from "../src/lib/scene-directory.ts";

const chapter = (order, title = `章节 ${order}`) => ({ chapterId: `chapter-${order}`, order, title });
const scene = (order, number = 1, title = "归途") => ({
  sceneId: `scene-${order}-${number}`, chapterId: `chapter-${order}`, narrationOrder: number, title, body: "",
});

test("第千章的重名场景按 ID 定位，页内条目有界", () => {
  const chapters = Array.from({ length: 1000 }, (_, i) => chapter(i + 1)).reverse();
  const scenes = chapters.map(item => scene(item.order));
  const groups = indexDirectory(chapters, scenes);
  const rows = directoryRows(filterDirectory(groups, "归途"), new Set());
  assert.equal(rows.length, 1000);
  assert.equal(chapters[0].order, 1000);
  assert.equal(groups[0].chapter.order, 1);
  const current = scenes[0];
  const page = currentDirectoryPage(rows, current);
  const visible = rows.slice(page * DIRECTORY_PAGE_SIZE, (page + 1) * DIRECTORY_PAGE_SIZE);
  assert.ok(visible.length <= DIRECTORY_PAGE_SIZE);
  assert.equal(visible.at(-1).scene.sceneId, current.sceneId);
  for (const query of ["１０００", "#1000", "第 1000 章"]) {
    assert.deepEqual(filterDirectory(groups, query).map(group => group.chapter.order), [1000]);
  }
});

test("巨章可跨页，空章与折叠章保留一项，输入无匹配时清空结果", () => {
  const chapters = [chapter(1, "【灯塔】"), chapter(2, "空章")];
  const scenes = Array.from({ length: 150 }, (_, i) => scene(1, i + 1, i % 2 ? "Case B" : "返航")).reverse();
  const groups = indexDirectory(chapters, scenes);
  const rows = directoryRows(groups, new Set());
  assert.equal(rows.length, 151);
  assert.equal(rows[0].scene.narrationOrder, 1);
  assert.equal(rows.at(-1).group.chapter.order, 2);
  assert.equal(rows.at(-1).scene, undefined);
  assert.equal(currentDirectoryPage(rows, scenes[0]), Math.floor(149 / DIRECTORY_PAGE_SIZE));
  assert.equal(directoryRows(groups, new Set(["chapter-1"])).length, 2);
  assert.deepEqual(filterDirectory(groups, "灯塔").map(group => group.scenes.length), [150]);
  assert.deepEqual(filterDirectory(groups, "ｃａｓｅ b").map(group => group.scenes.length), [75]);
  assert.equal(filterDirectory(groups, "空章")[0].scenes.length, 0);
  assert.equal(filterDirectory(groups, "无此场景").length, 0);
});

test("前置楔子造成章序偏移时，可分别搜索印刷章号与目录位置", () => {
  const groups = indexDirectory([chapter(1, "楔子"), chapter(2, "第１章 · 登船"), chapter(3, "第11章 · 岸")], []);
  assert.deepEqual(filterDirectory(groups, "第1章").map(g => g.chapter.order), [2]);
  assert.deepEqual(filterDirectory(groups, "#1").map(g => g.chapter.order), [1]);
});

test("全书字数按稳定场景 ID 和正文复用，换修订、修改与移除后总数正确", () => {
  let counted = 0;
  const total = createManuscriptCounter(text => { counted++; return text.length; });
  const original = [scene(1), { ...scene(2), body: "十" }];
  assert.equal(total(original), 1);
  assert.equal(total(original.map(item => ({ ...item, baseRevisionId: "new" }))), 1);
  assert.equal(counted, 2);
  assert.equal(total([{ ...original[0], body: "二十" }, original[1]]), 3);
  assert.equal(total([original[1]]), 1);
  assert.equal(counted, 3);
});
