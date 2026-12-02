import type { ElementBacklink, ElementBacklinkPage } from "@nova-novel/shared";
import { DomainError } from "./domain.js";
import { findMention, manuscriptCitations } from "./manuscript-citations.js";
import type { DomainStore } from "./store.js";

const PAGE_SIZE = 20;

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
  const citationFor = manuscriptCitations(store, projectId, entity.route_id, entityId);
  const manifest = store.getManifest(head);
  const chapters = new Map(manifest.chapters.map(chapter => [chapter.chapterId, chapter]));
  const scenes = manifest.scenes.filter(scene => scene.routeId === entity.route_id).sort((a, b) =>
    (chapters.get(a.chapterId)?.order ?? 0) - (chapters.get(b.chapterId)?.order ?? 0) ||
    a.narrationOrder - b.narrationOrder || a.sceneId.localeCompare(b.sceneId));
  const links: ElementBacklink[] = [];
  for (let i = cursor; i < scenes.length; i++) {
    const scene = scenes[i]!;
    const citation = citationFor(scene);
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
