import "../../test/setupDom";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import i18n from "../../i18n";
import type { DocumentViewer as Viewer } from "./DocumentViewer";

let DocumentViewer: typeof Viewer;

const mapUrl = "https://localhost:20787/map.png";
const load = { name: /^Load (remote )?images$/ };
const block = { name: "Keep blocked" };
// Use the parsed document here. Sanitizer tests own a separate jsdom window.
function route({ url = mapUrl }: { url?: string } = {}) {
  return {
    title: "Route.md",
    text: "![Map](" + url + ")",
    scrollTop: 0,
    onScrollTopChange: () => undefined,
    onMarkdownModeChange: () => undefined,
    renderHtml: async () => '<img src="' + url + '" alt="Map">',
  };
}

describe("Remote images in a document", () => {
  beforeAll(async () => {
    DocumentViewer = (await import("./DocumentViewer")).DocumentViewer;
    await i18n.changeLanguage("en");
  });

  afterEach(cleanup);

  test("a decision names the privacy cost and offers keeping images blocked first", async () => {
    const view = render(<DocumentViewer kind="markdown" {...route()} />);
    await view.findByRole("button", block);
    const keep = view.getByRole("button", { ...block, description: /IP address/ });
    const allow = view.getByRole("button", { ...load, description: /IP address/ });
    expect(keep.compareDocumentPosition(allow) & window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    keep.focus();
    fireEvent.click(keep);
    expect(view.queryAllByRole("button", load)).toHaveLength(0);
    expect(view.getByRole("img", { name: "Map" }).getAttribute("src")).toBeNull();
    expect(document.activeElement).toBe(view.getByRole("group", { name: "Document controls" }));
  });

  test("permission to load an image stays with the selected document", async () => {
    const show = (id: string) => <DocumentViewer kind="markdown" {...route()} documentId={id} />;
    const view = render(show("bay"));
    const allow = await view.findByRole("button", load);
    const map = () => view.getByRole("img", { name: "Map" });
    allow.focus();
    expect(map().getAttribute("src")).toBeNull();
    fireEvent.click(allow);
    await waitFor(() => expect(map().getAttribute("src")).toBe(mapUrl));
    expect(document.activeElement).toBe(view.getByRole("group", { name: "Document controls" }));
    view.rerender(show("harbor"));
    await view.findByRole("button", block);
    expect(map().getAttribute("src")).toBeNull();
  });

  test("a document with only HTTP images offers no ineffective load action", async () => {
    const view = render(
      <DocumentViewer kind="markdown" {...route({ url: "http://localhost:20787/map.png" })} />,
    );
    const image = await view.findByRole("img", { name: "Map" });
    expect(image.getAttribute("src")).toBeNull();
    expect(view.queryAllByRole("button", load)).toHaveLength(0);
    expect(view.queryAllByRole("button", block)).toHaveLength(0);
  });

  test("choosing images in HTML leaves focus on controls before Run", async () => {
    const view = render(
      <DocumentViewer
        kind="html"
        title="Archive.html"
        text={'<img src="' + mapUrl + '" alt="Map"><script>void 0</script>'}
        renderHtml={async () => '<img src="' + mapUrl + '" alt="Map">'}
        scrollTop={0}
        onScrollTopChange={() => undefined}
      />,
    );
    const allow = await view.findByRole("button", load);
    allow.focus();
    fireEvent.click(allow);
    const run = await view.findByRole("button", { name: "Run" });
    expect(document.activeElement).toBe(view.getByRole("group", { name: "Document controls" }));
    expect(document.activeElement).not.toBe(run);
    expect(view.getByTitle("Archive.html").getAttribute("sandbox")).toBe("allow-same-origin");
  });
});
