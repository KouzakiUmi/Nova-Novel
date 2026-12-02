import { useMemo, useRef, useState } from "react";
import type { ImportedChapterDraft, IngestPlan, ManuscriptBatch, ManuscriptPreview } from "@nova-novel/shared";
import { countWords, flattenImportChapters, manuscriptAsText, parseManuscript, planImportBatches, sliceByChapterPattern, summarizeManuscript } from "@nova-novel/shared";
import { ArrowRight, CircleAlert, FileUp, LoaderCircle, Sparkles, X } from "lucide-react";
import { useDialogKeyboard } from "./useDialogKeyboard";
import { api } from "../lib/api";
import { ImportPreview } from "./ImportPreview";
import { IngestReviewPanel } from "./IngestReviewPanel";
import { encodingLabels, isTextFile, readManuscriptFile, type ManuscriptEncoding, type ManuscriptFileResult } from "../lib/manuscript-file";

export interface ImportTarget { projectId: string; title: string; headRevisionId: string }
type Destination = "write" | "analysis";
interface ImportDialogProps {
  aiReady: boolean;
  busy: boolean;
  onCancel: () => void;
  onImport: (input: { title: string; chapters: ImportedChapterDraft[]; idempotencyKey: string }) => Promise<ImportTarget>;
  onAppend: (input: { projectId: string; baseRevisionId: string; chapters: ImportedChapterDraft[]; continueLastChapter: boolean; idempotencyKey: string }) => Promise<{ headRevisionId: string }>;
  onOpenProject: (projectId: string, destination: Destination) => Promise<void>;
}

type ImportIntent = "all" | "prefix" | "extract";
interface BatchJob {
  intent: ImportIntent;
  batches: (ManuscriptBatch & { key: string })[];
  next: number;
  remainder: string;
  remainderSource: ManuscriptFileResult | null;
}
const ABNORMAL_WORDS = 20_000;

export function ImportDialog({ aiReady, busy, onCancel, onImport, onAppend, onOpenProject }: ImportDialogProps) {
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [fileSource, setFileSource] = useState<ManuscriptFileResult | null>(null);
  const [useFileHeadings, setUseFileHeadings] = useState(true);
  const [articleRequested, setArticleRequested] = useState(false);
  const [encoding, setEncoding] = useState<ManuscriptEncoding>("auto");
  const [textFile, setTextFile] = useState<File | null>(null);
  const suggestedTitle = useRef("");
  const [useAi, setUseAi] = useState(aiReady);
  const [preview, setPreview] = useState<ManuscriptPreview | null>(null);
  const [plan, setPlan] = useState<IngestPlan | null>(null);
  const [runId, setRunId] = useState("");
  const [target, setTarget] = useState<ImportTarget | null>(null);
  const targetRef = useRef<ImportTarget | null>(null);
  const [saved, setSaved] = useState({ chapters: 0, scenes: 0 });
  const [job, setJob] = useState<BatchJob | null>(null);
  const [complete, setComplete] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [error, setError] = useState("");
  const [working, setWorking] = useState<"read" | "analyze" | "import" | "open" | null>(null);
  const lock = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const pending = busy || working !== null;
  const fileChapters = useFileHeadings ? fileSource?.chapters : undefined;
  const singleArticle = articleRequested && !fileSource?.chapters && !target;
  const abnormalLimit = singleArticle ? Infinity : ABNORMAL_WORDS;
  const sizeCache = useMemo(() => new WeakMap<ImportedChapterDraft["scenes"], number>(), []);
  const sizes = useMemo(() => preview?.chapters.map(({ scenes }) => {
    const cached = sizeCache.get(scenes);
    if (cached !== undefined) return cached;
    const words = scenes.reduce((sum, s) => sum + countWords(s.body), 0);
    sizeCache.set(scenes, words);
    return words;
  }) ?? [], [preview, sizeCache]);
  const firstAbnormal = sizes.findIndex(n => n > abnormalLimit);

  async function perform(kind: NonNullable<typeof working>, fn: () => Promise<unknown>) {
    if (lock.current || busy) return;
    lock.current = true;
    setWorking(kind); setError("");
    try { await fn(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "操作未完成，请重试。"); }
    finally { lock.current = false; setWorking(null); }
  }

  function open(destination: Destination) {
    void perform("open", async () => {
      if (targetRef.current) await onOpenProject(targetRef.current.projectId, destination);
      onCancel();
    });
  }

  function requestClose() {
    if (pending || lock.current) return;
    if (job || (target && !complete)) { setConfirmDiscard(true); return; }
    if (target) open("write");
    else onCancel();
  }
  useDialogKeyboard(dialog, requestClose);

  function readFile(file: File, choice: ManuscriptEncoding = "auto") {
    void perform("read", async () => {
      try {
        setEncoding(choice); setTextFile(isTextFile(file.name) ? file : null);
        const source = await readManuscriptFile(file, choice);
        setFileSource({ ...source, scope: file.name + " · " + source.scope }); setText(source.text); setUseFileHeadings(true);
        if (!title || title === suggestedTitle.current) {
          suggestedTitle.current = file.name.replace(/\.[^.]+$/, "") || file.name;
          setTitle(suggestedTitle.current);
        }
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "未能读取此书稿。";
        throw new Error(message + (text ? " 下方保留了上次的原稿。" : ""));
      } finally { if (fileRef.current) fileRef.current.value = ""; }
    });
  }

  function analyze() {
    void perform("analyze", async () => {
      if (singleArticle) {
        if (text.length > 4_000_000) throw new Error("一场最多可保存 400 万字符。请关闭单篇模式以分场，或缩短原稿。");
        const chapter = { title: title.trim() || "单篇文章", scenes: [{ title: "正文", body: text }] };
        if (new Blob([JSON.stringify(chapter)]).size > 20 * 1024 * 1024 - 2048) throw new Error("单篇正文超出一次导入的 20 MiB 限额。请关闭单篇模式以分场。");
        setPlan(null);
        setPreview(summarizeManuscript([chapter], false, fileSource?.warnings));
        return;
      }
      let chapters = fileChapters ?? parseManuscript(text).chapters;
      let proposal: IngestPlan | null = null;
      const warnings = [...(fileSource?.warnings ?? [])];
      let aiSplit = false;
      if (useAi && aiReady) {
        const all = chapters.flatMap(c => c.scenes.map(s => s.body)).join("\n\n");
        const middle = Math.floor(all.length / 2);
        try {
          const result = await api.ingestPlan({ useAi: true, digest: {
            chapterCount: chapters.length, sceneCount: chapters.reduce((sum, c) => sum + c.scenes.length, 0),
            wordCount: countWords(all), titles: chapters.slice(0, 120).map(c => c.title),
            head: all.slice(0, 1200), middle: all.slice(Math.max(0, middle - 200), middle + 200), tail: all.slice(-400), opening: text.slice(0, 1200),
          } });
          proposal = result.plan;
          warnings.push(...result.warnings);
          if (proposal?.chapterPattern && !fileChapters) {
            const revised = sliceByChapterPattern(text, proposal.chapterPattern);
            if (revised) { chapters = revised; aiSplit = true; }
          }
        } catch { warnings.push("无法取得 AI 方案，已使用本地分章。"); }
      }
      if (!chapters.some(c => c.scenes.some(s => s.body.trim()))) throw new Error("只找到了标题，没有可保存的正文。请检查原稿。");
      setPlan(proposal);
      setPreview(summarizeManuscript(chapters, aiSplit, warnings));
    });
  }

  async function extract(current: ImportTarget) {
    const result = await api.startExistingIngest(current.projectId);
    setRunId(result.runId);
  }

  async function persist(initial: BatchJob) {
    let cursor = initial;
    let current = targetRef.current;
    setJob(cursor);
    while (cursor.next < cursor.batches.length) {
      const batch = cursor.batches[cursor.next]!;
      if (current) {
        const result = await onAppend({ projectId: current.projectId, baseRevisionId: current.headRevisionId, chapters: batch.chapters, continueLastChapter: batch.continueLastChapter, idempotencyKey: batch.key });
        current = { ...current, headRevisionId: result.headRevisionId };
      } else {
        current = await onImport({ title: title.trim() || "导入的作品", chapters: batch.chapters, idempotencyKey: batch.key });
      }
      targetRef.current = current;
      setTarget(current);
      setSaved(prev => ({ chapters: prev.chapters + batch.chapters.length - Number(batch.continueLastChapter), scenes: prev.scenes + batch.sceneCount }));
      cursor = { ...cursor, next: cursor.next + 1 };
      setJob(cursor);
    }
    setJob(null); setPreview(null); setPlan(null); setText(cursor.remainder); setConfirmDiscard(false);
    setFileSource(cursor.remainderSource); setTextFile(null);
    if (cursor.intent === "prefix") return;
    setComplete(true);
    if (cursor.intent === "extract" && current) await extract(current);
  }

  function start(chapters: ImportedChapterDraft[], intent: ImportIntent, remainingChapters: ImportedChapterDraft[] = []) {
    void perform("import", async () => {
      // 作者选择单篇后保留同一个场景；单场与 HTTP 上限已在预览前检查。
      const planned = singleArticle ? [{ chapters, continueLastChapter: false, sceneCount: 1 }] : planImportBatches(flattenImportChapters(chapters));
      const batches = planned.map(batch => ({ ...batch, key: crypto.randomUUID() }));
      if (!batches.length) throw new Error("没有可入库的场景。");
      const remainder = manuscriptAsText(remainingChapters);
      const remainderSource = remainingChapters.length && fileChapters && fileSource
        ? { ...fileSource, text: remainder, chapters: remainingChapters } : null;
      await persist({ intent, batches, next: 0, remainder, remainderSource });
    });
  }

  function rename(index: number, value: string) {
    setPreview(previous => previous && { ...previous, chapters: previous.chapters.map((c, i) => i === index ? { ...c, title: value } : c) });
  }

  const options = [...(plan?.options ?? [])];
  if (!options.some(o => !o.extract)) options.unshift({ id: "local", title: singleArticle ? "保存单篇文章" : "仅分章入库", detail: "保存章节与正文，之后可直接打开作品分析。", extract: false, estimatedCalls: 0, steps: [] });
  if (!options.some(o => o.extract)) options.push({ id: "extract", title: singleArticle ? "保存并提取知识" : "分章并提取知识", detail: "保存后逐场提取人物、设定与事件。", extract: true, estimatedCalls: preview?.sceneCount ?? 0, steps: [] });
  const sourceMode = !complete && !job && !preview;
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) requestClose(); }}>
    <section ref={dialog} className="new-project-dialog import-dialog" role="dialog" aria-modal="true" aria-label="导入已有小说">
      <header><div><h2>{complete ? "书稿已导入" : target ? "继续导入 · " + target.title : "导入已有小说"}</h2>
        {target && <p>{target.title} · 已保存 {saved.chapters} 章、{saved.scenes} 场</p>}
      </div><button className="icon-button" aria-label="关闭" disabled={pending} onClick={requestClose}><X size={17} /></button></header>
      {job ? <div className="new-project-body"><section className="import-continue-panel" role="status">
        <strong>{pending ? "正在保存正文" : "保存中断"} · 第 {Math.min(job.next + 1, job.batches.length)} / {job.batches.length} 批</strong>
        <progress value={job.next} max={job.batches.length} aria-label="已确认的导入批次" />
        <p>已确认 {job.next} 批。重试会接着保存当前批次。</p>
        {!pending && <button className="button primary" onClick={() => void perform("import", () => persist(job))}>重试当前批次</button>}
      </section></div> :
      complete && target ? <div className="new-project-body">
        {runId ? <IngestReviewPanel key={runId} projectId={target.projectId} initialRunId={runId} aiReady={aiReady} /> :
          <p className="panel-description">在作品分析中查看章节篇幅、人物或意象出现的位置，也可以打开写作页继续改稿。</p>}
        <div className="continue-actions"><button className="button primary" disabled={pending} onClick={() => open("analysis")}>打开作品分析</button><button className="button secondary" disabled={pending} onClick={() => open("write")}>打开写作页</button></div>
      </div> : sourceMode ? <div className="new-project-body">
        {!target && <><label className="field-label">作品名<input data-autofocus value={title} disabled={pending} onChange={e => setTitle(e.target.value)} maxLength={200} placeholder="导入的作品" /></label>
          <div className="import-source-row"><button className="button secondary" disabled={pending} onClick={() => fileRef.current?.click()}><FileUp size={15} />选择书稿文件</button>
          <input ref={fileRef} type="file" accept=".md,.markdown,.txt,.docx,.epub" hidden onChange={e => { const file = e.target.files?.[0]; if (file) readFile(file); }} /><span>{working === "read" ? "正在本机读取…" : text ? text.length.toLocaleString("zh-CN") + " 字符" : "支持 Markdown、TXT、DOCX、EPUB，也可以粘贴全文"}</span></div>
          {textFile && <label className="field-label">文本编码<select value={encoding} disabled={pending} onChange={e => readFile(textFile, e.target.value as ManuscriptEncoding)}>
            {(Object.keys(encodingLabels) as ManuscriptEncoding[]).map(value => <option value={value} key={value}>{encodingLabels[value]}</option>)}
          </select></label>}
          {fileSource && <p className="panel-description" role="status">{fileSource.scope} {fileSource.warnings.join(" ")}</p>}</>}
        {fileSource?.chapters && <label className="field-label">分章依据<select value={useFileHeadings ? "file" : "text"} disabled={pending} onChange={e => setUseFileHeadings(e.target.value === "file")}>
          <option value="file">沿用文件中的章节与场景</option><option value="text">按下方文本重新识别标题</option>
        </select><small>直接修改下方文字后，将按修改过的文本重新分章。</small></label>}
        <label className="field-label">{target ? "尚未入库的余稿" : "小说全文"}<textarea rows={8} value={text} disabled={pending} onChange={e => { setText(e.target.value); setFileSource(null); setTextFile(null); }} placeholder="粘贴正文，先在本机预览章节。每次可解析 600 万字符。" /></label>
        {!target && !fileSource?.chapters && <label className="import-ai-option"><input type="checkbox" checked={articleRequested} disabled={pending} onChange={e => setArticleRequested(e.target.checked)} /><span><strong>保留为单篇文章</strong><small>按一章一场保留全部原文，包括标题、目录与分隔线。单篇最多 400 万字符。</small></span></label>}
        {!singleArticle && <label className={"import-ai-option" + (!aiReady ? " disabled" : "")}><input type="checkbox" checked={useAi && aiReady} disabled={!aiReady || pending} onChange={e => setUseAi(e.target.checked)} /><Sparkles size={15} /><span><strong>{fileChapters ? "AI 建议处理方案" : "AI 协助分章"}</strong><small>{aiReady ? (fileChapters ? "保留文件章节结构，发送目录和少量正文摘录，让模型建议后续处理方式。" : "发送目录与开头、中段和结尾的摘录，由模型建议标题识别规则。") : "接入模型后可用，当前在本机读取章节。"}</small></span></label>}
        <div className="continue-actions"><button className="button primary" disabled={pending || !text.trim()} onClick={analyze}>{pending ? <LoaderCircle size={15} className="spin" /> : <ArrowRight size={15} />}{target ? "继续分析剩余文本" : singleArticle ? "预览单篇文章" : "分析并预览分章"}</button>
          {target && <button className="button secondary" disabled={pending || !text.trim()} onClick={() => start([{ title: "未分章正文", scenes: [{ title: "第一场", body: text }] }], "all")}>剩余作为一章入库</button>}</div>
      </div> : preview && <div className="new-project-body import-preview">
        {plan?.analysis && <p className="ingest-analysis">{plan.analysis}</p>}
        {preview.warnings.map(warning => <p className="inline-note" key={warning}>{warning}</p>)}
        {firstAbnormal >= 0 && <p className="inline-note"><CircleAlert size={14} />第 {firstAbnormal + 1} 章超过 2 万字，可能有标题尚未识别。可修订原文后重新分章。</p>}
        <ImportPreview preview={preview} sizes={sizes} abnormalLimit={abnormalLimit} splitLabel={singleArticle ? "保留文章原文" : fileChapters ? "文件章节结构" : preview.aiUsed ? "AI 协助分章" : "本地规则分章"} onRename={rename} />
        <div className="ingest-options" role="group" aria-label="选择处理方案">
          {options.map((option, index) => <button key={option.id + index} className="ingest-option" disabled={pending || (option.extract && !aiReady)} onClick={() => start(preview.chapters, option.extract ? "extract" : "all")}>
            <strong>{option.title}</strong><small>{option.detail}</small>
            {option.extract && <span>{aiReady ? "逐场向模型发送正文，约 " + preview.sceneCount + " 次调用，逐条审阅后入账。" : "接入模型后可从作品分析开始提取。"}</span>}
          </button>)}
        </div>
        <div className="continue-actions"><button className="text-button" disabled={pending} onClick={() => { setPreview(null); setPlan(null); }}>返回修改原文</button>
          {firstAbnormal > 0 && <button className="button secondary" disabled={pending} onClick={() => start(preview.chapters.slice(0, firstAbnormal), "prefix", preview.chapters.slice(firstAbnormal))}>先落盘 {firstAbnormal} 章，剩余继续分</button>}</div>
      </div>}
      {error && <p role="alert" className="inline-note error">{error}</p>}
      {confirmDiscard && <div className="inline-note error" role="alert">退出会放弃当前未确认的批次与余稿。已经写入作品的章节会保留。
        <button className="text-button" disabled={pending} onClick={() => setConfirmDiscard(false)}>继续处理</button>
        <button className="text-button" disabled={pending} onClick={() => open("write")}>放弃余稿并退出</button>
      </div>}
    </section>
  </div>;
}
