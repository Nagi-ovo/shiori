import { useId, type ReactNode } from "react";
import type { SupportedLanguage } from "../../i18n";
import "./SettingRow.css";

type SettingLabel = {
  name: string;
  hint?: string;
};

export function SettingRow({
  name,
  hint,
  children,
}: SettingLabel & { children: ReactNode }) {
  return (
    <div className="shioriSettingRow">
      <div>
        <div className="shioriSettingName">{name}</div>
        {hint && <div className="shioriSettingHint">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

type SettingChoiceProps<V extends string> = SettingLabel & {
  options: readonly V[];
  value: NoInfer<V>;
  label: (option: V) => string;
  optionLang?: (option: V) => SupportedLanguage;
  onChange: (option: V) => void;
  // Arrow navigation selects a radio immediately. Settings that can trigger
  // network requests must wait for an explicit press.
  activation: "automatic" | "explicit";
  children?: ReactNode;
};

export function SettingChoice<const V extends string>({
  name,
  hint,
  options,
  value,
  label,
  optionLang,
  activation,
  onChange,
  children,
}: SettingChoiceProps<V>) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <fieldset className="shioriSettingChoice" aria-describedby={hintId}>
      <legend className="shioriSettingName">{name}</legend>
      {hint && <div className="shioriSettingHint" id={hintId}>{hint}</div>}
      <div className="shioriSettingOptions">
        {options.map((option) => {
          const selected = option === value;
          const lang = optionLang?.(option);
          if (activation === "explicit") {
            return (
              <button
                key={option}
                className="shioriSettingOption"
                lang={lang}
                type="button"
                aria-pressed={selected}
                onClick={() => onChange(option)}
              >
                {label(option)}
              </button>
            );
          }
          return (
            <label key={option} className="shioriSettingOption" lang={lang}>
              <input
                type="radio"
                name={id}
                value={option}
                checked={selected}
                onChange={() => onChange(option)}
              />
              {label(option)}
            </label>
          );
        })}
      </div>
      {children}
    </fieldset>
  );
}
