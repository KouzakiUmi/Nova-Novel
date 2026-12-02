import { useState } from "react";
import { countWords, type ImportedChapterDraft, type ManuscriptPreview } from "@nova-novel/shared";

function Pages({ page, count, label, onPage }: { page: number; count: number; label: string; onPage: (n: number) => void }) {
  if (count < 2) return null;
  return <nav className="directory-pages" aria-label={label}>
    <button className="text-button" disabled={!page} onClick={() => onPage(page - 1)}>上一页</button>
    <span>{page + 1} / {count}</span>
    <button className="text-button" disabled={page + 1 >= count} onClick={() => onPage(page + 1)}>下一页</button>
  </nav>;
}

function SceneList({ chapter }: { chapter: ImportedChapterDraft }) {
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState(false);
  return <details onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>查看本章 {chapter.scenes.length} 场</summary>
    {open && <><ul>{chapter.scenes.slice(page * 10, (page + 1) * 10).map((s, i) =>
      <li key={i}><span>{s.title}</span><small>{countWords(s.body).toLocaleString("zh-CN")} 字</small></li>
    )}</ul><Pages label="本章场景分页" page={page} count={Math.ceil(chapter.scenes.length / 10)} onPage={setPage} /></>}
  </details>;
}

export function ImportPreview({ preview, sizes, abnormalLimit, fileStructure, onRename }: { preview: ManuscriptPreview; sizes: number[]; abnormalLimit: number; fileStructure: boolean; onRename: (index: number, title: string) => void }) {
  const [requested, setPage] = useState(0);
  const count = Math.ceil(preview.chapterCount / 20);
  const page = Math.min(requested, Math.max(0, count - 1));
  return <>
    <div className="import-preview-summary"><strong>{preview.chapterCount} 章 · {preview.sceneCount} 场 · {preview.wordCount.toLocaleString("zh-CN")} 字</strong><span className="badge">{fileStructure ? "文件章节结构" : preview.aiUsed ? "AI 协助分章" : "本地规则分章"}</span></div>
    <ul className="import-chapter-list">{preview.chapters.slice(page * 20, (page + 1) * 20).map((chapter, i) => {
      const index = page * 20 + i;
      const words = sizes[index] ?? 0;
      return <li key={index} className={words > abnormalLimit ? "abnormal" : ""}>
        <div className="import-chapter-head"><input aria-label={`第 ${index + 1} 章标题`} value={chapter.title} maxLength={200} onChange={e => onRename(index, e.target.value)} /><span>{chapter.scenes.length} 场 · {words.toLocaleString("zh-CN")} 字</span></div>
        <SceneList chapter={chapter} />
      </li>;
    })}</ul>
    <Pages label="分章预览分页" page={page} count={count} onPage={setPage} />
  </>;
}
