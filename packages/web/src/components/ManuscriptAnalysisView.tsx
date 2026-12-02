import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight, Undo2 } from "lucide-react";
import type { ManuscriptAnalysis, ManuscriptBin, WorkspaceSnapshot } from "@nova-novel/shared";
import { request } from "../lib/api";
import type { Passage } from "../lib/passage";
import { DistributionChart } from "./DistributionChart";
import { SceneParagraphs } from "./SceneParagraphs";
import { TermMatrix } from "./TermMatrix";
import { IngestReviewPanel } from "./IngestReviewPanel";
import { LedgerDiagram } from "./LedgerDiagram";
import "./manuscript-analysis.css";

const metrics = {
  wordCount: { title: "篇幅分布", unit: "字", color: "#386556" },
  mentionSceneCount: { title: "名称提及", unit: "命中场数", color: "#736595" },
  citedSceneCount: { title: "账本引证", unit: "有引证的场数", color: "#996c30" },
};
type Metric = keyof typeof metrics;
type Tab = Metric | "matrix" | "ingest" | "ledger";
function chapterLabel(bin: ManuscriptBin) {
  return bin.fromChapter === bin.toChapter ? "第 " + bin.fromChapter + " 章 · " + bin.firstTitle : "第 " + bin.fromChapter + "–" + bin.toChapter + " 章";
}
interface Props {
  snapshot: WorkspaceSnapshot;
  onOpenScene: (sceneId: string, passage?: Passage) => void;
  onRefresh: () => Promise<unknown>;
  onBeforeStart: () => Promise<void>;
}

export default function ManuscriptAnalysisView({ snapshot, onOpenScene, onBeforeStart, onRefresh }: Props) {
  const project = snapshot.activeProject;
  const route = snapshot.routes.find(item => item.routeId === project.activeRouteId);
  const head = snapshot.branches.find(item => item.branchId === project.activeBranchId)?.headRevisionId ?? "";
  const chapters = useMemo(() => [...snapshot.chapters].sort((a, b) => a.order - b.order), [snapshot.chapters]);
  const n = chapters.length;
  const [range, setRange] = useState<[number, number] | null>(null);
  const from = n ? Math.min(range?.[0] ?? 1, n) : 0;
  const to = n ? Math.min(range?.[1] ?? n, n) : 0;
  const [rangeInput, setRangeInput] = useState([String(from), String(to)]);
  const [tab, setTab] = useState<Tab>("wordCount");
  const [keywordInput, setKeywordInput] = useState("");
  const [match, setMatch] = useState({ keyword: "", entityId: "" });
  const [offset, setOffset] = useState(0);
  const [expandedScene, setExpandedScene] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState<{ url: string; data?: ManuscriptAnalysis; error?: string } | null>(null);
  useEffect(() => { setRangeInput([String(from), String(to)]); }, [from, to]);
  const params = new URLSearchParams({ projectId: project.projectId, revisionId: head, routeId: project.activeRouteId });
  if (n) { params.set("fromChapter", String(from)); params.set("toChapter", String(to)); }
  if (offset) params.set("offset", String(offset));
  if (tab === "mentionSceneCount") {
    if (match.entityId) params.set("entityId", match.entityId);
    else if (match.keyword) params.set("keyword", match.keyword);
  }
  const url = "/api/manuscript-analysis?" + params;
  const needsChartData = tab in metrics;
  useEffect(() => {
    if (!needsChartData) return;
    const controller = new AbortController();
    request<ManuscriptAnalysis>(url, { signal: controller.signal }).then(
      data => { if (!controller.signal.aborted) setResponse({ url, data }); },
      error => { if (!controller.signal.aborted) setResponse({ url, error: error instanceof Error ? error.message : "未能读取作品分析。" }); },
    );
    return () => controller.abort();
  }, [url, attempt, needsChartData]);
  const current = response?.url === url ? response : null;
  const data = current?.data;
  const elements = useMemo(() => snapshot.elements.filter(e => e.routeId === project.activeRouteId && e.reviewState === "confirmed"), [snapshot.elements, project.activeRouteId]);
  const rangeIds = useMemo(() => chapters.slice(Math.max(0, from - 1), to).map(ch => ch.chapterId), [chapters, from, to]);
  const matrixScenes = useMemo(() => {
    if (tab !== "matrix") return [];
    const order = new Map(rangeIds.map((id, i) => [id, from + i]));
    return snapshot.scenes.filter(s => s.routeId === project.activeRouteId && order.has(s.chapterId))
      .map(s => ({ sceneId: s.sceneId, title: s.title, body: s.body, chapter: order.get(s.chapterId)!, narrationOrder: s.narrationOrder }))
      .sort((a,b) => a.chapter - b.chapter || a.narrationOrder - b.narrationOrder);
  }, [snapshot.scenes, project.activeRouteId, rangeIds, from, tab]);
  const scope = project.title + " · " + (route?.name ?? "当前路线") + " · 第 " + from + (from === to ? "" : "–" + to) + " 章";
  const metric = needsChartData ? metrics[tab as Metric] : undefined;
  const waitingForTerm = tab === "mentionSceneCount" && !match.keyword && !match.entityId;
  const detail = data?.detail;

  function selectRange(first: number, last: number) {
    setOffset(0); setExpandedScene(""); setRange(first === 1 && last === n ? null : [first, last]);
  }
  async function retry() {
    setResponse(null);
    try {
      await onRefresh();
      setAttempt(value => value + 1);
    } catch (cause) {
      setResponse({ url, error: cause instanceof Error ? cause.message : "当前稿刷新失败，请重试。" });
    }
  }
  return <main className="manuscript-analysis page-scroll">
    <div className="analysis-page">
      <header className="analysis-intro"><div><p>{project.title} / {route?.name ?? "当前路线"}</p><h1>作品分析</h1></div>
        <span>当前稿 · {n.toLocaleString()} 章</span></header>
      {n > 0 && <form className="analysis-range" onSubmit={event => { event.preventDefault(); selectRange(Number(rangeInput[0]), Number(rangeInput[1])); }}>
        <label>起始章<input type="number" required min={1} max={Number(rangeInput[1]) || n} value={rangeInput[0]} onChange={e => setRangeInput([e.target.value, rangeInput[1]!])} /></label>
        <span>至</span><label>结束章<input type="number" required min={Number(rangeInput[0]) || 1} max={n} value={rangeInput[1]} onChange={e => setRangeInput([rangeInput[0]!, e.target.value])} /></label>
        <button className="button secondary small">应用范围</button>
        {range && <button type="button" className="text-button" onClick={() => selectRange(1,n)}><Undo2 size={14} />返回全书</button>}
      </form>}
      <nav className="analysis-tabs" aria-label="分析类型">
        {([...Object.entries(metrics).map(([key, m]) => [key, m.title]), ["matrix","词语共现"], ["ledger","关系与事件"], ["ingest","AI 提取与审阅"]] as [Tab,string][]).map(([id,label]) =>
          <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}
      </nav>
      {tab === "matrix" && <TermMatrix scope={scope} scenes={matrixScenes} suggestions={elements.filter(e => e.type === "character").map(e => e.name)} onOpenScene={onOpenScene} />}
      {tab === "ledger" && <LedgerDiagram key={[head,from,to].join(":")} projectId={project.projectId} routeId={project.activeRouteId} revisionId={head}
        from={from} to={to} scope={scope} elements={elements} onOpenScene={onOpenScene} onRefresh={onRefresh} onExtract={() => setTab("ingest")} />}
      {tab === "ingest" && <IngestReviewPanel projectId={project.projectId} aiReady={snapshot.connection.state === "connected"}
        {...(range || !n ? { chapterIds: rangeIds } : {})} onBeforeStart={onBeforeStart} onApplied={async () => { await onRefresh(); setAttempt(v => v+1); }} />}
      {metric && <section className="analysis-card">
        {tab === "mentionSceneCount" && <form className="analysis-search" onSubmit={event => { event.preventDefault(); setOffset(0); setMatch({ keyword: keywordInput.trim(), entityId: "" }); }}>
          <label>自定义词<input aria-label="自定义词" value={keywordInput} maxLength={200} placeholder="输入名字、物件或意象" onChange={e => setKeywordInput(e.target.value)} /></label>
          <button className="button secondary small">查找提及</button>
          {elements.length > 0 && <label>或选账本元素<select value={match.entityId} onChange={e => { setKeywordInput(""); setOffset(0); setMatch({ keyword: "", entityId: e.target.value }); }}>
            <option value="">选择元素</option>{elements.map(e => <option key={e.entityId} value={e.entityId}>{e.name}</option>)}</select></label>}
        </form>}
        {waitingForTerm && <p>输入正文里的词，或选择账本元素以包含其别名。同一场出现多次只计一场。</p>}
        {current?.error && <p role="alert">{current.error} <button className="text-button" onClick={() => void retry()}>重新读取当前稿</button></p>}
        {!current && <p role="status">正在统计所选章节…</p>}
        {data && !waitingForTerm && <>
          {!data.bins.length ? <p>这部作品还没有章节。导入书稿或写下第一场后，即可查看图表。</p> : <>
            <div className="analysis-stats"><span><strong>{data.totals.wordCount.toLocaleString()}</strong>正文总字数</span>
              <span><strong>{data.totals.sceneCount.toLocaleString()}</strong>场景</span>
              <span><strong>{(tab === "mentionSceneCount" ? data.totals.mentionSceneCount : data.totals.citedParagraphCount).toLocaleString()}</strong>{tab === "mentionSceneCount" ? "提及场景" : "已有引证的段落"}</span></div>
            <DistributionChart title={metric.title + (tab === "mentionSceneCount" ? " · " + (data.match.terms[0] ?? "") : "")}
              scope={scope} unit={metric.unit} color={metric.color}
              columns={data.bins.map(bin => ({ label: chapterLabel(bin), tick: String(bin.fromChapter), value: bin[tab as Metric] }))}
              onSelect={index => { const bin = data.bins[index]!; selectRange(bin.fromChapter, bin.toChapter); }} />
            <p className="analysis-caption">{tab === "wordCount" ? "中文按汉字计数，连续的外文字母或数字按词计数。" :
              tab === "mentionSceneCount" ? "按文字出现计场，匹配：" + data.match.terms.join("、") + "。" :
              "统计已确认事实或事件仍可在本稿找到原文的场景。本路线另有 " + data.authorSettingCount + " 条作者设定。"}
              {data.fromChapter !== data.toChapter && " 点击图柱可缩小章节范围。"}</p>
            {tab === "mentionSceneCount" && data.match.ambiguousTerms.length > 0 && <p>多个账本元素共用以下名称：{data.match.ambiguousTerms.join("、")}。可打开原文核对。</p>}
          </>}
        </>}
      </section>}
      {needsChartData && detail && !waitingForTerm && <section className="analysis-card analysis-detail">
        <h2>{detail.chapterTitle}</h2><p>{detail.totalScenes} 场 · 第 {detail.chapterNumber} 章</p>
        {detail.scenes.map(scene => {
          const source = tab === "citedSceneCount" ? scene.citation : tab === "mentionSceneCount" ? scene.mention : undefined;
          const original = expandedScene === scene.sceneId ? snapshot.scenes.find(s => s.sceneId === scene.sceneId) : undefined;
          return <article key={scene.sceneId}><div className="analysis-detail-header"><h3>{scene.title}</h3><span>{scene.wordCount.toLocaleString()} 字</span></div>
            <p className="analysis-quote">{source?.excerpt ?? scene.preview}</p>
            <div className="analysis-row-actions"><button className="button secondary small" onClick={() => onOpenScene(scene.sceneId, source)}> {source ? "定位引文" : "打开原文"}<ArrowUpRight size={14} /></button>
              <button className="text-button" aria-expanded={!!original} onClick={() => setExpandedScene(original ? "" : scene.sceneId)}>段落篇幅</button>
              {tab === "citedSceneCount" && <small>{scene.citation?.count ?? 0} 段有引证</small>}
              {tab === "mentionSceneCount" && !source && <small>本场未匹配</small>}</div>
            {original && <SceneParagraphs key={head + scene.sceneId} scene={original} onOpen={onOpenScene} />}
          </article>;
        })}
        {detail.totalScenes > 20 && <nav aria-label="场景翻页"><button className="text-button" disabled={!offset} onClick={() => setOffset(Math.max(0, offset-20))}>上一页</button>
          <span>第 {offset+1}–{Math.min(offset+20,detail.totalScenes)} 场</span>
          <button className="text-button" disabled={detail.nextOffset === null} onClick={() => setOffset(detail.nextOffset ?? 0)}>下一页</button></nav>}
      </section>}
    </div>
  </main>;
}
