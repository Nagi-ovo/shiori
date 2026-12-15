// Same-face redraw of an excised original-text edit. ToUnicode labels
// identify text for readers, but a label alone cannot prove that a subset
// contains any ink for that code.
import { PDFName, type PDFDict } from "pdf-lib";
import { createFontCoverage } from "../fontCoverage/coverage";
import { fontInputFromDict } from "../fontCoverage/pdfLibAdapter";
import { contentFontInfo } from "./glyphWidths";
import { runToUnicode } from "./runToUnicode";

export type EncodedLine = {
  bytes: Uint8Array;
  // Multiply by the font size for the advance in text-space points.
  widthEm: number;
};

export type SourceFontEncoder = {
  bytesPerCode: 1 | 2;
  // One missing glyph sends the whole edit to a bundled face.
  encodeLine: (text: string) => EncodedLine | null;
};

// Non-embedded simple fonts rely on the reader's substitute. Preserve the
// existing single-scalar behavior only for these one-byte fonts.
function simpleEncoder(labels: ReadonlyMap<number, string>) {
  const codes = new Map<string, number>();
  for (const [code, label] of labels) {
    if (Array.from(label).length === 1 && !codes.has(label)) codes.set(label, code);
  }
  return (text: string) => {
    const bytes: number[] = [];
    for (const char of text) {
      const code = codes.get(char);
      if (code === undefined) return null;
      bytes.push(code);
    }
    return Uint8Array.from(bytes);
  };
}

export function createSourceFontEncoder(font: PDFDict): SourceFontEncoder | null {
  try {
    if (!font.has(PDFName.of("ToUnicode"))) return null;
    const info = contentFontInfo(font);
    if (!info.ok) return null;
    const input = fontInputFromDict(font);
    if (input.error || !input.toUnicode || input.subtype === "MMType1") return null;
    const { bytesPerCode } = info;
    const labels = runToUnicode(input.toUnicode, bytesPerCode);
    if (!labels) return null;

    let encode: (text: string) => Uint8Array | null;
    if (!input.program && bytesPerCode === 1) {
      encode = simpleEncoder(labels);
    } else {
      const coverage = createFontCoverage(input);
      if (coverage.verification !== "verified" || coverage.replacementDisabled) return null;
      encode = (text) => {
        const encoded = coverage.canEncode(text);
        if (!encoded.ok || encoded.codes.some((code) => code.length !== bytesPerCode)) return null;
        return encoded.bytes;
      };
    }

    return {
      bytesPerCode,
      encodeLine(text) {
        const bytes = encode(text);
        if (!bytes) return null;
        // A ligature advances once even when its label spans several letters.
        let width = 0;
        let decoded = "";
        for (let i = 0; i < bytes.length; i += bytesPerCode) {
          const code = bytesPerCode === 1 ? bytes[i]! : bytes[i]! * 256 + bytes[i + 1]!;
          const label = labels.get(code);
          if (!label) return null;
          decoded += label;
          width += info.widthOf(code);
        }
        if (decoded !== text || !Number.isFinite(width)) return null;
        return { bytes, widthEm: width / 1000 };
      },
    };
  } catch {
    return null;
  }
}
