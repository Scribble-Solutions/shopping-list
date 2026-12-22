// "Translate items" display-only toggle for a store's items or a template.
import { useEffect, useRef, useState } from "react";
import { LANG_NAMES, useLang, useT } from "./lib/i18n";
import { translateNotes, translateTexts } from "./lib/translate";

export interface Translator {
  on: boolean;
  busy: boolean;
  error: string;
  toggle: () => void;
  /** Translated text for an item (original when translation is off or missing). */
  show: (text: string) => string;
  /** Translated notes (original when off). */
  notes: (text: string) => string;
}

export function useTranslator(texts: string[], notesText = ""): Translator {
  const lang = useLang();
  const t = useT();
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [map, setMap] = useState<Record<string, string>>({});
  const [notesMap, setNotesMap] = useState<Record<string, string>>({});
  const runId = useRef(0);
  const key = JSON.stringify(texts) + "\u0002" + notesText;

  useEffect(() => {
    if (!on) return;
    const id = ++runId.current;
    setBusy(true);
    setError("");
    const list = JSON.parse(key.split("\u0002")[0]) as string[];
    const notes = key.slice(key.indexOf("\u0002") + 1);
    void Promise.all([translateTexts(list, lang), notes.trim() ? translateNotes(notes, lang) : Promise.resolve({ text: notes, failed: false })])
      .then(([r, n]) => {
        if (id !== runId.current) return;
        setMap(r.map);
        setNotesMap((prev) => ({ ...prev, [notes]: n.text }));
        if (r.failed || n.failed) setError(t.translateFailed);
      })
      .finally(() => {
        if (id === runId.current) setBusy(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, lang, key]);

  return {
    on,
    busy,
    error,
    toggle: () => {
      setError("");
      if (on) {
        runId.current++;
        setBusy(false);
      }
      setOn(!on);
    },
    show: (text) => (on && map[text] ? map[text] : text),
    notes: (text) => (on && notesMap[text] ? notesMap[text] : text),
  };
}

export function TranslateButton({ tr, disabled }: { tr: Translator; disabled?: boolean }) {
  const t = useT();
  const lang = useLang();
  if (disabled) return null;
  return (
    <div className="translate-row">
      <button
        type="button"
        className={"btn btn-translate" + (tr.on ? " is-on" : "")}
        onClick={tr.toggle}
        disabled={tr.busy}
        aria-pressed={tr.on}
      >
        {tr.busy ? "🌐 " + t.translating : tr.on ? "↩ " + t.showOriginal : "🌐 " + t.translateItems}
      </button>
      {tr.on && !tr.busy && !tr.error && <p className="hint translate-note">{t.translatedNote(LANG_NAMES[lang])}</p>}
      {tr.error && <p className="hint translate-note">{tr.error}</p>}
    </div>
  );
}
