import { useEffect, useState } from "react";
import type { ContextBundle, Scene, WorkspaceSnapshot } from "@nova-novel/shared";
import { api } from "../lib/api";
import type { Passage } from "../lib/passage";

const meanings = { world_fact: "世界事实", belief: "角色信念", rumor: "传闻", deception: "误导", plan: "计划", hypothesis: "假设" };

interface Props {
  snapshot: WorkspaceSnapshot;
  scene: Scene;
  onOpenScene: (sceneId: string, passage: Passage) => void;
}

export function SceneBrief({ snapshot, scene, onOpenScene }: Props) {
  const [bundle, setBundle] = useState<ContextBundle | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [limit, setLimit] = useState(6);
  const { projectId, routeId, sceneId, baseRevisionId: revisionId } = scene;
  const { activeBranchId: branchId } = snapshot.activeProject;
  useEffect(() => {
    let active = true;
    setError("");
    setBundle(null);
    void api.queryContext({ projectId, routeId, sceneId, revisionId, branchId, purpose: "scene_writing", query: "", includeSceneReferences: true, limit: 12 })
      .then(result => { if (active) setBundle(result); })
      .catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "暂时无法读取资料"); });
    return () => { active = false; };
  }, [projectId, routeId, sceneId, revisionId, branchId, attempt]);

  const names = new Map(snapshot.elements.map(item => [item.entityId, item.name]));
  const titles = new Map(snapshot.scenes.map(item => [item.sceneId, item.title]));
  const indexIssue = bundle?.excluded.find(item => item.reason.startsWith("keyword_index_"));
  const omittedFacts = bundle?.excluded.find(item => item.reason === "scene_fact_selection")?.count;
  const omittedPlans = bundle?.excluded.find(item => item.reason === "scene_plan_selection")?.count;
  return <section className="side-panel-content" aria-label="写前回顾">
    <h3>写前回顾</h3>
    <p className="panel-description">{names.get(scene.pov ?? "") ?? (scene.pov || "未指定视角")} · {scene.storyTime || "故事时点待定"}。按已保存的场景查找，生成时还会结合你的当次要求。</p>
    {error ? <p role="alert" className="inline-note error">{error} <button className="text-button" onClick={() => setAttempt(value => value + 1)}>重试</button></p>
      : !bundle ? <p role="status">正在查找本场资料…</p> : <>
        {indexIssue && <p className="inline-note" role="status">当前修订的索引{indexIssue.reason === "keyword_index_error" ? "有失败项" : "尚未齐全"}，可在资料页从正文重建。</p>}
        <h4>已确认的账本记录 · {bundle.facts.length}</h4>
        {omittedFacts && <p className="panel-description">另有 {omittedFacts} 条可见记录未选入本场，可到资料页核对。</p>}
        {bundle.facts.slice(0, limit).map(fact => <p key={fact.factId}><strong>{names.get(fact.subjectId) ?? fact.subjectId}</strong> · {fact.predicate} · {typeof fact.value === "object" && fact.value ? names.get(fact.value.entityId) ?? fact.value.entityId : String(fact.value ?? "未知")}<br/><small>{meanings[fact.semanticType]} · {fact.sourceKind === "author_setting" ? "作者设定" : "采用正文"}</small></p>)}
        {!bundle.facts.length && <p className="quiet-empty">这个视角和时点还没有可确认的账本记录。</p>}
        <h4>可回查的原文 · {bundle.evidence.length}</h4>
        {bundle.evidence.slice(0, limit).map(item => <blockquote key={item.evidenceId}>{item.quote.slice(0, 220)}{item.quote.length > 220 && "…"}
          {item.sceneId && <cite><button className="text-button" onClick={() => onOpenScene(item.sceneId!, { quote: item.quote.slice(0, 100), ...(item.blockId ? { blockId: item.blockId } : {}) })}>{titles.get(item.sceneId) ?? "来源场景"} · 定位原文</button></cite>}
        </blockquote>)}
        {!bundle.evidence.length && <p className="quiet-empty">尚未找到可用于本场的原文。</p>}
        <h4>选定计划 · {bundle.selectedPlans.length}</h4>
        {omittedPlans && <p className="panel-description">另有 {omittedPlans} 条计划未选入本场。</p>}
        {bundle.selectedPlans.slice(0, limit).map((plan, index) => <p key={index}>{plan.text}<br/><small>拟发生</small></p>)}
        {!bundle.selectedPlans.length && <p className="quiet-empty">尚无可见的选定计划。</p>}
        {Math.max(bundle.facts.length, bundle.evidence.length, bundle.selectedPlans.length) > limit && <button className="button ghost small" onClick={() => setLimit(value => value + 12)}>显示更多资料</button>}
      </>}
  </section>;
}
