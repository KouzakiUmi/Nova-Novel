import type { ExtractedLedgerBundle } from "./index.js";

export type IngestStatus = "running" | "paused" | "review" | "done" | "discarded";
export interface IngestSummary {
  runId: string;
  projectId: string;
  branchId: string;
  title: string;
  status: IngestStatus;
  total: number;
  extracted: number;
  reviewed: number;
  pendingReview: number;
  failed: number;
  active: boolean;
  firstFailure?: { sceneId: string; title: string; error: string };
}
export interface IngestReviewScene {
  sceneId: string;
  title: string;
  bundle: ExtractedLedgerBundle;
}
