import type { WorkspaceSnapshot } from "@nova-novel/shared";
import { DomainError } from "./domain.js";

// 分章与摘要逻辑已下沉到 @nova-novel/shared（前后端共用本地预处理管线），此处仅转口；
// ManuscriptError 由客户端本地解析抛出，服务端响应仍统一走 DomainError。
export { parseManuscript, summarizeManuscript, looseHeadingCandidates, headingCandidates, sliceByChapterPattern, sliceManuscript, manuscriptAsText, chunkImportedChapters, MANUSCRIPT_TEXT_MAX, ManuscriptError } from "@nova-novel/shared";
export type { ImportedScene, HeadingCandidate, HeadingDecision } from "@nova-novel/shared";

export function exportMarkdown(snapshot: WorkspaceSnapshot): string {
  const parts: string[] = [];
  for (const chapter of snapshot.chapters) {
    parts.push(`# ${chapter.title}`);
    for (const scene of snapshot.scenes.filter(scene => scene.chapterId === chapter.chapterId)) {
      parts.push(`## ${scene.title}`);
      if (scene.summary) parts.push(`> 摘要：${scene.summary}`);
      if (scene.goal) parts.push(`> 目标：${scene.goal}`);
      if (scene.conflict) parts.push(`> 阻碍：${scene.conflict}`);
      parts.push(scene.body);
      parts.push("---");
    }
  }
  return `${parts.join("\n\n")}\n`;
}

export const BACKUP_REQUEST_BYTES = 128 * 1024 * 1024;
const backupArrayLimits = {
  branches: 20_000, routes: 20_000, chapters: 20_000, scenes: 20_000, elements: 100_000,
  facts: 200_000, events: 200_000, evidence: 500_000, notes: 100_000, annotations: 100_000, characterArcs: 100_000,
} as const;

export function exportBackup(snapshot: WorkspaceSnapshot, evidence = snapshot.evidence) {
  const head = snapshot.branches.find(branch => branch.branchId === snapshot.activeProject.activeBranchId)?.headRevisionId;
  const cited = new Set([...snapshot.facts, ...snapshot.events].flatMap(item => item.evidenceIds));
  const inheritedEvidenceIds = snapshot.evidence
    .filter(item => item.sourceKind === "manuscript" && item.sourceRevisionId !== head && cited.has(item.evidenceId))
    .map(item => item.evidenceId);
  return {
    format: "nova-novel-backup/1",
    exportedAt: new Date().toISOString(),
    project: snapshot.activeProject,
    branches: snapshot.branches,
    routes: snapshot.routes,
    chapters: snapshot.chapters,
    scenes: snapshot.scenes,
    elements: snapshot.elements,
    facts: snapshot.facts,
    events: snapshot.events,
    evidence,
    ...(inheritedEvidenceIds.length ? { inheritedEvidenceIds } : {}),
    notes: snapshot.notes,
    annotations: snapshot.annotations,
    characterArcs: snapshot.characterArcs,
    storyGraph: snapshot.storyGraph,
    authoringDraft: snapshot.authoringDraft,
  };
}

export type NovaBackup = Omit<ReturnType<typeof exportBackup>, "storyGraph"> & { storyGraph?: WorkspaceSnapshot["storyGraph"]; workflows?: WorkspaceSnapshot["workflows"] };

export function parseBackup(value: unknown): NovaBackup {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DomainError(400, "INVALID_BACKUP", "备份必须是 JSON 对象");
  const backup = value as Record<string, unknown>;
  if (backup.format !== "nova-novel-backup/1") throw new DomainError(400, "INVALID_BACKUP", "不支持的备份格式");
  if (!backup.project || typeof backup.project !== "object" || typeof (backup.project as { title?: unknown }).title !== "string") throw new DomainError(400, "INVALID_BACKUP", "备份缺少作品信息");
  for (const [key, limit] of Object.entries(backupArrayLimits)) {
    const entries = backup[key];
    if (!Array.isArray(entries)) throw new DomainError(400, "INVALID_BACKUP", `备份的 ${key} 必须是数组`);
    if (entries.length > limit) throw new DomainError(400, "INVALID_BACKUP", `备份的 ${key} 有 ${entries.length} 项，超过恢复上限 ${limit} 项`);
  }
  const inherited = backup.inheritedEvidenceIds;
  if (inherited !== undefined && (!Array.isArray(inherited) || inherited.length > backupArrayLimits.evidence || inherited.some(id => typeof id !== "string"))) {
    throw new DomainError(400, "INVALID_BACKUP", "继承证据 ID 列表无效");
  }
  if (backup.workflows !== undefined && !Array.isArray(backup.workflows)) throw new DomainError(400, "INVALID_BACKUP", "备份的 workflows 无效");
  const scenes = backup.scenes as Array<Record<string, unknown>>;
  if (scenes.length < 1) throw new DomainError(400, "INVALID_BACKUP", "备份中至少需要一个场景");
  for (const [index, scene] of scenes.entries()) {
    if (!scene || typeof scene !== "object") throw new DomainError(400, "INVALID_BACKUP", `场景 #${index + 1} 格式无效`);
    const strKeys = ["sceneId", "chapterId", "routeId", "title", "body"];
    for (const key of strKeys) if (typeof scene[key] !== "string") throw new DomainError(400, "INVALID_BACKUP", `场景 #${index + 1} 的 ${key} 无效`);
    if (scene.pov !== undefined && typeof scene.pov !== "string") throw new DomainError(400, "INVALID_BACKUP", `场景 #${index + 1} 的 pov 无效`);
    if (!Array.isArray(scene.entityIds)) throw new DomainError(400, "INVALID_BACKUP", `场景 #${index + 1} 的 entityIds 必须是数组`);
    if (scene.entityIds.some(id => typeof id !== "string")) throw new DomainError(400, "INVALID_BACKUP", `场景 #${index + 1} 的 entityIds 含非法项`);
  }
  const elements = backup.elements as Array<Record<string, unknown>>;
  for (const [index, entity] of elements.entries()) {
    if (!entity || typeof entity !== "object") throw new DomainError(400, "INVALID_BACKUP", `元素 #${index + 1} 格式无效`);
    if (typeof entity.entityId !== "string" || typeof entity.name !== "string") throw new DomainError(400, "INVALID_BACKUP", `元素 #${index + 1} 缺少 entityId 或 name`);
    if (!Array.isArray(entity.aliases)) throw new DomainError(400, "INVALID_BACKUP", `元素 #${index + 1} 的 aliases 必须是数组`);
    if (entity.aliases.some(alias => typeof alias !== "string")) throw new DomainError(400, "INVALID_BACKUP", `元素 #${index + 1} 的 aliases 含非法项`);
  }
  const evidence = backup.evidence as Array<Record<string, unknown>>;
  for (const [index, entry] of evidence.entries()) {
    if (!entry || typeof entry !== "object" || ["evidenceId", "sourceRevisionId", "quote", "routeId"].some(key => typeof entry[key] !== "string") ||
        !["manuscript", "author_setting", "selected_plan", "candidate"].includes(String(entry.sourceKind)) ||
        (entry.blockId !== undefined && typeof entry.blockId !== "string") || (entry.sceneId !== undefined && typeof entry.sceneId !== "string")) {
      throw new DomainError(400, "INVALID_BACKUP", `证据 #${index + 1} 的来源、引文或标识无效`);
    }
  }
  const facts = backup.facts as Array<Record<string, unknown>>;
  for (const [index, fact] of facts.entries()) {
    if (!fact || typeof fact !== "object") throw new DomainError(400, "INVALID_BACKUP", `事实 #${index + 1} 格式无效`);
    if (typeof fact.subjectId !== "string") throw new DomainError(400, "INVALID_BACKUP", `事实 #${index + 1} 缺少 subjectId`);
    if (!Array.isArray(fact.evidenceIds)) throw new DomainError(400, "INVALID_BACKUP", `事实 #${index + 1} 的 evidenceIds 必须是数组`);
    if (fact.evidenceIds.some(id => typeof id !== "string")) throw new DomainError(400, "INVALID_BACKUP", `事实 #${index + 1} 的 evidenceIds 含非法项`);
  }
  const events = backup.events as Array<Record<string, unknown>>;
  for (const [index, event] of events.entries()) {
    if (!event || typeof event !== "object") throw new DomainError(400, "INVALID_BACKUP", `事件 #${index + 1} 格式无效`);
    if (event.sourceKind !== undefined && !["author_setting", "manuscript"].includes(String(event.sourceKind))) throw new DomainError(400, "INVALID_BACKUP", `事件 #${index + 1} 的来源无效`);
    if (!Array.isArray(event.evidenceIds)) throw new DomainError(400, "INVALID_BACKUP", `事件 #${index + 1} 的 evidenceIds 必须是数组`);
    if (event.evidenceIds.some(id => typeof id !== "string")) throw new DomainError(400, "INVALID_BACKUP", `事件 #${index + 1} 的 evidenceIds 含非法项`);
  }
  return value as NovaBackup;
}
