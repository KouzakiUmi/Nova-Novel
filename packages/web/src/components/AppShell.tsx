import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Archive,
  BookOpenText,
  Check,
  ChevronDown,
  Clock3,
  Command,
  Focus,
  GitBranch,
  LoaderCircle,
  PenLine,
  Search,
  Settings2,
  X,
} from "lucide-react";
import type { WorkspaceSnapshot } from "@nova-novel/shared";
import { countWords } from "@nova-novel/shared";
import { IconConstellation, IconCore, IconFacet, IconFolio, IconLens, IconNote, IconOrbit, IconQuill, IconSpark, NovaMark, type IconProps } from "./icons";
import { useDialogKeyboard } from "./useDialogKeyboard";
import { createManuscriptCounter, filterDirectory, indexDirectory } from "../lib/scene-directory";

export type ViewId = "start" | "write" | "story" | "analysis" | "elements" | "context" | "notes" | "workflow" | "revisions" | "settings" | "notion";
export type SaveStatus = "saved" | "dirty" | "saving" | "error";

/** 日常创作直接可达；进阶工具默认收起，避免新用户面对一整排陌生入口。 */
const primaryViews: ViewId[] = ["start", "write", "story", "notes"];
const toolViews: ViewId[] = ["analysis", "elements", "context", "workflow", "revisions"];

const navigation: Array<{ id: ViewId; label: string; hint: string; icon: (props: IconProps) => React.ReactElement }> = [
  { id: "start", label: "创作起步", hint: "从一句话开始", icon: IconSpark },
  { id: "write", label: "写作", hint: "正文与场景", icon: IconQuill },
  { id: "story", label: "故事", hint: "剧情与时间线", icon: IconConstellation },
  { id: "notes", label: "便签", hint: "想法与笔记", icon: IconNote },
  { id: "analysis", label: "作品分析", hint: "篇幅、提及与原文引证", icon: IconLens },
  { id: "elements", label: "元素", hint: "人物、物品与规则", icon: IconFacet },
  { id: "context", label: "资料", hint: "证据与检索", icon: IconLens },
  { id: "workflow", label: "工作流", hint: "编排与运行", icon: IconOrbit },
  { id: "revisions", label: "修订", hint: "版本与恢复", icon: IconFolio },
  { id: "settings", label: "模型与服务", hint: "Provider、模型与任务分配", icon: IconCore },
  { id: "notion", label: "Notion 笔记", hint: "外部笔记 Copilot", icon: IconNote },
];

interface AppShellProps {
  snapshot: WorkspaceSnapshot;
  view: ViewId;
  onViewChange: (view: ViewId) => void;
  focusMode: boolean;
  onFocusMode: () => void;
  onOpenStart: () => void;
  onOpenScene: (sceneId: string) => void;
  onOpenElement: (entityId: string) => void;
  onProjectChange: (projectId: string) => Promise<void>;
  onManageProjects: () => void;
  saveStatus: SaveStatus;
  children: ReactNode;
}

export function AppShell({ snapshot, view, onViewChange, focusMode, onFocusMode, onOpenStart, onOpenScene, onOpenElement, onProjectChange, onManageProjects, saveStatus, children }: AppShellProps) {
  const [commandOpen, setCommandOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      // 组合输入期间的 Escape 用于取消候选，不应关闭面板或触发快捷键。
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        if (document.querySelector('[aria-modal="true"]:not(.command-palette)')) return;
        event.preventDefault();
        setCommandOpen((open) => !open);
      }
      if (event.key === "Escape") setCommandOpen(false);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  const project = snapshot.activeProject;
  const totalWords = useMemo(() => createManuscriptCounter(countWords), []);
  const words = useMemo(() => totalWords(snapshot.scenes), [totalWords, snapshot.scenes]);
  const activeBranch = snapshot.branches.find((branch) => branch.branchId === project.activeBranchId);
  const activeRevision = snapshot.revisions.find((revision) => revision.revisionId === activeBranch?.headRevisionId)
    ?? snapshot.revisions.at(-1);

  return (
    <div className={`app-shell ${focusMode ? "is-focus" : ""}`}>
      <aside className="app-rail">
        <button className="brand" onClick={onOpenStart} aria-label="Nova Novel 首页">
          <NovaMark size={34} />
          <span><strong>Nova Novel</strong><small>STORIES THAT IGNITE</small></span>
        </button>

        <div className="project-switcher-row"><label className="project-switcher">
          <span className="project-cover" aria-hidden="true">{project.title.trim().slice(0, 1) || "N"}</span>
          <span><small>当前作品</small><select aria-label="切换作品" value={project.projectId} onChange={(event) => void onProjectChange(event.target.value)}>{snapshot.projects.map((item) => <option key={item.projectId} value={item.projectId}>{item.title}</option>)}</select></span>
          <ChevronDown size={13} aria-hidden="true" />
        </label><button className="icon-button" aria-label="管理作品" title="管理作品" onClick={onManageProjects}><Settings2 size={14} /></button></div>

        <nav className="primary-nav" aria-label="作品功能">
          <p className="nav-section-label">创作</p>
          {navigation.filter((item) => primaryViews.includes(item.id)).map((item) => (
            <NavButton key={item.id} item={item} active={view === item.id} onClick={() => onViewChange(item.id)} />
          ))}
          <button
            className={`nav-section-toggle ${toolsOpen || toolViews.includes(view) ? "open" : ""}`}
            aria-expanded={toolsOpen || toolViews.includes(view)}
            onClick={() => setToolsOpen((open) => !open)}
          >
            <span className="nav-section-label">创作工具</span>
            <ChevronDown size={13} aria-hidden="true" />
          </button>
          <div className={`nav-tools ${toolsOpen || toolViews.includes(view) ? "open" : ""}`}>
            {navigation.filter((item) => toolViews.includes(item.id)).map((item) => (
              <NavButton key={item.id} item={item} active={view === item.id} onClick={() => onViewChange(item.id)} />
            ))}
          </div>
        </nav>

        <div className="rail-bottom">
          <NavButton item={navigation.find(item => item.id === "notion")!} active={view === "notion"} onClick={() => onViewChange("notion")} />
          <button className={`local-status ${view === "settings" ? "active" : ""}`} onClick={() => onViewChange("settings")} title="管理模型与服务">
            <span className={`status-dot ${snapshot.connection.state === "connected" ? "online" : ""}`} />
            <span><strong>{snapshot.connection.state === "connected" ? "AI 搭档已就绪" : "尚未接入模型"}</strong><small>{snapshot.connection.state === "connected" ? "模型与服务 · 已配置" : "写作与保存不受影响"}</small></span>
            <Settings2 size={15} aria-hidden="true" />
          </button>
          <p className="rail-footnote">故事留在你的设备上</p>
        </div>
      </aside>

      <div className="app-stage">
        <header className="topbar">
          <div className="breadcrumbs">
            <BookOpenText size={16} aria-hidden="true" />
            <span>{project.title}</span>
            <span className="breadcrumb-separator">/</span>
            <strong>{navigation.find((item) => item.id === view)?.label}</strong>
          </div>
          <div className="topbar-actions">
            <button className="search-trigger" aria-label="搜索作品" onClick={() => setCommandOpen(true)}><Search size={15} /><span>搜索作品</span><kbd><Command size={11} /> K</kbd></button>
            <span className={`save-state ${saveStatus}`}>{saveStatus === "saving" ? <LoaderCircle size={14} className="spin" /> : saveStatus === "saved" ? <Check size={14} /> : <Clock3 size={14} />}{saveStatus === "saved" ? "已保存到本机" : saveStatus === "saving" ? "正在保存" : saveStatus === "error" ? "保存未完成" : "有未保存的修改"}</span>
            <span className="branch-button" title="当前写作分支"><GitBranch size={14} />{activeBranch?.name ?? "主稿"}</span>
            <button className={`icon-button ${focusMode ? "active" : ""}`} onClick={onFocusMode} aria-label="切换专注模式" title="专注模式"><Focus size={17} /></button>
          </div>
        </header>
        <div className="view-container">{children}</div>
        <footer className="statusbar">
          <span>{snapshot.scenes.length} 个场景</span>
          <span>{words.toLocaleString("zh-CN")} 字</span>
          <span className="statusbar-spacer" />
          <span><Archive size={12} />{activeRevision?.name ?? "自动恢复点"}</span>
        </footer>
      </div>

      {commandOpen && <WorkspaceSearch key={project.projectId} snapshot={snapshot} onViewChange={onViewChange} onOpenScene={onOpenScene} onOpenElement={onOpenElement} onClose={() => setCommandOpen(false)} />}
    </div>
  );
}

function SearchGroup<T>({ title, items, render }: { title: string; items: T[]; render: (item: T) => ReactNode }) {
  const [page, setPage] = useState(0);
  if (!items.length) return null;
  const pageCount = Math.ceil(items.length / 4);
  const current = Math.min(page, pageCount - 1);
  return <section>
    <p className="command-label">{title} · {items.length}</p>
    {items.slice(current * 4, (current + 1) * 4).map(render)}
    {pageCount > 1 && <nav className="directory-pages" aria-label={`${title}搜索结果分页`}>
      <button className="text-button" aria-label={`${title}上一页`} disabled={current === 0} onClick={() => setPage(current - 1)}>上一页</button>
      <span aria-live="polite">{current + 1} / {pageCount}</span>
      <button className="text-button" aria-label={`${title}下一页`} disabled={current + 1 === pageCount} onClick={() => setPage(current + 1)}>下一页</button>
    </nav>}
  </section>;
}

type SearchProps = Pick<AppShellProps, "snapshot" | "onViewChange" | "onOpenScene" | "onOpenElement"> & { onClose: () => void };

function WorkspaceSearch({ snapshot, onViewChange, onOpenScene, onOpenElement, onClose }: SearchProps) {
  const [query, setQuery] = useState("");
  const dialog = useRef<HTMLElement>(null);
  useDialogKeyboard(dialog, onClose);
  const directory = useMemo(() => indexDirectory(snapshot.chapters, snapshot.scenes), [snapshot.chapters, snapshot.scenes]);
  const scenes = useMemo(() => filterDirectory(directory, query).flatMap(({ chapter, scenes }) => scenes.map(scene => ({ chapter, scene }))), [directory, query]);
  const text = query.normalize("NFKC").trim().toLowerCase();
  const views = navigation.filter(item => `${item.label}${item.hint}`.includes(text));
  const elements = snapshot.elements.filter(item => [item.name, ...item.aliases, item.summary].some(value => value.normalize("NFKC").toLowerCase().includes(text)));
  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialog} className="command-palette" role="dialog" aria-modal="true" aria-label="搜索与跳转" onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const results = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".command-result")];
      const index = results.findIndex(button => button === event.target);
      const next = index < 0 ? (event.key === "ArrowDown" ? 0 : results.length - 1) : index + (event.key === "ArrowDown" ? 1 : -1);
      const target = results[Math.min(results.length - 1, Math.max(0, next))];
      if (target) { event.preventDefault(); target.focus(); }
    }}>
      <div className="command-input"><Search size={18} /><input data-autofocus aria-label="搜索作品内容或功能" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
          event.preventDefault();
          dialog.current?.querySelector<HTMLButtonElement>(".command-result")?.click();
        }
      }} placeholder="输入章序、章名、场景、元素或功能…" /><button className="icon-button" onClick={onClose} aria-label="关闭"><X size={17} /></button></div>
      {views.length > 0 && <p className="command-label">快速前往</p>}
      {views.map(item => <button key={item.id} className="command-result" onClick={() => { onViewChange(item.id); onClose(); }}><item.icon size={18} /><span><strong>{item.label}</strong><small>{item.hint}</small></span><kbd>↵</kbd></button>)}
      <SearchGroup key={`scenes-${text}`} title="场景" items={scenes} render={({ chapter, scene }) =>
        <button key={scene.sceneId} className="command-result" onClick={() => { onOpenScene(scene.sceneId); onClose(); }}>
          <PenLine size={17} /><span><strong>{scene.title}</strong><small>#{chapter.order} {chapter.title} · 场景 {scene.narrationOrder}</small></span><span>场景</span>
        </button>
      } />
      <SearchGroup key={`elements-${text}`} title="元素" items={elements} render={element =>
        <button key={element.entityId} className="command-result" onClick={() => { onOpenElement(element.entityId); onClose(); }}>
          <IconFacet size={17} /><span><strong>{element.name}</strong><small>{element.summary || "未写简介"}</small></span><span>元素</span>
        </button>
      } />
      {!views.length && !scenes.length && !elements.length && <p className="quiet-empty" role="status">没有匹配结果，可以换个章名、场景名或人物别名。</p>}
    </section>
  </div>;
}

function NavButton({ item, active, onClick }: { item: (typeof navigation)[number]; active: boolean; onClick: () => void }) {
  return (
    <button className={`nav-button ${active ? "active" : ""}`} onClick={onClick} aria-current={active ? "page" : undefined} title={item.hint}>
      <item.icon size={19} /><span>{item.label}</span>{active && <i aria-hidden="true" />}
    </button>
  );
}
