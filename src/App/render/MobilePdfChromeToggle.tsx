import type { Ref } from "react";
import { useTranslation } from "react-i18next";
import { T } from "../../design/tokens";
import { Ic } from "../../editor/components/icons";

export function MobilePdfChromeToggle({
  collapsed,
  fixed = false,
  topInset,
  buttonRef,
  onClick,
}: {
  collapsed: boolean;
  fixed?: boolean;
  topInset?: string;
  buttonRef?: Ref<HTMLButtonElement>;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const label = collapsed
    ? t("nav.pdfChromeExpand")
    : t("nav.pdfChromeCollapse");
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-keyshortcuts={collapsed ? "Escape" : undefined}
      className="shioriPrintHide shioriReaderExit"
      style={{
        position: fixed ? "fixed" : "absolute",
        top: topInset ?? 10,
        right: "calc(10px + var(--shiori-safe-right, 0px))",
        height: 44,
        minWidth: 44,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        border: `1px solid ${T.rule}`,
        background: T.cream,
        color: T.ink2,
        borderRadius: 999,
        cursor: "pointer",
        padding: "0 13px",
        zIndex: 46,
        boxShadow: "0 6px 18px rgba(20,16,10,0.16)",
        font: `600 12px/1 ${T.sans}`,
        letterSpacing: 0,
        WebkitTapHighlightColor: "transparent",
      }}
    >
      <Ic.reader width={15} height={15} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}
