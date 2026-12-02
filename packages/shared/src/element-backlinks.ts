export interface ElementBacklink {
  sceneId: string;
  sceneTitle: string;
  chapterTitle: string;
  /** One representative excerpt per scene. Citations and literal matches can be in different paragraphs. */
  citation?: { excerpt: string; quote: string; blockId: string; paragraph: number; count: number };
  mention?: { excerpt: string; name: string };
}

export interface ElementBacklinkPage {
  revisionId: string;
  links: ElementBacklink[];
  nextCursor: number | null;
}
