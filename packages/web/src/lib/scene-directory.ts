import type { Chapter, Scene } from "@nova-novel/shared";

export const DIRECTORY_PAGE_SIZE = 24;

export interface DirectoryChapter {
  chapter: Chapter;
  scenes: Scene[];
}

export function indexDirectory(chapters: Chapter[], scenes: Scene[]): DirectoryChapter[] {
  const groups: DirectoryChapter[] = [...chapters].sort((a, b) => a.order - b.order).map(chapter => ({ chapter, scenes: [] }));
  const byId = new Map(groups.map(group => [group.chapter.chapterId, group]));
  for (const scene of scenes) byId.get(scene.chapterId)?.scenes.push(scene);
  for (const group of groups) group.scenes.sort((a, b) => a.narrationOrder - b.narrationOrder);
  return groups;
}

function normalizeTitle(text: string): string {
  return text.normalize("NFKC").trim().toLowerCase();
}

/** Bare numbers and #N select an exact position, including when the chapter has a custom title. */
export function filterDirectory(groups: DirectoryChapter[], input: string): DirectoryChapter[] {
  const query = normalizeTitle(input);
  if (!query) return groups;
  const position = /^#?(\d+)$/.exec(query);
  if (position) return groups.filter(({ chapter }) => chapter.order === Number(position[1]));

  const numberedTitle = /^第\s*(\d+)\s*章$/.exec(query);
  if (numberedTitle) {
    const number = Number(numberedTitle[1]);
    const printed = groups.filter(({ chapter }) => {
      const printedNumber = /^第\s*(\d+)\s*章/.exec(normalizeTitle(chapter.title));
      return printedNumber && Number(printedNumber[1]) === number;
    });
    return printed.length ? printed : groups.filter(({ chapter }) => chapter.order === number);
  }

  return groups.flatMap(group => {
    if (normalizeTitle(group.chapter.title).includes(query)) return [group];
    const scenes = group.scenes.filter(scene => normalizeTitle(scene.title).includes(query));
    return scenes.length ? [{ chapter: group.chapter, scenes }] : [];
  });
}

export interface DirectoryRow {
  group: DirectoryChapter;
  scene?: Scene;
}

/** A collapsed or empty chapter occupies one entry. A long chapter can span multiple pages. */
export function directoryRows(groups: DirectoryChapter[], collapsed: ReadonlySet<string>): DirectoryRow[] {
  const rows: DirectoryRow[] = [];
  for (const group of groups) {
    if (!group.scenes.length || collapsed.has(group.chapter.chapterId)) rows.push({ group });
    else for (const scene of group.scenes) rows.push({ group, scene });
  }
  return rows;
}

export function currentDirectoryPage(rows: DirectoryRow[], scene: Scene): number {
  let index = rows.findIndex(row => row.scene?.sceneId === scene.sceneId);
  if (index < 0) index = rows.findIndex(row => row.group.chapter.chapterId === scene.chapterId);
  return Math.floor(Math.max(index, 0) / DIRECTORY_PAGE_SIZE);
}

/** Saves may clone unchanged scene objects when rebinding the base revision. */
export function createManuscriptCounter(count: (body: string) => number) {
  let previous = new Map<string, { body: string; words: number }>();
  return (scenes: Scene[]) => {
    const next = new Map<string, { body: string; words: number }>();
    let total = 0;
    for (const scene of scenes) {
      const cached = previous.get(scene.sceneId);
      const entry = cached?.body === scene.body ? cached : { body: scene.body, words: count(scene.body) };
      next.set(scene.sceneId, entry);
      total += entry.words;
    }
    previous = next;
    return total;
  };
}
