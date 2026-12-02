import { useMemo, useState } from "react";
import type { SceneAnnotation, Scene, WorkspaceSnapshot } from "@nova-novel/shared";
import { Check, CircleAlert, MessageSquareText, RotateCcw } from "lucide-react";
import { api } from "../lib/api";
import { Badge } from "./UI";
import { ForeshadowActions } from "./ForeshadowBoard";

export interface AnnotationDraftRange { from: number; to: number; baseText: string; textHash: string }

const kindLabels = { comment: "评论", question: "疑问", todo: "待办", foreshadow: "伏笔" };

export function AnnotationPanel({ snapshot, scene, body, draftRange, onBeforeWrite, onClearDraft, onChanged }: { snapshot: WorkspaceSnapshot; scene: Scene; body: string; draftRange?: AnnotationDraftRange; onBeforeWrite: () => Promise<unknown>; onClearDraft: () => void; onChanged: () => Promise<unknown> }) {
  const [filter, setFilter] = useState<"open" | "resolved" | "all">("open");
  const [kind, setKind] = useState<SceneAnnotation["kind"]>("comment");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [error, setError] = useState("");
  const annotations = useMemo(() => snapshot.annotations.filter(annotation => annotation.sceneId === scene.sceneId && (filter === "all" || annotation.status === filter)), [snapshot.annotations, scene.sceneId, filter]);
  const create = async () => {
    if (!text.trim()) { setError("先写一句批注，再保存。"); return; }
    setBusy(true); setError("");
    try {
      if (draftRange && body.slice(draftRange.from, draftRange.to) !== draftRange.baseText) throw new Error("原选区已变化，请重新选取正文。");
      await onBeforeWrite();
      await api.createAnnotation({ projectId: scene.projectId, sceneId: scene.sceneId, kind, body: text.trim(), ...(draftRange ? { range: draftRange } : {}) });
      setText(""); setComposerOpen(false); setFilter("open"); onClearDraft(); await onChanged();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "批注保存失败"); }
    finally { setBusy(false); }
  };
  const update = async (annotation: SceneAnnotation, status: SceneAnnotation["status"]) => {
    setBusy(true); setError("");
    try { await api.updateAnnotation(annotation.annotationId, { status }); await onChanged(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "批注状态尚未保存"); }
    finally { setBusy(false); }
  };
  return (
    <div className="side-panel-content annotation-panel">
      <p className="eyebrow">DISCUSS WITHOUT REWRITING</p>
      <div className="annotation-heading"><h3>正文批注</h3><select aria-label="筛选批注" value={filter} onChange={event => setFilter(event.target.value as typeof filter)}><option value="open">待处理</option><option value="resolved">已解决</option><option value="all">全部</option></select></div>
      <p className="panel-description">批注只用于讨论和整理，不直接改正文。原文变化时保留批注并标记锚点。</p>
      {!composerOpen && !draftRange && <button className="button ghost full" onClick={() => setComposerOpen(true)}><MessageSquareText size={14} />记录整场想法</button>}
      {(composerOpen || draftRange) && <section className="annotation-composer">
        {draftRange && <><Badge tone="green">已选 {draftRange.baseText.length} 字</Badge><blockquote>{draftRange.baseText}</blockquote></>}
        <select aria-label="批注类型" value={kind} onChange={event => setKind(event.target.value as SceneAnnotation["kind"])}>
          {Object.entries(kindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <textarea aria-label="批注内容" rows={3} value={text} onChange={event => setText(event.target.value)} placeholder={kind === "foreshadow" ? "写下埋了什么线索，之后从故事页查看和回收。" : "例如：这里父亲的反应需要再想一下。"} />
        <div className="annotation-composer-actions"><button className="text-button" disabled={busy} onClick={() => { setComposerOpen(false); onClearDraft(); }}>取消</button><button className="button primary small" disabled={busy} onClick={() => void create()}>{kind === "foreshadow" ? "保存伏笔" : "保存批注"}</button></div>
      </section>}
      {error && <p className="inline-note error">{error}</p>}
      {annotations.length === 0 ? <p className="quiet-empty">还没有批注。选中一段文字后点“批注”，或先记录整场的想法。</p> : <div className="annotation-list">{annotations.map(annotation => {
        const stale = annotation.range && body.slice(annotation.range.from, annotation.range.to) !== annotation.range.baseText;
        const isThread = annotation.kind === "foreshadow";
        return <article className="annotation-card" key={annotation.annotationId}>
          <div className="annotation-card-heading"><Badge tone={annotation.status === "resolved" ? "green" : annotation.kind === "todo" ? "amber" : "violet"}>{kindLabels[annotation.kind]}</Badge>
            <span>{isThread ? (annotation.status === "resolved" ? "已回收" : "待回收") : (annotation.status === "resolved" ? "已解决" : "待处理")}</span></div>
          {annotation.range && <blockquote className={stale ? "stale" : ""}>{annotation.range.baseText}</blockquote>}
          {stale && <p className="annotation-stale"><CircleAlert size={12} />原文已变化，请重新确认这段批注。</p>}
          <p className="annotation-body">{annotation.body}</p>
          {isThread ? <ForeshadowActions snapshot={snapshot} annotation={annotation} source={scene} onBeforeWrite={onBeforeWrite} onChanged={onChanged} /> :
            <button className="text-button" disabled={busy} onClick={() => void update(annotation, annotation.status === "open" ? "resolved" : "open")}>{annotation.status === "open" ? <><Check size={13} />标为解决</> : <><RotateCcw size={13} />重新打开</>}</button>}
        </article>;
      })}</div>}
    </div>
  );
}
