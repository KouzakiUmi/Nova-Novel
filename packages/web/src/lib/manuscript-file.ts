import { MANUSCRIPT_TEXT_MAX, type ImportedChapterDraft } from "@nova-novel/shared";

export const encodingLabels = {
  auto: "自动识别", "utf-8": "UTF-8", "gb18030": "GB18030 / GBK（简体）", big5: "Big5（繁体）",
  "utf-16le": "UTF-16 LE", "utf-16be": "UTF-16 BE",
};
export type ManuscriptEncoding = keyof typeof encodingLabels;
export interface ManuscriptFileResult {
  text: string;
  chapters?: ImportedChapterDraft[];
  scope: string;
  warnings: string[];
}
export const isTextFile = (name: string) => /\.(md|markdown|txt)$/i.test(name);

function unicodeBom(bytes: Uint8Array): ManuscriptEncoding | undefined {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
}

function decode(bytes: Uint8Array, encoding: Exclude<ManuscriptEncoding, "auto">) {
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) return undefined;
    return text;
  } catch { return undefined; }
}

function decodeManuscript(bytes: Uint8Array, choice: ManuscriptEncoding): ManuscriptFileResult {
  const bom = unicodeBom(bytes);
  const candidates: Exclude<ManuscriptEncoding, "auto">[] = choice !== "auto" ? [choice] : bom && bom !== "auto" ? [bom] : ["utf-8", "gb18030", "big5"];
  for (const encoding of candidates) {
    const text = decode(bytes, encoding);
    if (text === undefined) continue;
    const warnings = choice === "auto" && (encoding === "gb18030" || encoding === "big5")
      ? ["旧式中文编码可能有多种读法，请核对人名和首段；文字异常时可切换文本编码。"] : [];
    return { text, scope: "文本编码 · " + encodingLabels[encoding], warnings };
  }
  throw new Error("无法用当前编码读取文本，请检查文件或选择其他文本编码重新读取。");
}

export async function readManuscriptFile(file: File, encoding: ManuscriptEncoding): Promise<ManuscriptFileResult> {
  let result: ManuscriptFileResult;
  if (isTextFile(file.name)) {
    if (file.size > MANUSCRIPT_TEXT_MAX * 4 + 4) throw new Error("文本文件超出读取限额，请按不超过 600 万字符分册导入。");
    result = decodeManuscript(new Uint8Array(await file.arrayBuffer()), encoding);
  } else if (/\.(epub|docx)$/i.test(file.name)) {
    const { withManuscriptArchive } = await import("./manuscript-archive");
    const warnings: string[] = [];
    if (/\.epub$/i.test(file.name)) {
      const { readEpub } = await import("./epub");
      const book = await withManuscriptArchive(file, archive => readEpub(archive, warnings));
      result = { ...book, scope: "EPUB · 按书脊顺序读取本地文字正文，跳过目录、封面与图片。", warnings };
    } else {
      const { readDocx } = await import("./docx");
      const book = await withManuscriptArchive(file, readDocx);
      result = { ...book, scope: "Word · 从主文档读取标题、段落与换行，跳过页眉页脚、图形与批注。", warnings };
    }
  } else throw new Error("请选择 Markdown、TXT、DOCX 或 EPUB 文件。");
  if (result.text.length > MANUSCRIPT_TEXT_MAX) throw new Error("解读后的书稿超过 600 万字符，请分册导入。");
  if (!result.text.trim()) throw new Error("文件里没有可读取的正文。");
  return result;
}
