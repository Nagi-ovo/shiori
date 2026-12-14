import { expect, test } from "bun:test";
import { noticeScroll } from "./noticeScroll";

const edge = {
  edit: { top: 649, bottom: 656 },
  viewport: { top: 69, bottom: 629 },
  growth: 51,
};

test("a phone notice that clips the selected heading reveals it with a small gap", () => {
  // The phone viewport used to end at 680. Keep the edit in view when
  // the inspector flips to the top and its warning takes the bottom edge.
  expect(noticeScroll(edge)).toBe(35);
});

test("a warning pushes the active line just past the start of the bottom inspector", () => {
  expect(noticeScroll({
    edit: { top: 598, bottom: 612 },
    viewport: { top: 120, bottom: 600 },
    growth: 33,
  })).toBe(20);
});

test("a new preview leaves a fully visible or deliberately scrolled-away edit alone", () => {
  for (const edit of [
    { top: 200, bottom: 216 },
    { top: 610, bottom: 629 },
    { top: 680, bottom: 712 },
    { top: -10, bottom: 48 },
    { top: 60, bottom: 800 },
  ]) {
    expect(noticeScroll({ ...edge, edit })).toBe(0);
  }
  expect(noticeScroll({ ...edge, growth: 0 })).toBe(0);
  expect(noticeScroll({ ...edge, growth: -20 })).toBe(0);
  expect(noticeScroll({ ...edge, growth: 18 })).toBe(0);
});

test("an edit almost as tall as the viewport keeps its first line visible", () => {
  expect(noticeScroll({ ...edge, edit: { top: 75, bottom: 634 } })).toBe(6);
});
