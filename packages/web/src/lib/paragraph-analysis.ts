import { countWords } from "@nova-novel/shared";

export function paragraphs(body: string) {
  return body.split(/\n{2,}/).map(text => text.trim()).filter(Boolean);
}

export function paragraphDistribution(body: string) {
  const blocks = paragraphs(body);
  const size = Math.max(1, Math.ceil(blocks.length / 32));
  const bins = [];
  for (let first = 0; first < blocks.length; first += size) {
    const end = Math.min(first + size, blocks.length);
    let words = 0;
    for (let index = first; index < end; index++) words += countWords(blocks[index]!);
    bins.push({ first, end, average: Math.round(words / (end - first)) });
  }
  return { blocks, bins };
}

export interface AnalysisText { sceneId: string; title: string; chapter: number; body: string }
interface PairExample { sceneId: string; title: string; chapter: number; blockId: string; quote: string }
export interface TermPair { left: number; right: number; count: number; examples: PairExample[] }
export interface Cooccurrence { terms: string[]; pairs: TermPair[]; paragraphs: number }

export function cooccurrences(scenes: AnalysisText[], terms: string[]): Cooccurrence {
  const pairs: TermPair[] = [];
  for (let left = 0; left < terms.length; left++) {
    for (let right = left; right < terms.length; right++) pairs.push({ left, right, count: 0, examples: [] });
  }
  let total = 0;
  for (const scene of scenes) {
    const blocks = paragraphs(scene.body);
    total += blocks.length;
    blocks.forEach((block, index) => {
      const positions = terms.map(term => block.indexOf(term));
      for (const pair of pairs) {
        const a = positions[pair.left]!, b = positions[pair.right]!;
        if (a < 0 || b < 0) continue;
        pair.count++;
        if (pair.examples.length === 5) continue;
        const start = Math.max(0, Math.min(a, b) - 20);
        pair.examples.push({ sceneId: scene.sceneId, title: scene.title, chapter: scene.chapter,
          blockId: scene.sceneId + "_b" + (index + 1), quote: block.slice(start, start + 120) });
      }
    });
  }
  return { terms, pairs, paragraphs: total };
}
