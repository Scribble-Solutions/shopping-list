import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import "./App.css";
import { LiveButton, MessageToast, WhoIsHere } from "./Presence";
import type { ChatMessage, Person } from "./Presence";
import { getPersonId, loadProfile, saveProfile } from "./lib/profile";
import type { Profile } from "./lib/profile";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { api, friendlyError } from "./lib/api";
import type { Item, Snapshot, Store } from "./lib/api";
import { isConfigured, supabase } from "./lib/supabase";
import { boardLink, shareLink, storeLink } from "./lib/share";
import { SaveTemplateModal, ShareAppModal, TemplateView, TemplatesScreen } from "./Templates";
import { parseItems, splitVoiceLines } from "./lib/voiceParser";
import { getSpeechRecognition, isIOS, joinResults } from "./lib/speech";
import type { SpeechRecognitionLike } from "./lib/speech";
import {
  forgetList,
  loadActive,
  loadRecent,
  loadTextSize,
  loadVoiceDraft,
  nextTextSize,
  rememberList,
  renameRecent,
  saveActive,
  saveTextSize,
  saveVoiceDraft,
} from "./lib/storage";
import type { ActiveList, RecentList, TextSize } from "./lib/storage";
import { LANG_NAMES, getLang, nextLang, setLang, speechLangFor, useLang, useT, t as tr_ } from "./lib/i18n";
import type { Strings } from "./lib/i18n";
import { TranslateButton, useTranslator } from "./Translate";

/* ---------------- Routing ----------------
   #/                          Home hub (My Lists + Stores cards)
   #/lists                     My Lists picker
   #/b/<boardToken>            Stores screen for a list
   #/b/<boardToken>/s/<storeId>  One store's items (inside the full list)
   #/s/<storeToken>            Shared single-store link
   #/templates                 Templates saved on this phone
   #/t/<templateToken>         One template (also the shared template link)
------------------------------------------ */

type Route =
  | { kind: "home" }
  | { kind: "lists" }
  | { kind: "board"; token: string; storeId?: string }
  | { kind: "store"; token: string }
  | { kind: "templates" }
  | { kind: "template"; token: string }
  | { kind: "unknown" };

const TOKEN = "([A-Za-z0-9_-]{16,64})";

function parseHash(): Route {
  const h = window.location.hash.replace(/^#/, "");
  let m = h.match(new RegExp("^/b/" + TOKEN + "/s/([A-Za-z0-9-]{8,64})/?$"));
  if (m) return { kind: "board", token: m[1], storeId: m[2] };
  m = h.match(new RegExp("^/b/" + TOKEN + "/?$"));
  if (m) return { kind: "board", token: m[1] };
  m = h.match(new RegExp("^/s/" + TOKEN + "/?$"));
  if (m) return { kind: "store", token: m[1] };
  if (h === "/lists" || h === "/lists/") return { kind: "lists" };
  if (h === "/templates" || h === "/templates/") return { kind: "templates" };
  m = h.match(new RegExp("^/t/" + TOKEN + "/?$"));
  if (m) return { kind: "template", token: m[1] };
  if (h === "" || h === "/") return { kind: "home" };
  return { kind: "unknown" };
}

function useRoute(): Route {
  const [route, setRoute] = useState<Route>(parseHash);
  useEffect(() => {
    const on = () => {
      setRoute(parseHash());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

function go(hash: string) {
  window.location.hash = hash;
}

function listHash(a: ActiveList): string {
  return (a.kind === "board" ? "#/b/" : "#/s/") + a.token;
}

const STARTER_STORES = ["Costco", "Maxi", "IGA", "Pharmacy"];

/** Starter store chip label in the active language (Pharmacy -> Pharmacie / Farmacia). */
function starterLabel(n: string, t: Strings): string {
  return n === "Pharmacy" ? t.pharmacy : n;
}

function itemsLeftLabel(n: number, t: Strings): string {
  return t.itemsLeft(n);
}

/**
 * Show an auto-generated list label ("Shopping List", "List: Costco, Maxi", "IGA list")
 * in the active language. Names the user typed or renamed stay exactly as typed.
 */
export function displayListLabel(r: RecentList, t: Strings): string {
  if ((r as RecentList & { custom?: boolean }).custom) return r.label;
  const l = r.label;
  if (l === "Shopping List") return t.defaultListName;
  if (r.kind === "board" && l.startsWith("List: ")) return t.listPrefix + l.slice(6);
  if (r.kind === "store") {
    if (l === "Store list") return t.storeList;
    if (l.endsWith(" list")) return t.storeListSuffix(l.slice(0, -5));
  }
  return l;
}

/* ---------------- Language button ---------------- */

function LanguageButton() {
  const lang = useLang();
  const t = useT();
  const next = nextLang(lang);
  const label = t.langAria(LANG_NAMES[lang], LANG_NAMES[next]);
  return (
    <button
      type="button"
      className="btn btn-lang"
      onClick={() => setLang(next)}
      aria-label={label}
      title={label}
      lang={lang}
    >
      <span aria-hidden="true">🌐</span>
      <span>{lang.toUpperCase()}</span>
    </button>
  );
}

/* ---------------- Header ---------------- */

function sizeLabel(v: TextSize, t: Strings): string {
  return v === "normal" ? t.sizeNormal : v === "large" ? t.sizeLarge : t.sizeXl;
}

function TextSizeButton({ size, setSize }: { size: TextSize; setSize: (s: TextSize) => void }) {
  const t = useT();
  const next = nextTextSize(size);
  return (
    <button
      type="button"
      className="btn btn-textsize"
      onClick={() => setSize(next)}
      aria-label={t.textSizeAria(sizeLabel(size, t), sizeLabel(next, t))}
    >
      <span aria-hidden="true" className="textsize-icon">
        A
      </span>
      <span className="textsize-label">
        {t.textSize}: <strong>{sizeLabel(size, t)}</strong>
      </span>
    </button>
  );
}

function Header({
  size,
  setSize,
  status,
  statusNode,
}: {
  size: TextSize;
  setSize: (s: TextSize) => void;
  status?: "live" | "connecting" | "offline";
  statusNode?: ReactNode;
}) {
  const t = useT();
  return (
    <header className="header">
      <div className="header-row">
        <a className="brand" href="#/" aria-label={t.homeAria}>
          🛒 {t.appName}
        </a>
        {statusNode}
        {!statusNode && status && (
          <span className={"status status-" + status} aria-live="polite">
            <span className="status-dot" aria-hidden="true" />
            {status === "live" ? t.live : status === "connecting" ? t.connecting : t.offline}
          </span>
        )}
        <TextSizeButton size={size} setSize={setSize} />
        <LanguageButton />
      </div>
    </header>
  );
}

/* ---------------- Banner ---------------- */

function Banner({ message, onClose }: { message: string; onClose: () => void }) {
  useEffect(() => {
    const t = window.setTimeout(onClose, 4000);
    return () => window.clearTimeout(t);
  }, [message, onClose]);
  return (
    <div className="banner" role="status">
      {message}
    </div>
  );
}

/* ---------------- Modal ---------------- */

function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

/* ---------------- Home hub ---------------- */

function Home({ size, setSize }: { size: TextSize; setSize: (s: TextSize) => void }) {
  const t = useT();
  const [recent] = useState<RecentList[]>(loadRecent);
  const [active] = useState<ActiveList | null>(loadActive);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [qrOpen, setQrOpen] = useState(false);

  const activeEntry = active ? recent.find((r) => r.token === active.token) : undefined;
  const activeLabel = activeEntry?.label;

  async function create() {
    setBusy(true);
    setError("");
    try {
      const snap = await api.createBoard([]);
      if (snap.board_token) {
        rememberList({ token: snap.board_token, kind: "board", label: "Shopping List", boardId: snap.board_id });
        saveActive({ token: snap.board_token, kind: "board" });
        go("#/b/" + snap.board_token);
      }
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Header size={size} setSize={setSize} />
      <main className="page">
        <button type="button" className="hub-card" onClick={() => go("#/lists")}>
          <span className="hub-title">📋 {t.myLists}</span>
          <span className="hub-sub">
            {recent.length === 0
              ? t.startFirstList
              : t.savedLists(recent.length)}
          </span>
          <span className="hub-arrow" aria-hidden="true">
            ›
          </span>
        </button>

        {active ? (
          <button type="button" className="hub-card hub-card-stores" onClick={() => go(listHash(active))}>
            <span className="hub-title">🏬 {t.stores}</span>
            <span className="hub-sub">{activeEntry && activeLabel ? t.openLabel(displayListLabel(activeEntry, t)) : t.openCurrentList}</span>
            <span className="hub-arrow" aria-hidden="true">
              ›
            </span>
          </button>
        ) : (
          <section className="hub-card hub-card-stores hub-static">
            <span className="hub-title">🏬 {t.stores}</span>
            <span className="hub-sub">
              {recent.length === 0 ? t.createListToAddStores : t.pickListForStores}
            </span>
            {recent.length === 0 ? (
              <button type="button" className="btn btn-primary btn-big" onClick={create} disabled={busy || !isConfigured}>
                {busy ? t.creating : t.createNewList}
              </button>
            ) : (
              <button type="button" className="btn btn-primary btn-big" onClick={() => go("#/lists")}>
                {t.chooseList}
              </button>
            )}
          </section>
        )}
        <button type="button" className="hub-card hub-card-templates" onClick={() => go("#/templates")}>
          <span className="hub-title">📄 {t.templates}</span>
          <span className="hub-sub">{t.templatesSub}</span>
          <span className="hub-arrow" aria-hidden="true">
            ›
          </span>
        </button>

        <button type="button" className="btn btn-secondary btn-big share-app-btn" onClick={() => setQrOpen(true)}>
          {t.shareAppQr}
        </button>
        {!isConfigured && <p className="error">{t.notConfigured}</p>}
        {error && <p className="error">{error}</p>}
      </main>
      {qrOpen && <ShareAppModal onClose={() => setQrOpen(false)} />}
    </>
  );
}

/* ---------------- My Lists ---------------- */

function MyLists({ size, setSize }: { size: TextSize; setSize: (s: TextSize) => void }) {
  const t = useT();
  const [recent, setRecent] = useState<RecentList[]>(loadRecent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [renaming, setRenaming] = useState<RecentList | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [removing, setRemoving] = useState<RecentList | null>(null);
  const [editing, setEditing] = useState(false);

  async function create() {
    setBusy(true);
    setError("");
    try {
      const snap = await api.createBoard([]);
      if (snap.board_token) {
        rememberList({ token: snap.board_token, kind: "board", label: "Shopping List", boardId: snap.board_id });
        saveActive({ token: snap.board_token, kind: "board" });
        go("#/b/" + snap.board_token);
      }
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Header size={size} setSize={setSize} />
      <main className="page">
        <a className="btn btn-back" href="#/">
          {t.backToHome}
        </a>
        <div className="title-row">
          <h1>{t.myLists}</h1>
          {recent.length > 0 && (
            <button type="button" className="btn btn-quiet" onClick={() => setEditing((v) => !v)} aria-pressed={editing}>
              {editing ? t.doneEditing : t.editLists}
            </button>
          )}
        </div>

        <button type="button" className="btn btn-primary btn-big btn-block-top" onClick={create} disabled={busy || !isConfigured}>
          {busy ? t.creating : t.createNewList}
        </button>
        {error && <p className="error">{error}</p>}

        {recent.length === 0 ? (
          <p className="empty">{t.noListsYet}</p>
        ) : (
          <ul className="card-list">
            {recent.map((r) => (
              <li key={r.token} className="list-card-row">
                <a
                  className="pick-card"
                  href={listHash(r)}
                  onClick={() => saveActive({ token: r.token, kind: r.kind })}
                >
                  <span className="pick-title">{displayListLabel(r, t)}</span>
                  <span className="pick-sub">{r.kind === "board" ? t.allStores : t.oneStore}</span>
                  <span className="hub-arrow" aria-hidden="true">
                    ›
                  </span>
                </a>
                {editing && (
                  <div className="row-actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        setRenaming(r);
                        setRenameValue(r.label);
                      }}
                    >
                      {t.rename}
                    </button>
                    <button type="button" className="btn btn-danger-outline" onClick={() => setRemoving(r)}>
                      {t.remove}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </main>

      {renaming && (
        <Modal title={t.renameList} onClose={() => setRenaming(null)}>
          <p className="hint">{t.renameListHint}</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              renameRecent(renaming.token, renameValue.trim() || renaming.label);
              setRecent(loadRecent());
              setRenaming(null);
            }}
          >
            <input
              className="input input-block"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              aria-label={t.listName}
              autoFocus
            />
            <div className="modal-actions">
              <button type="submit" className="btn btn-primary">
                {t.saveName}
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setRenaming(null)}>
                {t.cancel}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {removing && (
        <Modal title={t.removeFromMyLists} onClose={() => setRemoving(null)}>
          <p>{t.removeFromMyListsBody(displayListLabel(removing, t))}</p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                forgetList(removing.token);
                setRecent(loadRecent());
                setRemoving(null);
              }}
            >
              {t.yesRemove}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setRemoving(null)}>
              {t.cancel}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

/* ---------------- Voice panel ---------------- */

function VoicePanel({
  storeId,
  storeName,
  onAdd,
  onClose,
}: {
  storeId: string;
  storeName: string;
  onAdd: (names: string[]) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();

  const supported = getSpeechRecognition() !== null;
  const [listening, setListening] = useState(false);
  const [lines, setLines] = useState<string[]>(() => loadVoiceDraft(storeId));
  const [current, setCurrent] = useState("");
  const [msg, setMsg] = useState("");
  const [fallbackText, setFallbackText] = useState("");
  const [saving, setSaving] = useState(false);

  const wantListen = useRef(false);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const priorLines = useRef<string[]>([]); // finished lines from earlier recognition sessions
  const baseText = useRef(""); // unfinished text carried over from an earlier session
  const sessionFinal = useRef(""); // final text of the current recognition session
  const skipDone = useRef(0); // finished lines already moved into lines
  const restarts = useRef(0);
  const startedAt = useRef(0);
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const currentRef = useRef(current);
  currentRef.current = current;

  const persist = (l: string[]) => saveVoiceDraft(storeId, l);

  const addLines = (add: string[]) => {
    if (add.length === 0) return;
    setLines((prev) => {
      const next = [...prev, ...add];
      persist(next);
      return next;
    });
  };

  /** Recompute from the whole transcript (derived, never appended), so repeats cannot duplicate lines. */
  const recompute = (interim: string) => {
    const full = [baseText.current, sessionFinal.current, interim].filter(Boolean).join(" ");
    const { done, current: cur } = splitVoiceLines(full);
    const allDone = [...priorLines.current, ...done];
    if (allDone.length > skipDone.current) {
      addLines(allDone.slice(skipDone.current));
      skipDone.current = allDone.length;
    }
    setCurrent(cur);
  };

  const resetTranscript = () => {
    priorLines.current = [];
    skipDone.current = 0;
    baseText.current = "";
    sessionFinal.current = "";
  };

  /** Throw away the active recognition session and its buffered results, then start fresh if still listening. */
  const discardSessionAndRestart = () => {
    resetTranscript();
    const rec = recRef.current;
    recRef.current = null;
    if (rec) {
      // Detach handlers first so late results / finalizations from this session are ignored.
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        /* ignore */
      }
    }
    if (wantListen.current) {
      restarts.current = 0;
      window.setTimeout(() => {
        if (wantListen.current && !recRef.current) startSessionRef.current();
      }, 200);
    }
  };

  const commitCurrent = () => {
    const cur = currentRef.current.trim();
    if (!cur) return;
    addLines([cur]);
    setCurrent("");
    currentRef.current = "";
    // Clear the recognizer buffer so the just-finished words cannot come back as a duplicate draft.
    discardSessionAndRestart();
  };

  const startSessionRef = useRef<() => void>(() => {});

  const startSession = useCallback(() => {
    const Ctor = getSpeechRecognition();
    if (!Ctor || !wantListen.current) return;
    const rec = new Ctor();
    rec.lang = speechLangFor(getLang());
    rec.continuous = true;
    rec.interimResults = true;
    sessionFinal.current = "";
    startedAt.current = Date.now();
    rec.onresult = (e) => {
      const { finalText, interim } = joinResults(e.results);
      sessionFinal.current = finalText;
      restarts.current = 0;
      recompute(interim);
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        wantListen.current = false;
        setMsg(tr_().micNotAllowed);
      } else if (e.error === "audio-capture") {
        wantListen.current = false;
        setMsg(tr_().noMic);
      } else if (e.error !== "no-speech" && e.error !== "aborted") {
        // network / other: let onend decide whether to restart
      }
    };
    rec.onend = () => {
      recRef.current = null;
      recompute("");
      const full = [baseText.current, sessionFinal.current].filter(Boolean).join(" ");
      const { done, current: cur } = splitVoiceLines(full);
      priorLines.current = [...priorLines.current, ...done];
      baseText.current = cur;
      sessionFinal.current = "";
      if (wantListen.current) {
        // Safari often stops by itself after a pause; restart while the user still wants to listen.
        const ranBriefly = Date.now() - startedAt.current < 800;
        restarts.current = ranBriefly ? restarts.current + 1 : 0;
        if (restarts.current > 4) {
          wantListen.current = false;
          setListening(false);
          setMsg(tr_().voiceStopped);
          return;
        }
        window.setTimeout(() => startSession(), isIOS() ? 250 : 100);
      } else {
        setListening(false);
      }
    };
    recRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      // start() throws if called too quickly after a stop; retry once.
      window.setTimeout(() => {
        if (wantListen.current && recRef.current === rec) {
          try {
            rec.start();
          } catch {
            setListening(false);
          }
        }
      }, 400);
    }
  }, []);
  startSessionRef.current = startSession;

  const startListening = () => {
    if (!supported) return;
    setMsg("");
    wantListen.current = true;
    restarts.current = 0;
    startSession();
  };

  const stopListening = () => {
    wantListen.current = false;
    const rec = recRef.current;
    if (rec) rec.stop();
    else setListening(false);
  };

  useEffect(() => {
    if (supported) startListening();
    return () => {
      wantListen.current = false;
      recRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // If the page is hidden (screen sleep), keep the unfinished line too.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") {
        const cur = currentRef.current.trim();
        if (cur) persist([...linesRef.current, cur]);
      }
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function removeLine(i: number) {
    setLines((prev) => {
      const next = prev.filter((_, j) => j !== i);
      persist(next);
      return next;
    });
  }

  async function doneAndAdd() {
    wantListen.current = false;
    recRef.current?.stop();
    const cur = currentRef.current.trim();
    const all = cur ? [...linesRef.current, cur] : [...linesRef.current];
    if (all.length === 0) {
      persist([]);
      onClose();
      return;
    }
    setSaving(true);
    try {
      await onAdd(all);
      persist([]);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  function cancel() {
    wantListen.current = false;
    recRef.current?.abort();
    persist([]);
    onClose();
  }

  const pendingCount = lines.length + (current.trim() ? 1 : 0);

  return (
    <section className="card voice-panel" aria-label={t.speakItems}>
      <h2>{t.speakItemsFor(storeName)}</h2>
      {supported ? (
        <p className="voice-instructions">{t.voiceInstructions}</p>
      ) : (
        <div className="fallback-dictation">
          <p className="voice-instructions">
            {t.fallbackInstructions}
          </p>
          <label className="sr-only" htmlFor="fallback-dictate">
            {t.speakOrType}
          </label>
          <textarea
            id="fallback-dictate"
            className="input input-block fallback-textarea"
            value={fallbackText}
            onChange={(e) => setFallbackText(e.target.value)}
            placeholder={t.fallbackPlaceholder}
            autoFocus
            rows={3}
          />
          {fallbackText.trim() && (
            <ol className="voice-lines" aria-label={t.itemsToAdd}>
              {parseItems(fallbackText).map((l, i) => (
                <li key={i} className="voice-line">
                  <span className="voice-num">{i + 1}.</span>
                  <span className="voice-text">{l}</span>
                </li>
              ))}
            </ol>
          )}
          <div className="voice-actions">
            <button
              type="button"
              className="btn btn-primary btn-big"
              disabled={!fallbackText.trim() || saving}
              onClick={async () => {
                const names = parseItems(fallbackText);
                if (names.length === 0) return;
                setSaving(true);
                try {
                  await onAdd(names);
                  setFallbackText("");
                  onClose();
                } finally {
                  setSaving(false);
                }
              }}
            >
              {t.add}
            </button>
            <button type="button" className="btn btn-secondary" onClick={cancel}>
              {t.cancel}
            </button>
          </div>
        </div>
      )}

      {supported && (<>
      {listening ? (
        <div className="listening" role="status">
          <span className="pulse" aria-hidden="true" /> {t.listening}
        </div>
      ) : (
        supported && (
          <button type="button" className="btn btn-speak btn-big" onClick={startListening}>
            {t.speakItemsBtn}
          </button>
        )
      )}
      {msg && <p className="hint">{msg}</p>}

      <ol className="voice-lines" aria-live="polite">
        {lines.map((l, i) => (
          <li key={i} className="voice-line">
            <span className="voice-num">{i + 1}.</span>
            <span className="voice-text">{l}</span>
            <button type="button" className="btn btn-remove-line" aria-label={t.removeLineAria(i + 1, l)} onClick={() => removeLine(i)}>
              {t.removeLine}
            </button>
          </li>
        ))}
        {(current || listening) && (
          <li className="voice-line voice-current">
            <span className="voice-num">{lines.length + 1}.</span>
            <span className="voice-text">{current || <em>…</em>}</span>
          </li>
        )}
      </ol>
      {lines.length === 0 && !current && !listening && <p className="empty">{t.noItemsHeard}</p>}

      {listening && current && (
        <button type="button" className="btn btn-secondary" onClick={commitCurrent}>
          {t.finishThisLine}
        </button>
      )}

      <div className="voice-actions">
        <button type="button" className="btn btn-primary btn-big" onClick={doneAndAdd} disabled={saving}>
          {saving ? t.adding : t.doneAdd(pendingCount)}
        </button>
        {listening && (
          <button type="button" className="btn btn-stop" onClick={stopListening}>
            {t.stopListening}
          </button>
        )}
        <button type="button" className="btn btn-secondary" onClick={cancel}>
          {t.cancel}
        </button>
      </div>
      </>
      )}
    </section>
  );
}

/* ---------------- Store item screen ---------------- */

function StoreScreen({
  token,
  store,
  snap,
  isBoard,
  run,
  setBanner,
}: {
  token: string;
  store: Store;
  snap: Snapshot;
  isBoard: boolean;
  run: (fn: () => Promise<Snapshot>) => Promise<Snapshot | null>;
  setBanner: (s: string) => void;
}) {
  const [text, setText] = useState("");
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [moveItem, setMoveItem] = useState<Item | null>(null);
  const [addingStoreInMove, setAddingStoreInMove] = useState(false);
  const [newStoreName, setNewStoreName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(store.name);
  const [deleting, setDeleting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<Item | null>(null);
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const t = useT();

  const items = snap.items.filter((i) => i.store_id === store.id);
  const open = items.filter((i) => !i.checked);
  const done = items.filter((i) => i.checked);
  const tr = useTranslator(items.map((i) => i.name));

  async function addTyped(e?: FormEvent) {
    e?.preventDefault();
    const names = parseItems(text);
    if (names.length === 0) return;
    setText("");
    await run(() => api.addItems(token, store.id, names));
    inputRef.current?.focus();
  }

  async function share() {
    if (!store.share_token) return;
    const r = await shareLink(t.storeShareTitle(store.name), t.storeShareTitle(store.name), storeLink(store.share_token));
    if (r === "copied") setBanner(t.linkCopied);
    else if (r === "failed") setBanner(t.couldNotCopy + storeLink(store.share_token));
  }

  const backHref = isBoard && snap.board_token ? "#/b/" + snap.board_token : "#/";

  function renderItem(item: Item) {
    const expanded = expandedItemId === item.id;
    return (
      <li key={item.id} className={"item" + (item.checked ? " is-checked" : "") + (expanded ? " is-expanded" : "")}>
        <div className="item-main">
          <button
            type="button"
            className="check-btn"
            aria-pressed={item.checked}
            aria-label={(item.checked ? t.uncross : t.crossOff) + item.name}
            onClick={(e) => {
              e.stopPropagation();
              setExpandedItemId(null);
              void run(() => api.setChecked(token, item.id, !item.checked));
            }}
          >
            <span className="checkbox" aria-hidden="true">
              {item.checked ? "✓" : ""}
            </span>
          </button>
          <button
            type="button"
            className="item-toggle"
            aria-expanded={expanded}
            aria-label={item.name + (expanded ? t.hideMoveRemove : t.showMoveRemove)}
            onClick={() => setExpandedItemId(expanded ? null : item.id)}
          >
            <span className="item-name">{tr.show(item.name)}</span>
          </button>
        </div>
        {expanded && (
          <div className="item-buttons">
            {!item.checked && (
              <button
                type="button"
                className="btn btn-move"
                onClick={() => {
                  setExpandedItemId(null);
                  setAddingStoreInMove(false);
                  setMoveItem(item);
                }}
              >
                {t.move}
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary"
              aria-label={t.remove + " " + item.name}
              onClick={() => {
                setExpandedItemId(null);
                setConfirmRemove(item);
              }}
            >
              {t.remove}
            </button>
          </div>
        )}
      </li>
    );
  }

  return (
    <>
      <a className="btn btn-back" href={backHref}>
        {isBoard ? t.backToStores : t.home}
      </a>

      <section className="store-title-row">
        <h1 className="store-heading">{store.name}</h1>
        <span className="count">{itemsLeftLabel(open.length, t)}</span>
      </section>

      <div className="store-top-actions">
        <button type="button" className="btn btn-share" onClick={share}>
          {t.shareThisStore}
        </button>
        {isBoard && (
          <button type="button" className="btn btn-quiet" onClick={() => setOptionsOpen((v) => !v)} aria-expanded={optionsOpen}>
            {optionsOpen ? t.hideStoreOptions : t.storeOptions}
          </button>
        )}
      </div>
      {isBoard && optionsOpen && (
        <div className="options-panel">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setRenameValue(store.name);
              setRenaming(true);
            }}
          >
            {t.renameStore}
          </button>
          <button type="button" className="btn btn-danger-outline" onClick={() => setDeleting(true)}>
            {t.deleteStore}
          </button>
        </div>
      )}

      <TranslateButton tr={tr} disabled={items.length === 0} />

      {!voiceOpen ? (
        <section className="card add-card">
          <form className="addrow" onSubmit={addTyped}>
            <label className="add-label" htmlFor="add-item">
              {t.addAnItem}
            </label>
            <div className="addrow-line">
              <input
                id="add-item"
                ref={inputRef}
                className="input"
                type="text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={t.itemPlaceholder}
                autoComplete="off"
                enterKeyHint="done"
              />
              <button type="submit" className="btn btn-primary" disabled={!text.trim()}>
                {t.add}
              </button>
            </div>
          </form>
          <button type="button" className="btn btn-speak btn-big" onClick={() => setVoiceOpen(true)}>
            {t.speakItemsBtn}
          </button>
        </section>
      ) : (
        <VoicePanel
          storeId={store.id}
          storeName={store.name}
          onAdd={async (names) => {
            await run(() => api.addItems(token, store.id, names));
          }}
          onClose={() => setVoiceOpen(false)}
        />
      )}

      <section className="card">
        <h2 className="section-title">{t.toBuy(open.length)}</h2>
        {open.length === 0 ? (
          <p className="empty">{items.length === 0 ? t.nothingYet : t.allCrossedOff}</p>
        ) : (
          <ul className="items">{open.map(renderItem)}</ul>
        )}
      </section>

      {done.length > 0 && (
        <section className="card crossed-card">
          <h2 className="section-title">{t.crossedOff(done.length)}</h2>
          <p className="hint">{t.tapCircleBack}</p>
          <ul className="items">{done.map(renderItem)}</ul>
          <p className="hint cleanup-note">{t.cleanupNote}</p>
          <button type="button" className="btn btn-secondary clear-btn" onClick={() => setClearing(true)}>
            {t.clearCrossedOff(done.length)}
          </button>
        </section>
      )}

      {items.length > 0 && (
        <button type="button" className="btn btn-secondary btn-big template-btn" onClick={() => setSavingTemplate(true)}>
          {t.saveAsTemplate}
        </button>
      )}

      {savingTemplate && (
        <SaveTemplateModal snap={snap} onlyStoreId={store.id} onClose={() => setSavingTemplate(false)} />
      )}

      {moveItem && (
        <Modal
          title={t.moveToWhichStore(tr.show(moveItem.name))}
          onClose={() => {
            setMoveItem(null);
            setAddingStoreInMove(false);
          }}
        >
          <p className="hint">{t.moveHint}</p>
          {!addingStoreInMove && (
            <div className="modal-list">
              {snap.stores
                .filter((s) => s.id !== moveItem.store_id)
                .map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className="btn btn-target"
                    onClick={() => {
                      const it = moveItem;
                      setMoveItem(null);
                      void run(() => api.moveItem(token, it.id, s.id)).then((r) => {
                        if (r) setBanner(t.movedTo(it.name, s.name));
                      });
                    }}
                  >
                    {s.name}
                  </button>
                ))}
              <button
                type="button"
                className="btn btn-chip"
                onClick={() => {
                  setAddingStoreInMove(true);
                  setNewStoreName("");
                }}
              >
                {t.newStoreChip}
              </button>
            </div>
          )}
          {addingStoreInMove && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const it = moveItem;
                const name = newStoreName.trim();
                if (!name) return;
                setAddingStoreInMove(false);
                setMoveItem(null);
                void run(() => api.addStore(token, name)).then(async (added) => {
                  if (added?.new_store_id) {
                    const to = added.new_store_id;
                    const r = await run(() => api.moveItem(token, it.id, to));
                    if (r) setBanner(t.movedTo(it.name, name));
                  }
                });
              }}
            >
              <input
                className="input input-block"
                value={newStoreName}
                onChange={(e) => setNewStoreName(e.target.value)}
                aria-label={t.newStoreName}
                placeholder={t.newStoreName}
                autoFocus
              />
              <div className="modal-actions">
                <button type="submit" className="btn btn-primary" disabled={!newStoreName.trim()}>
                  {t.addStoreAndMove}
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setAddingStoreInMove(false)}>
                  {t.back}
                </button>
              </div>
            </form>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-block"
            onClick={() => {
              setMoveItem(null);
              setAddingStoreInMove(false);
            }}
          >
            {t.cancel}
          </button>
        </Modal>
      )}

      {confirmRemove && (
        <Modal title={t.removeItemTitle(confirmRemove.name)} onClose={() => setConfirmRemove(null)}>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                const it = confirmRemove;
                setConfirmRemove(null);
                void run(() => api.deleteItem(token, it.id));
              }}
            >
              {t.yesRemove}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setConfirmRemove(null)}>
              {t.cancel}
            </button>
          </div>
        </Modal>
      )}

      {renaming && (
        <Modal title={t.renameStoreTitle} onClose={() => setRenaming(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setRenaming(false);
              void run(() => api.renameStore(token, store.id, renameValue));
            }}
          >
            <input className="input input-block" value={renameValue} onChange={(e) => setRenameValue(e.target.value)} aria-label={t.storeName} autoFocus />
            <div className="modal-actions">
              <button type="submit" className="btn btn-primary" disabled={!renameValue.trim()}>
                {t.saveName}
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setRenaming(false)}>
                {t.cancel}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {deleting && (
        <Modal title={t.deleteStoreTitle(store.name)} onClose={() => setDeleting(false)}>
          <p>{t.deleteStoreBody(store.name)}</p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                setDeleting(false);
                void run(() => api.deleteStore(token, store.id)).then(() => go(backHref));
              }}
            >
              {t.yesDeleteStore}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setDeleting(false)}>
              {t.cancel}
            </button>
          </div>
        </Modal>
      )}

      {clearing && (
        <Modal title={t.clearCrossedTitle} onClose={() => setClearing(false)}>
          <p>{t.clearCrossedBody(store.name)}</p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                setClearing(false);
                void run(() => api.clearChecked(token, store.id));
              }}
            >
              {t.yesClearThem}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setClearing(false)}>
              {t.cancel}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

/* ---------------- Stores screen ---------------- */

function StoresScreen({
  token,
  snap,
  run,
  setBanner,
}: {
  token: string;
  snap: Snapshot;
  run: (fn: () => Promise<Snapshot>) => Promise<Snapshot | null>;
  setBanner: (s: string) => void;
}) {
  const [addOpen, setAddOpen] = useState(false);
  const [customStore, setCustomStore] = useState("");
  const [savingTemplate, setSavingTemplate] = useState(false);
  const boardToken = snap.board_token;
  const t = useT();

  async function addStoreNamed(name: string) {
    const n = name.trim();
    if (!n) return;
    await run(() => api.addStore(token, n));
  }

  async function shareAll() {
    if (!boardToken) return;
    const r = await shareLink(t.shareAllTitle, t.shareAllText, boardLink(boardToken));
    if (r === "copied") setBanner(t.linkCopied);
    else if (r === "failed") setBanner(t.couldNotCopy + boardLink(boardToken));
  }

  return (
    <>
      <div className="nav-row">
        <a className="btn btn-back" href="#/lists">
          {t.backMyLists}
        </a>
        <button type="button" className="btn btn-share" onClick={shareAll}>
          {t.shareAllStores}
        </button>
      </div>
      <h1 className="screen-title">{t.stores}</h1>
      <p className="hint">{t.tapStoreHint}</p>

      {snap.stores.length === 0 ? (
        <p className="empty">{t.noStoresYet}</p>
      ) : (
        <ul className="card-list">
          {snap.stores.map((s) => {
            const left = snap.items.filter((i) => i.store_id === s.id && !i.checked).length;
            return (
              <li key={s.id}>
                <a className="pick-card store-card" href={"#/b/" + token + "/s/" + s.id}>
                  <span className="pick-title">{s.name}</span>
                  <span className={"pick-sub" + (left === 0 ? " muted" : "")}>{itemsLeftLabel(left, t)}</span>
                  <span className="hub-arrow" aria-hidden="true">
                    ›
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}

      {!addOpen ? (
        <button type="button" className="btn btn-add-store btn-big" onClick={() => setAddOpen(true)} aria-expanded={false}>
          {t.addAStore}
        </button>
      ) : (
        <section className="card" aria-label={t.addAStoreAria}>
          <h2>{t.addAStoreTitle}</h2>
          <div className="chips">
            {STARTER_STORES.filter((n) => !snap.stores.some((s) => s.name.toLowerCase() === n.toLowerCase())).map((n) => (
              <button key={n} type="button" className="btn btn-chip" onClick={() => void addStoreNamed(starterLabel(n, t))}>
                ＋ {starterLabel(n, t)}
              </button>
            ))}
          </div>
          <form
            className="addrow-line"
            onSubmit={(e) => {
              e.preventDefault();
              void addStoreNamed(customStore).then(() => setCustomStore(""));
            }}
          >
            <label className="sr-only" htmlFor="new-store">
              {t.newStoreName}
            </label>
            <input
              id="new-store"
              className="input"
              value={customStore}
              onChange={(e) => setCustomStore(e.target.value)}
              placeholder={t.otherStoreName}
              autoComplete="off"
              enterKeyHint="done"
            />
            <button type="submit" className="btn btn-primary" disabled={!customStore.trim()}>
              {t.addStore}
            </button>
          </form>
          <button type="button" className="btn btn-secondary btn-block" onClick={() => setAddOpen(false)}>
            {t.doneAddingStores}
          </button>
        </section>
      )}

      {snap.stores.length > 0 && (
        <button type="button" className="btn btn-secondary btn-big template-btn" onClick={() => setSavingTemplate(true)}>
          {t.saveAsTemplate}
        </button>
      )}
      {savingTemplate && <SaveTemplateModal snap={snap} onClose={() => setSavingTemplate(false)} />}
    </>
  );
}

/* ---------------- List loader (board or single-store link) ---------------- */

function ListView({
  token,
  storeId,
  size,
  setSize,
}: {
  token: string;
  storeId?: string;
  size: TextSize;
  setSize: (s: TextSize) => void;
}) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<"live" | "connecting" | "offline">("connecting");
  const [banner, setBanner] = useState("");
  const refreshTimer = useRef<number | null>(null);

  // Who's Here (presence) + live messages
  const [myPid] = useState(getPersonId);
  const [profile, setProfile] = useState<Profile>(loadProfile);
  const [people, setPeople] = useState<Person[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [toast, setToast] = useState<ChatMessage | null>(null);
  const [whoOpen, setWhoOpen] = useState(false);
  const [replyTo, setReplyTo] = useState<Person | null | undefined>(undefined);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const rejoinTimer = useRef<number | null>(null);
  const [rejoinTick, setRejoinTick] = useState(0);
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const t = useT();

  const refresh = useCallback(async () => {
    try {
      const s = await api.get(token);
      setSnap(s);
      setError("");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setLoading(false);
    }
  }, [token]);

  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => void refresh(), 150);
  }, [refresh]);

  useEffect(() => {
    setLoading(true);
    void refresh();
  }, [refresh]);

  // Remember this list on this phone and make it the active list.
  useEffect(() => {
    if (!snap) return;
    if (snap.scope === "board") {
      const names = snap.stores.map((s) => s.name);
      rememberList({
        token,
        kind: "board",
        label: names.length ? "List: " + names.join(", ") : "Shopping List",
        boardId: snap.board_id,
      });
      saveActive({ token, kind: "board" });
    } else {
      const s = snap.stores.find((x) => x.id === snap.focus_store_id);
      rememberList({ token, kind: "store", label: s ? s.name + " list" : "Store list", boardId: snap.board_id });
      saveActive({ token, kind: "store" });
    }
  }, [snap, token]);

  // Which store this person is looking at (name only, never a token).
  let viewingStore = "";
  if (snap) {
    if (snap.scope === "store") viewingStore = snap.stores.find((x) => x.id === snap.focus_store_id)?.name ?? "";
    else if (storeId) viewingStore = snap.stores.find((x) => x.id === storeId)?.name ?? "";
    else viewingStore = "All stores"; // sent as-is; translated for display in Who's Here
  }
  const viewingRef = useRef(viewingStore);
  viewingRef.current = viewingStore;

  // Presence updates: send promptly, but never faster than one every ~1.2 s (latest state
  // wins), so quick store switches or saving Your Info never hit Supabase's
  // "presence rate limit". A short poll also re-sends if the change was not delivered yet.
  const lastTrackAt = useRef(0);
  const lastSent = useRef("");
  const whoRef = useRef(new Map<string, { name: string; phone: string; store: string }>());
  const subscribedRef = useRef(false);
  const currentPayload = () => ({
    pid: myPid,
    name: profileRef.current.name.trim().slice(0, 40),
    phone: profileRef.current.phone.trim().slice(0, 25),
    store: viewingRef.current,
  });
  const sendTrack = useCallback((force = false) => {
    const ch = channelRef.current;
    if (!ch || !subscribedRef.current) return;
    const payload = currentPayload();
    const key = JSON.stringify(payload);
    if (!force && key === lastSent.current) return;
    if (Date.now() - lastTrackAt.current < 1200) return; // the poll below will send it
    lastTrackAt.current = Date.now();
    lastSent.current = key;
    void ch.track(payload);
    // Supabase sometimes does not relay presence *updates* (e.g. a changed name) to other
    // clients, so also announce our info over broadcast, which is delivered reliably.
    void ch.send({ type: "broadcast", event: "who", payload });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myPid]);

  const trackSelf = useCallback(() => sendTrack(), [sendTrack]);

  useEffect(() => {
    trackSelf();
  }, [viewingStore, profile, trackSelf]);

  useEffect(() => {
    const id = window.setInterval(() => sendTrack(), 1500);
    return () => window.clearInterval(id);
  }, [sendTrack]);

  // Live updates: database triggers broadcast "changed" on board:<board_id>.
  const boardId = snap?.board_id;
  useEffect(() => {
    if (!supabase || !boardId) return;
    const client = supabase;
    setStatus("connecting");
    const channel = client.channel("board:" + boardId, {
      config: { presence: { key: myPid }, broadcast: { self: false } },
    });
    channelRef.current = channel;
    const readPeople = () => {
      const state = channel.presenceState<{ pid: string; name?: string; phone?: string; store?: string }>();
      const list: Person[] = [];
      for (const key of Object.keys(state)) {
        const metas = state[key];
        // The newest metadata is the last entry.
        const meta = metas[metas.length - 1];
        if (!meta) continue;
        const pid = meta.pid || key;
        const known = whoRef.current.get(pid);
        list.push({
          pid,
          name: known ? known.name : typeof meta.name === "string" ? meta.name : "",
          phone: known ? known.phone : typeof meta.phone === "string" ? meta.phone : "",
          store: known ? known.store : typeof meta.store === "string" ? meta.store : "",
        });
      }
      setPeople(list);
    };
    channel
      .on("broadcast", { event: "changed" }, () => scheduleRefresh())
      .on("presence", { event: "sync" }, readPeople)
      .on("presence", { event: "join" }, () => {
          readPeople();
          // Tell anyone who just joined who we are (they may have missed earlier updates).
          const ch = channelRef.current;
          if (ch && subscribedRef.current) void ch.send({ type: "broadcast", event: "who", payload: currentPayload() });
        })
      .on("presence", { event: "leave" }, readPeople)
      .on("broadcast", { event: "who" }, ({ payload }) => {
        const w = payload as { pid?: string; name?: string; phone?: string; store?: string };
        if (!w || typeof w.pid !== "string" || w.pid === myPid) return;
        const upd = {
          name: typeof w.name === "string" ? w.name.slice(0, 40) : "",
          phone: typeof w.phone === "string" ? w.phone.slice(0, 25) : "",
          store: typeof w.store === "string" ? w.store.slice(0, 60) : "",
        };
        whoRef.current.set(w.pid, upd);
        setPeople((prev) => prev.map((p) => (p.pid === w!.pid ? { ...p, ...upd } : p)));
      })
      .on("broadcast", { event: "chat" }, ({ payload }) => {
        const m = payload as ChatMessage;
        if (!m || typeof m.text !== "string" || m.fromPid === myPid) return;
        if (m.toPid && m.toPid !== myPid) return; // direct message for someone else
        const msg: ChatMessage = { ...m, text: m.text.slice(0, 200), fromName: String(m.fromName ?? "").slice(0, 40) };
        setMessages((prev) => [...prev, msg].slice(-50));
        setToast(msg);
      })
      .subscribe((st) => {
        if (st === "SUBSCRIBED") {
          setStatus("live");
          subscribedRef.current = true;
          lastTrackAt.current = 0;
          lastSent.current = "";
          sendTrack(true);
          void refresh();
        } else if (st === "CHANNEL_ERROR" || st === "TIMED_OUT" || st === "CLOSED") {
          if (channelRef.current === channel) subscribedRef.current = false;
          setStatus(navigator.onLine ? "connecting" : "offline");
          // The server can drop a channel (e.g. presence rate limit). Rejoin so the
          // Live button and Who's Here recover on their own.
          if (channelRef.current === channel && navigator.onLine) {
            if (rejoinTimer.current) window.clearTimeout(rejoinTimer.current);
            rejoinTimer.current = window.setTimeout(() => {
              if (channelRef.current !== channel) return;
              void client.removeChannel(channel).finally(() => {
                if (channelRef.current === channel || channelRef.current === null) setRejoinTick((t) => t + 1);
              });
            }, 3000);
          }
        }
      });
    const wake = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const online = () => {
      setStatus("connecting");
      void refresh();
    };
    const offline = () => setStatus("offline");
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("pageshow", wake);
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    const poll = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 15000);
    return () => {
      channelRef.current = null;
      subscribedRef.current = false;
      if (rejoinTimer.current) window.clearTimeout(rejoinTimer.current);

      void client.removeChannel(channel);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("pageshow", wake);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      window.clearInterval(poll);
    };
  }, [boardId, refresh, scheduleRefresh, myPid, sendTrack, rejoinTick]);

  async function run(fn: () => Promise<Snapshot>) {
    try {
      const s = await fn();
      setSnap(s);
      setError("");
      return s;
    } catch (e) {
      setError(friendlyError(e));
      return null;
    }
  }

  let body: ReactNode;
  if (loading && !snap) {
    body = <p className="lead">{t.loadingList}</p>;
  } else if (!snap) {
    body = (
      <section className="card">
        <h1>{t.listNotAvailable}</h1>
        <p className="error">{error || t.listCouldNotLoad}</p>
        <a className="btn btn-primary" href="#/">
          {t.goToHome}
        </a>
      </section>
    );
  } else if (snap.scope === "store") {
    const store = snap.stores.find((s) => s.id === snap.focus_store_id);
    body = store ? (
      <StoreScreen key={store.id} token={token} store={store} snap={snap} isBoard={false} run={run} setBanner={setBanner} />
    ) : (
      <p className="error">{t.storeNotAvailable}</p>
    );
  } else if (storeId) {
    const store = snap.stores.find((s) => s.id === storeId);
    body = store ? (
      <StoreScreen key={store.id} token={token} store={store} snap={snap} isBoard={true} run={run} setBanner={setBanner} />
    ) : (
      <>
        <p className="error">{t.storeNotInList}</p>
        <a className="btn btn-back" href={"#/b/" + token}>
          {t.backToStores}
        </a>
      </>
    );
  } else {
    body = <StoresScreen token={token} snap={snap} run={run} setBanner={setBanner} />;
  }

  return (
    <>
      <Header
        size={size}
        setSize={setSize}
        statusNode={
          snap ? (
            <LiveButton
              status={status}
              count={Math.max(people.length, 1)}
              onClick={() => {
                setReplyTo(undefined);
                setWhoOpen(true);
              }}
            />
          ) : undefined
        }
      />
      {toast && (
        <MessageToast
          message={toast}
          onDismiss={() => setToast(null)}
          onReply={() => {
            const from = people.find((p) => p.pid === toast.fromPid) ?? { pid: toast.fromPid, name: toast.fromName, phone: "", store: "" };
            setReplyTo(toast.toPid ? from : null);
            setToast(null);
            setWhoOpen(true);
          }}
        />
      )}
      {whoOpen && (
        <WhoIsHere
          key={replyTo === undefined ? "list" : "reply-" + (replyTo?.pid ?? "all")}
          people={people}
          myPid={myPid}
          profile={profile}
          messages={messages}
          connected={status === "live"}
          initialComposeTo={replyTo}
          onClose={() => {
            setWhoOpen(false);
            setReplyTo(undefined);
          }}
          onSaveProfile={(p) => {
            setProfile(p);
            saveProfile(p);
            profileRef.current = p;
          }}
          onSend={(toPid, text) => {
            const ch = channelRef.current;
            if (!ch) return;
            const msg: ChatMessage = {
              id: crypto.randomUUID(),
              fromPid: myPid,
              fromName: profileRef.current.name.trim(),
              toPid,
              text,
              at: Date.now(),
            };
            void ch.send({ type: "broadcast", event: "chat", payload: msg });
            setMessages((prev) => [...prev, msg].slice(-50));
            setBanner(t.messageSent);
          }}
        />
      )}
      {banner && <Banner message={banner} onClose={() => setBanner("")} />}
      <main className="page">
        {error && snap && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {body}
      </main>
    </>
  );
}

export default function App() {
  const t = useT();
  // Fresh open of the bare site URL (no hash at all): jump straight back to the last-used list.
  // Tapping Home / the app title goes to "#/", which still shows the Home hub.
  useEffect(() => {
    if (window.location.hash !== "") return;
    const active = loadActive();
    const fallback = active ?? loadRecent()[0];
    if (fallback && /^[A-Za-z0-9_-]{16,64}$/.test(fallback.token)) {
      const target = (fallback.kind === "store" ? "#/s/" : "#/b/") + fallback.token;
      window.location.replace(window.location.pathname + window.location.search + target);
    }
  }, []);
  const route = useRoute();
  const [size, setSizeState] = useState<TextSize>(loadTextSize);
  const setSize = (s: TextSize) => {
    setSizeState(s);
    saveTextSize(s);
  };
  useEffect(() => {
    document.documentElement.dataset.size = size;
  }, [size]);

  if (route.kind === "board")
    return <ListView key={route.token} token={route.token} storeId={route.storeId} size={size} setSize={setSize} />;
  if (route.kind === "store") return <ListView key={"s" + route.token} token={route.token} size={size} setSize={setSize} />;
  if (route.kind === "lists") return <MyLists size={size} setSize={setSize} />;
  if (route.kind === "templates") return <TemplatesScreen header={<Header size={size} setSize={setSize} />} />;
  if (route.kind === "template")
    return <TemplateView key={route.token} token={route.token} header={<Header size={size} setSize={setSize} />} />;
  if (route.kind === "unknown")
    return (
      <>
        <Header size={size} setSize={setSize} />
        <main className="page">
          <section className="card">
            <h1>{t.pageNotFound}</h1>
            <a className="btn btn-primary" href="#/">
              {t.goToHome}
            </a>
          </section>
        </main>
      </>
    );
  return <Home size={size} setSize={setSize} />;
}
