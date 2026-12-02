import type { Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { naturalParagraphs } from "./paragraph-analysis";

export interface Passage { quote: string; blockId?: string; paragraphInBlock?: number }

export interface WritingLocation {
  projectId: string;
  sceneId: string;
  body: string;
  anchor: number;
  head: number;
  scrollTop: number;
}

/** The editor selection can point backwards. Restore both ends only in the same text. */
export function restoreWritingLocation(editor: Editor, paper: HTMLElement, origin: WritingLocation): boolean {
  const { doc, tr, selection } = editor.state;
  const same = editor.getText({ blockSeparator: "\n\n" }) === origin.body &&
    [origin.anchor, origin.head].every(pos => pos >= 1 && pos < doc.content.size && doc.resolve(pos).parent.inlineContent);
  if (same) editor.view.dispatch(tr.setSelection(TextSelection.create(doc, origin.anchor, origin.head)));
  else if (!selection.empty) editor.view.dispatch(tr.setSelection(TextSelection.near(selection.$head)));
  editor.view.focus();
  paper.scrollTop = origin.scrollTop;
  return same;
}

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
    const part = passage.paragraphInBlock === undefined ? { text, offset: 0 } : naturalParagraphs(text)[passage.paragraphInBlock];
    if (!part) return;
    const offset = part.text.indexOf(passage.quote);
    if (offset >= 0) {
      const from = pos + 1 + part.offset + offset;
      range = { from, to: from + passage.quote.length };
    }
  });
  if (!range) return false;
  return editor.chain().focus().setTextSelection(range).scrollIntoView().run();
}
