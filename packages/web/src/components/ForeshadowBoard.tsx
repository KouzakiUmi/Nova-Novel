import { useId, useMemo, useState } from "react";
import type { Scene, SceneAnnotation, WorkspaceSnapshot } from "@nova-novel/shared";
import { BookOpen, Check, CircleAlert, RotateCcw } from "lucide-react";
import { api } from "../lib/api";
import { filterDirectory, indexDirectory } from "../lib/scene-directory";
import "./foreshadow.css";

interface ActionsProps {
  snapshot: WorkspaceSnapshot;
  annotation: SceneAnnotation;
  source: Scene;
  onBeforeWrite: () => Promise<unknown>;
  onChanged: () => Promise<unknown>;
}

function Pager({ page, pages, label, onPage }: { page: number; pages: number; label: string; onPage: (page: number) => void }) {
  if (pages <= 1) return null;
  return <nav className="directory-pages" aria-label={label}>
    <button className="text-button" disabled={!page} onClick={() => onPage(page - 1)}>上一页</button>
    <span aria-live="polite">{page + 1} / {pages}</span>
    <button className="text-button" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>下一页</button>
  </nav>;
}

function PayoffPicker({ snapshot, routeId, busy, onConfirm, onCancel }: { snapshot: WorkspaceSnapshot; routeId: string; busy: boolean; onConfirm: (id: string) => void; onCancel: () => void }) {
  const [query, setQuery] = useState("");
  const [requestedPage, setPage] = useState(0);
  const [selected, setSelected] = useState("");
  const groupName = useId();
  const groups = useMemo(() => indexDirectory(snapshot.chapters, snapshot.scenes.filter(s => s.routeId === routeId)), [snapshot.chapters, snapshot.scenes, routeId]);
  const matches = useMemo(() => filterDirectory(groups, query).flatMap(({ chapter, scenes }) => scenes.map(scene => ({ chapter, scene }))), [groups, query]);
  const pages = Math.max(1, Math.ceil(matches.length / 6));
  const page = Math.min(requestedPage, pages - 1);
  const visible = matches.slice(page * 6, (page + 1) * 6);
  return <fieldset className="payoff-picker" disabled={busy}>
    <legend>选择回收场</legend>
    <input aria-label="搜索回收场" placeholder="按章序、章名或场景名查找" value={query} onChange={e => { setQuery(e.target.value); setPage(0); setSelected(""); }} />
    {visible.map(({ chapter, scene }) => <label className="payoff-option" key={scene.sceneId}>
      <input type="radio" name={groupName} value={scene.sceneId} checked={selected === scene.sceneId} onChange={() => setSelected(scene.sceneId)} />
      <span><small>#{chapter.order} {chapter.title}</small><strong>{scene.title}</strong></span>
    </label>)}
    {!visible.length && <p className="quiet-empty">当前路线没有匹配场景。</p>}
    <Pager page={page} pages={pages} label="回收场候选分页" onPage={n => { setPage(n); setSelected(""); }} />
    <div className="foreshadow-actions"><button className="button primary small" disabled={!visible.some(item => item.scene.sceneId === selected)} onClick={() => onConfirm(selected)}><Check size={13} />确认回收</button><button className="text-button" onClick={onCancel}>取消</button></div>
  </fieldset>;
}

export function ForeshadowActions({ annotation, source, snapshot, onBeforeWrite, onChanged }: ActionsProps) {
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(payoffSceneId?: string) {
    setBusy(true); setError("");
    try {
      await onBeforeWrite();
      await api.updateAnnotation(annotation.annotationId, payoffSceneId ? { status: "resolved", payoffSceneId } : { status: "open" });
      await onChanged();
      setPicking(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "伏笔尚未保存，请重试。"); }
    finally { setBusy(false); }
  }
  return <>
    {annotation.status === "resolved" ? <button className="text-button" disabled={busy} onClick={() => void save()}><RotateCcw size={13} />重新打开伏笔</button>
      : picking ? <PayoffPicker snapshot={snapshot} routeId={source.routeId} busy={busy} onConfirm={id => void save(id)} onCancel={() => setPicking(false)} />
        : <button className="button secondary small" onClick={() => setPicking(true)}>选择回收场</button>}
    {error && <p className="inline-note error" role="alert">{error}</p>}
  </>;
}

interface BoardProps extends Pick<ActionsProps, "snapshot" | "onBeforeWrite" | "onChanged"> {
  onSelectScene: (id: string) => void;
}

export function ForeshadowBoard({ snapshot, onSelectScene, onBeforeWrite, onChanged }: BoardProps) {
  const [status, setStatus] = useState<SceneAnnotation["status"]>("open");
  const [query, setQuery] = useState("");
  const [requestedPage, setPage] = useState(0);
  const scenes = useMemo(() => new Map(snapshot.scenes.map(s => [s.sceneId, s])), [snapshot.scenes]);
  const chapters = useMemo(() => new Map(snapshot.chapters.map(c => [c.chapterId, c])), [snapshot.chapters]);
  function sceneName(scene: Scene): string {
    const chapter = chapters.get(scene.chapterId);
    return [chapter && `#${chapter.order} ${chapter.title}`, scene.title].filter(Boolean).join(" · ");
  }
  const threads = useMemo(() => snapshot.annotations.filter(a => a.kind === "foreshadow" && scenes.has(a.sceneId)), [snapshot.annotations, scenes]);
  const openCount = threads.filter(a => a.status === "open").length;
  const needle = query.trim().toLowerCase();
  const matches = threads.filter(a => {
    if (a.status !== status) return false;
    if (!needle) return true;
    const payoff = a.payoffSceneId && scenes.get(a.payoffSceneId);
    return [a.body, a.range?.baseText, sceneName(scenes.get(a.sceneId)!), payoff && sceneName(payoff)].some(v => v && v.toLowerCase().includes(needle));
  });
  const pages = Math.max(1, Math.ceil(matches.length / 12));
  const page = Math.min(requestedPage, pages - 1);
  function filter(value: SceneAnnotation["status"]) { setStatus(value); setPage(0); }
  return <main className="foreshadow-board" aria-label="作品伏笔">
    <div className="foreshadow-heading"><h2>伏笔</h2><div className="segmented-control">
      <button aria-pressed={status === "open"} className={status === "open" ? "active" : ""} onClick={() => filter("open")}>待回收 {openCount}</button>
      <button aria-pressed={status === "resolved"} className={status === "resolved" ? "active" : ""} onClick={() => filter("resolved")}>已回收 {threads.length - openCount}</button>
    </div><input aria-label="查找伏笔" placeholder="搜伏笔内容、原句或场景名" value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} /></div>
    {!matches.length && <p className="quiet-empty">{needle ? "没有匹配的伏笔。" : status === "resolved" ? "还没有已回收的伏笔。" : "暂无待回收的伏笔。在写作页选中原句添加批注，或在整场批注里选择「伏笔」。"}</p>}
    {matches.slice(page * 12, (page + 1) * 12).map(annotation => {
      const source = scenes.get(annotation.sceneId)!;
      const payoff = annotation.payoffSceneId && scenes.get(annotation.payoffSceneId);
      const range = annotation.range;
      const stale = range && source.body.slice(range.from, range.to) !== range.baseText;
      return <article className="annotation-card foreshadow-card" key={annotation.annotationId}>
        <h3>{annotation.body}</h3>
        <div className="foreshadow-links"><button className="text-button" onClick={() => onSelectScene(source.sceneId)}><BookOpen size={14} />埋设 · {sceneName(source)}</button>
          {payoff && <button className="text-button" onClick={() => onSelectScene(payoff.sceneId)}><BookOpen size={14} />回收 · {sceneName(payoff)}</button>}
          {annotation.status === "resolved" && !payoff && <small>本稿中找不到回收场。</small>}
        </div>
        {range ? <><blockquote className={stale ? "stale" : ""}>{range.baseText}</blockquote>
          {stale ? <p className="annotation-stale"><CircleAlert size={13} />原文锚点已变化，保留埋设时的摘录。</p> : <small>原文锚点有效</small>}</> : <small>关联整场</small>}
        <ForeshadowActions annotation={annotation} source={source} snapshot={snapshot} onBeforeWrite={onBeforeWrite} onChanged={onChanged} />
      </article>;
    })}
    <Pager page={page} pages={pages} label="伏笔列表分页" onPage={setPage} />
  </main>;
}
