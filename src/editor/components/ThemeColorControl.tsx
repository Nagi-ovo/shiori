import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  contrastingTextColor,
  normalizeHexColor,
  THEME_COLOR_SWATCHES,
} from "../../design/color";
import { useTranslation } from "react-i18next";
import { T } from "../../design/tokens";
import { Ic } from "./icons";
import "./ThemeColorControl.css";

type Props = {
  label: string;
  /** undefined means another scope (for example the global value) is active. */
  value: string | null | undefined;
  resolvedColor: string;
  adjusted?: boolean;
  automaticLabel: string;
  automaticColor?: string;
  customLabel: string;
  applyLabel?: string;
  invalidLabel: string;
  effectiveLabel?: string;
  adjustedLabel?: string;
  swatches?: readonly string[];
  /** Commit valid picker and HEX input without a separate Apply action. */
  immediate?: boolean;
  /** Some derived document colors still need to explain their safe fallback. */
  showResolvedColor?: boolean;
  onChange: (value: string | null) => void;
};

export function ThemeColorControl({
  label,
  value,
  resolvedColor,
  adjusted = false,
  automaticLabel,
  automaticColor,
  customLabel,
  applyLabel,
  invalidLabel,
  effectiveLabel,
  adjustedLabel,
  swatches = THEME_COLOR_SWATCHES,
  immediate = false,
  showResolvedColor = true,
  onChange,
}: Props) {
  const { t } = useTranslation();
  const inputId = useId();
  const errorId = `${inputId}-error`;
  const nativeColorInputRef = useRef<HTMLInputElement | null>(null);
  const swatchRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const syncedHex = displayHex(value ?? resolvedColor);
  const [syncedFromProp, setSyncedFromProp] = useState(syncedHex);
  const [draft, setDraft] = useState(syncedHex);
  const [invalid, setInvalid] = useState(false);
  const selectedSwatchIndex = swatches.findIndex((color) => value === color);
  const [focusedSwatchIndex, setFocusedSwatchIndex] = useState<number>(() =>
    selectedSwatchIndex >= 0 ? selectedSwatchIndex : 0,
  );

  // Sync draft when the external color prop changes without remounting the
  // subtree, so keyboard focus stays on whichever control the user activated.
  if (syncedHex !== syncedFromProp) {
    setSyncedFromProp(syncedHex);
    setDraft(syncedHex);
    setInvalid(false);
    setFocusedSwatchIndex(Math.max(0, selectedSwatchIndex));
  }

  const activeSwatchIndex = Math.max(
    0,
    Math.min(focusedSwatchIndex, Math.max(0, swatches.length - 1)),
  );

  // React's synthetic `onChange` for input[type=color] also fires for every
  // native `input` preview. Listen to the DOM `change` event directly so a
  // colour-panel drag stays a cheap visual preview and only the finalized
  // selection is persisted.
  useEffect(() => {
    if (immediate) return;
    const input = nativeColorInputRef.current;
    if (!input) return;
    const commitNativeColor = () => {
      const color = input.value.toLowerCase();
      setDraft(color.toUpperCase());
      setInvalid(false);
      onChange(color);
    };
    input.addEventListener("change", commitNativeColor);
    return () => input.removeEventListener("change", commitNativeColor);
  }, [immediate, onChange]);

  const applyDraft = (event: FormEvent) => {
    event.preventDefault();
    const normalized = normalizeHexColor(draft);
    if (!normalized) {
      setInvalid(true);
      return;
    }
    setDraft(normalized.toUpperCase());
    setInvalid(false);
    onChange(normalized);
  };

  const onSwatchKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    const count = swatches.length;
    if (count === 0 || event.defaultPrevented || event.nativeEvent.isComposing) return;
    const columns = measureSwatchColumns(swatchRefs.current, count);
    let next: number | null = null;
    switch (event.key) {
      case "ArrowRight":
        next = (index + 1) % count;
        break;
      case "ArrowLeft":
        next = (index - 1 + count) % count;
        break;
      case "ArrowDown":
        next = Math.min(count - 1, index + columns);
        break;
      case "ArrowUp":
        next = Math.max(0, index - columns);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = count - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    setFocusedSwatchIndex(next);
    swatchRefs.current[next]?.focus();
  };

  const hasApply = !immediate && Boolean(applyLabel);

  return (
    <div role="group" aria-label={label}>
      <button
        type="button"
        className="shioriAppearanceHover shioriColorReset"
        aria-pressed={value === null}
        onClick={() => {
          setDraft(displayHex(automaticColor ?? resolvedColor));
          setInvalid(false);
          onChange(null);
        }}
      >
        <span style={optionCheckStyle(value === null)}>
          <Ic.check aria-hidden="true" />
        </span>
        <span>{automaticLabel}</span>
      </button>

      <div className="shioriColorSwatches">
        {swatches.map((color, index) => {
          const selected = value === color;
          const hex = color.toUpperCase();
          return (
            <button
              key={color}
              ref={(node) => {
                swatchRefs.current[index] = node;
              }}
              type="button"
              className="shioriColorSwatch"
              tabIndex={index === activeSwatchIndex ? 0 : -1}
              aria-label={hex}
              aria-pressed={selected}
              title={hex}
              onFocus={() => setFocusedSwatchIndex(index)}
              onKeyDown={(event) => onSwatchKeyDown(event, index)}
              onClick={() => {
                setFocusedSwatchIndex(index);
                setDraft(displayHex(color));
                setInvalid(false);
                onChange(color);
              }}
              style={{
                background: color,
                color: contrastingTextColor(color),
              }}
            >
              {selected ? <Ic.check aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>

      <form
        onSubmit={applyDraft}
        style={{
          marginTop: 13,
          paddingTop: 12,
          borderTop: `1px solid ${T.ruleSoft}`,
        }}
      >
        <label
          htmlFor={inputId}
          style={{
            display: "block",
            marginBottom: 6,
            color: T.dim,
            font: `600 11px/1.2 ${T.sans}`,
          }}
        >
          {customLabel}
        </label>
        <div
          className="shioriColorCustomRow"
          data-has-apply={hasApply ? "true" : undefined}
        >
          <input
            ref={nativeColorInputRef}
            type="color"
            className="shioriColorNative"
            aria-label={t("color.more")}
            value={normalizeHexColor(draft) ?? resolvedColor}
            onInput={(event) => {
              const color = event.currentTarget.value.toLowerCase();
              setDraft(color.toUpperCase());
              setInvalid(false);
              if (immediate) onChange(color);
            }}
          />
          <input
            id={inputId}
            className="shioriColorHex"
            value={draft}
            aria-invalid={invalid}
            aria-describedby={invalid ? errorId : undefined}
            spellCheck={false}
            autoCapitalize="none"
            placeholder="#3388bb"
            onChange={(event) => {
              const nextDraft = event.currentTarget.value.toUpperCase();
              setDraft(nextDraft);
              setInvalid(false);
              const normalized = normalizeHexColor(nextDraft);
              if (immediate && normalized && nextDraft.trim().length === 7) {
                onChange(normalized);
              }
            }}
            onBlur={() => {
              if (!immediate) return;
              const normalized = normalizeHexColor(draft);
              if (!normalized) {
                setInvalid(draft.trim().length > 0);
                return;
              }
              setDraft(normalized.toUpperCase());
              setInvalid(false);
              onChange(normalized);
            }}
          />
          {hasApply ? (
            <button type="submit" className="shioriColorApply">
              {applyLabel}
            </button>
          ) : null}
        </div>
        {invalid ? (
          <div
            id={errorId}
            role="alert"
            style={{ marginTop: 6, color: T.rect, font: `500 11px/1.35 ${T.sans}` }}
          >
            {invalidLabel}
          </div>
        ) : null}
      </form>

      {showResolvedColor && effectiveLabel ? (
        <div
          style={{
            marginTop: 12,
            padding: "9px 10px",
            display: "flex",
            alignItems: "center",
            gap: 9,
            borderRadius: 7,
            background: T.cream,
            color: T.dim,
            font: `500 11.5px/1.4 ${T.sans}`,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 18,
              height: 18,
              flex: "0 0 18px",
              border: `1px solid ${T.rule}`,
              borderRadius: 5,
              background: resolvedColor,
            }}
          />
          <span>
            {effectiveLabel}
            {adjusted && adjustedLabel ? ` · ${adjustedLabel}` : ""}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function measureSwatchColumns(
  buttons: ReadonlyArray<HTMLButtonElement | null>,
  count: number,
): number {
  const first = buttons[0];
  if (!first || count <= 1) return 1;
  const firstTop = first.getBoundingClientRect().top;
  let columns = 1;
  for (let i = 1; i < count; i += 1) {
    const rect = buttons[i]?.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return 1;
    if (Math.abs(rect.top - firstTop) <= 2) columns += 1;
    else break;
  }
  return columns;
}

function displayHex(value: string): string {
  return (normalizeHexColor(value) ?? value).toUpperCase();
}

function optionCheckStyle(selected: boolean): CSSProperties {
  return {
    width: 17,
    flex: "0 0 17px",
    display: "inline-flex",
    color: selected ? T.accent : "transparent",
  };
}
