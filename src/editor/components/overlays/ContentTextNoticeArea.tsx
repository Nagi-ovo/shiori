import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ScrollerContext } from "../ScrollerContext";
import { contentTextWarningId } from "../contentTextPreviewContext";
import { Ic } from "../icons";
import { noticeScroll } from "./noticeScroll";
import "./contentTextNoticeArea.css";

const NoticeHost = createContext<HTMLDivElement | null>(null);

/** Keep the warning with its page's preview lifecycle, outside the page's
 * rotation, clipping and text. Each open editor owns its own destination. */
export function ContentTextNoticeArea({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <NoticeHost value={host}>
      {children}
      <div
        className="shioriContentTextNotices"
        ref={setHost}
        onMouseDown={(event) => event.preventDefault()}
      />
    </NoticeHost>
  );
}

export function ContentTextNotice({ overlayId, text, inDraftStrip }: {
  overlayId: string;
  text: string;
  inDraftStrip: boolean;
}) {
  const host = useContext(NoticeHost);
  const scrollerRef = useContext(ScrollerContext);
  useLayoutEffect(() => {
    const scroller = scrollerRef?.current;
    if (!host || !scroller || inDraftStrip) return;
    const edit = scroller.querySelector(
      `[role="group"][data-overlay-id="${CSS.escape(overlayId)}"]`,
    );
    if (!edit) return;

    let height = 0;
    const reveal = () => {
      const growth = host.offsetHeight - height;
      height += growth;
      if (growth <= 0) return;
      const { top, bottom } = scroller.getBoundingClientRect();
      // On a phone the notice can push the edit behind the floating toolbar.
      const panel = host.closest("[data-shiori-document-column]")?.querySelector(
        '[data-shiori-floating-inspector][data-placement="bottom"]',
      );
      const delta = noticeScroll({
        edit: edit.getBoundingClientRect(),
        viewport: { top, bottom: panel?.getBoundingClientRect().top ?? bottom },
        growth,
      });
      if (delta > 0) scroller.scrollBy({ top: delta, behavior: "instant" });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(host);
    return () => observer.disconnect();
  }, [host, inDraftStrip, overlayId, scrollerRef]);

  const notice = (
    <div id={contentTextWarningId(overlayId)} role="status" className="shioriContentTextNotice">
      <Ic.alert width={16} height={16} />
      <span>{text}</span>
    </div>
  );
  return host && !inDraftStrip ? createPortal(notice, host) : notice;
}
