// Run after building shared, server and web. Files are generated inside the isolated test directory.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { withNovelBrowser } from "./isolated-chromium.mjs";

const requireWeb = createRequire(new URL("../packages/web/package.json", import.meta.url));
const { ZipWriter, Uint8ArrayWriter, TextReader } = await import(pathToFileURL(requireWeb.resolve("@zip.js/zip.js/index-native.js")).href);
const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pack = "http://schemas.openxmlformats.org/package/2006/relationships";
const p = (text, style = "") => '<w:p>' + (style ? '<w:pPr><w:pStyle w:val="' + style + '"/></w:pPr>' : "") + '<w:r><w:t xml:space="preserve">' + text + '</w:t></w:r></w:p>';
const parts = body => ({
  "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/book/story.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/book/style-1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
  "_rels/.rels": '<Relationships xmlns="' + pack + '"><Relationship Id="r1" Type="' + rel + '/officeDocument" Target="book/story.xml"/></Relationships>',
  "book/_rels/story.xml.rels": '<Relationships xmlns="' + pack + '"><Relationship Id="r2" Type="' + rel + '/styles" Target="style-1.xml"/></Relationships>',
  "book/style-1.xml": '<w:styles xmlns:w="' + ns + '"><w:style w:type="paragraph" w:styleId="BookHead"><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Mine"><w:basedOn w:val="BookHead"/></w:style></w:styles>',
  "book/story.xml": '<w:document xmlns:w="' + ns + '"><w:body>' + body + '</w:body></w:document>',
});
async function docx(body) {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const [path, text] of Object.entries(parts(body))) await zip.add(path, new TextReader(text), { level: 6 });
  return zip.close();
}

await withNovelBrowser(() => undefined, async ({ dir, base, token, cdp, evaluate, click, until, paths, errors }) => {
  await click("button", "导入已有小说");
  const wait = (expression, label) => until(() => evaluate(expression), label);
  const read = path => fetch(base + path, { headers: { "X-Nova-Novel-Token": token } }).then(r => r.json());
  async function choose(name, bytes) {
    const local = join(dir, name);
    await writeFile(local, bytes);
    const { root } = await cdp("DOM.getDocument");
    const { nodeId } = await cdp("DOM.querySelector", { nodeId: root.nodeId, selector: ".import-dialog input[type=file]" });
    await cdp("DOM.setFileInputFiles", { nodeId, files: [local] });
  }
  const raw = "document.querySelector('.import-dialog textarea')?.value";
  const summary = "document.querySelector('.import-dialog [role=status]')?.textContent";
  await choose("旧版.docx", Buffer.from("d0cf11e0a1b11ae1", "hex"));
  await wait("document.querySelector('.import-dialog [role=alert]')?.textContent.includes('旧版 Word')", "识别密码保护/旧 Word 容器");
  await choose("空文件.docx", await docx(p("")));
  await wait("document.querySelector('.import-dialog [role=alert]')?.textContent.includes('没有可读取的正文')", "空 Word 文档提示");
  await choose("简体旧稿.txt", Buffer.from("b5dad2bbd5c20a0ab3b1c9f9b5d6b4efb6c9bfdaa1a3", "hex"));
  await wait(raw + " === '第一章\\n\\n潮声抵达渡口。'", "自动读取 GB18030 兼容 GBK 的书稿");
  await click(".import-dialog button", "分析并预览分章");
  await wait("document.querySelector('.import-preview-summary')?.textContent.includes('1 章 · 1 场')", "中文旧稿已预览");
  await click(".import-dialog button", "返回修改原文");
  await choose("繁体旧稿.txt", Buffer.from("b2c4b3fcb3b90a0ab4e7b2eebb50bf4fc5a2a143", "hex"));
  await wait(summary + "?.includes('繁体旧稿')", "读取繁体旧稿");
  await evaluate("(()=>{const e=document.querySelector('.import-dialog select');e.value='big5';e.dispatchEvent(new Event('change',{bubbles:true}));})()");
  await wait(raw + " === '第壹章\\n\\n渡船與燈籠。'", "直接切换编码重新解读原文件");
  await choose("Unicode.txt", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("落日与古井", "utf16le")]));
  await wait(raw + " === '落日与古井' && " + summary + "?.includes('UTF-16 LE')", "按 BOM 读取 Unicode");

  const longTail = "海".repeat(20001);
  const body = p("归航", "Mine") + p("隐藏的目录条目", "TOC1") + p("渡口", "Heading2")
    + '<w:p><w:r><w:t>　　风</w:t></w:r><w:r><w:t>起。</w:t><w:br/><w:t>抬头。</w:t><w:tab/><w:t>灯亮。</w:t></w:r><w:del><w:r><w:delText>删去的草稿</w:delText></w:r></w:del></w:p>'
    + p("## 这是信里的符号") + p("---") + p("返程", "Mine") + p(longTail) + p("---") + p("最后一艘船驶过。");
  await choose("海路纪事.docx", await docx(body));
  await wait(raw + "?.includes('最后一艘船驶过。')", "读取 Word 末章");
  await click(".import-dialog button", "分析并预览分章");
  await wait("document.querySelector('.import-preview-summary')?.textContent.includes('2 章 · 2 场')", "作者的 Word 标题与场景");
  await click(".import-dialog button", "先落盘 1 章");
  await click(".import-dialog button", "继续分析剩余文本");
  await wait("document.querySelector('.import-preview-summary')?.textContent.includes('1 章 · 1 场')", "没编辑的 Word 余稿保留原文件章节");
  await click(".import-dialog button", "仅分章入库");
  await wait("document.querySelector('.import-dialog h2')?.textContent === '书稿已导入'", "完成入库");
  const project = (await read("/api/bootstrap")).projects.find(item => item.title === "海路纪事");
  assert.ok(project);
  const current = await read("/api/bootstrap?projectId=" + project.projectId);
  assert.deepEqual(current.chapters.map(item => item.title), ["归航", "返程"]);
  assert.deepEqual(current.scenes.map(item => [item.title, item.body]), [
    ["渡口", "　　风起。\n抬头。\t灯亮。\n\n## 这是信里的符号\n\n---"], ["第一场", longTail + "\n\n---\n\n最后一艘船驶过。"],
  ]);
  assert.ok(!paths.some(path => ["/api/generate", "/api/ingest/start", "/api/ingest/plan"].includes(path)));
  assert.deepEqual(errors, []);
  console.log("PASS Chromium 文件导入。GBK、Big5 手动复读及 UTF-16 BOM 原文正确；压缩 DOCX 中继承标题、分章、分场、缩进、段落与手动换行入库后逐字一致。");
});

await withNovelBrowser(() => undefined, async ({ dir, base, token, cdp, evaluate, click, until, paths, errors }) => {
  // 超过通常的 3.8 MB 拆场阈值，作者指定的单篇仍需完整保存在一场。
  const article = "　　第一封信。\n\n# 目录\n\n" + ("海".repeat(7200) + "。\n\n").repeat(182) + "---\n\n第五章\n\n最后一页仍有潮声。\n";
  const path = join(dir, "渡口散文.md");
  await writeFile(path, article);
  const read = path => fetch(base + path, { headers: { "X-Nova-Novel-Token": token } }).then(r => r.json());
  await click("button", "导入已有小说");
  const { root } = await cdp("DOM.getDocument");
  const { nodeId } = await cdp("DOM.querySelector", { nodeId: root.nodeId, selector: ".import-dialog input[type=file]" });
  await cdp("DOM.setFileInputFiles", { nodeId, files: [path] });
  await until(() => evaluate("document.querySelector('.import-dialog textarea')?.value.includes('最后一页仍有潮声。')"), "读取单篇原稿");
  await click(".import-dialog label", "保留为单篇文章");
  await click(".import-dialog button", "预览单篇文章");
  await until(() => evaluate("document.querySelector('.import-preview-summary')?.textContent.includes('1 章 · 1 场')"), "预览单篇");
  assert.equal(await evaluate("document.querySelector('.import-dialog').innerText.includes('超过 2 万字')"), false);
  await click(".import-dialog button", "保存单篇文章");
  await until(() => evaluate("document.querySelector('.import-dialog h2')?.textContent === '书稿已导入'"), "保存单篇", 30000);
  const project = (await read("/api/bootstrap")).projects.find(item => item.title === "渡口散文");
  assert.ok(project);
  const current = await read("/api/bootstrap?projectId=" + project.projectId);
  assert.equal(current.chapters.length, 1);
  assert.equal(current.scenes.length, 1);
  assert.ok(current.scenes[0].body === article, "文章的原文与空行应逐字保留");
  assert.ok(!paths.includes("/api/ingest/plan"));
  assert.deepEqual(errors, []);
  console.log("PASS Chromium 单篇文章。超过常规拆场大小的 Markdown 保留为一章一场，字面目录、分隔线和末句逐字相同。");
});
