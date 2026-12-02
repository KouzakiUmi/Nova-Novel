import { MANUSCRIPT_TEXT_MAX, manuscriptAsText, type ImportedChapterDraft } from "@nova-novel/shared";
import { type ManuscriptArchive, parseBookXml } from "./manuscript-archive";

// EPUB paths are URLs inside the archive. Resolve segments after decoding so a
// percent-encoded separator cannot turn a filename into another resource.
function bookPath(base: string, href: string): string | undefined {
  const path = href.split(/[?#]/, 1)[0]?.trim();
  if (!path || /^(?:[a-z][a-z\d+.-]*:|\/)|[\\\u0000-\u001f]/i.test(path)) return;
  const parts = base.split("/").slice(0, -1);
  for (const segment of path.split("/")) {
    let value: string;
    try { value = decodeURIComponent(segment); } catch { return; }
    if (!value || value === ".") continue;
    if (/[\\/\u0000-\u001f]/.test(value)) return;
    if (value === "..") { if (!parts.length) return; parts.pop(); }
    else parts.push(value);
  }
  return parts.join("/") || undefined;
}

const blockTags = new Set("address article aside blockquote caption dd div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hr li main ol p pre section table tr ul".split(" "));
const skippedTags = new Set("audio base canvas embed head iframe img link meta nav noscript object script source style svg template title video".split(" "));
const childrenNamed = (parent: Element, name: string) => Array.from(parent.children).filter(child => child.localName === name && child.namespaceURI === parent.namespaceURI);
const descendants = (parent: Document | Element, name: string) => Array.from(parent.getElementsByTagNameNS("*", name));

function chapterText(root: Node, fallbackTitle: string, navigationPage: boolean, omitted: Set<string>): ImportedChapterDraft | undefined {
  const paragraphs: string[] = [];
  let fragments: string[] = [];
  let heading = "";
  function flush(verbatim: boolean) {
    const joined = fragments.join("");
    const paragraph = verbatim ? joined : joined.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
    if (paragraph.trim()) paragraphs.push(paragraph);
    fragments = [];
  }
  function visit(node: Node, verbatim = false) {
    if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
      const value = node.nodeValue ?? "";
      fragments.push(verbatim ? value : value.replace(/[ \t\r\n\f]+/g, " "));
      return;
    }
    const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : undefined;
    const tag = element?.localName?.toLowerCase() ?? "";
    if (skippedTags.has(tag)) {
      if (["img", "svg", "video", "audio", "iframe", "embed", "object", "script", "nav"].includes(tag)) omitted.add(tag);
      return;
    }
    if (element?.hasAttribute("hidden") || element?.getAttribute("aria-hidden") === "true") return;
    if (tag === "br") { fragments.push("\n"); return; }
    if (tag === "td" || tag === "th") fragments.push(" ");
    const block = blockTags.has(tag);
    if (block) flush(verbatim);
    const isLeadingHeading = !paragraphs.length && /^h[1-6]$/.test(tag);
    const spaced = verbatim || tag === "pre";
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child, spaced);
    if (block) flush(spaced);
    const first = paragraphs[0];
    if (isLeadingHeading && first && first.length <= 200) heading = first;
  }
  visit(root);
  flush(false);
  if (!paragraphs.length || (navigationPage && heading && paragraphs.length === 1 && omitted.has("nav"))) return;
  if (heading && paragraphs.length > 1) paragraphs.shift();
  return { title: heading || fallbackTitle, scenes: [{ title: "第一场", body: paragraphs.join("\n\n") }] };
}

function contentChapter(xml: string, format: string, title: string, path: string, navigationPage: boolean, omitted: Set<string>) {
  const pageTitle = (value: string | undefined) => value && value.length <= 200 ? value : title;
  if (format === "text/plain") {
    if (!xml.trim()) return;
    return { title, scenes: [{ title: "第一场", body: xml.replace(/\r\n?/g, "\n") }] };
  }
  if (format === "text/html") {
    // A template's contents remain inert, even when they contain an iframe or
    // an image. No source document or fragment is attached to the live page.
    const fragment = document.createElement("template");
    fragment.innerHTML = xml;
    return chapterText(fragment.content, pageTitle(fragment.content.querySelector("title")?.textContent?.trim()), navigationPage, omitted);
  }
  const documentXml = parseBookXml(xml, path);
  const body = descendants(documentXml, "body")[0];
  if (!body) return;
  const head = descendants(documentXml, "head")[0];
  return chapterText(body, pageTitle(head && descendants(head, "title")[0]?.textContent?.trim()), navigationPage, omitted);
}

async function protectedPaths(archive: ManuscriptArchive): Promise<Set<string>> {
  const file = "META-INF/encryption.xml";
  const paths = new Set<string>();
  if (archive.has(file)) {
    const xml = parseBookXml(await archive.readText(file), file);
    for (const ref of descendants(xml, "CipherReference")) {
      const path = bookPath("", ref.getAttribute("URI") ?? "");
      if (path) paths.add(path);
    }
  }
  return paths;
}

export async function readEpub(archive: ManuscriptArchive, warnings: string[] = []): Promise<{ text: string; chapters: ImportedChapterDraft[] }> {
  const containerPath = "META-INF/container.xml";
  const container = parseBookXml(await archive.readText(containerPath), containerPath);
  const rootList = childrenNamed(container.documentElement, "rootfiles")[0];
  const rootfiles = rootList ? childrenNamed(rootList, "rootfile") : [];
  const rootfile = rootfiles.find(file => file.getAttribute("media-type") === "application/oebps-package+xml") ?? rootfiles[0];
  const packagePath = bookPath("", rootfile?.getAttribute("full-path") ?? "");
  if (!packagePath || !archive.has(packagePath)) throw new Error("EPUB 容器缺少可读取的本地书包（OPF）。");
  if (rootfiles.length > 1) warnings.push("EPUB 含有 " + rootfiles.length + " 个书包版本，本次读取 " + packagePath.slice(0, 100) + "。");
  const protectedFiles = await protectedPaths(archive);
  if (protectedFiles.has(packagePath)) throw new Error("EPUB 书包已加密，请使用有权读取的无保护版本。");
  const pkg = parseBookXml(await archive.readText(packagePath), packagePath).documentElement;
  const manifest = childrenNamed(pkg, "manifest")[0], spine = childrenNamed(pkg, "spine")[0];
  if (!manifest || !spine) throw new Error("EPUB 书包缺少资源清单或书脊，无法确定阅读顺序。");
  const items = new Map(childrenNamed(manifest, "item").map(item => [item.getAttribute("id"), item]));
  const chapters: ImportedChapterDraft[] = [];
  const text: string[] = [];
  const notes = new Map<string, { count: number; examples: string[] }>();
  function note(reason: string, subject: string) {
    const group = notes.get(reason) ?? { count: 0, examples: [] };
    group.count++;
    if (group.examples.length < 3) group.examples.push(subject.slice(0, 100));
    notes.set(reason, group);
  }
  let length = 0;
  for (const [index, ref] of childrenNamed(spine, "itemref").entries()) {
    let id = ref.getAttribute("idref") || "";
    const visited = new Set<string>();
    while (id) {
      if (visited.has(id)) { note("替代资源循环", id); break; }
      visited.add(id);
      const item = items.get(id);
      if (!item) { note("清单缺少条目", id); break; }
      const href = item.getAttribute("href") || "";
      const path = bookPath(packagePath, href);
      const format = (item.getAttribute("media-type") || "").split(";")[0]!.trim().toLowerCase();
      if (!path) note("外部地址或无效路径", href || id);
      else if (!archive.has(path)) note("缺少本地资源", path);
      else if (["application/xhtml+xml", "text/html", "text/plain"].includes(format)) {
        if (protectedFiles.has(path)) throw new Error("EPUB 正文已加密（" + path.slice(0, 100) + "），请使用有权读取的无保护版本。");
        const omitted = new Set<string>();
        const nav = (item.getAttribute("properties") ?? "").split(/\s+/).includes("nav");
        const chapter = contentChapter(await archive.readText(path), format, "第 " + (index + 1) + " 篇", path, nav, omitted);
        if (omitted.size) note("正文页中已跳过的目录、脚本或媒体", path + " [" + [...omitted].join(", ") + "]");
        if (chapter) {
          if (ref.getAttribute("linear") === "no") note("已保留附加阅读内容", path);
          if (visited.size > 1) note("已采用书包指定的替代正文", path);
          const sourceText = manuscriptAsText([chapter]);
          length += sourceText.length + (chapters.length ? 2 : 0);
          if (length > MANUSCRIPT_TEXT_MAX) throw new Error("EPUB 转换后的原稿超过 600 万字符，请拆分后导入。");
          chapters.push(chapter);
          text.push(sourceText);
          break;
        }
        note("没有可导入的正文（目录、图片或空页）", path);
      } else note("不支持的书脊资源类型", format || path);
      id = item.getAttribute("fallback") || "";
    }
    if (!ref.getAttribute("idref")) note("书脊条目缺少资源编号", String(index + 1));
  }
  for (const [reason, { count, examples }] of notes) warnings.push("EPUB · " + reason + " " + count + " 项（" + examples.join("、") + "）。");
  if (!chapters.length) throw new Error(["EPUB 书脊中没有可读取的正文。", ...warnings.slice(0, 4)].join(" "));
  return { text: text.join("\n\n"), chapters };
}
