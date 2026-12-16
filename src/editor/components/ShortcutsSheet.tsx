import { useTranslation } from "react-i18next";
import type en from "../../i18n/locales/en.json";
import { IS_MAC, MOD, SHIFT } from "../../platform/keys";
import { Modal } from "./ui";
import "./ShortcutsSheet.css";

type Labels = typeof en.shortcuts;
type Group = {
  title: keyof Labels["groups"];
  rows: [action: keyof Labels["rows"], key: string, ...keys: string[]][];
};

const arrows = "←↑↓→";
const remove = IS_MAC ? "⌫" : "Delete";

// Show one binding per action. Keep each key separate, including the literal
// plus and slash keys, so punctuation never has to double as a separator.
const groups: Group[] = [
  {
    title: "navigation",
    rows: [
      ["find", MOD, "F"],
      ["goto", MOD, "G"],
      ["next", "J"],
      ["previous", "K"],
      ["scroll", arrows],
      ["pageUp", "PgUp"],
      ["pageDown", "PgDn"],
      ["start", "Home"],
      ["end", "End"],
      ["pan", "Space"],
    ],
  },
  {
    title: "view",
    rows: [
      ["export", MOD, "S"],
      ["print", MOD, "P"],
      ["zoomIn", MOD, "+"],
      ["zoomOut", MOD, "−"],
      ["fit", MOD, "0"],
      ["actual", MOD, "1"],
      ["readerMode", MOD, "\\"],
      ["help", MOD, "/"],
    ],
  },
  {
    title: "tools",
    rows: [
      ["select", "V"],
      ["highlight", "H"],
      ["underline", "U"],
      ["strikethrough", SHIFT, "U"],
      ["ink", "I"],
      ["callout", "C"],
      ["signature", "G"],
      ["stamp", "S"],
      ["rect", "R"],
      ["text", "T"],
      ["place", "Enter"],
    ],
  },
  {
    title: "edit",
    rows: [
      ["undo", MOD, "Z"],
      IS_MAC ? ["redo", SHIFT, MOD, "Z"] : ["redo", MOD, SHIFT, "Z"],
      ["deleteSel", remove],
      ["copy", MOD, "C"],
      ["paste", MOD, "V"],
      ["duplicate", MOD, "D"],
      ["selectAll", MOD, "A"],
      ["nudge", arrows],
      ["nudgeFar", SHIFT, arrows],
      ["rotate", SHIFT],
    ],
  },
];

const spokenNames = new Map<string, keyof Labels["keys"]>([
  [MOD, IS_MAC ? "command" : "control"],
  [SHIFT, "shift"],
  [remove, "delete"],
  [arrows, "arrows"],
  ["Space", "space"],
  ["PgUp", "pageUp"],
  ["PgDn", "pageDown"],
  ["+", "plus"],
  ["−", "minus"],
  ["/", "slash"],
  ["\\", "backslash"],
]);

function KeyChord({ keys }: { keys: string[] }) {
  const { t } = useTranslation();
  const spoken = keys.map((key) => {
    const name = spokenNames.get(key);
    return name ? t(`shortcuts.keys.${name}`) : key;
  });
  return (
    <dd>
      <span className="shioriShortcutSpoken">{spoken.join(" ")}</span>
      <span aria-hidden="true" className="shioriShortcutKeys">
        {keys.map((key) => <kbd key={key}>{key}</kbd>)}
      </span>
    </dd>
  );
}

export function ShortcutsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  if (!open) return null;
  return (
    <Modal onClose={onClose} title={t("shortcuts.pdfTitle")} width={816} focusBody>
      <div className="shioriShortcuts">
        <div className="shioriShortcutGroups">
          {groups.map(({ title, rows }) => (
            <section key={title}>
              <h3>{t(`shortcuts.groups.${title}`)}</h3>
              <dl>
                {rows.map(([action, ...keys]) => (
                  <div key={action}>
                    <dt>
                      {t(`shortcuts.rows.${action}`)}
                      {action === "place" && <small>{t("shortcuts.placementTools")}</small>}
                    </dt>
                    <KeyChord keys={keys} />
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </Modal>
  );
}
