import type { ReactNode } from "react";
import { T } from "../../design/tokens";
import type { ContentTextOverlay } from "../../pdf/model/types";
import { useIsMobile } from "../hooks/useIsMobile";

export function InspectorRow({
  label,
  children,
  source,
  onFinish,
}: {
  label: string;
  children?: ReactNode;
  source?: ContentTextOverlay;
  onFinish?: (overlay: ContentTextOverlay) => void;
}) {
  const isMobile = useIsMobile();
  return (
    <div
      data-source-text-edit={source?.id}
      onBlur={source && (({ currentTarget, relatedTarget }) => {
        if (!currentTarget.contains(relatedTarget) &&
            relatedTarget?.getAttribute("data-overlay-id") !== source.id) onFinish?.(source);
      })}
      style={{
        minHeight: isMobile ? 46 : 54,
        display: "flex",
        alignItems: "center",
        padding: isMobile ? "4px 10px" : "8px 14px",
        gap: isMobile ? 6 : 10,
      }}
    >
      <div
        style={{
          font: isMobile ? `13px/1 ${T.sans}` : `14.5px/1 ${T.sans}`,
          color: T.ink,
          marginRight: isMobile ? 2 : 6,
          letterSpacing: "-.01em",
          flex: "0 0 auto",
        }}
      >
        {label}
      </div>
      {children == null ? null : (
        <>
          <div
            style={{
              width: 1,
              height: isMobile ? 14 : 18,
              background: T.rule,
              marginRight: isMobile ? 2 : 4,
              flex: "0 0 auto",
            }}
          />
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flex: 1,
              flexWrap: isMobile ? "nowrap" : "wrap",
            }}
          >
            {children}
          </div>
        </>
      )}
    </div>
  );
}

export function Hint({ children }: { children: ReactNode }) {
  const isMobile = useIsMobile();
  if (isMobile) return null;
  return (
    <span
      style={{
        color: T.dim,
        font: `12.5px/1 ${T.sans}`,
        marginLeft: "auto",
        flex: "0 1 auto",
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        paddingLeft: 8,
      }}
    >
      {children}
    </span>
  );
}
