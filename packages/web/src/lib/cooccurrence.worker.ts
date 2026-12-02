import { cooccurrences, type AnalysisText } from "./paragraph-analysis";

self.onmessage = (event: MessageEvent<{ scenes: AnalysisText[]; terms: string[] }>) => {
  self.postMessage(cooccurrences(event.data.scenes, event.data.terms));
};
