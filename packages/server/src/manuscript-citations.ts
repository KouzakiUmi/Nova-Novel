import type { ElementBacklink, Scene } from "@nova-novel/shared";
import { parseStoryOrderFromTime } from "./knowledge/index.js";
import type { DomainStore } from "./store.js";
import { sha256 } from "./utils.js";

export interface CitationReference {
  evidence_id: string;
  scene_id: string;
  block_id: string;
  content_hash: string;
  body_hash: string;
  narration_order: number;
  story_order: number | null;
}

export function excerpt(text: string, at = 0): string {
  const start = Math.max(0, at - 30);
  const end = Math.min(text.length, Math.max(start + 135, at + 60));
  return (start > 0 ? "…" : "") + text.slice(start, end).trim() + (end < text.length ? "…" : "");
}

export function findMention(body: string, names: string[]): ElementBacklink["mention"] {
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

export function* verifiedParagraphs<T extends CitationReference>(scene: Scene, references: T[], quoteMatches: (id: string, quote: string) => boolean) {
  const hash = sha256(scene.body);
  const storyOrder = parseStoryOrderFromTime(scene.storyTime) ?? null;
  const paragraphs = scene.body.split(/\n{2,}/).map(text => text.trim()).filter(Boolean);
  const checked = new Map<string, boolean>();
  for (const ref of references) {
    if (ref.body_hash !== hash || ref.narration_order !== scene.narrationOrder || ref.story_order !== storyOrder) continue;
    const ordinal = Number(ref.block_id.slice(scene.sceneId.length + 2));
    const paragraph = paragraphs[ordinal - 1];
    if (ref.block_id !== scene.sceneId + "_b" + ordinal || !paragraph) continue;
    let valid = checked.get(ref.evidence_id);
    if (valid === undefined) {
      valid = sha256(paragraph) === ref.content_hash && quoteMatches(ref.evidence_id, paragraph);
      checked.set(ref.evidence_id, valid);
    }
    if (valid) yield { ordinal, paragraph, ref };
  }
}

/** Resolve only citations attached to confirmed ledger records; author-entered facts may keep
 * history links after edits, so they do not establish manuscript coverage. */
export function manuscriptCitations(store: DomainStore, projectId: string, routeId: string, entityId?: string) {
  const references = store.db.prepare(`
    WITH cited(id,scene_hint) AS (
      SELECT j.value, NULL FROM kw_facts f, json_each(f.evidence_ids) j
      WHERE f.project_id=@projectId AND f.route_id=@route AND f.review_state='confirmed'
        AND f.source_kind='manuscript' AND (@entityId IS NULL OR f.subject_id=@entityId OR f.value_entity_id=@entityId OR f.holder_id=@entityId)
      UNION
      SELECT j.value, w.scene_id FROM kw_world_events w, json_each(w.evidence_ids) j
      WHERE w.project_id=@projectId AND w.route_id=@route AND w.review_state='confirmed' AND coalesce(w.source_kind,'manuscript')='manuscript' AND (@entityId IS NULL OR w.subject_id=@entityId)
    )
    SELECT e.evidence_id, e.scene_id, e.block_id, e.content_hash, src.body_hash, src.narration_order, src.story_order
    FROM cited JOIN kw_evidence e ON e.evidence_id=cited.id
    JOIN kw_scene_refs src ON src.revision_id=e.source_revision_id AND src.scene_id=e.scene_id
      AND src.project_id=e.project_id AND src.route_id=e.route_id
    WHERE e.project_id=@projectId AND e.route_id=@route AND e.source_kind='manuscript' AND e.block_id IS NOT NULL
      AND (cited.scene_hint IS NULL OR cited.scene_hint=e.scene_id)
  `).iterate({ projectId, route: routeId, entityId: entityId ?? null }) as Iterable<CitationReference>;
  const byScene = new Map<string, CitationReference[]>();
  const match = store.db.prepare("SELECT 1 FROM kw_evidence WHERE evidence_id=? AND quote=?");
  const quoteMatches = (id: string, quote: string) => Boolean(match.get(id, quote));
  for (const ref of references) {
    const existing = byScene.get(ref.scene_id);
    if (existing) existing.push(ref);
    else byScene.set(ref.scene_id, [ref]);
  }

  return (scene: Scene): ElementBacklink["citation"] => {
    const refs = byScene.get(scene.sceneId);
    if (!refs) return;
    const matched = new Map<number, string>();
    for (const { ordinal, paragraph } of verifiedParagraphs(scene, refs, quoteMatches)) matched.set(ordinal, paragraph);
    if (matched.size) {
      const first = [...matched.keys()].reduce((a, b) => Math.min(a, b));
      const text = matched.get(first)!;
      return { excerpt: excerpt(text), quote: text.slice(0, 100), blockId: scene.sceneId + "_b" + first, paragraph: first, count: matched.size };
    }
  };
}
