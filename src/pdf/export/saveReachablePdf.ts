import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFStream,
  PDFStreamWriter,
  PDFWriter,
  type PDFDocument,
  type PDFObject,
} from "pdf-lib";

const OBJECTS_PER_TICK = 50;

// pdf-lib uses the allocator's high-water mark for a classic trailer. After
// pruning, /Size must follow the last object actually written. Leave the
// allocator alone so later edits cannot reuse a dangling reference.
class ReachablePdfWriter extends PDFWriter {
  readonly #size: PDFNumber;

  constructor({ context, highest }: { context: PDFDocument["context"]; highest: number }) {
    super(context, OBJECTS_PER_TICK);
    this.#size = PDFNumber.of(highest + 1);
  }

  protected override createTrailerDict(): PDFDict {
    const trailer = super.createTrailerDict();
    trailer.set(PDFName.of("Size"), this.#size);
    return trailer;
  }
}

/** Save only the objects reachable after rewriting source content. */
export async function saveReachablePdf(
  document: PDFDocument,
  useObjectStreams: boolean,
): Promise<Uint8Array> {
  // Rebuild has installed the pages and copied form appearances as raw PDF
  // objects. It never opens getForm(), so PDFDocument.save() would find no
  // cached form to update. Flush lazy embeds before marking, then use the
  // same writers and yield interval as PDFDocument.save().
  await document.flush();
  const { context } = document;
  const pending = Object.values(context.trailerInfo).filter(
    (object): object is PDFObject => object !== undefined,
  );
  const seen = new Set<PDFObject>();

  while (pending.length > 0) {
    const object = pending.pop()!;
    if (seen.has(object)) continue;
    seen.add(object);

    if (object instanceof PDFRef) {
      const target = context.lookup(object);
      if (target) pending.push(target);
    } else if (object instanceof PDFStream) {
      // The writers replace /Length with a direct number. Apply that change
      // now so a former indirect length does not keep an object alive.
      object.updateDict();
      pending.push(object.dict);
    } else if (object instanceof PDFDict) {
      for (const [, value] of object.entries()) pending.push(value);
    } else if (object instanceof PDFArray) {
      for (const value of object.asArray()) pending.push(value);
    }
  }

  let highest = 0;
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!seen.has(ref)) context.delete(ref);
    else highest = Math.max(highest, ref.objectNumber);
  }

  // The stream writer adds its own indirect objects and accounts for them.
  const writer = useObjectStreams
    ? PDFStreamWriter.forContext(context, OBJECTS_PER_TICK)
    : new ReachablePdfWriter({ context, highest });
  return writer.serializeToBuffer();
}
