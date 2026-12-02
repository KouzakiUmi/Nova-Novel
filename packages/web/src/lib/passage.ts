import type { Editor } from "@tiptap/react";

export interface Passage { quote: string; blockId?: string }

/** Follow the stored paragraph anchor against the actual editor, including unsaved drafts. */
export function selectPassage(editor: Editor, sceneId: string, passage: Passage): boolean {
  if (!passage.quote) return false;
  let block = 0;
  let range: { from: number; to: number } | undefined;
  editor.state.doc.forEach((node, pos) => {
    if (range) return;
    const text = node.textBetween(0, node.content.size, "", "\n");
    if (!text.trim()) return;
    block++;
    if (passage.blockId && passage.blockId !== `${sceneId}_b${block}`) return;
    const offset = text.indexOf(passage.quote);
    if (offset >= 0) range = { from: pos + 1 + offset, to: pos + 1 + offset + passage.quote.length };
  });
  if (!range) return false;
  return editor.chain().focus().setTextSelection(range).scrollIntoView().run();
}
