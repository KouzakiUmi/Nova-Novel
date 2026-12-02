import { countWords } from "@nova-novel/shared";

/** Character positions in this block, including any original leading whitespace. */
export function naturalParagraphs(block: string) {
  const parts = block.split(/(\r?\n(?:[^\S\r\n]*\r?\n)+)/);
  const result: { text: string; offset: number }[] = [];
  let offset = 0;
  for (let index = 0; index < parts.length; index += 2) {
    const segment = parts[index]!;
    const trimmed = segment.trimStart();
    const text = trimmed.trimEnd();
    if (text) result.push({ text, offset: offset + segment.length - trimmed.length });
    offset += segment.length + (parts[index + 1]?.length ?? 0);
  }
  return result;
}

function paragraphs(body: string) {
  const result: { text: string; blockNumber: number; paragraphInBlock: number }[] = [];
  let blockNumber = 0;
  // Frozen evidence and existing editor paragraphs use consecutive LF characters.
  for (const block of body.split(/\n{2,}/)) {
    if (!block.trim()) continue;
    blockNumber++;
    naturalParagraphs(block).forEach(({ text }, paragraphInBlock) => result.push({ text, blockNumber, paragraphInBlock }));
  }
  return result;
}

export function paragraphDistribution(body: string) {
  const blocks = paragraphs(body);
  const size = Math.max(1, Math.ceil(blocks.length / 32));
  const bins = [];
  for (let first = 0; first < blocks.length; first += size) {
    const end = Math.min(first + size, blocks.length);
    let words = 0;
    for (let index = first; index < end; index++) words += countWords(blocks[index]!.text);
    bins.push({ first, end, average: Math.round(words / (end - first)) });
  }
  return { blocks, bins };
}

export interface AnalysisText { sceneId: string; title: string; chapter: number; body: string }
interface PairExample { sceneId: string; title: string; chapter: number; paragraph: number; paragraphInBlock: number; blockId: string; quote: string }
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
    blocks.forEach(({ text, blockNumber, paragraphInBlock }, index) => {
      const positions = terms.map(term => text.indexOf(term));
      for (const pair of pairs) {
        const a = positions[pair.left]!, b = positions[pair.right]!;
        if (a < 0 || b < 0) continue;
        pair.count++;
        if (pair.examples.length === 5) continue;
        const start = Math.max(0, Math.min(a, b) - 20);
        pair.examples.push({ sceneId: scene.sceneId, title: scene.title, chapter: scene.chapter,
          paragraph: index + 1, paragraphInBlock, blockId: scene.sceneId + "_b" + blockNumber, quote: text.slice(start, start + 120) });
      }
    });
  }
  return { terms, pairs, paragraphs: total };
}
