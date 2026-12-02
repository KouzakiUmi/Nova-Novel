import type { ManuscriptLedgerCitation, ManuscriptLedgerPage } from "@nova-novel/shared";
import { DomainError } from "./domain.js";
import { excerpt, verifiedParagraphs, type CitationReference } from "./manuscript-citations.js";
import { manuscriptParameter, manuscriptRange } from "./manuscript-analysis.js";
import type { DomainStore } from "./store.js";

const PAGE_SIZE = 40;
const relationships = `FROM kw_facts f
  JOIN kw_entities subject ON subject.entity_id=f.subject_id AND subject.project_id=f.project_id AND subject.route_id=f.route_id AND subject.review_state='confirmed'
  JOIN kw_entities target ON target.entity_id=f.value_entity_id AND target.project_id=f.project_id AND target.route_id=f.route_id AND target.review_state='confirmed'
  WHERE f.project_id=@projectId AND f.route_id=@routeId AND f.review_state='confirmed'
    AND f.value_kind='entity' AND f.semantic_type='world_fact' AND (@entityId IS NULL OR subject.entity_id=@entityId OR target.entity_id=@entityId)`;
const events = `FROM kw_world_events w
  JOIN kw_entities subject ON subject.entity_id=w.subject_id AND subject.project_id=w.project_id AND subject.route_id=w.route_id AND subject.review_state='confirmed'
  WHERE w.project_id=@projectId AND w.route_id=@routeId AND w.review_state='confirmed' AND (@entityId IS NULL OR subject.entity_id=@entityId)`;

interface LedgerReference extends CitationReference {
  recordId: string;
  subjectId: string;
  subjectName: string;
  targetId: string | null;
  targetName: string | null;
  label: string;
  fromValue: string | null;
  toValue: string | null;
  storyTime: string | null;
}

export function manuscriptLedger(store: DomainStore, params: URLSearchParams): ManuscriptLedgerPage {
  const kind = params.get("kind");
  if (kind !== "relations" && kind !== "events") throw new DomainError(400, "INVALID_INPUT", "请选择关系或事件");
  const offset = manuscriptParameter(params, "offset", 0, 0, Number.MAX_SAFE_INTEGER);
  const { projectId, routeId, revisionId, fromChapter, toChapter, chapters, manifest } = manuscriptRange(store, params);
  const entityId = params.get("entityId");
  const filter = { projectId, routeId, entityId };
  if (entityId !== null && !store.db.prepare("SELECT 1 FROM kw_entities WHERE project_id=@projectId AND route_id=@routeId AND entity_id=@entityId AND review_state='confirmed'").get(filter)) {
    throw new DomainError(404, "NOT_FOUND", "这条路线没有该已确认元素");
  }

  const authorFilter = kind === "relations" ? relationships + " AND f.source_kind='author_setting'" : events + " AND (w.source_kind='author_setting' OR (w.source_kind IS NULL AND json_array_length(w.evidence_ids)=0))";
  const { count } = store.db.prepare("SELECT count(*) AS count " + authorFilter).get(filter) as { count: number };
  const result: ManuscriptLedgerPage = { projectId, routeId, revisionId, fromChapter, toChapter, kind, total: 0, nextOffset: null, offset, authorSettingCount: count, relations: [], events: [] };
  const selectedChapters = new Map(chapters.slice(Math.max(0, fromChapter - 1), toChapter).map((c, i) => [c.chapterId, { chapterNumber: fromChapter + i, chapterTitle: c.title, chapterId: c.chapterId }]));
  const scenes = manifest.scenes.filter(s => s.routeId === routeId && selectedChapters.has(s.chapterId));
  if (!scenes.length) return result;

  const eligible = kind === "relations"
    ? `SELECT f.fact_id recordId, subject.entity_id subjectId, subject.name subjectName, target.entity_id targetId, target.name targetName,
       f.predicate label, NULL fromValue, NULL toValue, NULL storyTime, f.evidence_ids ids, NULL sceneHint ${relationships} AND f.source_kind='manuscript'`
    : `SELECT w.event_id recordId, subject.entity_id subjectId, subject.name subjectName, NULL targetId, NULL targetName,
       w.kind label, w.from_value fromValue, w.to_value toValue, w.story_time storyTime, w.evidence_ids ids, w.scene_id sceneHint ${events} AND coalesce(w.source_kind,'manuscript')='manuscript'`;
  const references = store.db.prepare(`
    WITH records AS (${eligible}), selected(scene_id) AS (SELECT value FROM json_each(@sceneIds))
    SELECT r.recordId,r.subjectId,r.subjectName,r.targetId,r.targetName,r.label,r.fromValue,r.toValue,r.storyTime,
      e.evidence_id,e.scene_id,e.block_id,e.content_hash,src.body_hash,src.narration_order,src.story_order
    FROM records r JOIN json_each(r.ids) cited JOIN kw_evidence e ON e.evidence_id=cited.value
    JOIN kw_scene_refs src ON src.revision_id=e.source_revision_id AND src.scene_id=e.scene_id AND src.project_id=e.project_id AND src.route_id=e.route_id
    WHERE e.project_id=@projectId AND e.route_id=@routeId AND e.source_kind='manuscript' AND e.block_id IS NOT NULL
      AND e.scene_id IN selected AND (r.sceneHint IS NULL OR r.sceneHint=e.scene_id)
  `).iterate({ ...filter, sceneIds: JSON.stringify(scenes.map(s => s.sceneId)) }) as Iterable<LedgerReference>;
  const byScene = new Map<string, LedgerReference[]>();
  for (const ref of references) {
    const group = byScene.get(ref.scene_id);
    if (group) group.push(ref);
    else byScene.set(ref.scene_id, [ref]);
  }
  const match = store.db.prepare("SELECT 1 FROM kw_evidence WHERE evidence_id=? AND quote=?");
  const quoteMatches = (id: string, quote: string) => Boolean(match.get(id, quote));
  const seen = new Set<string>();
  for (const scene of scenes) {
    const refs = byScene.get(scene.sceneId);
    if (!refs) continue;
    const chapter = selectedChapters.get(scene.chapterId)!;
    const paragraphs = [...verifiedParagraphs(scene, refs, quoteMatches)].sort((a, b) => a.ordinal - b.ordinal || a.ref.recordId.localeCompare(b.ref.recordId));
    for (const { ref, paragraph } of paragraphs) {
      if (seen.has(ref.recordId)) continue;
      seen.add(ref.recordId);
      const index = result.total++;
      if (index < offset || index >= offset + PAGE_SIZE) continue;
      const citation: ManuscriptLedgerCitation = { ...chapter, sceneId: scene.sceneId, sceneTitle: scene.title, blockId: ref.block_id, quote: paragraph.slice(0, 100), excerpt: excerpt(paragraph) };
      const record = { subjectId: ref.subjectId, subjectName: ref.subjectName, citation };
      if (kind === "relations") result.relations.push({ ...record, factId: ref.recordId, predicate: ref.label, targetId: ref.targetId!, targetName: ref.targetName! });
      else result.events.push({ ...record, eventId: ref.recordId, kind: ref.label, ...(ref.fromValue !== null ? { fromValue: ref.fromValue } : {}), ...(ref.toValue !== null ? { toValue: ref.toValue } : {}), ...(ref.storyTime !== null ? { storyTime: ref.storyTime } : {}) });
    }
  }
  if (offset + PAGE_SIZE < result.total) result.nextOffset = offset + PAGE_SIZE;
  return result;
}
