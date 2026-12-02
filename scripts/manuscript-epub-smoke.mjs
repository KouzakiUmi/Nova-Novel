// Build the workspace first, then run node scripts/manuscript-epub-smoke.mjs.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { storedZip } from "./fixtures/stored-zip.mjs";
import { withNovelBrowser } from "./isolated-chromium.mjs";

const container = '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="Books/packages/main.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
function encryption(uri) {
  return '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:CipherData><enc:CipherReference URI="' + uri + '"/></enc:CipherData></enc:EncryptedData></encryption>';
}
const manifest = [
  '<item id="tail" href="../chapters/end.html" media-type="text/html"/>',
  '<item id="nav" href="../toc.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
  '<item id="begin" href="../chapters/%E6%B8%A1%20%E5%8F%A3.xhtml" media-type="application/xhtml+xml"/>',
  '<item id="image" href="../art.png" media-type="image/png" fallback="tail"/>',
  '<item id="away" href="https://example.invalid/epub-must-stay-local" media-type="application/xhtml+xml"/>',
  '<item id="missing" href="../lost.xhtml" media-type="application/xhtml+xml"/>',
].join("");
const packageXml = spine => '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book-id">urn:example:novel</dc:identifier><dc:title>渡船札记</dc:title><dc:language>zh</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest>' + manifest + '</manifest><spine>' + spine + '</spine></package>';
const head = '<!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title>卷首</title></head>';
const root = "Books/packages/main.opf";
const longOpening = "记下这段很长的题记。".repeat(25);
const longProse = "航".repeat(20_001);
const epub = {
  mimetype: "application/epub+zip",
  "META-INF/container.xml": container,
  "META-INF/encryption.xml": encryption("Books/fonts/book.otf"),
  [root]: packageXml('<itemref idref="nav"/><itemref idref="begin"/><itemref idref="away"/><itemref idref="missing"/><itemref idref="image" linear="no"/>'),
  "Books/art.png": Buffer.from([137, 80, 78, 71]),
  "Books/fonts/book.otf": Buffer.from([0, 1, 0, 0]),
  "Books/chapters/end.html": '<!doctype html><html><head><title>夜航</title></head><body><h2>' + longOpening + '</h2><p>' + longProse + '</p><p># 目录</p><p>月亮升起<br>末章最后一句。<script>window.__epubExecuted=true</script><iframe src="https://example.invalid/epub-must-stay-local"></iframe></body></html>',
  "Books/toc.xhtml": head + '<body><h1>目录</h1><nav><a href="chapters/end.html">目录条目</a></nav></body></html>',
  "Books/chapters/渡 口.xhtml": head + '<body><h1>渡口</h1><p>船夫说，<em>潮来</em>了。</p><div><unknown>无名标记内的原句。</unknown></div><p>## 小说角色写下的标记</p><p>---</p><p>灯亮了。</p><img src="https://example.invalid/epub-must-stay-local"/><script>window.__epubExecuted=true</script></body></html>',
};

await withNovelBrowser(() => undefined, async ({ dir, base, token, cdp, evaluate, click, until, paths, errors }) => {
  const read = path => fetch(base + path, { headers: { "X-Nova-Novel-Token": token } }).then(response => response.json());
  const wait = (expression, label) => until(() => evaluate(expression), label);
  await click("button", "导入已有小说");
  const { root: document } = await cdp("DOM.getDocument");
  const { nodeId } = await cdp("DOM.querySelector", { nodeId: document.nodeId, selector: ".import-dialog input[type=file]" });
  async function choose(name, files) {
    const file = join(dir, name + ".epub");
    await writeFile(file, storedZip(files));
    await cdp("DOM.setFileInputFiles", { nodeId, files: [file] });
  }
  await choose("加密章节", { ...epub, "META-INF/encryption.xml": encryption("Books/chapters/%E6%B8%A1%20%E5%8F%A3.xhtml") });
  await wait("document.querySelector('.import-dialog [role=alert]')?.textContent.includes('加密')", "提示加密正文");
  await choose("仅目录", { ...epub, [root]: packageXml('<itemref idref="nav"/>') });
  await wait("document.querySelector('.import-dialog [role=alert]')?.textContent.includes('没有可读取的正文')", "提示只有导航页");
  const before = await read("/api/bootstrap");
  await choose("渡船札记", epub);
  await wait("document.querySelector('.import-dialog textarea')?.value.includes('末章最后一句。')", "真实 EPUB 文件已本地转换");
  await click(".import-dialog button", "分析并预览分章");
  await wait("document.querySelector('.import-preview-summary')?.textContent.includes('2 章 · 2 场')", "目录、缺项未成为正文章节");
  const preview = await evaluate("document.querySelector('.import-dialog').innerText");
  for (const label of ["外部地址", "缺少本地资源", "替代", "附加阅读", "目录、脚本或媒体"]) {
    assert.ok(preview.includes(label), label);
  }
  assert.equal(await evaluate("!!window.__epubExecuted"), false);
  await click(".import-dialog button", "先落盘 1 章");
  await wait("document.querySelector('.import-dialog textarea')?.value.includes('末章最后一句。')", "保留尚未入库的余稿");
  await click(".import-dialog button", "继续分析剩余文本");
  await wait("document.querySelector('.import-preview-summary')?.textContent.includes('1 章 · 1 场')", "原有结构的余稿预览");
  await click(".import-dialog button", "仅分章入库");
  await wait("document.querySelector('.import-dialog h2')?.textContent === '书稿已导入'", "入库完成");
  const after = await read("/api/bootstrap");
  const project = after.projects.find(p => p.title === "渡船札记");
  assert.ok(project);
  assert.equal(after.projects.length, before.projects.length + 1);
  const current = await read("/api/bootstrap?projectId=" + project.projectId);
  assert.deepEqual(current.chapters.map(ch => ch.title), ["渡口", "夜航"]);
  assert.deepEqual(current.scenes.map(scene => scene.body), [
    "船夫说，潮来了。\n\n无名标记内的原句。\n\n## 小说角色写下的标记\n\n---\n\n灯亮了。",
    longOpening + "\n\n" + longProse + "\n\n# 目录\n\n月亮升起\n末章最后一句。",
  ]);
  assert.ok(!paths.includes("/epub-must-stay-local"), "导入触发了书内外部资源请求");
  assert.ok(!paths.some(path => ["/api/generate", "/api/ingest/start", "/api/ingest/plan"].includes(path)));
  assert.deepEqual(errors, []);
  console.log("PASS Chromium EPUB。按书脊读取 XHTML 和 HTML，保留原句与换行；正确显示缺项、目录及受保护正文，跳过书内脚本和外链，保留非线性附录与替代正文。");
});
