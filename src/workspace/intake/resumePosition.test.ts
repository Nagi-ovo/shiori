import "../../test/buildGlobals";
import { describe, expect, test } from "bun:test";
import type { PageModel } from "../../pdf/model/types";
import { defaultPdfView } from "../pdfView";
import { openPdf } from "./openPdf";
import { fakePorts, pdf, workspace } from "./testing";

describe("resuming a recently opened PDF", () => {
  test("a stale Home entry for the same web handle sees a newer return to the cover", async () => {
    const store = workspace();
    const { ports } = fakePorts(store);
    const { name, size, bytes } = pdf("report.pdf");
    const webFileHandleId = "report";
    ports.recents.lastPage = (key) => key === webFileHandleId ? 0 : undefined;
    await openPdf({
      name, size, bytes, webFileHandleId,
      replaceRecentEntry: { name, size, pages: 2, savedAt: 1, webFileHandleId, lastViewedPageIndex: 1 },
    }, {}, ports);
    expect(store.getState().tabs[0]?.pdfView?.pageIndex).toBe(0);
  });

  test("an uncached upload never inherits the page of a same-named file", async () => {
    const store = workspace();
    const { ports } = fakePorts(store);
    const { name, size, bytes } = pdf("report.pdf");
    ports.sources.ensure = async (payload) => payload;
    ports.recents.lastPage = (key) => key === name ? 1 : undefined;
    await openPdf({ name, size, bytes }, {}, ports);
    expect(store.getState().tabs[0]?.pdfView?.pageIndex).toBe(0);
  });
});

// The file has two physical pages. The saved draft shows the second one
// first, followed by a blank, the cover, and a copy of the second page.
function page(id: string, sourceIndex: number): PageModel {
  return {
    id, sourceIndex, widthPt: 612, heightPt: 792, rotation: 0,
    ...(sourceIndex < 0 ? { blank: true } : {}),
  };
}

async function resume(recent?: number, explicit?: number) {
  const store = workspace();
  const { ports, editors } = fakePorts(store);
  const file = pdf("draft.pdf");
  ports.drafts.get = async (id) => ({
    id,
    fileName: file.name,
    fileSize: file.size,
    pdfBytes: file.bytes,
    model: {
      pages: [page("intro", 1), page("notes", -1), page("cover", 0), page("copy", 1)],
      overlays: [],
    },
    createdAt: 1,
    lastTouched: 2,
    history: [],
    completedLiveOperationIds: [],
  });
  ports.recents.lastPage = () => recent;
  const options = explicit === undefined
    ? {}
    : { pdfView: { ...defaultPdfView(), pageIndex: explicit } };
  await openPdf(file, options, ports);
  const [tab] = store.getState().tabs;
  const editor = tab && editors.get(tab.id)?.getState();
  if (!editor || !tab.restoredDraft) throw new Error("Expected a restored draft");
  return { selected: editor.activePageId, index: tab.pdfView?.pageIndex };
}

describe("resuming a PDF with an edited page order", () => {
  test("a blank inserted between pages can be resumed", async () => {
    expect(await resume(1)).toEqual({ selected: "notes", index: 1 });
  });

  test("the second occurrence of a copied page stays selected", async () => {
    expect(await resume(3)).toEqual({ selected: "copy", index: 3 });
  });

  test("an explicit workspace position wins, including the first logical page", async () => {
    expect(await resume(3, 0)).toEqual({ selected: "intro", index: 0 });
    expect(await resume(1, 2)).toEqual({ selected: "cover", index: 2 });
  });

  test("a missing or invalid position opens the start of the draft", async () => {
    expect(await resume()).toEqual({ selected: "intro", index: 0 });
    expect(await resume(40)).toEqual({ selected: "intro", index: 0 });
  });
});
