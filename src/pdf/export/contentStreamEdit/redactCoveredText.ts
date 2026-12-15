// Page-level entry of the glyph-removal pass: decode + coalesce the page's
// /Contents, walk it, excise glyphs fully covered by a contentText edit, and
// swap in the rewritten stream.
//
// Best-effort by contract: ANY failure — unsupported filter, parse error,
// unmodelable construct, missing resources — reports every cover rect dirty
// and leaves the page exactly as it was, so the export falls back to today's
// cover-and-redraw output. Never throws.
//
// Sharing safety: nothing is mutated in place. The rewritten bytes go into a
// NEW stream object referenced from THIS page's dict, so duplicates of the
// same source page (which share copied stream objects) are unaffected; a
// sanitized named property list goes into a page-local copy of /Resources.
//
// Known v1 limit: text inside Form XObjects is not walked, so it stays
// covered-but-present. Recursing with copy-on-write is the planned follow-up
// (docs/PLAN-CONTENT-STREAM-TEXT-REMOVAL-2026-07.md).

import {
  decodePDFRawStream,
  type PDFContext,
  PDFArray,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  type PDFPage,
} from "pdf-lib";
import type { PdfRect } from "../../model/types";
import type { GlyphPlacement, InlineImageUse, XObjectUse } from "./textState";
import type { RectFontAttribution, RenameProperties } from "./removeGlyphs";
import { coalesceContentStreams, tokenizeContentStream } from "./tokenizer";
import { walkTextPlacements } from "./textState";
import { type3RemovalInfo } from "./type3Removal";
import { contentFontInfo } from "./glyphWidths";
import { quadIntersectsRect, removeCoveredGlyphs } from "./removeGlyphs";

type Matrix = [number, number, number, number, number, number];

export type RedactionReport = {
  removedCount: number;
  cleanRects: boolean[];
  // Per-rect: which /Font resource the removed glyphs came from. "none" /
  // "mixed" (and every failure path) mean the export cannot redraw that
  // rect's replacement with the source font.
  rectFonts: RectFontAttribution[];
};

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function decodeStream(stream: PDFRawStream): Uint8Array {
  return stream.dict.has(PDFName.of("Filter"))
    ? decodePDFRawStream(stream).decode()
    : stream.getContents();
}

function dirtyReport(coverRects: PdfRect[]): RedactionReport {
  return {
    removedCount: 0,
    cleanRects: coverRects.map(() => false),
    rectFonts: coverRects.map(() => ({ kind: "none" })),
  };
}

function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function applyMatrix(
  m: Matrix,
  p: { x: number; y: number },
): { x: number; y: number } {
  return {
    x: m[0] * p.x + m[2] * p.y + m[4],
    y: m[1] * p.x + m[3] * p.y + m[5],
  };
}

function numberAt(array: PDFArray, index: number): number | null {
  const value = array.lookupMaybe(index, PDFNumber)?.asNumber();
  return value !== undefined && Number.isFinite(value) ? value : null;
}

function matrixFromArray(array: PDFArray | undefined): Matrix | null {
  if (!array) return IDENTITY;
  if (array.size() !== 6) return null;
  const values = Array.from({ length: 6 }, (_, index) => numberAt(array, index));
  return values.every((value) => value !== null) ? (values as Matrix) : null;
}

function boxQuad(
  llx: number,
  lly: number,
  urx: number,
  ury: number,
  matrix: Matrix,
): GlyphPlacement["quad"] {
  return [
    applyMatrix(matrix, { x: llx, y: lly }),
    applyMatrix(matrix, { x: urx, y: lly }),
    applyMatrix(matrix, { x: urx, y: ury }),
    applyMatrix(matrix, { x: llx, y: ury }),
  ];
}

function formXObjectQuad(
  stream: PDFStream,
  ctm: Matrix,
): GlyphPlacement["quad"] | null {
  const bbox = stream.dict.lookupMaybe(PDFName.of("BBox"), PDFArray);
  if (!bbox || bbox.size() !== 4) return null;
  const matrix = matrixFromArray(
    stream.dict.lookupMaybe(PDFName.of("Matrix"), PDFArray),
  );
  const llx = numberAt(bbox, 0);
  const lly = numberAt(bbox, 1);
  const urx = numberAt(bbox, 2);
  const ury = numberAt(bbox, 3);
  if (
    matrix === null ||
    llx === null ||
    lly === null ||
    urx === null ||
    ury === null
  ) {
    return null;
  }
  return boxQuad(llx, lly, urx, ury, multiply(matrix, ctm));
}

function xObjectQuad(
  use: XObjectUse,
  xObjectDict: PDFDict | undefined,
): GlyphPlacement["quad"] | null {
  if (!xObjectDict || !use.ctm.every((value) => Number.isFinite(value))) {
    return null;
  }
  const stream = xObjectDict.lookupMaybe(PDFName.of(use.name), PDFStream);
  if (!stream) return null;

  const subtype = stream.dict
    .lookupMaybe(PDFName.of("Subtype"), PDFName)
    ?.decodeText();
  const ctm = use.ctm as Matrix;
  if (subtype === "Form") return formXObjectQuad(stream, ctm);
  if (subtype === "Image") return boxQuad(0, 0, 1, 1, ctm);
  return null;
}

function inlineImageQuad(use: InlineImageUse): GlyphPlacement["quad"] | null {
  if (!use.ctm.every((value) => Number.isFinite(value))) return null;
  return boxQuad(0, 0, 1, 1, use.ctm as Matrix);
}

// Images and forms may carry the very pixels of the text being replaced (a
// scan under invisible OCR text), so any rect they touch keeps its cover.
function applyXObjectDirtiness(
  cleanRects: boolean[],
  coverRects: PdfRect[],
  xobjects: XObjectUse[],
  inlineImages: InlineImageUse[],
  xObjectDict: PDFDict | undefined,
): void {
  const quads = [
    ...xobjects.map((use) => xObjectQuad(use, xObjectDict)),
    ...inlineImages.map(inlineImageQuad),
  ];
  for (const quad of quads) {
    if (!quad) {
      cleanRects.fill(false);
      return;
    }
    for (let rectIndex = 0; rectIndex < coverRects.length; rectIndex += 1) {
      if (!cleanRects[rectIndex]) continue;
      if (quadIntersectsRect(quad, coverRects[rectIndex]!)) {
        cleanRects[rectIndex] = false;
      }
    }
  }
}

const ALT_TEXT_KEYS = [
  PDFName.of("ActualText"),
  PDFName.of("Alt"),
  PDFName.of("E"),
];

// Named property lists (BDC /Tag /Name) live in /Properties and may be
// shared with spans and pages this edit does not touch, so a list holding
// alternate text is never edited. The span gets a copy without it (indirect
// values such as /OC kept), filed under a fresh name in a page-local copy
// of the resources, which install() puts on the page.
function namedPropertiesSanitizer(
  resources: PDFDict | undefined,
  context: PDFContext,
): { rename: RenameProperties; install: (node: PDFPage["node"]) => void } {
  const properties = resources?.lookupMaybe(PDFName.of("Properties"), PDFDict);
  const renamed = new Map<string, string>();
  let local: PDFDict | null = null;
  const rename = (name: string): string | null => {
    const known = renamed.get(name);
    if (known !== undefined) return known;
    const list = properties?.lookupMaybe(PDFName.of(name), PDFDict);
    if (!properties || !list || !ALT_TEXT_KEYS.some((key) => list.has(key))) {
      return null;
    }
    const copy = PDFDict.withContext(context);
    for (const [key, value] of list.entries()) {
      if (!ALT_TEXT_KEYS.includes(key)) copy.set(key, value);
    }
    local ??= properties.clone(context);
    let fresh = "";
    for (let index = 0; fresh === "" || local.has(PDFName.of(fresh)); index += 1) {
      fresh = `ShioriExcised${index}`;
    }
    local.set(PDFName.of(fresh), copy);
    renamed.set(name, fresh);
    return fresh;
  };
  const install = (node: PDFPage["node"]) => {
    if (!resources || !local) return;
    const pageResources = resources.clone(context);
    pageResources.set(PDFName.of("Properties"), local);
    node.set(PDFName.of("Resources"), pageResources);
  };
  return { rename, install };
}

export function redactCoveredTextOnPage(
  page: PDFPage,
  coverRects: PdfRect[],
): RedactionReport {
  if (coverRects.length === 0) {
    return { removedCount: 0, cleanRects: [], rectFonts: [] };
  }
  try {
    const node = page.node;
    const context = page.doc.context;
    const resolve = (value: unknown): unknown =>
      value instanceof PDFRef ? context.lookup(value) : value;

    const rawContents = node.get(PDFName.of("Contents"));
    const contents = resolve(rawContents);
    const parts: Uint8Array[] = [];
    if (contents === undefined) {
      // No /Contents is a valid empty page: the walk over an empty stream
      // succeeds and the rect can be clean if no XObject use overlaps it.
    } else if (contents instanceof PDFRawStream) {
      parts.push(decodeStream(contents));
    } else if (contents instanceof PDFArray) {
      for (let i = 0; i < contents.size(); i += 1) {
        const part = resolve(contents.get(i));
        if (!(part instanceof PDFRawStream)) return dirtyReport(coverRects);
        parts.push(decodeStream(part));
      }
    } else {
      return dirtyReport(coverRects);
    }

    const source = coalesceContentStreams(parts);
    const ops = tokenizeContentStream(source);

    const resources = node.Resources();
    const fontDict = resources?.lookupMaybe(PDFName.of("Font"), PDFDict);
    const extGStateDict = resources?.lookupMaybe(
      PDFName.of("ExtGState"),
      PDFDict,
    );
    const xObjectDict = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    const fullBoxFonts = new Set<string>();
    const walk = walkTextPlacements(ops, {
      resolveFont: (name) => {
        const font = fontDict?.lookupMaybe(PDFName.of(name), PDFDict);
        if (!font) return null;
        const stencil = type3RemovalInfo(font);
        if (stencil) fullBoxFonts.add(name);
        return stencil ?? contentFontInfo(font);
      },
      extGStateSetsFont: (name) => {
        const state = extGStateDict?.lookupMaybe(PDFName.of(name), PDFDict);
        if (!state) return null;
        return state.has(PDFName.of("Font"));
      },
    });
    if (!walk.ok) return dirtyReport(coverRects);

    const properties = namedPropertiesSanitizer(resources, context);
    const result = removeCoveredGlyphs(
      source,
      ops,
      walk.glyphs,
      coverRects,
      properties.rename,
      fullBoxFonts,
    );
    const cleanRects = walk.unplacedText
      ? coverRects.map(() => false)
      : [...result.cleanRects];
    applyXObjectDirtiness(
      cleanRects,
      coverRects,
      walk.xobjects,
      walk.inlineImages,
      xObjectDict,
    );

    if (result.changed) {
      properties.install(node);
      const rewritten = context.flateStream(result.bytes);
      node.set(PDFName.of("Contents"), context.register(rewritten));
    }
    return {
      removedCount: result.removedCount,
      cleanRects,
      rectFonts: result.rectFonts,
    };
  } catch {
    return dirtyReport(coverRects);
  }
}
