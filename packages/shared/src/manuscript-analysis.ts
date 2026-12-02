export interface ManuscriptCounts {
  sceneCount: number;
  wordCount: number;
  mentionSceneCount: number;
  citedSceneCount: number;
  citedParagraphCount: number;
}

export interface ManuscriptBin extends ManuscriptCounts {
  fromChapter: number;
  toChapter: number;
  firstTitle: string;
  lastTitle: string;
}

export interface ManuscriptAnalysisScene {
  sceneId: string;
  title: string;
  wordCount: number;
  preview: string;
  mention?: { name: string; excerpt: string; quote: string; blockId: string };
  citation?: { count: number; excerpt: string; quote: string; blockId: string };
}

export interface ManuscriptAnalysis {
  projectId: string;
  routeId: string;
  revisionId: string;
  totalChapters: number;
  fromChapter: number;
  toChapter: number;
  totals: ManuscriptCounts;
  bins: ManuscriptBin[];
  match: { terms: string[]; ambiguousTerms: string[] };
  /** Author settings have no required scene anchor; this count covers the selected route. */
  authorSettingCount: number;
  detail?: {
    chapterId: string;
    chapterNumber: number;
    chapterTitle: string;
    totalScenes: number;
    offset: number;
    nextOffset: number | null;
    scenes: ManuscriptAnalysisScene[];
  };
}
