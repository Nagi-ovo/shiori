import type { ReactNode } from "react";
import { T } from "../../design/tokens";

export function PageMenuItem({
  icon,
  label,
  active,
  mobile = false,
  disabled = false,
  busy = false,
  tone = "default",
  menuIndex,
  onActivate,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  active: boolean;
  mobile?: boolean;
  disabled?: boolean;
  busy?: boolean;
  tone?: "default" | "danger";
  menuIndex?: number;
  onActivate: () => void;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className="shioriPageMenuItem"
      data-active={active ? "true" : undefined}
      data-tone={tone}
      data-menu-index={menuIndex}
      tabIndex={active ? 0 : -1}
      disabled={disabled}
      aria-busy={busy || undefined}
      onClick={onClick}
      onFocus={onActivate}
      style={{
        width: "100%",
        minHeight: mobile ? 44 : 38,
        display: "grid",
        gridTemplateColumns: "24px minmax(0, 1fr)",
        columnGap: 9,
        alignItems: "center",
        border: "none",
        borderRadius: 6,
        padding: "6px 10px",
        color: tone === "danger" ? T.rect : T.ink2,
        textAlign: "start",
        fontFamily: T.sans,
      }}
    >
      <span
        className="shioriPageMenuItemIcon"
        style={{ display: "inline-grid", width: 24, placeItems: "center" }}
      >
        {icon}
      </span>
      <span style={{ minWidth: 0 }}>
        <span
          style={{
            display: "block",
            font: `500 13px/1.25 ${T.sans}`,
          }}
        >
          {label}
        </span>
      </span>
    </button>
  );
}
