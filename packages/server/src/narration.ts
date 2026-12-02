import type { RevisionManifest } from "./domain.js";

const recent = new WeakMap<object, { revisionId: string; orders: ReadonlyMap<string, number> | null }>();

/** Earlier versions numbered a moved scene inside its chapter. Interpret that stored
 * position using the same chapter/scene ordering as the manuscript directory. */
export function orderManuscript(manifest: Pick<RevisionManifest, "scenes" | "chapters">, renumber = false): void {
  const chapterOrder = new Map([...manifest.chapters].sort((a, b) => a.order - b.order).map((chapter, index) => [chapter.chapterId, index]));
  manifest.scenes.sort((a, b) => (chapterOrder.get(a.chapterId) ?? Infinity) - (chapterOrder.get(b.chapterId) ?? Infinity) || a.narrationOrder - b.narrationOrder);
  let previous = 0;
  for (const scene of manifest.scenes) {
    if (!(scene.narrationOrder > previous)) renumber = true;
    previous = scene.narrationOrder;
  }
  if (renumber) manifest.scenes.forEach((scene, index) => { scene.narrationOrder = index + 1; });
}

/** The store and knowledge service share a connection. Reuse its last immutable
 * revision's coordinates without retaining manuscript text or deserializing it twice. */
export function revisionNarration(connection: object, revisionId: string, read: () => RevisionManifest | undefined): ReadonlyMap<string, number> | null {
  const previous = recent.get(connection);
  if (previous?.revisionId === revisionId) return previous.orders;
  const manifest = read();
  const orders = manifest ? new Map(manifest.scenes.map(scene => [scene.sceneId, scene.narrationOrder])) : null;
  recent.set(connection, { revisionId, orders });
  return orders;
}
