import { useEffect, useState } from "react";
import type { ElementBacklinkPage } from "@nova-novel/shared";
import { ArrowRight } from "lucide-react";
import { ApiError, request } from "../lib/api";
import "./element-backlinks.css";

interface Props {
  projectId: string;
  entityId: string;
  revisionId: string;
  onOpenScene: (sceneId: string, passage?: { quote: string; blockId?: string }) => void;
  onRefresh: () => Promise<unknown>;
}

export function ElementBacklinks({ projectId, entityId, revisionId, onOpenScene, onRefresh }: Props) {
  const [starts, setStarts] = useState([0]);
  const [page, setPage] = useState<ElementBacklinkPage | null>(null);
  const [error, setError] = useState("");
  const [outdated, setOutdated] = useState(false);
  const [citedOnly, setCitedOnly] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const cursor = starts[starts.length - 1]!;

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ projectId, revisionId, cursor: String(cursor), cited: citedOnly ? "1" : "0" });
    const path = `/api/elements/${encodeURIComponent(entityId)}/backlinks?${query}`;
    setPage(null);
    setError("");
    setOutdated(false);
    void request<ElementBacklinkPage>(path, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setPage(result);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : "读取反链失败");
      setOutdated(cause instanceof ApiError && cause.status === 409);
    });
    return () => controller.abort();
  }, [projectId, entityId, revisionId, cursor, citedOnly, attempt]);

  const retry = async () => {
    if (outdated) {
      try { await onRefresh(); }
      catch (cause) {
        setError(cause instanceof Error ? cause.message : "刷新作品失败");
        return;
      }
    }
    setAttempt(n => n + 1);
  };

  return (
    <section className="element-backlinks" aria-label="正文反链">
      <label className="backlinks-filter"><input type="checkbox" checked={citedOnly} onChange={event => {
        setPage(null); setStarts([0]); setCitedOnly(event.target.checked);
      }} />只看账本引用</label>
      {error ? <div role="alert">{error} <button className="text-button" type="button" onClick={() => void retry()}>{outdated ? "刷新作品" : "重试"}</button></div>
        : !page && <p role="status">正在查找正文…</p>}
      {page && !page.links.length && <p className="quiet-empty">{citedOnly ? "当前版本没有与此元素关联的有效账本引文。" : "这条路线的正文中还没有姓名、别名或账本引文可回查。"}</p>}
      {page?.links.map(link => (
        <article key={link.sceneId} className="backlink-scene">
          <header>
            <div><small>{link.chapterTitle}</small><h3>{link.sceneTitle}</h3></div>
            <button className="text-button" type="button" aria-label={`打开场景「${link.sceneTitle}」`} onClick={() => onOpenScene(link.sceneId,
              link.citation ? { quote: link.citation.quote, blockId: link.citation.blockId } : link.mention ? { quote: link.mention.name } : undefined)}>打开正文 <ArrowRight size={14} /></button>
          </header>
          {link.citation && <div>
            <small>账本引用 · 第 {link.citation.paragraph} 段{link.citation.count > 1 && `（此场共 ${link.citation.count} 段）`}</small>
            <blockquote>{link.citation.excerpt}</blockquote>
          </div>}
          {link.mention && <div>
            <small>文字提及 · {link.mention.name}</small>
            {link.mention.excerpt !== link.citation?.excerpt && <blockquote>{link.mention.excerpt}</blockquote>}
          </div>}
        </article>
      ))}
      {(starts.length > 1 || page?.nextCursor != null) && <nav aria-label="正文反链分页">
        <button className="button ghost small" type="button" disabled={starts.length === 1} onClick={() => { setPage(null); setStarts(history => history.slice(0, -1)); }}>上一页</button>
        <span aria-live="polite">第 {starts.length} 页</span>
        <button className="button ghost small" type="button" disabled={page?.nextCursor == null} onClick={() => {
          if (page?.nextCursor == null) return;
          setPage(null);
          setStarts([...starts, page.nextCursor]);
        }}>下一页</button>
      </nav>}
    </section>
  );
}
