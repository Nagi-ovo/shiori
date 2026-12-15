import { describe, expect, test } from "bun:test";
import type { DocumentSource } from "../documents/types";
import { initialPdfPageIndex } from "./openViewState";

const source: DocumentSource = { type: "cache", id: "new" };
const previous = { cacheId: "old", lastViewedPageIndex: 37 };
const readPage = () => undefined;

describe("initial PDF page", () => {
  test("does not treat the default view page 0 as an explicit restore page", () => {
    expect(initialPdfPageIndex({ source, readPage })).toBeUndefined();
  });

  test("uses a replacement recent entry when no workspace view was supplied", () => {
    expect(initialPdfPageIndex({ source, previous, readPage: () => 4 })).toBe(37);
  });

  test("lets an explicit workspace page 0 override recent state", () => {
    expect(initialPdfPageIndex({ view: { pageIndex: 0 }, source, previous, readPage })).toBe(0);
  });

  test("uses an explicit workspace page when present", () => {
    const view = { pageIndex: 12 };
    expect(initialPdfPageIndex({ view, source, readPage })).toBe(12);
  });
});
