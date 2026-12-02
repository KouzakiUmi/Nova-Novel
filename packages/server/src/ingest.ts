import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtractedLedgerBundle, IngestReviewScene, IngestStatus, IngestSummary, Scene } from "@nova-novel/shared";
import type { DomainStore } from "./store.js";
import type { CreativeAssistService } from "./assist.js";
import { DomainError } from "./domain.js";
import { stableHash } from "./utils.js";

type Totals = { elements: number; facts: number; events: number };
type RunRow = { run_id: string; project_id: string; branch_id: string; title: string; status: IngestStatus; created_at: string; updated_at: string };
type Item = { scene_id: string; title: string; fingerprint: string; state: "queued" | "failed" | "extracted" | "reviewed"; error: string | null; bundle: string | null; selection: string | null; totals: string | null };
type LegacyRun = { runId: string; projectId: string; title: string; status: IngestStatus; queue: string[]; titles: Record<string, string>; done: string[]; failed: { sceneId: string; error: string }[]; bundles: ExtractedLedgerBundle[]; createdAt: string; updatedAt: string };
const zero = (): Totals => ({ elements: 0, facts: 0, events: 0 });
function fingerprint(scene: Scene) {
  return stableHash([scene.body, scene.pov, scene.routeId, scene.storyTime, scene.narrationOrder]);
}
function proposals(bundle: ExtractedLedgerBundle) {
  return [...bundle.newElements, ...bundle.factProposals, ...bundle.eventProposals].map(item => item.proposalId);
}

/** Each scene is a checkpoint. Its author decision and ledger writes use the same SQLite transaction. */
export class IngestRunner {
  private readonly active = new Set<string>();
  private readonly db: DomainStore["db"];
  private latestSource?: { revisionId: string; chapters: Set<string>; scenes: Map<string, Scene> };
  constructor(private readonly store: DomainStore, private readonly assist: Pick<CreativeAssistService, "extractLedgerFromScene" | "applyExtractedLedger">, legacyDir: string,
    private readonly indexRevision: (projectId: string, revisionId: string, forceSceneIds: ReadonlySet<string>) => void) {
    this.db = store.db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ingest_jobs(run_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        title TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS ingest_jobs_project ON ingest_jobs(project_id,created_at);
      CREATE TABLE IF NOT EXISTS ingest_items(run_id TEXT NOT NULL REFERENCES ingest_jobs(run_id), ordinal INTEGER NOT NULL,
        scene_id TEXT NOT NULL, title TEXT NOT NULL, fingerprint TEXT NOT NULL, state TEXT NOT NULL, error TEXT,
        bundle TEXT, selection TEXT, totals TEXT, PRIMARY KEY(run_id,scene_id), UNIQUE(run_id,ordinal));
      CREATE INDEX IF NOT EXISTS ingest_items_queue ON ingest_items(run_id,state,ordinal);
      UPDATE ingest_jobs SET status='paused' WHERE status='running';
    `);
    this.importLegacy(legacyDir);
  }

  private importLegacy(dir: string) {
    if (!existsSync(dir)) return;
    let files: string[];
    try { files = readdirSync(dir); } catch { console.warn("Nova Novel could not read legacy ingest directory"); return; }
    for (const file of files) {
      if (!/^[0-9a-f-]{36}\.json$/i.test(file)) continue;
      const runId = file.slice(0, -5);
      if (this.db.prepare("SELECT 1 FROM ingest_jobs WHERE run_id=?").get(runId)) continue;
      try {
        const old: LegacyRun = JSON.parse(readFileSync(join(dir, file), "utf8"));
        if (!old || old.runId !== runId || typeof old.projectId !== "string" || !Array.isArray(old.queue) ||
            !Array.isArray(old.bundles) || !Array.isArray(old.failed) || !["done", "paused", "review", "running", "discarded"].includes(old.status)) continue;
        if (this.db.prepare("SELECT 1 FROM projects WHERE project_id=?").get(old.projectId)) this.migrateLegacyRun(old);
      } catch {
        // Import each file atomically. Preserve a damaged or partially written file for recovery.
        console.warn("Nova Novel could not migrate legacy ingest run", runId);
      }
    }
  }

  private migrateLegacyRun(old: LegacyRun) {
    const project = this.store.getProject(old.projectId);
    const bundles = new Map(old.bundles.filter(bundle => bundle && Array.isArray(bundle.newElements) && Array.isArray(bundle.factProposals) && Array.isArray(bundle.eventProposals)).map(bundle => [bundle.sceneId, bundle]));
    const errors = new Map(old.failed.map(failure => [failure.sceneId, failure.error]));
    const sourceScenes = new Map<string, Map<string, Scene>>();
    const source = (revisionId: string) => {
      let scenes = sourceScenes.get(revisionId);
      if (!scenes) {
        scenes = new Map(this.store.listScenes(old.projectId, revisionId).map(s => [s.sceneId, s]));
        sourceScenes.set(revisionId, scenes);
      }
      return scenes;
    };
    const first = bundles.values().next().value;
    const oldRevision = first && this.db.prepare("SELECT branch_id FROM revisions WHERE project_id=? AND revision_id=?").get(old.projectId, first.revisionId) as { branch_id: string } | undefined;
    const branchId = oldRevision?.branch_id ?? project.activeBranchId;
    const scenes = source(this.store.getBranch(branchId).headRevisionId);
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO ingest_jobs VALUES(?,?,?,?,?,?,?)").run(old.runId, old.projectId, branchId, old.title, old.status === "running" ? "paused" : old.status, old.createdAt, old.updatedAt);
      const insert = this.db.prepare("INSERT INTO ingest_items(run_id,ordinal,scene_id,title,fingerprint,state,error,bundle) VALUES(?,?,?,?,?,?,?,?)");
      old.queue.forEach((id, i) => {
        const bundle = bundles.get(id);
        const scene = scenes.get(id);
        const original = bundle && this.db.prepare("SELECT 1 FROM revisions WHERE project_id=? AND revision_id=?").get(old.projectId, bundle.revisionId) ? source(bundle.revisionId).get(id) : undefined;
        const state = old.status === "done" || (bundle && !proposals(bundle).length) ? "reviewed" : bundle ? "extracted" : errors.has(id) ? "failed" : "queued";
        insert.run(old.runId, i, id, old.titles?.[id] ?? id, original ? fingerprint(original) : !bundle && scene ? fingerprint(scene) : "", state, errors.get(id) ?? null, bundle ? JSON.stringify(bundle) : null);
      });
      if (old.status === "review") this.finishReview(old.runId);
    })();
  }
  private job(id: string) {
    const row = this.db.prepare("SELECT * FROM ingest_jobs WHERE run_id=?").get(id) as RunRow | undefined;
    if (!row) throw new DomainError(404, "INGEST_RUN_NOT_FOUND", "提取运行不存在");
    return row;
  }
  private status(id: string, status: IngestStatus) {
    this.db.prepare("UPDATE ingest_jobs SET status=?,updated_at=? WHERE run_id=?").run(status, new Date().toISOString(), id);
  }
  private assertBranch(job: RunRow) {
    if (this.store.getProject(job.project_id).activeBranchId !== job.branch_id) throw new DomainError(409, "INGEST_BRANCH_CHANGED", "请先切回启动提取时的分支");
  }
  private sourceManifest(revisionId: string) {
    if (this.latestSource?.revisionId === revisionId) return this.latestSource;
    const manifest = this.store.getManifest(revisionId);
    this.latestSource = {
      revisionId,
      chapters: new Set(manifest.chapters.map(chapter => chapter.chapterId)),
      scenes: new Map(manifest.scenes.map(scene => [scene.sceneId, scene])),
    };
    return this.latestSource;
  }
  private scene(job: RunRow, id: string) {
    this.assertBranch(job);
    const scene = this.sourceManifest(this.store.getBranch(job.branch_id).headRevisionId).scenes.get(id);
    if (!scene || scene.projectId !== job.project_id || !scene.body.trim()) throw new DomainError(409, "INGEST_SOURCE_CHANGED", "原场景已移除或正文为空");
    return scene;
  }
  summary(id: string): IngestSummary {
    const job = this.job(id);
    const { total, extracted, reviewed, pendingReview, failed } = this.db.prepare(`SELECT count(*) total,
      count(CASE WHEN state IN ('extracted','reviewed') THEN 1 END) extracted,
      count(CASE WHEN state='reviewed' THEN 1 END) reviewed, count(CASE WHEN state='extracted' THEN 1 END) pendingReview,
      count(CASE WHEN state='failed' THEN 1 END) failed FROM ingest_items WHERE run_id=?`).get(id) as IngestSummary;
    const failure = this.db.prepare("SELECT scene_id AS sceneId,title,error FROM ingest_items WHERE run_id=? AND state='failed' ORDER BY ordinal LIMIT 1").get(id) as IngestSummary["firstFailure"];
    return { runId: id, projectId: job.project_id, branchId: job.branch_id, title: job.title, status: job.status, total, extracted, reviewed, pendingReview, failed, active: this.active.has(id), ...(failure ? { firstFailure: failure } : {}) };
  }
  list(projectId: string) {
    const project = this.store.getProject(projectId);
    const rows = this.db.prepare("SELECT run_id FROM ingest_jobs WHERE project_id=? AND branch_id=? AND status!='discarded' ORDER BY created_at DESC").all(projectId, project.activeBranchId) as { run_id: string }[];
    return rows.map(row => this.summary(row.run_id));
  }
  review(id: string): IngestReviewScene | null {
    this.job(id);
    const item = this.db.prepare("SELECT scene_id,title,bundle FROM ingest_items WHERE run_id=? AND state='extracted' ORDER BY ordinal LIMIT 1").get(id) as Item | undefined;
    return item?.bundle ? { sceneId: item.scene_id, title: item.title, bundle: JSON.parse(item.bundle) } : null;
  }
  /** Full detail remains available for older clients. The current interface polls counts only. */
  get(id: string) {
    const job = this.job(id);
    const items = this.db.prepare("SELECT * FROM ingest_items WHERE run_id=? ORDER BY ordinal").all(id) as Item[];
    return { ...this.summary(id), queue: items.map(i => i.scene_id), titles: Object.fromEntries(items.map(i => [i.scene_id, i.title])),
      done: items.filter(i => i.state === "extracted" || i.state === "reviewed").map(i => i.scene_id),
      failed: items.filter(i => i.state === "failed").map(i => ({ sceneId: i.scene_id, error: i.error })),
      bundles: items.flatMap(i => i.bundle ? [{ ...JSON.parse(i.bundle), sceneTitle: i.title }] : []), createdAt: job.created_at, updatedAt: job.updated_at };
  }

  private source(projectId: string, chapterIds?: string[]) {
    const project = this.store.getProject(projectId);
    const manifest = this.sourceManifest(this.store.getBranch(project.activeBranchId).headRevisionId);
    const selected = chapterIds && new Set(chapterIds);
    if (selected && (!selected.size || [...selected].some(id => !manifest.chapters.has(id)))) throw new DomainError(400, "INVALID_INGEST_SCOPE", "请选择当前作品中至少一章");
    const scenes = [...manifest.scenes.values()].filter(scene => scene.routeId === project.activeRouteId && (!selected || selected.has(scene.chapterId)) && scene.body.trim());
    return { project, scenes };
  }
  scope(projectId: string, chapterIds?: string[]) {
    return this.source(projectId, chapterIds).scenes.length;
  }
  start(projectId: string, title: string, chapterIds?: string[]) {
    const { project, scenes } = this.source(projectId, chapterIds);
    if (!scenes.length) throw new DomainError(400, "EMPTY_INGEST", "所选章节在当前路线没有可提取的正文");
    if (this.db.prepare("SELECT 1 FROM ingest_jobs WHERE project_id=? AND branch_id=? AND status IN ('running','paused','review')").get(projectId, project.activeBranchId)) throw new DomainError(409, "INGEST_ALREADY_EXISTS", "本作品已有未结束的提取，请打开该运行继续");
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO ingest_jobs VALUES(?,?,?,?,?,?,?)").run(id, projectId, project.activeBranchId, title, "running", now, now);
      const insert = this.db.prepare("INSERT INTO ingest_items(run_id,ordinal,scene_id,title,fingerprint,state) VALUES(?,?,?,?,?,'queued')");
      scenes.forEach((s, i) => insert.run(id, i, s.sceneId, s.title, fingerprint(s)));
    })();
    this.launch(id);
    return this.summary(id);
  }
  private launch(id: string) {
    if (this.active.has(id)) return;
    this.active.add(id);
    void this.drive(id).catch(() => {
      if (this.db.open) this.status(id, "paused");
    }).finally(() => this.active.delete(id));
  }
  private async drive(id: string) {
    while (this.db.open) {
      const job = this.job(id);
      if (job.status !== "running") return;
      const item = this.db.prepare("SELECT scene_id,fingerprint FROM ingest_items WHERE run_id=? AND state='queued' ORDER BY ordinal LIMIT 1").get(id) as Item | undefined;
      if (!item) { this.finishReview(id); return; }
      try {
        if (fingerprint(this.scene(job, item.scene_id)) !== item.fingerprint) throw new DomainError(409, "INGEST_SOURCE_CHANGED", "正文或叙述坐标在排队后已变更");
        const bundle = await this.assist.extractLedgerFromScene({ projectId: job.project_id, sceneId: item.scene_id });
        if (!this.db.open || this.job(id).status === "discarded") return;
        if (fingerprint(this.scene(job, item.scene_id)) !== item.fingerprint) throw new DomainError(409, "INGEST_SOURCE_CHANGED", "提取期间正文或叙述坐标已变更");
        const state = proposals(bundle).length ? "extracted" : "reviewed";
        this.db.prepare("UPDATE ingest_items SET state=?,bundle=? WHERE run_id=? AND scene_id=?").run(state, JSON.stringify(bundle), id, item.scene_id);
        if (this.job(id).status === "paused") this.finishReview(id);
      } catch (cause) {
        if (!this.db.open || this.job(id).status === "discarded") return;
        this.db.prepare("UPDATE ingest_items SET state='failed',error=? WHERE run_id=? AND scene_id=?").run(cause instanceof Error ? cause.message.slice(0,1000) : "提取失败", id, item.scene_id);
        this.status(id, "paused");
        return;
      }
    }
  }
  private finishReview(id: string) {
    const s = this.summary(id);
    this.status(id, s.failed || s.extracted < s.total ? "paused" : s.pendingReview ? "review" : "done");
  }
  cancel(id: string) {
    if (this.job(id).status === "running") this.status(id, "paused");
    return this.summary(id);
  }
  resume(id: string) {
    const job = this.job(id);
    this.assertBranch(job);
    if (job.status !== "paused" && !(job.status === "review" && this.summary(id).failed)) return this.summary(id);
    const failures = this.db.prepare("SELECT scene_id FROM ingest_items WHERE run_id=? AND state='failed'").all(id) as Item[];
    this.db.transaction(() => {
      for (const item of failures) {
        const scene = this.scene(job, item.scene_id);
        this.db.prepare("UPDATE ingest_items SET state='queued',fingerprint=?,error=NULL,bundle=NULL WHERE run_id=? AND scene_id=?").run(fingerprint(scene), id, item.scene_id);
      }
      this.status(id, "running");
    })();
    this.launch(id);
    return this.summary(id);
  }
  discard(id: string) {
    if (this.job(id).status !== "done") this.status(id, "discarded");
    return this.summary(id);
  }
  skipFailure(id: string, sceneId: string) {
    const job = this.job(id);
    this.assertBranch(job);
    if (job.status !== "paused") throw new DomainError(409, "INGEST_NOT_PAUSED", "请先暂停运行");
    this.db.transaction(() => {
      const update = this.db.prepare("UPDATE ingest_items SET state='reviewed',selection='[]',error=NULL WHERE run_id=? AND scene_id=? AND state='failed'").run(id, sceneId);
      if (!update.changes) throw new DomainError(409, "INGEST_NOT_FAILED", "该场未处于失败状态");
      this.finishReview(id);
    })();
    return this.summary(id);
  }
  decide(id: string, sceneId: string, selected: string[]) {
    const job = this.job(id);
    this.assertBranch(job);
    const item = this.db.prepare("SELECT * FROM ingest_items WHERE run_id=? AND scene_id=?").get(id,sceneId) as Item | undefined;
    if (!item?.bundle) throw new DomainError(400, "INVALID_INGEST_SELECTION", "该场没有可审阅的提取结果");
    const selection = JSON.stringify([...selected].sort());
    if (item.state === "reviewed") {
      if ((item.selection ?? "[]") !== selection) throw new DomainError(409, "INGEST_ALREADY_REVIEWED", "本场已按另一选择完成审阅");
      return this.summary(id);
    }
    if ((job.status !== "review" && job.status !== "paused") || item.state !== "extracted") throw new DomainError(409, "INGEST_NOT_READY", "请在提取结束或暂停后审阅");
    const bundle = JSON.parse(item.bundle) as ExtractedLedgerBundle;
    const currentScene = selected.length ? this.sourceManifest(this.store.getBranch(job.branch_id).headRevisionId).scenes.get(sceneId) : undefined;
    if (selected.length && (!currentScene || fingerprint(currentScene) !== item.fingerprint)) {
      this.db.prepare("UPDATE ingest_items SET state='failed',error=?,bundle=NULL WHERE run_id=? AND scene_id=?").run("提取后正文或叙述坐标已变更，请按当前稿重试", id, sceneId);
      this.status(id, "paused");
      throw new DomainError(409, "INGEST_SOURCE_CHANGED", "提取后原稿已变更，请重新提取本场");
    }
    this.db.transaction(() => {
      let totals = zero();
      if (selected.length) {
        const result = this.assist.applyExtractedLedger({ projectId: job.project_id, sceneId, artifactId: bundle.artifactId, selectedProposalIds: selected, acceptanceId: "ingest_" + id + "_" + item.scene_id });
        if (result.revision) this.indexRevision(job.project_id, result.revision.revisionId, new Set([sceneId]));
        totals = { elements: result.entities.length, facts: result.facts.length, events: result.events.length };
      }
      this.db.prepare("UPDATE ingest_items SET state='reviewed',selection=?,totals=? WHERE run_id=? AND scene_id=?").run(selection,JSON.stringify(totals),id,sceneId);
      this.finishReview(id);
    })();
    return this.summary(id);
  }
  commit(id: string, _acceptanceId: string) {
    const job = this.job(id);
    if (job.status !== "review" && job.status !== "done") throw new DomainError(409, "INGEST_NOT_READY", "提取尚未结束，请先处理失败场景");
    let next;
    while ((next = this.review(id))) this.decide(id, next.sceneId, proposals(next.bundle));
    const rows = this.db.prepare("SELECT totals FROM ingest_items WHERE run_id=? AND totals IS NOT NULL").all(id) as { totals:string }[];
    return rows.reduce((all,row) => {
      const part = JSON.parse(row.totals) as Totals;
      return { elements: all.elements + part.elements, facts: all.facts + part.facts, events: all.events + part.events };
    }, zero());
  }
}
