import "../../test/setupDom";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { MarkdownView } from "./markdownView";

afterEach(cleanup);

test("release headings and links use the language of the displayed notes", () => {
  const view = render(
    <MarkdownView
      language="ja"
      markdown={"### 検索\n\n- **[ヘルプ](https://example.org/)** と `Ctrl+F`"}
    />,
  );
  const heading = view.getByRole("heading", { name: "検索" });
  expect(heading.closest("[lang]")?.getAttribute("lang")).toBe("ja");
  const link = view.getByRole("link", { name: "ヘルプ" });
  expect(link.closest("[lang]")?.getAttribute("lang")).toBe("ja");
  expect(link.getAttribute("href")).toBe("https://example.org/");
  expect(view.getByText("Ctrl+F").tagName).toBe("CODE");
});

test("manifest prose inherits the interface language and shows unsafe links as text", () => {
  const view = render(
    <div lang="zh">
      <MarkdownView markdown="[打开文件](file:///tmp/sample)" />
    </div>,
  );
  expect(view.getByText("打开文件").closest("[lang]")?.getAttribute("lang")).toBe("zh");
  expect(view.queryByRole("link")).toBeNull();
});
