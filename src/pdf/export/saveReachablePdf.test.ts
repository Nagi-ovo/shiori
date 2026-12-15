import { expect, test } from "bun:test";
import { PDFDocument, PDFName, PDFNumber, PDFStream } from "pdf-lib";
import { qpdfCheck, qpdfTest } from "../../test/qpdf";
import { saveReachablePdf } from "./saveReachablePdf";

// A classic trailer can retain the old object count after an edit removes
// the last indirect objects. A tolerant reload alone misses this warning.
for (const quality of ["original", "standard"]) {
  qpdfTest(`${quality} writes a clean cross-reference table after removing trailing objects`, async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    const { context } = doc;
    const gap = context.register(context.stream("discarded middle"));
    const content = context.stream("0 0 90 90 re S");
    const live = context.register(content);
    page.node.set(PDFName.of("Contents"), live);
    const tail = context.register(context.stream("discarded tail"));

    const bytes = await saveReachablePdf(doc, quality === "standard");
    const check = qpdfCheck(bytes);
    expect(check.code, check.stderr).toBe(0);
    const reopened = await PDFDocument.load(bytes);
    expect(reopened.getPage(0).node.get(PDFName.of("Contents"))).toBe(live);
    expect(reopened.context.lookup(live, PDFStream).getContents()).toEqual(content.getContents());
    expect(reopened.context.lookup(gap)).toBeUndefined();
    expect(reopened.context.lookup(tail)).toBeUndefined();
  });

  test(`${quality} keeps a missing rotation reference inert through later edits`, async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    page.node.set(PDFName.of("Rotate"), doc.context.nextRef());
    await saveReachablePdf(doc, quality === "standard");

    // A new duration must not fill the earlier unresolved rotation slot.
    page.node.set(PDFName.of("Dur"), doc.context.register(PDFNumber.of(90)));
    const bytes = await saveReachablePdf(doc, quality === "standard");
    const reopened = (await PDFDocument.load(bytes)).getPage(0);
    expect(reopened.node.lookup(PDFName.of("Dur"), PDFNumber).asNumber()).toBe(90);
    expect(reopened.getRotation().angle).toBe(0);
  });
}
