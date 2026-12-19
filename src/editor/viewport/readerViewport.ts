/** A mounted sheet in the specified reader. The same page can have a
 * thumbnail or sit in another open copy of the document. */
export function mountedPage({ root, pageId }: { root: ParentNode; pageId: string }) {
  for (const page of root.querySelectorAll<HTMLElement>("[data-shiori-page-id]")) {
    if (page.dataset.shioriPageId === pageId) return page;
  }
  return null;
}

/** Visible client coordinates. Keep the true scroll origin for callers
 * translating a destination back into a scroll offset. */
export function measureReaderViewport(scroller: HTMLElement | null) {
  const box = scroller?.getBoundingClientRect();
  const viewportTop = box?.top ?? 0;
  const left = box?.left ?? 0;
  const viewport = window.visualViewport;
  const visibleLeft = viewport?.offsetLeft ?? 0;
  const visibleTop = viewport?.offsetTop ?? 0;
  // clientWidth excludes the reserved scrollbar gutter.
  const width = scroller?.clientWidth || box?.width || window.innerWidth;
  const height = scroller?.clientHeight || box?.height || window.innerHeight;
  return {
    scroller, viewportTop,
    top: Math.max(visibleTop, viewportTop),
    left: Math.max(visibleLeft, left),
    right: Math.min(left + width, visibleLeft + (viewport?.width ?? window.innerWidth)),
    bottom: Math.min(viewportTop + height, visibleTop + (viewport?.height ?? window.innerHeight)),
  };
}
