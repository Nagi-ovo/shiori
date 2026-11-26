import type { ContentTextOverlay } from '../../model/types';
import type { ContentTextOutcome } from './outcomes';

const sourceKeys = ['fontSize', 'color', 'bold', 'italic', 'align', 'fontFamily', 'backgroundColor'] as const;

/** Formatting the edit asks for that no content-stream writer applies. The
 * writers keep the source run's own colour, weight, slant, family, alignment,
 * background and angle; only the retypeset tier changes size
 * (`retypesetSizeRequest`). Such an edit is refused here so the export's
 * fallback draws it in the requested style (contentTextFallback.ts) instead of
 * a writer reporting success with the source style.
 *
 * Without `sourceStyle` (drafts saved before style capture) the request
 * cannot be told apart from the source, so every writer refuses and the
 * fallback draws the edit exactly as those drafts were exported before. */
export function unappliedStyle(overlay: ContentTextOverlay): ContentTextOutcome | undefined {
  const source = overlay.sourceStyle;
  const refuse = (reason: 'style-change' | 'missing-source-style', detail: string): ContentTextOutcome =>
    ({ overlayId: overlay.id, mode: 'unsupported', reason, detail });
  if (!source) return refuse('missing-source-style', 'no captured source style to compare the requested formatting with');
  if (overlay.angle) return refuse('style-change', 'rotation');
  const changed = sourceKeys.filter(key => key !== 'fontSize' &&
    (key === 'italic' ? Boolean(overlay.italic) !== Boolean(source.italic) : overlay[key] !== source[key]));
  return changed.length ? refuse('style-change', changed.join(', ')) : undefined;
}

/** True when the edit asks for a size other than the source's. */
export function requestsSize(overlay: ContentTextOverlay): boolean {
  const size = overlay.sourceStyle?.fontSize;
  return size !== undefined && Math.abs(overlay.fontSize - size) > 1e-6;
}
