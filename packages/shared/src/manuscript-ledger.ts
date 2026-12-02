export interface ManuscriptLedgerCitation {
  sceneId: string;
  sceneTitle: string;
  chapterId: string;
  chapterNumber: number;
  chapterTitle: string;
  blockId: string;
  quote: string;
  excerpt: string;
}

export interface ManuscriptRelation {
  factId: string;
  subjectId: string;
  subjectName: string;
  targetId: string;
  targetName: string;
  predicate: string;
  citation: ManuscriptLedgerCitation;
}

export interface ManuscriptLedgerEvent {
  eventId: string;
  subjectId: string;
  subjectName: string;
  kind: string;
  fromValue?: string;
  toValue?: string;
  storyTime?: string;
  citation: ManuscriptLedgerCitation;
}

export interface ManuscriptLedgerPage {
  projectId: string;
  revisionId: string;
  routeId: string;
  fromChapter: number;
  toChapter: number;
  kind: "relations" | "events";
  offset: number;
  total: number;
  nextOffset: number | null;
  authorSettingCount: number;
  relations: ManuscriptRelation[];
  events: ManuscriptLedgerEvent[];
}
