import { manuscriptAsText, numberedManuscriptHeading, type ImportedChapterDraft } from "@nova-novel/shared";
import { parseBookXml, type ManuscriptArchive } from "./manuscript-archive";

const WORD_NS = new Set([
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://purl.oclc.org/ooxml/wordprocessingml/main",
]);
const attr = (element: Element | undefined, name: string) =>
  element?.getAttributeNS(element.namespaceURI, name) ?? "";
const child = (element: Element | undefined, name: string) =>
  element && [...element.children].find(item => item.namespaceURI === element.namespaceURI && item.localName === name);
const descendants = (parent: Element | Document, name: string) =>
  [...parent.getElementsByTagNameNS("*", name)].filter(e => WORD_NS.has(e.namespaceURI ?? ""));

function localTarget(base: string, target: string): string {
  const url = new URL(target, "https://book.invalid/" + base);
  if (url.origin !== "https://book.invalid") throw new Error("Word 主文档或样式引用了外部文件，无法离线读取。");
  try { return decodeURIComponent(url.pathname.slice(1)); }
  catch { throw new Error("Word 文档内部的文件路径无法读取。"); }
}

async function relatedPart(archive: ManuscriptArchive, base: string, type: string, fallback: string) {
  const slash = base.lastIndexOf("/") + 1;
  const rels = base.slice(0, slash) + "_rels/" + base.slice(slash) + ".rels";
  if (archive.has(rels)) {
    const doc = parseBookXml(await archive.readText(rels), "Word 文档关系");
    const rel = [...doc.getElementsByTagNameNS("*", "Relationship")].find(e => e.getAttribute("Type")?.endsWith("/" + type));
    if (rel) {
      if (rel.getAttribute("TargetMode") === "External") throw new Error("Word 主文档或样式引用了外部文件，无法离线读取。");
      return localTarget(base, rel.getAttribute("Target") ?? "");
    }
  }
  return localTarget(base, fallback);
}

function outlineLevel(properties: Element | undefined): number | undefined {
  const value = attr(child(properties, "outlineLvl"), "val");
  if (/^[0-9]$/.test(value)) return Number(value) + 1; // 10 表示正文。
  return undefined;
}

interface ParagraphStyle { parent: string; name: string; level: number | undefined }
async function readStyles(archive: ManuscriptArchive, part: string) {
  const styles = new Map<string, ParagraphStyle>();
  const path = await relatedPart(archive, part, "styles", "styles.xml");
  if (!archive.has(path)) return styles;
  const xml = parseBookXml(await archive.readText(path), "Word 样式");
  for (const node of descendants(xml, "style")) {
    styles.set(attr(node, "styleId"), {
      parent: attr(child(node, "basedOn"), "val"), name: attr(child(node, "name"), "val"),
      level: outlineLevel(child(node, "pPr")),
    });
  }
  return styles;
}

function paragraphLevel(properties: Element | undefined, styles: Map<string, ParagraphStyle>) {
  const explicit = outlineLevel(properties);
  if (explicit !== undefined) return explicit;
  let id = attr(child(properties, "pStyle"), "val");
  const seen = new Set<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    const style = styles.get(id);
    if (style?.level !== undefined) return style.level;
    for (const name of [id, style?.name ?? ""]) {
      const heading = /^(?:heading|标题|標題)\s*([1-9])$/i.exec(name);
      if (heading) return Number(heading[1]);
    }
    id = style?.parent ?? "";
  }
  return 10;
}

// 只遍历主文档当前可见的文字，保留插入修订与表格段落，跳过删除内容、图形与目录域。
function wordWalker(root: Element) {
  return root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      const e = node as Element;
      if (!WORD_NS.has(e.namespaceURI ?? "")) return NodeFilter.FILTER_SKIP;
      if (["del", "moveFrom", "drawing", "pict", "object", "txbxContent", "altChunk"].includes(e.localName)) return NodeFilter.FILTER_REJECT;
      if (e.localName === "sdt" && descendants(child(e, "sdtPr") ?? e, "docPartGallery").some(g => /Table of Contents|目录|目錄/i.test(attr(g, "val")))) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
}

function paragraphText(paragraph: Element) {
  const walker = wordWalker(paragraph);
  const text: string[] = [];
  for (let el = walker.nextNode() as Element | null; el; el = walker.nextNode() as Element | null) {
    if (el.localName === "t") text.push(el.textContent ?? "");
    else if (el.localName === "tab") text.push("\t");
    else if (el.localName === "br" || el.localName === "cr") text.push("\n");
    else if (el.localName === "noBreakHyphen") text.push("‑");
    else if (el.localName === "softHyphen") text.push("\u00ad");
  }
  return text.join("");
}

export async function readDocx(archive: ManuscriptArchive) {
  const path = await relatedPart(archive, "", "officeDocument", "word/document.xml");
  if (!archive.has(path)) throw new Error("DOCX 中找不到 Word 主文档。");
  const xml = parseBookXml(await archive.readText(path), "Word 主文档");
  const body = descendants(xml, "body")[0];
  if (!body) throw new Error("DOCX 中找不到正文。");
  const styles = await readStyles(archive, path);
  const paragraphs: { text: string; level: number }[] = [];
  let highestHeading = 10;
  const walker = wordWalker(body);
  for (let el = walker.nextNode() as Element | null; el; el = walker.nextNode() as Element | null) {
    if (el.localName !== "p") continue;
    const properties = child(el, "pPr");
    const styleId = attr(child(properties, "pStyle"), "val");
    if ([styleId, styles.get(styleId)?.name ?? ""].some(id => /^(?:TOC|目录|目錄)\s*(?:[0-9]+|Heading)$/i.test(id))) continue;
    const text = paragraphText(el);
    const level = paragraphLevel(properties, styles);
    if (text.trim()) highestHeading = Math.min(highestHeading, level);
    paragraphs.push({ text, level });
  }
  const chapters: ImportedChapterDraft[] = [];
  let chapter: ImportedChapterDraft = { title: "导入正文", scenes: [] };
  let sceneTitle = "第一场";
  let lines: string[] = [];
  const finishScene = () => {
    const body = lines.join("\n\n");
    if (body.trim()) chapter.scenes.push({ title: sceneTitle, body });
    lines = [];
  };
  for (const { text, level } of paragraphs) {
    const numbered = numberedManuscriptHeading(text);
    const heading = level < 10 ? (level === highestHeading ? "chapter" : level === highestHeading + 1 ? "scene" : undefined) : numbered;
    if (!heading || !text.trim()) { lines.push(text); continue; }
    finishScene();
    if (heading === "chapter") {
      if (chapter.scenes.length) chapters.push(chapter);
      chapter = { title: text.trim(), scenes: [] };
      sceneTitle = "第一场";
    } else sceneTitle = text.trim();
  }
  finishScene();
  if (chapter.scenes.length) chapters.push(chapter);
  if (!chapters.length) throw new Error("DOCX 中没有可读取的正文，请确认文稿包含文字段落。");
  return { chapters, text: manuscriptAsText(chapters) };
}
