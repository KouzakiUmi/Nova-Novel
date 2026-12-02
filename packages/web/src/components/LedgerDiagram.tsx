import { useEffect, useRef, useState } from "react";
import type { Entity, ManuscriptLedgerPage } from "@nova-novel/shared";
import { request } from "../lib/api";
import type { Passage } from "../lib/passage";
import { downloadChartFile } from "./DistributionChart";

type Kind = "relations" | "events";
const labels: Record<Kind, string> = { relations: "关系图", events: "事件时间线" };
const shorten = (name: string, max: number) => name.length > max ? name.slice(0, max - 1) + "…" : name;

export function LedgerDiagram({ projectId, revisionId, routeId, from, to, scope, elements, onOpenScene, onExtract, onRefresh }: {
  projectId: string; revisionId: string; routeId: string; from: number; to: number; scope: string; elements: Entity[];
  onOpenScene: (sceneId: string, passage: Passage) => void; onExtract: () => void; onRefresh: () => Promise<unknown>;
}) {
  const [kind, setKind] = useState<Kind>("relations");
  const [entity, setEntity] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [reply, setReply] = useState<{ url: string; data?: ManuscriptLedgerPage; error?: string } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const pageSize = 8;
  const offset = Math.floor(page * pageSize / 40) * 40;
  const params = new URLSearchParams({ projectId, revisionId, routeId, kind, offset: String(offset) });
  if (from && to) { params.set("fromChapter", String(from)); params.set("toChapter", String(to)); }
  if (entity) params.set("entityId", entity);
  const url = "/api/manuscript-ledger?" + params;
  useEffect(() => {
    const controller = new AbortController();
    request<ManuscriptLedgerPage>(url, { signal: controller.signal }).then(
      data => { if (!controller.signal.aborted) setReply({ url, data }); },
      cause => { if (!controller.signal.aborted) setReply({ url, error: cause instanceof Error ? cause.message : "暂时无法读取图表。" }); },
    );
    return () => controller.abort();
  }, [url, attempt]);
  const current = reply?.url === url ? reply : null;
  const data = current?.data;
  const rows = (kind === "relations" ? data?.relations.map(r => ({
    id: r.factId, subject: r.subjectName, middle: r.predicate, end: r.targetName,
    text: r.subjectName + " → " + r.predicate + " → " + r.targetName, citation: r.citation,
  })) : data?.events.map(e => {
    const change = [e.fromValue, e.toValue].filter(Boolean).join(" → ");
    return { id: e.eventId, subject: e.subjectName, middle: [e.kind, change].filter(Boolean).join(" · "),
      end: e.storyTime ?? "", text: [e.subjectName, e.kind, change, e.storyTime].filter(Boolean).join(" · "), citation: e.citation };
  })) ?? [];
  const pageStart = page * pageSize - offset;
  const visible = rows.slice(pageStart, pageStart + pageSize);
  const active = visible[selected];
  const pages = Math.ceil((data?.total ?? 0) / pageSize);
  const height = 80 + 65 * visible.length;
  const scopeLabel = scope + (entity ? " · " + (elements.find(e => e.entityId === entity)?.name ?? "") : "") + (pages > 1 ? " · 第 " + (page+1) + "/" + pages + " 页" : "");
  function turn(newPage: number) { setPage(newPage); setSelected(0); }
  return <section className="analysis-card ledger-diagram">
    <div className="analysis-ledger-toolbar"><h2>已审阅的关系与事件</h2>
      <label>筛选元素 <select value={entity} onChange={e => { setEntity(e.target.value); turn(0); }}>
        <option value="">全部元素</option>{elements.map(e => <option key={e.entityId} value={e.entityId}>{e.name}</option>)}
      </select></label></div>
    <nav className="analysis-tabs" aria-label="账本图表类型">{(["relations", "events"] as const).map(key =>
      <button key={key} aria-pressed={kind === key} onClick={() => { setKind(key); turn(0); }}>{labels[key]}</button>)}</nav>
    <p>{kind === "relations" ? "箭头从关系主体指向关联元素。选择一条连线，可核对作者已经确认的原文。" : "事件按章节、场景和证据段落依次排列。已有的故事时间显示在事件旁。"}</p>
    {!current && <p role="status">正在核对本稿引文…</p>}
    {current?.error && <p role="alert">{current.error} <button className="text-button" onClick={() => { void onRefresh().catch(() => undefined).finally(() => setAttempt(n => n+1)); }}>重新读取当前稿</button></p>}
    {data && !data.total && <div className="ledger-empty"><p>所选范围还没有带有效原文的{kind === "relations" ? "实体关系" : "事件"}。</p>
      <button className="button secondary small" onClick={onExtract}>从正文提取并审阅</button></div>}
    {data && <small>本范围有据记录 {data.total} 条 · 全路线另有作者设定 {data.authorSettingCount} 条</small>}
    {visible.length > 0 && <>
      <div className="analysis-svg-wrap"><svg ref={svg} xmlns="http://www.w3.org/2000/svg" viewBox={"0 0 800 " + height} width="800" height={height} role="img"
        aria-label={scopeLabel + " · " + labels[kind]} fontFamily="system-ui, sans-serif" fill="#32463b">
        <title>{scopeLabel} · {labels[kind]}</title>
        <rect width="800" height={height} fill="#fffefa" rx="10" />
        <text x="24" y="29" fontSize="19" fontWeight="600">{labels[kind]}</text>
        <text x="24" y="53" fontSize="14">{shorten(scopeLabel, 76)}</text>
        {kind === "events" && <line x1="46" x2="46" y1="91" y2={91+65*(visible.length-1)} stroke="#a6b6aa" strokeWidth="3" />}
        {visible.map((row, i) => <g key={row.id} transform={"translate(0," + (69+i*65) + ")"} style={{cursor:"pointer"}} onClick={() => setSelected(i)}>
          <title>{row.text + " · " + row.citation.chapterTitle}</title>
          <rect x={12} width={776} height={59} rx={7} fill={i === selected ? "#f3efe2" : "transparent"} />
          {kind === "relations" ? <>
            <rect x="24" y="8" width="190" height="38" rx="7" fill="#e3eee5" />
            <rect x="586" y="8" width="190" height="38" rx="7" fill="#eeeaf6" />
            <text x="119" y="32" textAnchor="middle">{shorten(row.subject, 11)}</text>
            <text x="681" y="32" textAnchor="middle">{shorten(row.end, 11)}</text>
            <path d="M218 36 H582 M573 30 L582 36 L573 42" stroke="#658270" strokeWidth="2" fill="none"/>
            <text x="400" y="27" textAnchor="middle">{shorten(row.middle,20)}</text>
          </> : <>
            <circle cx="46" cy="22" r="7" fill="#996c30"/>
            <text x="66" y="25" fontSize="16" fontWeight="600">{shorten(row.subject + " · " + row.middle, 40)}</text>
            <text x="66" y="46" fontSize="13">{shorten("第 " + row.citation.chapterNumber + " 章 · " + row.citation.sceneTitle + (row.end ? " · 故事时间 " + row.end : ""), 58)}</text>
          </>}
        </g>)}
      </svg></div>
      <div className="chart-actions"><button className="text-button" onClick={() => {
        if (svg.current) downloadChartFile(scopeLabel + " - " + labels[kind] + ".svg", new Blob([new XMLSerializer().serializeToString(svg.current)], { type: "image/svg+xml;charset=utf-8" }));
      }}>导出本页 SVG</button><details><summary>选择图中记录</summary>
        {visible.map((row, i) => <button key={row.id} className="source-row" onClick={() => setSelected(i)}>{row.text}</button>)}</details></div>
      {active && <div className="matrix-evidence" aria-live="polite"><h3>{active.text}</h3>
        <button className="source-row" onClick={() => onOpenScene(active.citation.sceneId, active.citation)}>
          <strong>第 {active.citation.chapterNumber} 章 · {active.citation.sceneTitle}</strong>
          <q>{active.citation.excerpt}</q><span>定位原文 ↗</span></button></div>}
      {pages > 1 && <nav className="analysis-row-actions" aria-label="图表翻页"><button className="text-button" disabled={!page} onClick={() => turn(page-1)}>上一页</button>
        <span>{page+1} / {pages}</span><button className="text-button" disabled={page+1 >= pages} onClick={() => turn(page+1)}>下一页</button></nav>}
    </>}
  </section>;
}
