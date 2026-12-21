import { pdfToDisplay } from "../../../pdf/geometry/coords";
import type { Overlay, PageModel, PdfRect } from "../../../pdf/model/types";

export type MovePresentation = {
  domNodes: HTMLElement[];
  svgNodes: SVGElement[];
  previewNodes: Element[];
  duplicateOverlays?: Overlay[];
  dxPx: number;
  dyPx: number;
};

type RectOverlay = Extract<Overlay, { type: "rect" }>;

export type RectGeometryPresentation = {
  id: string;
  overlay: RectOverlay;
  domNode: HTMLElement;
  svgRect: SVGRectElement;
  styleSnapshots: Array<{ node: HTMLElement; cssText: string }>;
  svgAttributes: Record<
    "x" | "y" | "width" | "height" | "transform",
    string | null
  >;
  previewRect: PdfRect | null;
  previewAngle: number | null;
};

export function findOverlayPresentationNodes(
  root: HTMLDivElement,
  overlayIds: readonly string[],
): Pick<MovePresentation, "domNodes" | "svgNodes"> {
  const ids = new Set(overlayIds);
  const domNodes = Array.from(root.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement &&
      child.dataset.role === "interactive" &&
      ids.has(child.dataset.overlayId ?? ""),
  );
  const svgRoot = Array.from(root.children).find(
    (child) => child.tagName.toLowerCase() === "svg",
  );
  const svgNodes = svgRoot
    ? Array.from(svgRoot.children).filter(
        (child): child is SVGElement =>
          child instanceof window.SVGElement && child.localName === "g" &&
          child.getAttribute("role") === "img" &&
          ids.has(child.getAttribute("data-overlay-id") ?? ""),
      )
    : [];
  return { domNodes, svgNodes };
}

export function cloneOverlayPresentationNodes(
  nodes: Pick<MovePresentation, "domNodes" | "svgNodes">,
  duplicateIds: ReadonlyMap<string, string>,
): Pick<MovePresentation, "domNodes" | "svgNodes" | "previewNodes"> {
  const domNodes: HTMLElement[] = [];
  const svgNodes: SVGElement[] = [];
  const previewNodes: Element[] = [];
  for (const source of nodes.domNodes) {
    const duplicateId = duplicateIds.get(source.dataset.overlayId ?? "");
    if (!duplicateId || !source.parentElement) continue;
    const preview = source.cloneNode(true);
    if (!(preview instanceof HTMLElement)) continue;
    preview.dataset.overlayId = duplicateId;
    preview.dataset.dragDuplicatePreview = "true";
    preview.setAttribute("aria-hidden", "true");
    preview.style.pointerEvents = "none";
    source.parentElement.appendChild(preview);
    domNodes.push(preview);
    previewNodes.push(preview);
  }
  for (const source of nodes.svgNodes) {
    const duplicateId = duplicateIds.get(
      source.getAttribute("data-overlay-id") ?? "",
    );
    if (!duplicateId || !source.parentElement) continue;
    const preview = source.cloneNode(true);
    if (!(preview instanceof window.SVGElement)) continue;
    preview.setAttribute("data-overlay-id", duplicateId);
    preview.setAttribute("data-drag-duplicate-preview", "true");
    preview.setAttribute("aria-hidden", "true");
    preview.style.pointerEvents = "none";
    source.parentElement.appendChild(preview);
    svgNodes.push(preview);
    previewNodes.push(preview);
  }
  return { domNodes, svgNodes, previewNodes };
}

export function applyMovePresentation(
  presentation: MovePresentation,
  dxPx: number,
  dyPx: number,
): void {
  presentation.dxPx = dxPx;
  presentation.dyPx = dyPx;
  const translate = `${dxPx}px ${dyPx}px`;
  for (const node of presentation.domNodes) {
    // Standalone translate composes with the host's existing rotate transform.
    node.style.translate = translate;
  }
  for (const node of presentation.svgNodes) {
    // Geometry transforms live below this accessibility wrapper, so its own
    // transform slot is free for the transient display-space drag offset.
    node.setAttribute("transform", `translate(${dxPx} ${dyPx})`);
  }
}

export function clearMovePresentation(presentation: MovePresentation | null): void {
  if (!presentation) return;
  for (const node of presentation.domNodes) node.style.translate = "";
  for (const node of presentation.svgNodes) node.removeAttribute("transform");
  for (const node of presentation.previewNodes) node.remove();
}

export function captureRectGeometryPresentation(
  root: HTMLDivElement,
  overlay: RectOverlay,
): RectGeometryPresentation | null {
  const nodes = findOverlayPresentationNodes(root, [overlay.id]);
  const domNode = nodes.domNodes[0];
  const svgGroup = nodes.svgNodes[0];
  const svgRect = svgGroup
    ? Array.from(svgGroup.children).find(
        (child): child is SVGRectElement =>
          child.tagName.toLowerCase() === "rect",
      )
    : undefined;
  if (!domNode || !svgRect) return null;
  const styledDescendants = domNode.querySelectorAll<HTMLElement>(
    "[data-resize-corner], [data-rotate-handle], [data-overlay-rotate-connector]",
  );
  return {
    id: overlay.id,
    overlay,
    domNode,
    svgRect,
    styleSnapshots: [domNode, ...styledDescendants].map((node) => ({
      node,
      cssText: node.style.cssText,
    })),
    svgAttributes: {
      x: svgRect.getAttribute("x"),
      y: svgRect.getAttribute("y"),
      width: svgRect.getAttribute("width"),
      height: svgRect.getAttribute("height"),
      transform: svgRect.getAttribute("transform"),
    },
    previewRect: null,
    previewAngle: null,
  };
}

function setHandleCenter(node: HTMLElement, x: number, y: number): void {
  const hitWidth = Number.parseFloat(node.style.width);
  const hitHeight = Number.parseFloat(node.style.height);
  node.style.left = `${Number.isFinite(hitWidth) ? x - hitWidth / 2 : x}px`;
  node.style.top = `${Number.isFinite(hitHeight) ? y - hitHeight / 2 : y}px`;
}

function setHandleHorizontalCenter(node: HTMLElement, x: number): void {
  const hitWidth = Number.parseFloat(node.style.width);
  node.style.left = `${Number.isFinite(hitWidth) ? x - hitWidth / 2 : x}px`;
}

export function applyRectGeometryPresentation(
  presentation: RectGeometryPresentation,
  rect: PdfRect,
  angle: number,
  page: PageModel,
  scale: number,
): void {
  const totalDeg = page.rotation + angle;
  const center = pdfToDisplay(
    { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 },
    page.widthPt,
    page.heightPt,
    page.rotation,
    scale,
  );
  const width = rect.w * scale;
  const height = rect.h * scale;
  const left = center.x - width / 2;
  const top = center.y - height / 2;

  Object.assign(presentation.domNode.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
    transform: `rotate(${totalDeg}deg)`,
  });
  for (const handle of presentation.domNode.querySelectorAll<HTMLElement>(
    "[data-resize-corner]",
  )) {
    const corner = handle.dataset.resizeCorner;
    if (!corner) continue;
    setHandleCenter(
      handle,
      corner.endsWith("e") ? width : 0,
      corner.startsWith("s") ? height : 0,
    );
  }
  const rotateHandle = presentation.domNode.querySelector<HTMLElement>(
    '[data-rotate-handle="true"]',
  );
  if (rotateHandle) setHandleHorizontalCenter(rotateHandle, width / 2);
  const rotateConnector = presentation.domNode.querySelector<HTMLElement>(
    '[data-overlay-rotate-connector="true"]',
  );
  if (rotateConnector) rotateConnector.style.left = `${width / 2 - 0.5}px`;

  presentation.svgRect.setAttribute("x", String(left));
  presentation.svgRect.setAttribute("y", String(top));
  presentation.svgRect.setAttribute("width", String(width));
  presentation.svgRect.setAttribute("height", String(height));
  presentation.svgRect.setAttribute(
    "transform",
    `rotate(${totalDeg} ${center.x} ${center.y})`,
  );
  presentation.previewRect = rect;
  presentation.previewAngle = angle;
}

export function clearRectGeometryPresentation(
  presentation: RectGeometryPresentation | null,
): void {
  if (!presentation) return;
  for (const snapshot of presentation.styleSnapshots) {
    snapshot.node.style.cssText = snapshot.cssText;
  }
  for (const [name, value] of Object.entries(presentation.svgAttributes)) {
    if (value === null) presentation.svgRect.removeAttribute(name);
    else presentation.svgRect.setAttribute(name, value);
  }
}
