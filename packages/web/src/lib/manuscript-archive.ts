import { BlobReader, ZipReader, type FileEntry } from "@zip.js/zip.js/lib/zip-core-native.js";

const MiB = 1024 * 1024;
const ENTRY_LIMIT = 20_000;
const XML_LIMIT = 48 * MiB;
const TOTAL_XML_LIMIT = 96 * MiB;

export interface ManuscriptArchive {
  has(path: string): boolean;
  readText(path: string): Promise<string>;
}

export function parseBookXml(text: string, label: string): XMLDocument {
  if (/<!ENTITY\s/i.test(text)) throw new Error(label + " 含有不支持的 XML 实体声明。");
  const xml = new DOMParser().parseFromString(text, "application/xml");
  if (xml.getElementsByTagName("parsererror").length) throw new Error(label + " 的 XML 无法读取。");
  return xml;
}

function decodeXml(bytes: Uint8Array): string {
  let encoding = "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0x3c && bytes[1] === 0) encoding = "utf-16le";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff || bytes[0] === 0 && bytes[1] === 0x3c) encoding = "utf-16be";
  else {
    const prolog = new TextDecoder().decode(bytes.subarray(0, 256));
    encoding = /^<\?xml\s+[^?]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(prolog)?.[1] ?? encoding;
  }
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new Error("书稿内的文字编码无法读取。请重新导出为 Unicode 格式。"); }
}

export async function withManuscriptArchive<T>(file: File, read: (archive: ManuscriptArchive) => Promise<T>): Promise<T> {
  if (file.size > 128 * MiB) throw new Error("书稿文件超过 128 MiB，请分册或移除大型图片后导入。");
  const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (signature[0] === 0xd0 && signature[1] === 0xcf) throw new Error("此文件是旧版 Word 文档或已加密。请另存为无密码的 DOCX。");
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false, checkCrc32: true });
  try {
    const files = new Map<string, FileEntry>();
    let count = 0;
    try {
      for await (const entry of zip.getEntriesGenerator()) {
        if (++count > ENTRY_LIMIT) throw new RangeError();
        if (entry.directory) continue;
        if (files.has(entry.filename)) throw new Error();
        files.set(entry.filename, entry);
      }
    } catch (cause) {
      if (cause instanceof RangeError) throw new Error("书稿内的文件超过 2 万项，请分册导入。");
      throw new Error("无法打开书稿压缩包，请检查文件格式与完整性。");
    }
    let total = 0;
    return await read({
      has: path => files.has(path),
      async readText(path) {
        const entry = files.get(path);
        if (!entry) throw new Error("书稿缺少内部文件：" + path);
        if (entry.encrypted) throw new Error("此书稿正文受密码或加密保护，请使用未加密的副本。");
        const limit = Math.min(XML_LIMIT, TOTAL_XML_LIMIT - total);
        if (entry.uncompressedSize > limit) throw new Error("书稿内部的正文资源超出读取限额，请分册导入。");
        let received = 0;
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        try {
          await entry.getData(new WritableStream<Uint8Array>({
            write(chunk) {
              received += chunk.length;
              if (received > limit) throw new RangeError();
              chunks.push(new Uint8Array(chunk));
            },
          }));
        } catch {
          if (received > limit) throw new Error("书稿内部的正文资源超出读取限额，请分册导入。");
          throw new Error("无法解压书稿内的文件：" + path);
        }
        total += received;
        const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
        return decodeXml(bytes);
      },
    });
  } finally { await zip.close(); }
}
