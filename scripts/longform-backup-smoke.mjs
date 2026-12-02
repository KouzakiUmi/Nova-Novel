// 先构建 shared 和 server。所有作品均写入随机临时目录。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

const directory = await mkdtemp(join(tmpdir(), "nova-longform-backup-"));
const token = randomUUID();
const service = spawn(process.execPath, ["packages/server/dist/index.js"], {
  windowsHide: true,
  env: { ...process.env, NOVA_NOVEL_DATA_DIR: directory, NOVA_NOVEL_DB_PATH: join(directory, "novel.sqlite"), NOVA_NOVEL_PORT: "0", NOVA_NOVEL_PAIR_TOKEN: token },
  stdio: ["ignore", "pipe", "inherit"],
});
const stopped = once(service, "exit");
const lines = createInterface({ input: service.stdout });
const startup = setTimeout(() => service.kill(), 30_000);
try {
  let base;
  for await (const line of lines) {
    base = line.match(/Nova Novel ready at (http:\/\/[^\s]+)/)?.[1];
    if (base) break;
  }
  clearTimeout(startup);
  assert.ok(base, "测试服务未启动");
  const post = (path, value) => fetch(base + path, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Nova-Novel-Token": token }, body: JSON.stringify(value),
  });
  const checked = async response => {
    if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
    return response.json();
  };
  const chapters = Array.from({ length: 1000 }, (_, i) => {
    const number = i + 1;
    const body = Array.from({ length: 21 }, (_, p) => `${number}章${p + 1}段。${"风从门缝里吹了进来。".repeat(15)}`).join("\n\n");
    return { title: `第${number}章`, scenes: [{ title: `第${number}场`, body }] };
  });
  const rejected = await post("/api/import", { chapters: chapters.slice(0, 501) });
  assert.equal(rejected.status, 400);
  assert.match(await rejected.text(), /500/);
  const first = await checked(await post("/api/import", { title: "千章备份验收", chapters: chapters.slice(0, 500) }));
  const projectId = first.project.projectId;
  const last = await checked(await post("/api/import/append", { projectId, baseRevisionId: first.revision.revisionId, chapters: chapters.slice(500) }));
  console.log("已分两批导入 1000 章。");
  const finalScene = last.snapshot.scenes.at(-1);
  await checked(await post("/api/annotations", { projectId, sceneId: finalScene.sceneId, kind: "todo", body: "核对末章的风向" }));
  const exported = await fetch(base + "/api/export/backup?projectId=" + projectId, { headers: { "X-Nova-Novel-Token": token } });
  assert.equal(exported.status, 200);
  const file = await exported.text();
  const backupBytes = Buffer.byteLength(file);
  assert.ok(backupBytes > 20 * 1024 * 1024);
  const backup = JSON.parse(file);
  assert.equal(backup.evidence.length, 21_000);
  console.log(`已导出 ${backupBytes} 字节，开始恢复。`);
  const restored = await checked(await post("/api/import/backup", { backup }));
  assert.notEqual(restored.project.projectId, projectId);
  assert.equal(restored.snapshot.chapters.length, 1000);
  assert.equal(restored.snapshot.scenes.length, 1000);
  assert.equal(restored.snapshot.evidence.length, 21_000);
  const lastRestored = restored.snapshot.scenes.at(-1);
  assert.notEqual(lastRestored.sceneId, finalScene.sceneId);
  assert.equal(lastRestored.body, chapters.at(-1).scenes[0].body);
  assert.ok(restored.snapshot.annotations.some(note => note.sceneId === lastRestored.sceneId && note.body === "核对末章的风向"));
  console.log(JSON.stringify({ chapters: 1000, scenes: 1000, evidence: 21_000, backupBytes, lastSceneAndAnnotationRemapped: true }));
} finally {
  clearTimeout(startup);
  service.kill();
  await stopped;
  const target = resolve(directory);
  assert.equal(dirname(target), resolve(tmpdir()));
  assert.ok(target.startsWith(resolve(tmpdir(), "nova-longform-backup-")));
  await rm(target, { recursive: true, force: true });
}
