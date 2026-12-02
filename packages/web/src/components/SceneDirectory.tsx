import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, LocateFixed, Search, X } from "lucide-react";
import { countWords, type Chapter, type Scene } from "@nova-novel/shared";
import { currentDirectoryPage, DIRECTORY_PAGE_SIZE, directoryRows, filterDirectory, indexDirectory } from "../lib/scene-directory";
import { useDialogKeyboard } from "./useDialogKeyboard";
import "./scene-directory.css";

const statusLabels = { final: "已定稿", review: "待审阅", writing: "写作中", planned: "已有计划", draft: "草稿" };

interface SceneDirectoryProps {
  chapters: Chapter[];
  scenes: Scene[];
  current: Scene;
  currentWords: number;
  onSelect: (id: string) => void;
  onClose?: () => void;
}

function SceneButton({ scene, selected, currentWords, onSelect }: { scene: Scene; selected: boolean; currentWords: number; onSelect: (id: string) => void }) {
  const words = useMemo(() => selected ? currentWords : countWords(scene.body), [selected, currentWords, scene.body]);
  return <button className={`scene-row ${selected ? "active" : ""}`} aria-current={selected ? "page" : undefined} onClick={() => onSelect(scene.sceneId)}>
    <span className={`scene-status-mark ${scene.status}`} />
    <span><strong>{scene.title}</strong><small>{statusLabels[scene.status]} · {words} 字</small></span>
    {selected && <ChevronRight size={13} />}
  </button>;
}

export function SceneDirectory({ chapters, scenes, current, currentWords, onSelect, onClose }: SceneDirectoryProps) {
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [requestedPage, setRequestedPage] = useState<number | null>(null);
  const [locationRequest, setLocationRequest] = useState(0);
  const tree = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLElement>(null);
  useDialogKeyboard(dialog, () => onClose?.(), Boolean(onClose));

  const groups = useMemo(() => indexDirectory(chapters, scenes), [chapters, scenes]);
  const matches = useMemo(() => filterDirectory(groups, query), [groups, query]);
  const rows = useMemo(() => directoryRows(matches, collapsed), [matches, collapsed]);
  const currentPage = useMemo(() => currentDirectoryPage(rows, current), [rows, current]);
  const pageCount = Math.max(1, Math.ceil(rows.length / DIRECTORY_PAGE_SIZE));
  const page = Math.min(requestedPage ?? currentPage, pageCount - 1);
  const visibleRows = rows.slice(page * DIRECTORY_PAGE_SIZE, (page + 1) * DIRECTORY_PAGE_SIZE);
  const matchCount = useMemo(() => matches.reduce((sum, group) => sum + group.scenes.length, 0), [matches]);

  useEffect(() => {
    if (!tree.current) return;
    tree.current.scrollTop = 0;
    if (requestedPage === null) tree.current.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [page, requestedPage, locationRequest, current.sceneId]);

  function search(value: string) {
    setQuery(value);
    setCollapsed(new Set());
    setRequestedPage(value.trim() ? 0 : null);
  }

  function locate() {
    search("");
    setLocationRequest(n => n + 1);
  }

  function toggleChapter(id: string) {
    setRequestedPage(page);
    setCollapsed(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function select(id: string) {
    onClose?.();
    onSelect(id);
  }

  const content = <>
    <div className="pane-heading"><span>卷章与场景</span><span className="directory-total">{chapters.length} 章</span>
      {onClose && <button className="icon-button" aria-label="关闭写作目录" onClick={onClose}><X size={16} /></button>}
    </div>
    <label className="scene-search"><Search size={14} /><input data-autofocus aria-label="查找章节或场景" placeholder="章序、章名或场景名" value={query} onChange={event => search(event.target.value)} onKeyDown={event => {
      if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !query.trim()) return;
      const first = visibleRows.find(row => row.scene)?.scene;
      if (first) { event.preventDefault(); select(first.sceneId); }
    }} /></label>
    <div className="directory-status">
      <span role="status">{query.trim() ? `匹配 ${matches.length} 章 · ${matchCount} 场` : `共 ${scenes.length} 场`}</span>
      <button className="text-button" onClick={locate}><LocateFixed size={12} />定位当前场</button>
    </div>
    <div className="scene-tree" ref={tree}>
      {visibleRows.map(({ group, scene }, index) => (
        <Fragment key={scene ? `scene-${scene.sceneId}` : `chapter-${group.chapter.chapterId}`}>
          {visibleRows[index - 1]?.group !== group && <button className="chapter-row" onClick={() => toggleChapter(group.chapter.chapterId)} disabled={!group.scenes.length} aria-expanded={group.scenes.length ? !collapsed.has(group.chapter.chapterId) : undefined}>
            {collapsed.has(group.chapter.chapterId) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}<strong title={group.chapter.title}>{group.chapter.title}</strong><span>{group.scenes.length || "空章"}</span>
          </button>}
          {scene && <SceneButton scene={scene} selected={scene.sceneId === current.sceneId} currentWords={scene.sceneId === current.sceneId ? currentWords : 0} onSelect={select} />}
        </Fragment>
      ))}
      {!rows.length && <p className="quiet-empty">{query.trim() ? "没有匹配的章节或场景。" : "尚无章节。"}</p>}
    </div>
    {pageCount > 1 && <nav className="directory-pages" aria-label="目录分页">
      <button className="icon-button" disabled={page === 0} aria-label="目录上一页" onClick={() => setRequestedPage(page - 1)}><ChevronLeft size={14} /></button>
      <span aria-live="polite">{page + 1} / {pageCount}</span>
      <button className="icon-button" disabled={page + 1 === pageCount} aria-label="目录下一页" onClick={() => setRequestedPage(page + 1)}><ChevronRight size={14} /></button>
    </nav>}
  </>;

  return onClose ? <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="directory-dialog" ref={dialog} role="dialog" aria-modal="true" aria-label="写作目录">{content}</section>
  </div> : content;
}
