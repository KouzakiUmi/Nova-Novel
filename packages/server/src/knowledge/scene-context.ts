import type { ContextQuery, Entity, Scene } from "@nova-novel/shared";
import type { KnowledgeService } from "../contracts.js";
import { parseStoryOrderFromTime } from "./index.js";

/** A scene's saved coordinates take precedence over caller-supplied ones. */
export function scopeToScene(query: ContextQuery, scene: Scene, entities: readonly Entity[]): ContextQuery {
  const scoped = { ...query, sceneId: scene.sceneId, routeId: scene.routeId, narrationOrder: scene.narrationOrder };
  delete scoped.storyOrder;
  delete scoped.povEntityId;
  const order = parseStoryOrderFromTime(scene.storyTime);
  if (order !== undefined) scoped.storyOrder = order;
  if (scene.pov) {
    const sameRoute = entities.filter(item => item.routeId === scene.routeId && item.reviewState === "confirmed");
    const exact = sameRoute.find(item => item.entityId === scene.pov);
    const matches = sameRoute.filter(item => item.name === scene.pov || item.aliases.includes(scene.pov!));
    const pov = exact ?? (matches.length === 1 ? matches[0] : undefined);
    if (pov) scoped.povEntityId = pov.entityId;
  }
  return scoped;
}

function sceneReferences(scene: Scene, entities: readonly Entity[], query: ContextQuery) {
  const clues = [scene.title, scene.goal, scene.conflict, scene.summary, scene.body.slice(-1200), query.query.slice(0, 2000)].join("\n");
  const linked = new Set(scene.entityIds);
  if (query.povEntityId) linked.add(query.povEntityId);
  const entityIds = new Set(linked);
  const ruleIds = new Set<string>();
  const names = new Set<string>();
  const mentioned = new Set<string>();
  for (const entity of entities) {
    if (entity.routeId !== scene.routeId || entity.reviewState !== "confirmed" || entity.type === "secret") continue;
    if (entity.type === "rule") ruleIds.add(entity.entityId);
    const aliases = [entity.name, ...entity.aliases].filter(name => name.trim() && name.length <= 100);
    const matches = aliases.filter(name => clues.includes(name));
    if (!linked.has(entity.entityId) && !matches.length) continue;
    entityIds.add(entity.entityId);
    const group = linked.has(entity.entityId) ? names : mentioned;
    for (const name of [...matches, ...aliases.slice(0, 3)]) group.add(name);
  }
  return { names: [...new Set([...names, ...mentioned])].slice(0, 12), entityIds, ruleIds };
}

export function querySceneContext(knowledge: KnowledgeService, query: ContextQuery, scene?: Scene, includeReferences = false) {
  if (!scene) return knowledge.queryContext(query);
  const entities = knowledge.listEntities(query.projectId);
  const scoped = scopeToScene(query, scene, entities);
  if (!includeReferences) return knowledge.queryContext(scoped);
  const references = sceneReferences(scene, entities, scoped);
  return knowledge.queryContext(scoped, references.names, query.purpose === "scene_writing" ? references : undefined);
}
