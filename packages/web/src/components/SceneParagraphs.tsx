import { useMemo, useState } from "react";
import type { Scene } from "@nova-novel/shared";
import { paragraphDistribution } from "../lib/paragraph-analysis";
import type { Passage } from "../lib/passage";
import { DistributionChart } from "./DistributionChart";

export function SceneParagraphs({ scene, onOpen }: { scene: Scene; onOpen: (sceneId: string, passage: Passage) => void }) {
  const { blocks, bins } = useMemo(() => paragraphDistribution(scene.body), [scene.body]);
  const [selected, setSelected] = useState(0);
  const [page, setPage] = useState(0);
  const group = bins[selected];
  const start = (group?.first ?? 0) + page * 8;
  if (!group) return <p>这场还没有正文段落。</p>;
  return <section className="scene-paragraphs">
    <DistributionChart title="段落篇幅" scope={scene.title + " · " + blocks.length + " 段"} unit="字／段" color="#986e35"
      columns={bins.map(b => ({ label: b.end === b.first + 1 ? "第 " + b.end + " 段" : "第 " + (b.first+1) + "–" + b.end + " 段（平均）", tick: String(b.first+1), value: b.average }))}
      onSelect={index => { setSelected(index); setPage(0); }} />
    <div aria-live="polite">{blocks.slice(start, Math.min(start + 8, group.end)).map((block, i) =>
      <button key={start + i} className="source-row" onClick={() => onOpen(scene.sceneId, { blockId: scene.sceneId + "_b" + block.blockNumber, paragraphInBlock: block.paragraphInBlock, quote: block.text.slice(0, 120) })}>
        <strong>第 {start+i+1} 段</strong><q>{block.text.slice(0,120)}</q><span>查看原文 ↗</span>
      </button>)}</div>
    {group.end - group.first > 8 && <nav aria-label="段落翻页"><button className="text-button" disabled={!page} onClick={() => setPage(page-1)}>上一页</button>
      <button className="text-button" disabled={start + 8 >= group.end} onClick={() => setPage(page+1)}>下一页</button></nav>}
  </section>;
}
