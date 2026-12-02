import type { ElementBacklink, ElementBacklinkPage, Scene } from "@nova-novel/shared";
import { DomainError } from "./domain.js";
import { parseStoryOrderFromTime } from "./knowledge/index.js";
import type { DomainStore } from "./store.js";
import { sha256 } from "./utils.js";

const PAGE_SIZE = 20;

interface Citation {
  evidence_id: string;
  scene_id: string;
  block_id: string;
  content_hash: string;
  body_hash: string;
  narration_order: number;
  story_order: number | null;
}

function excerpt(text: string, at = 0): string {
  const start = Math.max(0, at - 30);
  const end = Math.min(text.length, Math.max(start + 135, at + 60));
  return (start > 0 ? "…" : "") + text.slice(start, end).trim() + (end < text.length ? "…" : "");
}

function findMention(body: string, names: string[]): ElementBacklink["mention"] {
  let first = body.length;
  let matched = "";
  for (const name of names) {
    const at = body.indexOf(name);
    if (at >= 0 && (at < first || (at === first && name.length > matched.length))) {
      first = at;
      matched = name;
    }
  }
  if (matched) return { name: matched, excerpt: excerpt(body, first) };
}

function findCitation(scene: Scene, references: Citation[], quoteMatches: (id: string, quote: string) => boolean): ElementBacklink["citation"] {
  const hash = sha256(scene.body);
  const storyOrder = parseStoryOrderFromTime(scene.storyTime) ?? null;
  const paragraphs = scene.body.split(/\n{2,}/).map(text => text.trim()).filter(Boolean);
  const matches = new Set<number>();
  for (const ref of references) {
    if (ref.body_hash !== hash || ref.narration_order !== scene.narrationOrder || ref.story_order !== storyOrder) continue;
    const ordinal = Number(ref.block_id.slice(scene.sceneId.length + 2));
    const paragraph = paragraphs[ordinal - 1];
    if (ref.block_id === scene.sceneId + "_b" + ordinal && paragraph && sha256(paragraph) === ref.content_hash && quoteMatches(ref.evidence_id, paragraph)) {
      matches.add(ordinal);
    }
  }
  if (matches.size) {
    const first = [...matches].reduce((a, b) => Math.min(a, b));
    const text = paragraphs[first - 1]!;
    return { excerpt: excerpt(text), quote: text.slice(0, 100), blockId: scene.sceneId + "_b" + first, paragraph: first, count: matches.size };
  }
}

/** Author-only reading aid. Follow references from this element, never scan historical manuscript evidence. */
export function readElementBacklinks(store: DomainStore, projectId: string, entityId: string, revisionId: string, cursor: number, citationsOnly = false): ElementBacklinkPage {
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new DomainError(400, "INVALID_INPUT", "反链起点无效");
  const project = store.getProject(projectId);
  const head = store.getBranch(project.activeBranchId).headRevisionId;
  if (head !== revisionId) throw new DomainError(409, "STALE_REVISION", "作品版本已更新，请重新载入反链", head);
  const entity = store.db.prepare("SELECT name, route_id FROM kw_entities WHERE project_id=? AND entity_id=?")
    .get(projectId, entityId) as { name: string; route_id: string } | undefined;
  if (!entity) throw new DomainError(404, "NOT_FOUND", "此作品中没有该元素");
  const aliases = store.db.prepare("SELECT alias FROM kw_aliases WHERE project_id=? AND entity_id=? AND kind='alias'")
    .all(projectId, entityId) as { alias: string }[];
  const names = [...new Set([entity.name, ...aliases.map(row => row.alias)].filter(Boolean))];
  const references = store.db.prepare(`
    WITH cited(id) AS (
      SELECT j.value FROM kw_facts f, json_each(f.evidence_ids) j
      WHERE f.project_id=@projectId AND f.route_id=@route AND f.review_state='confirmed'
        AND f.source_kind='manuscript' AND (f.subject_id=@entityId OR f.value_entity_id=@entityId OR f.holder_id=@entityId)
      UNION
      SELECT j.value FROM kw_world_events w, json_each(w.evidence_ids) j
      WHERE w.project_id=@projectId AND w.route_id=@route AND w.review_state='confirmed' AND w.subject_id=@entityId
    )
    SELECT e.evidence_id, e.scene_id, e.block_id, e.content_hash, src.body_hash, src.narration_order, src.story_order
    FROM cited JOIN kw_evidence e ON e.evidence_id=cited.id
    JOIN kw_scene_refs src ON src.revision_id=e.source_revision_id AND src.scene_id=e.scene_id
      AND src.project_id=e.project_id AND src.route_id=e.route_id
    WHERE e.project_id=@projectId AND e.route_id=@route AND e.source_kind='manuscript' AND e.block_id IS NOT NULL
  `).all({ projectId, route: entity.route_id, entityId }) as Citation[];
  const byScene = new Map<string, Citation[]>();
  const match = store.db.prepare("SELECT 1 FROM kw_evidence WHERE evidence_id=? AND quote=?");
  const quoteMatches = (id: string, quote: string) => Boolean(match.get(id, quote));
  for (const ref of references) {
    const existing = byScene.get(ref.scene_id);
    if (existing) existing.push(ref);
    else byScene.set(ref.scene_id, [ref]);
  }

  const manifest = store.getManifest(head);
  const chapters = new Map(manifest.chapters.map(chapter => [chapter.chapterId, chapter]));
  const scenes = manifest.scenes.filter(scene => scene.routeId === entity.route_id).sort((a, b) =>
    (chapters.get(a.chapterId)?.order ?? 0) - (chapters.get(b.chapterId)?.order ?? 0) ||
    a.narrationOrder - b.narrationOrder || a.sceneId.localeCompare(b.sceneId));
  const links: ElementBacklink[] = [];
  for (let i = cursor; i < scenes.length; i++) {
    const scene = scenes[i]!;
    const refs = byScene.get(scene.sceneId);
    const citation = refs ? findCitation(scene, refs, quoteMatches) : undefined;
    if (citationsOnly && !citation) continue;
    const mention = findMention(scene.body, names);
    if (!citation && !mention) continue;
    if (links.length === PAGE_SIZE) return { revisionId, links, nextCursor: i };
    links.push({
      sceneId: scene.sceneId, sceneTitle: scene.title, chapterTitle: chapters.get(scene.chapterId)?.title ?? "",
      ...(mention ? { mention } : {}), ...(citation ? { citation } : {}),
    });
  }
  return { revisionId, links, nextCursor: null };
}
