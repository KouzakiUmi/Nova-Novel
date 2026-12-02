import { useEffect, useState } from "react";
import type { AnalysisText, Cooccurrence } from "../lib/paragraph-analysis";
import type { Passage } from "../lib/passage";
import { downloadChartFile } from "./DistributionChart";

export function TermMatrix({ scope, scenes, suggestions, onOpenScene }: {
  scope: string; scenes: AnalysisText[]; suggestions: string[]; onOpenScene: (sceneId: string, passage: Passage) => void;
}) {
  const [input, setInput] = useState("");
  const [terms, setTerms] = useState<string[]>([]);
  const [result, setResult] = useState<Cooccurrence | null>(null);
  const [cell, setCell] = useState([0, 1]);
  const [error, setError] = useState("");
  useEffect(() => {
    setResult(null);
    if (!terms.length) return;
    const worker = new Worker(new URL("../lib/cooccurrence.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<Cooccurrence>) => { setResult(event.data); worker.terminate(); };
    worker.onerror = () => { setError("词语统计未完成，请重新生成。"); worker.terminate(); };
    worker.postMessage({ scenes, terms });
    return () => worker.terminate();
  }, [terms, scenes]);
  const pair = result?.pairs.find(p => p.left === Math.min(cell[0]!, cell[1]!) && p.right === Math.max(cell[0]!, cell[1]!));
  const byPair = new Map(result?.pairs.map(p => [p.left + "," + p.right, p]));
  const maxCount = Math.max(1, ...(result?.pairs.map(p => p.count) ?? []));
  function exportCsv() {
    if (!result) return;
    const escape = (value: string) => '"' + (/^[=+\-@\t\r]/.test(value) ? "'" : "") + value.replaceAll('"','""') + '"';
    const rows = [["词语一", "词语二", "同段数"], ...result.pairs.map(p => [result.terms[p.left]!, result.terms[p.right]!, String(p.count)])];
    downloadChartFile(scope + " - 同段共现.csv", new Blob(["\uFEFF" + rows.map(row => row.map(escape).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  }
  return <section className="analysis-card term-matrix">
    <h2>词语共现</h2><p>哪些名字或意象出现在同一段？输入 2–6 个词，用逗号隔开。段落按空行分隔，只有空格或制表符的行也算空行。同一词每段只计一次。</p>
    <form className="analysis-search" onSubmit={event => {
      event.preventDefault();
      const chosen = [...new Set(input.split(/[,，、\n]+/).map(term => term.trim()).filter(Boolean))];
      if (chosen.length < 2 || chosen.length > 6 || chosen.some(term => term.length > 60)) { setError("请填写 2–6 个不同的词，每词最多 60 字符。"); return; }
      setError(""); setCell([0, 1]); setTerms(chosen);
    }}>
      <input aria-label="要比较的词语" maxLength={400} placeholder="例如：柳风，长桥，铜铃" value={input} onChange={e => setInput(e.target.value)} />
      <button className="button primary">生成共现矩阵</button>
      {suggestions.length >= 2 && <button type="button" className="button ghost" onClick={() => setInput(suggestions.slice(0, 6).join("，"))}>填入账本人物</button>}
    </form>
    {error && <p className="inline-note error" role="alert">{error}</p>}
    {terms.length > 0 && !result && !error && <p role="status">正在逐段统计…</p>}
    {result && <>
      <p className="analysis-caption">{scope} · 共 {result.paragraphs.toLocaleString()} 段。对角线为单词命中段数。点击数字查看原文。</p>
      <div className="matrix-scroll"><table aria-label="词语共现矩阵"><thead><tr><th>同段数</th>{result.terms.map(term => <th key={term} scope="col">{term}</th>)}</tr></thead>
        <tbody>{result.terms.map((term, row) => <tr key={term}><th scope="row">{term}</th>{result.terms.map((other, col) => {
          const item = byPair.get(Math.min(row,col) + "," + Math.max(row,col))!;
          return <td key={other}><button aria-label={term + "与" + other + "：" + item.count + "段"}
            aria-pressed={cell[0] === row && cell[1] === col} onClick={() => setCell([row, col])}
            style={{backgroundColor: "rgba(56,115,95," + (item.count ? .12 + .37 * item.count / maxCount : .025) + ")"}}>{item.count}</button></td>;
        })}</tr>)}</tbody></table></div>
      <button className="text-button" onClick={exportCsv}>导出矩阵数据 CSV</button>
      {pair && <div className="matrix-evidence"><h3>{result.terms[pair.left]}{pair.right === pair.left ? "" : " × " + result.terms[pair.right]} · {pair.count} 段</h3>
        {!pair.count && <p>所选范围内没有找到这样的段落。</p>}
        {pair.count > 5 && <p>按章序列出前 5 段，可缩小章节范围查看后文。</p>}
        {pair.examples.map(hit => <button className="source-row" key={hit.blockId + ":" + hit.paragraphInBlock} onClick={() => onOpenScene(hit.sceneId, hit)}>
          <strong>第 {hit.chapter} 章 · {hit.title} · 第 {hit.paragraph} 段</strong><q>{hit.quote}</q><span>查看原文 ↗</span>
        </button>)}</div>}
    </>}
  </section>;
}
