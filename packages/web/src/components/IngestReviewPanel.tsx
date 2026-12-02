import { useEffect, useRef, useState } from "react";
import type { IngestReviewScene, IngestSummary } from "@nova-novel/shared";
import { api } from "../lib/api";
import "./ingest-review.css";

interface Props {
  projectId: string;
  aiReady: boolean;
  chapterIds?: string[];
  initialRunId?: string;
  onBeforeStart?: () => unknown | Promise<unknown>;
  onApplied?: () => unknown | Promise<unknown>;
}

const statusLabel = { running: "正在提取", paused: "已暂停", review: "等待审阅", done: "已完成", discarded: "已结束" };
const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : "读取提取任务失败";

export function IngestReviewPanel(props: Props) {
  return <ProjectIngestPanel key={props.projectId} {...props} />;
}

function ProjectIngestPanel({ projectId, chapterIds, aiReady, initialRunId, onBeforeStart, onApplied }: Props) {
  const [run, setRun] = useState<IngestSummary | null>(null);
  const [ready, setReady] = useState(false);
  const [retry, setRetry] = useState(0);
  const [count, setCount] = useState<number | null>(null);
  const [scene, setScene] = useState<IngestReviewScene | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const scope = chapterIds === undefined ? null : JSON.stringify(chapterIds);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    let current = true;
    setReady(false);
    setError("");
    const fetchRun = initialRunId
      ? api.ingestSummary(projectId, initialRunId)
      : api.ingestRuns(projectId).then(({ runs }) => runs.find(item => ["running", "paused", "review"].includes(item.status)) ?? runs[0] ?? null);
    fetchRun.then(result => { if (current) { setRun(result); setReady(true); } })
      .catch(cause => { if (current) setError(errorMessage(cause)); });
    return () => { current = false; };
  }, [projectId, initialRunId, retry]);

  useEffect(() => {
    let current = true;
    setCount(null);
    if (scope === "[]") { setCount(0); return; }
    api.ingestScope(projectId, scope === null ? undefined : JSON.parse(scope) as string[])
      .then(({ scenes }) => { if (current) setCount(scenes); })
      .catch(cause => { if (current) setError(errorMessage(cause)); });
    return () => { current = false; };
  }, [projectId, scope, retry]);

  useEffect(() => {
    if (!run || busy || (run.status !== "running" && !run.active)) return;
    let current = true;
    const timer = window.setTimeout(() => {
      api.ingestSummary(projectId, run.runId).then(next => { if (current) setRun(next); })
        .catch(cause => { if (current) setError(errorMessage(cause)); });
    }, 900);
    return () => { current = false; window.clearTimeout(timer); };
  }, [projectId, run, busy]);

  const canReview = run?.status === "review" || run?.status === "paused";
  const reviewId = canReview && run?.pendingReview ? run.runId : undefined;
  const reviewed = run?.reviewed;
  useEffect(() => {
    let current = true;
    setScene(null);
    setSelected([]);
    if (reviewId) api.ingestPendingReview(projectId, reviewId)
      .then(result => { if (current) setScene(result.scene); })
      .catch(cause => { if (current) setError(errorMessage(cause)); });
    return () => { current = false; };
  }, [projectId, reviewId, reviewed, retry]);

  async function change(operation: () => Promise<IngestSummary>, applied = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    setConfirmDiscard(false);
    try {
      const next = await operation();
      if (!alive.current) return;
      setRun(next);
      if (applied) await onApplied?.();
    } catch (cause) {
      if (!alive.current) return;
      setError(errorMessage(cause));
      if (run) {
        try {
          const next = await api.ingestSummary(projectId, run.runId);
          if (alive.current) setRun(next);
        } catch { /* Keep the action's original failure visible. */ }
      }
    } finally { if (alive.current) setBusy(false); }
  }

  const finished = !run || run.status === "done" || run.status === "discarded";
  const items = scene ? [
    ...scene.bundle.newElements.map(p => ({ id: p.proposalId, label: "元素 · " + p.name, detail: p.summary, quote: p.quote })),
    ...scene.bundle.factProposals.map(p => ({ id: p.proposalId, label: "事实 · " + p.subjectName, detail: p.predicate + " · " + p.value, quote: p.quote })),
    ...scene.bundle.eventProposals.map(p => ({ id: p.proposalId, label: "事件 · " + p.subjectName, detail: p.kind + " · " + p.toValue, quote: p.quote })),
  ] : [];

  return <section className="ingest-review" aria-label="AI 提取设定">
    <h3>从正文提取设定</h3>
    {error && <p role="alert">{error} <button type="button" onClick={() => setRetry(n => n + 1)}>刷新状态</button></p>}
    {!ready && !error && <p role="status">正在读取提取任务…</p>}
    {run && <p role="status">{statusLabel[run.status]} · 已处理 {run.extracted} / {run.total} 场 · 待审 {run.pendingReview} 场</p>}
    {ready && finished && <>
      {run?.status === "done" && <p>本次提取已结束。已采用的设定可在元素账本中查看。</p>}
      <p>{scope === null ? "全书当前路线" : "所选章节"} · {count === null ? "正在统计场景" : count + " 场有正文"}。每场单独调用模型，候选经你勾选后入账。</p>
      <button type="button" disabled={busy || !aiReady || !count} onClick={() => void change(async () => {
        const result = await onBeforeStart?.();
        if (result === false) throw new Error("请先处理未保存的修改");
        return api.startExistingIngest(projectId, chapterIds);
      })}>开始提取</button>
    </>}
    {!aiReady && (finished || run?.status === "paused") && <p>请在「模型与服务」配置可用模型，再开始或继续提取。</p>}
    {run && !finished && <div className="button-row">
      {run.status === "running" && <button type="button" disabled={busy} onClick={() => void change(() => api.ingestControl(projectId, run.runId, "cancel"))}>在当前场结束后暂停</button>}
      {run.status === "paused" && <button type="button" disabled={busy || !aiReady || run.active} onClick={() => void change(() => api.ingestControl(projectId, run.runId, "resume"))}>{run.active ? "正在等待当前场结束" : run.failed ? "重试失败场并继续" : "继续提取"}</button>}
      {!confirmDiscard && <button type="button" disabled={busy} onClick={() => setConfirmDiscard(true)}>结束本次任务</button>}
      {confirmDiscard && <><span>结束后将放弃剩余候选，已经采用的设定会保留。</span>
        <button type="button" disabled={busy} onClick={() => void change(() => api.ingestControl(projectId, run.runId, "discard"))}>确认结束</button>
        <button type="button" onClick={() => setConfirmDiscard(false)}>继续保留任务</button></>}
    </div>}
    {run?.firstFailure && <div role="alert"><p>「{run.firstFailure.title}」提取失败：{run.firstFailure.error}</p>
      <button type="button" disabled={busy} onClick={() => void change(() => api.ingestSkipFailure(projectId, run.runId, run.firstFailure!.sceneId))}>跳过失败场</button></div>}
    {canReview && scene && run && <fieldset disabled={busy} className="ingest-proposals">
      <legend>审阅「{scene.title}」</legend>
      {scene.bundle.filteredOutCount > 0 && <p>{scene.bundle.filteredOutCount} 项候选缺少可唯一定位的原句，已过滤。</p>}
      {items.map(item => <label key={item.id} className="ingest-proposal">
        <input type="checkbox" checked={selected.includes(item.id)} onChange={e => setSelected(prev => e.target.checked ? [...prev, item.id] : prev.filter(id => id !== item.id))} />
        <span><strong>{item.label}</strong> {item.detail}<q>{item.quote}</q></span>
      </label>)}
      <div className="button-row">
        <button type="button" disabled={!selected.length} onClick={() => void change(() => api.ingestDecide(projectId, run.runId, scene.sceneId, selected), true)}>采用勾选的 {selected.length} 项</button>
        <button type="button" onClick={() => void change(() => api.ingestDecide(projectId, run.runId, scene.sceneId, []))}>跳过本场</button>
      </div>
    </fieldset>}
  </section>;
}
