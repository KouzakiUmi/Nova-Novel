import type { ImportedChapterDraft, ImportedSceneDraft, ManuscriptPreview } from "./index.js";
import { countWords } from "./word-count.js";

export type ImportedScene = ImportedSceneDraft;
const NUM = "0-9零一二三四五六七八九十百千万两";
const CHAPTER_RE = new RegExp(`^第[${NUM}]+[章卷](?![节回])`);
const SCENE_RE = new RegExp(`^第[${NUM}]+[节场](?![话])`);
const EN_CHAPTER_RE = /^chapter\s+\d+\b/i;
const ABBREV_CHAPTER_RE = /^ch(?:apter)?[.\-_\s]?\d+\b/i;
const SPECIAL_CHAPTER_RE = /^(?:(?:楔子|序章|序言|尾声|后记)(?:$|[ 　:：\-—·])|番外[0-9零一二三四五六七八九十]*(?:$|[ 　:：\-—·]))/;
const MAX_TITLE_LINE = 60;
const MD_HEADING_RE = /^#{1,6}\s+/;
/** 单次导入文本上限（字符）；超过时先分段处理或拆文件，不放宽一次性解析规模。 */
export const MANUSCRIPT_TEXT_MAX = 6_000_000;

export class ManuscriptError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(status: number, code: string, message: string) { super(message); this.name = "ManuscriptError"; this.status = status; this.code = code; }
}

function cleanHeadingLine(line: string): string {
  // 统一全角数字，去掉成对包裹：【第14章】、[ch-18] 与 第14章 / ch-18 同等处理。
  return line.trim().replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10)).replace(/^[【\[]+|[】\]]+$/g, "").trim();
}
function isChapterHeading(line: string): boolean {
  const text = cleanHeadingLine(line);
  if (!text || text.length > MAX_TITLE_LINE) return false;
  return CHAPTER_RE.test(text) || EN_CHAPTER_RE.test(text) || ABBREV_CHAPTER_RE.test(text) || SPECIAL_CHAPTER_RE.test(text);
}
function isSceneHeading(line: string): boolean {
  const text = cleanHeadingLine(line);
  if (!text || text.length > MAX_TITLE_LINE) return false;
  return SCENE_RE.test(text);
}
export function numberedManuscriptHeading(line: string): "chapter" | "scene" | undefined {
  if (isChapterHeading(line)) return "chapter";
  if (isSceneHeading(line)) return "scene";
  return undefined;
}
function isSeparator(line: string): boolean {
  const text = line.trim();
  return text === "---" || text === "***" || text === "* * *";
}

function sceneText(lines: string[]): string {
  let from = 0;
  let to = lines.length;
  while (from < to && !lines[from]!.trim()) from++;
  while (to > from && !lines[to - 1]!.trim()) to--;
  return lines.slice(from, to).join("\n");
}

/** 本地确定性分章：Markdown 标题按内容判定层级，目录与元信息跳过，正文保持原文。 */
export function parseManuscript(input: string): { chapters: ImportedChapterDraft[] } {
  if (typeof input !== "string" || input.length > MANUSCRIPT_TEXT_MAX) throw new ManuscriptError(400, "INVALID_INPUT", `导入文本必须是文字且不超过 ${(MANUSCRIPT_TEXT_MAX / 10000).toFixed(0)} 万字符`);
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const chapters: ImportedChapterDraft[] = [];
  let chapter: ImportedChapterDraft = { title: "导入正文", scenes: [] };
  let sceneTitle = "第一场";
  let body: string[] = [];
  let skippingToc = false;
  let sawChapter = false;
  const pushScene = () => {
    const text = sceneText(body);
    if (text) chapter.scenes.push({ title: sceneTitle, body: text });
    body = [];
  };
  const pushChapter = () => {
    pushScene();
    if (chapter.scenes.length || chapters.length === 0) chapters.push(chapter);
    chapter = { title: "", scenes: [] };
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (MD_HEADING_RE.test(trimmed)) {
      const title = cleanHeadingLine(trimmed.replace(MD_HEADING_RE, ""));
      if (/^目录$/.test(title)) { pushScene(); skippingToc = true; continue; }
      if (isChapterHeading(title)) {
        skippingToc = false;
        pushChapter();
        chapter.title = title;
        sceneTitle = "第一场";
        sawChapter = true;
        continue;
      }
      if (skippingToc) continue;
      if (isSceneHeading(title)) { pushScene(); sceneTitle = title; continue; }
      // Nova 的 Markdown 导出用一级标题标章、二级标题标场，作者可自由命名。
      if (/^#\s+/.test(trimmed)) { pushChapter(); chapter.title = title; sceneTitle = "第一场"; continue; }
      if (/^##\s+/.test(trimmed)) { pushScene(); sceneTitle = title; continue; }
      continue;
    }
    if (skippingToc) continue;
    if (isChapterHeading(line)) { pushChapter(); chapter.title = cleanHeadingLine(line); sceneTitle = "第一场"; sawChapter = true; continue; }
    if (isSceneHeading(line)) { pushScene(); sceneTitle = cleanHeadingLine(line); continue; }
    if (isSeparator(line)) { pushScene(); sceneTitle = `第 ${chapter.scenes.length + 1} 场`; continue; }
    if (/^>\s*(摘要|目标|阻碍)[：:]/.test(trimmed) || /^<a\s+(?:id|name)=["'][^"']+["']\s*>\s*<\/a>$/i.test(trimmed)) continue;
    // 导出工具的书目元信息（- 作者：…）只出现在正文开始前，不作为小说内容。
    if (!sawChapter && !chapters.some(item => item.scenes.length > 0) && /^[-*]\s+[^：:]+\s*[：:]/.test(trimmed)) continue;
    body.push(line);
  }
  pushChapter();
  let filled = chapters.filter(item => item.scenes.length > 0);
  if (filled.length < 2) {
    // 无编号、无 Markdown 的书：以“上下空行的独立短行”推断章节结构。
    const loose = looseHeadingCandidates(input).filter((candidate, index, all) => index === 0 || candidate.line - all[index - 1]!.line >= 4);
    if (loose.length >= 3) {
      const sliced = sliceManuscript(input, loose.map(candidate => ({ line: candidate.line, level: "chapter" as const })));
      if (sliced && sliced.length >= 2) filled = sliced;
    }
  }
  if (!filled.length) return { chapters: [{ title: chapters[0]?.title || "导入正文", scenes: [{ title: "第一场", body: "" }] }] };
  let total = 0;
  for (const item of filled) {
    item.title ||= `第 ${filled.indexOf(item) + 1} 章`;
    for (const scene of item.scenes) { total += 1; scene.title ||= `第 ${total} 场`; }
  }
  return { chapters: filled };
}

export function summarizeManuscript(chapters: ImportedChapterDraft[], aiUsed: boolean, warnings: string[] = []): ManuscriptPreview {
  const scenes = chapters.flatMap(chapter => chapter.scenes);
  return {
    chapters,
    chapterCount: chapters.length,
    sceneCount: scenes.length,
    wordCount: scenes.reduce((sum, scene) => sum + countWords(scene.body), 0),
    aiUsed,
    warnings,
  };
}

export interface HeadingCandidate { line: number; text: string; before: string; after: string }
/** 仅靠空行与长度推测的宽松标题候选，用于本机分章。 */
export function looseHeadingCandidates(input: string): HeadingCandidate[] {
  return splitHeadingCandidates(input).loose;
}
function splitHeadingCandidates(input: string): { strong: HeadingCandidate[]; loose: HeadingCandidate[] } {
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const strong: HeadingCandidate[] = [];
  const loose: HeadingCandidate[] = [];
  const excerpt = (index: number, direction: -1 | 1): string => {
    const parts: string[] = [];
    for (let i = index + direction; i >= 0 && i < lines.length && parts.join("").length < 60; i += direction) {
      const text = lines[i]!.trim();
      if (text) parts.push(text);
      if (parts.length >= 2) break;
    }
    return (direction === -1 ? parts.reverse() : parts).join(" / ").slice(0, 60);
  };
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index]!.trim();
    if (!text || text.length > 40 || isSeparator(text)) continue;
    const candidate = { line: index, text, before: excerpt(index, -1), after: excerpt(index, 1) };
    if (isChapterHeading(text) || isSceneHeading(text) || text.startsWith("#")) { strong.push(candidate); continue; }
    const blankAround = (index === 0 || !lines[index - 1]!.trim()) && (index === lines.length - 1 || !lines[index + 1]!.trim());
    if (blankAround && text.length <= 24 && !/[。！？；，、]$/.test(text)) loose.push(candidate);
  }
  return { strong, loose };
}
export function headingCandidates(input: string): HeadingCandidate[] {
  const { strong, loose } = splitHeadingCandidates(input);
  return [...strong, ...loose].sort((a, b) => a.line - b.line);
}

/** Agent 判定的标题模式经本地校验后按行切章；正文同样逐字保留。 */
export function sliceByChapterPattern(input: string, pattern: string): ImportedChapterDraft[] | null {
  let regex: RegExp;
  try { regex = new RegExp(pattern, "i"); } catch { return null; }
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const marks: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const text = cleanHeadingLine(lines[index]!.replace(MD_HEADING_RE, ""));
    if (text && text.length <= MAX_TITLE_LINE && regex.test(text)) marks.push(index);
  }
  if (marks.length < 2) return null;
  const decisions = marks.map(line => ({ line, level: "chapter" as const, title: cleanHeadingLine(lines[line]!.replace(MD_HEADING_RE, "")) }));
  return sliceAtHeadings(lines, decisions);
}

export interface HeadingDecision { line: number; level: "chapter" | "scene"; title?: string }
/** 按 AI 确认的标题行切分原稿；行号必须来自候选集合，正文逐字取自原文。 */
export function sliceManuscript(input: string, decisions: HeadingDecision[]): ImportedChapterDraft[] | null {
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const allowed = new Set(headingCandidates(input).map(candidate => candidate.line));
  const marks = decisions
    .filter(decision => Number.isInteger(decision.line) && allowed.has(decision.line) && lines[decision.line])
    .map(decision => ({ ...decision, title: (decision.title ?? cleanHeadingLine(lines[decision.line]!.replace(MD_HEADING_RE, ""))).trim() || cleanHeadingLine(lines[decision.line]!) }))
    .sort((a, b) => a.line - b.line);
  const chapterCount = marks.filter(mark => mark.level === "chapter").length;
  if (!marks.length || (!chapterCount && marks.length < 2)) return null;
  return sliceAtHeadings(lines, marks);
}

function sliceAtHeadings(lines: string[], marks: (HeadingDecision & { title: string })[]): ImportedChapterDraft[] | null {
  const chapters: ImportedChapterDraft[] = [];
  let chapter: ImportedChapterDraft = { title: "导入正文", scenes: [] };
  let sceneTitle = "第一场";
  let body: string[] = [];
  const pushScene = () => {
    const text = sceneText(body);
    if (text) chapter.scenes.push({ title: sceneTitle, body: text });
    body = [];
  };
  const pushChapter = () => {
    pushScene();
    if (chapter.scenes.length) chapters.push(chapter);
    chapter = { title: "", scenes: [] };
  };
  const byLine = new Map(marks.map(mark => [mark.line, mark]));
  for (let index = 0; index < lines.length; index += 1) {
    const mark = byLine.get(index);
    const line = lines[index]!;
    if (mark?.level === "chapter") { pushChapter(); chapter.title = mark.title!; sceneTitle = "第一场"; continue; }
    if (mark?.level === "scene") { pushScene(); sceneTitle = mark.title!; continue; }
    if (/^>\s*(摘要|目标|阻碍)[：:]/.test(line.trim())) continue;
    if (isSeparator(line)) { pushScene(); sceneTitle = `第 ${chapter.scenes.length + 1} 场`; continue; }
    body.push(line);
  }
  pushChapter();
  if (!chapters.length) return null;
  let total = 0;
  for (const item of chapters) {
    item.title ||= `第 ${chapters.indexOf(item) + 1} 章`;
    for (const scene of item.scenes) { total += 1; scene.title ||= `第 ${total} 场`; }
  }
  return chapters;
}

/** 章节草稿重建为正文文本：用于“剩余文本继续分”与局部重切。 */
export function manuscriptAsText(chapters: ImportedChapterDraft[]): string {
  return chapters.map(chapter => [`# ${chapter.title}`, ...chapter.scenes.flatMap(scene => [`## ${scene.title}`, scene.body])].join("\n\n")).join("\n\n");
}

const utf8 = new TextEncoder();
const DEFAULT_BATCH_BYTES = 4 * 1024 * 1024;
const BATCH_SCENE_LIMIT = 500;
const UNIT_BYTE_MAX = 3_800_000;
const UNIT_CHAR_MAX = 3_900_000;
const jsonBytes = (value: unknown) => utf8.encode(JSON.stringify(value)).length;

/** 按实际 JSON 字节与字符拆大场，不在代理对中间截断，保留分段换行。 */
function splitImportBody(body: string): string[] {
  if (body.length <= UNIT_CHAR_MAX && jsonBytes(body) <= UNIT_BYTE_MAX) return [body];
  const parts: string[] = [];
  for (let cursor = 0; cursor < body.length;) {
    let lo = cursor;
    let hi = Math.min(body.length, cursor + UNIT_CHAR_MAX);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (jsonBytes(body.slice(cursor, mid)) <= UNIT_BYTE_MAX) lo = mid;
      else hi = mid - 1;
    }
    let end = lo;
    if (end < body.length) {
      if (body.charCodeAt(end - 1) >= 0xd800 && body.charCodeAt(end - 1) <= 0xdbff) end--;
      const newline = body.lastIndexOf("\n", end - 1);
      if (newline >= cursor + (end - cursor) / 2) end = newline + 1;
    }
    parts.push(body.slice(cursor, end));
    cursor = end;
  }
  return parts;
}

export interface ImportUnit { title: string; chapterIndex?: number; scene: ImportedSceneDraft }
export function flattenImportChapters(chapters: ImportedChapterDraft[]): ImportUnit[] {
  const flat: ImportUnit[] = [];
  chapters.forEach((chapter, chapterIndex) => {
    for (const scene of chapter.scenes) {
      for (const body of splitImportBody(scene.body)) flat.push({ chapterIndex, title: chapter.title, scene: { ...scene, body } });
    }
  });
  return flat;
}

export interface ManuscriptBatch {
  chapters: ImportedChapterDraft[];
  continueLastChapter: boolean;
  sceneCount: number;
}

export function planImportBatches(units: ImportUnit[], limitBytes = DEFAULT_BATCH_BYTES): ManuscriptBatch[] {
  const batches: ManuscriptBatch[] = [];
  let current: ManuscriptBatch = { chapters: [], continueLastChapter: false, sceneCount: 0 };
  let previousChapter: string | number | undefined;
  let size = 2;
  for (const unit of units) {
    const identity = unit.chapterIndex ?? unit.title;
    const same = previousChapter === identity;
    const sceneBytes = jsonBytes(unit.scene);
    const chapterBytes = jsonBytes({ title: unit.title, scenes: [] });
    if (current.sceneCount && (current.sceneCount >= BATCH_SCENE_LIMIT || size + sceneBytes + (same ? 1 : chapterBytes + 1) > limitBytes)) {
      batches.push(current);
      current = { chapters: [], continueLastChapter: same, sceneCount: 0 };
      size = 2;
    }
    let group = current.chapters.at(-1);
    if (!group || !same) {
      group = { title: unit.title, scenes: [] };
      if (current.chapters.length) size++;
      current.chapters.push(group);
      size += chapterBytes;
    }
    if (group.scenes.length) size++;
    group.scenes.push(unit.scene);
    size += sceneBytes;
    current.sceneCount++;
    previousChapter = identity;
  }
  if (current.sceneCount) batches.push(current);
  return batches;
}

/** 兼容只支持按章追加的旧调用者；新导入使用 continueLastChapter 延续原章。 */
export function chunkImportUnits(units: ImportUnit[], limitBytes = DEFAULT_BATCH_BYTES): ImportedChapterDraft[][] {
  return planImportBatches(units, limitBytes).map(batch => batch.chapters.map((chapter, i) => (
    i === 0 && batch.continueLastChapter ? { ...chapter, title: chapter.title + "（续）" } : chapter
  )));
}

export function chunkImportedChapters(chapters: ImportedChapterDraft[], limitBytes = DEFAULT_BATCH_BYTES): ImportedChapterDraft[][] {
  return chunkImportUnits(flattenImportChapters(chapters), limitBytes);
}
