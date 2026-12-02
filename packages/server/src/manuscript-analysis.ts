import { countWords, type ManuscriptAnalysis, type ManuscriptAnalysisScene, type ManuscriptBin, type ManuscriptCounts } from "@nova-novel/shared";
import { DomainError, requiredString } from "./domain.js";
import { excerpt, findMention, manuscriptCitations } from "./manuscript-citations.js";
import type { DomainStore } from "./store.js";

const MAX_BINS = 48;
const SCENE_PAGE = 20;

function zeroCounts(): ManuscriptCounts {
  return { sceneCount: 0, wordCount: 0, mentionSceneCount: 0, citedSceneCount: 0, citedParagraphCount: 0 };
}

export function manuscriptParameter(params: URLSearchParams, key: string, fallback: number, min: number, max: number): number {
  const raw = params.get(key);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) throw new DomainError(400, "INVALID_INPUT", `${key} 须为 ${min}–${max} 之间的整数`);
  return value;
}

function resolveMatch(store: DomainStore, projectId: string, routeId: string, params: URLSearchParams): ManuscriptAnalysis["match"] {
  const entityId = params.get("entityId");
  const keyword = params.get("keyword")?.trim();
  if (keyword && entityId) throw new DomainError(400, "INVALID_INPUT", "请选择元素或输入自定义词，两者只能选择一项");
  let terms: string[] = [];
  if (entityId) {
    const entity = store.db.prepare("SELECT name FROM kw_entities WHERE entity_id=? AND project_id=? AND route_id=? AND review_state='confirmed'")
      .get(entityId, projectId, routeId) as { name: string } | undefined;
    if (!entity) throw new DomainError(404, "NOT_FOUND", "这条路线没有该已确认元素");
    const aliases = store.db.prepare("SELECT alias FROM kw_aliases WHERE project_id=? AND entity_id=? AND kind='alias' ORDER BY alias")
      .all(projectId, entityId) as { alias: string }[];
    terms = [...new Set([entity.name, ...aliases.map(row => row.alias)].filter(name => name.trim() && !/\n{2,}/.test(name)))];
  } else if (keyword) {
    if (keyword.length > 200 || /[\r\n]/.test(keyword)) throw new DomainError(400, "INVALID_INPUT", "自定义词须为 200 字符以内的单行文字");
    terms = [keyword];
  }
  if (!terms.length) return { terms, ambiguousTerms: [] };
  const collisions = store.db.prepare(`
    WITH names AS (
      SELECT entity_id, name AS term FROM kw_entities WHERE project_id=@projectId AND route_id=@routeId AND review_state='confirmed'
      UNION
      SELECT a.entity_id, a.alias FROM kw_aliases a JOIN kw_entities e ON e.entity_id=a.entity_id
      WHERE e.project_id=@projectId AND e.route_id=@routeId AND e.review_state='confirmed' AND a.kind='alias'
    )
    SELECT term FROM names WHERE term IN (SELECT value FROM json_each(@terms)) GROUP BY term HAVING COUNT(*)>1 ORDER BY term
  `).all({ projectId, routeId, terms: JSON.stringify(terms) }) as { term: string }[];
  return { terms, ambiguousTerms: collisions.map(row => row.term) };
}

export function manuscriptRange(store: DomainStore, params: URLSearchParams) {
  const projectId = requiredString(params.get("projectId"), "projectId");
  const routeId = requiredString(params.get("routeId"), "routeId");
  const revisionId = requiredString(params.get("revisionId"), "revisionId");
  const project = store.getProject(projectId);
  const head = store.getBranch(project.activeBranchId).headRevisionId;
  if (revisionId !== head) throw new DomainError(409, "STALE_REVISION", "作品已有新版本，请刷新后重新分析", head);
  if (!store.listRoutes(projectId).some(route => route.routeId === routeId)) throw new DomainError(400, "SCOPE_MISMATCH", "路线不属于此作品");
  const manifest = store.getManifest(head);
  const chapters = [...manifest.chapters].sort((a, b) => a.order - b.order);
  const totalChapters = chapters.length;
  const fromChapter = manuscriptParameter(params, "fromChapter", totalChapters ? 1 : 0, 1, totalChapters);
  const toChapter = manuscriptParameter(params, "toChapter", totalChapters, fromChapter, totalChapters);
  return { projectId, routeId, revisionId, chapters, manifest, totalChapters, fromChapter, toChapter };
}

/** Numeric chapter parameters are positions in the ordered directory, including empty chapters. */
export function analyzeManuscript(store: DomainStore, params: URLSearchParams): ManuscriptAnalysis {
  const { projectId, routeId, revisionId, chapters, manifest, totalChapters, fromChapter, toChapter } = manuscriptRange(store, params);
  const width = Math.max(1, Math.ceil((toChapter - fromChapter + 1) / MAX_BINS));
  const bins: ManuscriptBin[] = [];
  const binByChapter = new Map<string, ManuscriptBin>();
  for (let at = fromChapter; at > 0 && at <= toChapter; at += width) {
    const end = Math.min(at + width - 1, toChapter);
    const bin = { ...zeroCounts(), fromChapter: at, toChapter: end, firstTitle: chapters[at - 1]!.title, lastTitle: chapters[end - 1]!.title };
    bins.push(bin);
    for (let n = at; n <= end; n++) binByChapter.set(chapters[n - 1]!.chapterId, bin);
  }

  const match = resolveMatch(store, projectId, routeId, params);
  const citationFor = manuscriptCitations(store, projectId, routeId);
  const settings = store.db.prepare("SELECT count(*) AS n FROM kw_facts WHERE project_id=? AND route_id=? AND review_state='confirmed' AND source_kind='author_setting'").get(projectId, routeId) as { n: number };
  const result: ManuscriptAnalysis = { projectId, routeId, revisionId, totalChapters, fromChapter, toChapter, bins, totals: zeroCounts(), match, authorSettingCount: settings.n };
  const drill = params.get("drillChapterId") ?? (fromChapter === toChapter ? chapters[fromChapter - 1]?.chapterId : undefined);
  const offset = manuscriptParameter(params, "offset", 0, 0, Number.MAX_SAFE_INTEGER);
  if (drill) {
    if (!binByChapter.has(drill)) throw new DomainError(400, "SCOPE_MISMATCH", "详情章节不在当前范围内");
    const index = chapters.findIndex(chapter => chapter.chapterId === drill);
    result.detail = { chapterId: drill, chapterTitle: chapters[index]!.title, chapterNumber: index + 1, totalScenes: 0, offset, nextOffset: null, scenes: [] };
  } else if (offset) throw new DomainError(400, "INVALID_INPUT", "请先选择需要翻页的章节");

  for (const scene of manifest.scenes) {
    const bin = binByChapter.get(scene.chapterId);
    if (!bin || scene.routeId !== routeId) continue;
    const wordCount = countWords(scene.body);
    const mention = findMention(scene.body, match.terms);
    const citation = citationFor(scene);
    for (const counts of [bin, result.totals]) {
      counts.sceneCount++;
      counts.wordCount += wordCount;
      if (mention) counts.mentionSceneCount++;
      if (citation) { counts.citedSceneCount++; counts.citedParagraphCount += citation.count; }
    }
    const detail = result.detail;
    if (!detail || scene.chapterId !== detail.chapterId) continue;
    const n = detail.totalScenes++;
    if (n < offset || n >= offset + SCENE_PAGE) continue;
    const row: ManuscriptAnalysisScene = { sceneId: scene.sceneId, title: scene.title, wordCount, preview: excerpt(scene.body) };
    if (mention) {
      const paragraphs = scene.body.split(/\n{2,}/).map(text => text.trim()).filter(Boolean);
      const index = paragraphs.findIndex(text => text.includes(mention.name));
      if (index >= 0) row.mention = { ...mention, quote: mention.name, blockId: scene.sceneId + "_b" + (index + 1) };
    }
    if (citation) row.citation = { count: citation.count, quote: citation.quote, excerpt: citation.excerpt, blockId: citation.blockId };
    detail.scenes.push(row);
  }
  if (result.detail && offset + SCENE_PAGE < result.detail.totalScenes) result.detail.nextOffset = offset + SCENE_PAGE;
  return result;
}
