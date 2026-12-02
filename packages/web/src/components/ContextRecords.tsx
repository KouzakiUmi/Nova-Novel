import { useMemo, useState } from "react";
import type { ContextBundle, Entity, FactAssertion } from "@nova-novel/shared";

export const factMeaning = { world_fact: "世界事实", belief: "角色信念", rumor: "传闻", deception: "误导", plan: "计划", hypothesis: "假设" };

export function factDescription(fact: FactAssertion, names: ReadonlyMap<string, string>) {
  const value = typeof fact.value === "object" && fact.value ? names.get(fact.value.entityId) ?? fact.value.entityId : String(fact.value ?? "未知");
  return `${names.get(fact.subjectId) ?? fact.subjectId} · ${fact.predicate} · ${value}`;
}

export function ContextRecords({ bundle, elements }: { bundle: ContextBundle; elements: Entity[] }) {
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  const names = useMemo(() => new Map(elements.map(item => [item.entityId, item.name])), [elements]);
  const rows = useMemo(() => bundle.facts.map(fact => ({
    id: fact.factId, text: factDescription(fact, names), kind: factMeaning[fact.semanticType],
    source: fact.sourceKind === "author_setting" ? "作者设定" : "已采用正文",
  })).filter(item => (item.text + item.kind + item.source).includes(filter.trim())), [bundle.facts, names, filter]);
  const count = Math.ceil(rows.length / 24);
  return <details className="research-ledger"><summary>查阅本次检索范围内的账本记录（{bundle.facts.length}）</summary>
    <label>筛选记录 <input value={filter} onChange={event => { setFilter(event.target.value); setPage(0); }} placeholder="人物、属性或内容" /></label>
    {rows.slice(page * 24, (page + 1) * 24).map(row => <p key={row.id}>{row.text}<small>{row.kind} · {row.source}</small></p>)}
    {rows.length === 0 && <p className="quiet-empty">没有匹配的账本记录。</p>}
    {count > 1 && <nav className="research-pagination" aria-label="账本记录分页">
      <button className="button ghost small" disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</button><span>{page + 1} / {count}</span>
      <button className="button ghost small" disabled={page + 1 === count} onClick={() => setPage(page + 1)}>下一页</button>
    </nav>}
  </details>;
}
