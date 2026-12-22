import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { FormEvent } from "react";
import "./App.css";
import { api, friendlyError } from "./lib/api";
import type { Item, Snapshot, Store } from "./lib/api";
import { isConfigured, supabase } from "./lib/supabase";
import { boardLink, shareLink, storeLink } from "./lib/share";
import { parseItems } from "./lib/voiceParser";
import { getSpeechRecognition } from "./lib/speech";
import type { SpeechRecognitionLike } from "./lib/speech";
import { forgetList, loadRecent, loadTextSize, rememberList, saveTextSize } from "./lib/storage";
import type { RecentList, TextSize } from "./lib/storage";

type Route = { kind: "home" } | { kind: "board" | "store"; token: string } | { kind: "unknown" };

function parseHash(): Route {
  const h = window.location.hash.replace(/^#/, "");
  const m = h.match(/^\/(b|s)\/([A-Za-z0-9_-]{16,64})\/?$/);
  if (m) return { kind: m[1] === "b" ? "board" : "store", token: m[2] };
  if (h === "" || h === "/") return { kind: "home" };
  return { kind: "unknown" };
}

function useRoute(): Route {
  const [route, setRoute] = useState<Route>(parseHash);
  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

const STARTER_STORES = ["Costco", "Maxi", "IGA", "Pharmacy"];

/* ---------------- Header ---------------- */

function TextSizeControl({ size, setSize }: { size: TextSize; setSize: (s: TextSize) => void }) {
  const opts: { v: TextSize; label: string }[] = [
    { v: "normal", label: "Normal" },
    { v: "large", label: "Large" },
    { v: "xl", label: "Extra Large" },
  ];
  return (
    <div className="textsize" role="group" aria-label="Text size">
      <span className="textsize-label">Text Size:</span>
      {opts.map((o) => (
        <button
          key={o.v}
          type="button"
          className={"btn btn-size" + (size === o.v ? " is-active" : "")}
          aria-pressed={size === o.v}
          onClick={() => setSize(o.v)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Header({
  size,
  setSize,
  status,
  showHome,
}: {
  size: TextSize;
  setSize: (s: TextSize) => void;
  status?: "live" | "connecting" | "offline";
  showHome?: boolean;
}) {
  return (
    <header className="header">
      <div className="header-row">
        <a className="brand" href="#/" aria-label="Shopping List home">
          🛒 Shopping List
        </a>
        {status && (
          <span className={"status status-" + status} aria-live="polite">
            <span className="status-dot" aria-hidden="true" />
            {status === "live" ? "Live" : status === "connecting" ? "Connecting…" : "Offline"}
          </span>
        )}
        {showHome && (
          <a className="btn btn-secondary" href="#/">
            My Lists
          </a>
        )}
      </div>
      <TextSizeControl size={size} setSize={setSize} />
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

/* ---------------- Home ---------------- */

function Home({ size, setSize }: { size: TextSize; setSize: (s: TextSize) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recent, setRecent] = useState<RecentList[]>(loadRecent);

  async function create() {
    setBusy(true);
    setError("");
    try {
      const snap = await api.createBoard([]);
      if (snap.board_token) {
        rememberList({ token: snap.board_token, kind: "board", label: "Shopping List" });
        window.location.hash = "#/b/" + snap.board_token;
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
        <section className="card hero">
          <h1>Shared Shopping Lists</h1>
          <p className="lead">
            Make a list, add a heading for each store, and share it with family or friends. Everyone sees changes
            right away. No sign-up needed.
          </p>
          <button type="button" className="btn btn-primary btn-huge" onClick={create} disabled={busy || !isConfigured}>
            {busy ? "Creating…" : "＋ Create New Shopping List"}
          </button>
          {!isConfigured && <p className="error">The list service is not set up yet.</p>}
          {error && <p className="error">{error}</p>}
        </section>

        <section className="card">
          <h2>Recent Lists</h2>
          {recent.length === 0 ? (
            <p>Lists you open on this phone or computer will appear here.</p>
          ) : (
            <ul className="recent">
              {recent.map((r) => (
                <li key={r.token} className="recent-row">
                  <a className="btn btn-recent" href={(r.kind === "board" ? "#/b/" : "#/s/") + r.token}>
                    <span className="recent-label">{r.label}</span>
                    <span className="recent-kind">{r.kind === "board" ? "All stores" : "One store"}</span>
                  </a>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      forgetList(r.token);
                      setRecent(loadRecent());
                    }}
                  >
                    Forget
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </>
  );
}

/* ---------------- Add item box with Speak ---------------- */

function AddItemBox({ storeName, onAdd }: { storeName: string; onAdd: (names: string[]) => Promise<void> }) {
  const [text, setText] = useState("");
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState("");
  const [voiceMsg, setVoiceMsg] = useState("");
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const finalRef = useRef("");
  const supported = useMemo(() => getSpeechRecognition() !== null, []);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const names = parseItems(text);
    if (names.length === 0) return;
    setText("");
    await onAdd(names);
  }

  function stopListening() {
    recRef.current?.stop();
  }

  function startListening() {
    const Ctor = getSpeechRecognition();
    if (!Ctor) {
      setVoiceMsg("Voice input is not available in this browser. Please type the item instead.");
      return;
    }
    setVoiceMsg("");
    setHeard("");
    finalRef.current = "";
    const rec = new Ctor();
    rec.lang = navigator.language || "en-US";
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalRef.current += " " + r[0].transcript;
        else interim += r[0].transcript;
      }
      setHeard((finalRef.current + " " + interim).trim());
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed")
        setVoiceMsg("Microphone access was not allowed. Please allow the microphone, or type the item.");
      else if (e.error === "no-speech") setVoiceMsg("I did not hear anything. Tap Speak to try again.");
      else if (e.error !== "aborted") setVoiceMsg("Voice input had a problem. Please try again or type the item.");
    };
    rec.onend = () => {
      setListening(false);
      recRef.current = null;
      const names = parseItems(finalRef.current);
      finalRef.current = "";
      setHeard("");
      if (names.length > 0) void onAdd(names);
    };
    recRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      setVoiceMsg("Could not start voice input. Please type the item.");
    }
  }

  useEffect(() => () => recRef.current?.abort(), []);

  return (
    <div className="addbox">
      <form className="addrow" onSubmit={submit}>
        <label className="sr-only" htmlFor={"add-" + storeName}>
          Add an item to {storeName}
        </label>
        <input
          id={"add-" + storeName}
          className="input"
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Type an item, e.g. Milk"
          autoComplete="off"
          enterKeyHint="done"
        />
        <button type="submit" className="btn btn-primary" disabled={!text.trim()}>
          Add
        </button>
        {!listening ? (
          <button type="button" className="btn btn-speak" onClick={startListening} disabled={!supported}>
            🎤 Speak
          </button>
        ) : (
          <button type="button" className="btn btn-stop" onClick={stopListening}>
            ■ Stop
          </button>
        )}
      </form>
      {listening && (
        <div className="listening" role="status">
          <span className="pulse" aria-hidden="true" /> Listening… speak items now
          {heard && <div className="heard">“{heard}”</div>}
        </div>
      )}
      {!supported && <p className="hint">Voice input is not supported in this browser. You can type items instead.</p>}
      {voiceMsg && <p className="hint">{voiceMsg}</p>}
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

/* ---------------- Store card ---------------- */

interface StoreCardProps {
  store: Store;
  items: Item[];
  isBoard: boolean;
  onAdd: (names: string[]) => Promise<void>;
  onToggle: (item: Item) => void;
  onMove: (item: Item) => void;
  onDeleteItem: (item: Item) => void;
  onShare: () => void;
  onRename: () => void;
  onDeleteStore: () => void;
  onClearChecked: () => void;
}

function StoreCard(p: StoreCardProps) {
  const open = p.items.filter((i) => !i.checked);
  const done = p.items.filter((i) => i.checked);
  const sorted = [...open, ...done];
  return (
    <section className="card store" aria-labelledby={"store-" + p.store.id}>
      <div className="store-head">
        <h2 id={"store-" + p.store.id} className="store-name">
          {p.store.name}
        </h2>
        <span className="count">
          {open.length} to buy
        </span>
      </div>
      <div className="store-actions">
        <button type="button" className="btn btn-share" onClick={p.onShare}>
          ↗ Share This Store
        </button>
        {p.isBoard && (
          <>
            <button type="button" className="btn btn-secondary" onClick={p.onRename}>
              Rename Store
            </button>
            <button type="button" className="btn btn-danger-outline" onClick={p.onDeleteStore}>
              Delete Store
            </button>
          </>
        )}
      </div>

      <AddItemBox storeName={p.store.name} onAdd={p.onAdd} />

      {sorted.length === 0 ? (
        <p className="empty">Nothing on this list yet. Add an item above.</p>
      ) : (
        <ul className="items">
          {sorted.map((item) => (
            <li key={item.id} className={"item" + (item.checked ? " is-checked" : "")}>
              <button
                type="button"
                className="item-toggle"
                aria-pressed={item.checked}
                aria-label={(item.checked ? "Uncheck " : "Cross off ") + item.name}
                onClick={() => p.onToggle(item)}
              >
                <span className="checkbox" aria-hidden="true">
                  {item.checked ? "✓" : ""}
                </span>
                <span className="item-name">{item.name}</span>
              </button>
              <div className="item-buttons">
                {!item.checked && (
                  <button type="button" className="btn btn-move" onClick={() => p.onMove(item)}>
                    Move
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary"
                  aria-label={"Remove " + item.name}
                  onClick={() => p.onDeleteItem(item)}
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {done.length > 0 && (
        <button type="button" className="btn btn-secondary clear-btn" onClick={p.onClearChecked}>
          Clear Crossed Off ({done.length})
        </button>
      )}
    </section>
  );
}

/* ---------------- List view (board or single store) ---------------- */

function ListView({
  token,
  size,
  setSize,
}: {
  token: string;
  size: TextSize;
  setSize: (s: TextSize) => void;
}) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<"live" | "connecting" | "offline">("connecting");
  const [banner, setBanner] = useState("");
  const [moveItem, setMoveItem] = useState<Item | null>(null);
  const [addingStoreInMove, setAddingStoreInMove] = useState(false);
  const [newStoreName, setNewStoreName] = useState("");
  const [renameStore, setRenameStore] = useState<Store | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteStore, setDeleteStore] = useState<Store | null>(null);
  const [clearStore, setClearStore] = useState<Store | null>(null);
  const [customStore, setCustomStore] = useState("");
  const refreshTimer = useRef<number | null>(null);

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
    setSnap(null);
    void refresh();
  }, [refresh]);

  // Remember this list for the "Recent Lists" section.
  useEffect(() => {
    if (!snap) return;
    if (snap.scope === "board") {
      const names = snap.stores.map((s) => s.name);
      rememberList({
        token,
        kind: "board",
        label: names.length ? "All stores: " + names.join(", ") : "Shopping List",
      });
    } else {
      const s = snap.stores.find((x) => x.id === snap.focus_store_id);
      rememberList({ token, kind: "store", label: s ? s.name + " list" : "Store list" });
    }
  }, [snap, token]);

  // Live updates via broadcast from database triggers + refresh on wake/focus + gentle polling.
  const boardId = snap?.board_id;
  useEffect(() => {
    if (!supabase || !boardId) return;
    const client = supabase;
    setStatus("connecting");
    const channel = client
      .channel("board:" + boardId)
      .on("broadcast", { event: "changed" }, () => scheduleRefresh())
      .subscribe((st) => {
        if (st === "SUBSCRIBED") {
          setStatus("live");
          void refresh();
        } else if (st === "CHANNEL_ERROR" || st === "TIMED_OUT" || st === "CLOSED") {
          setStatus(navigator.onLine ? "connecting" : "offline");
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
      void client.removeChannel(channel);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("pageshow", wake);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      window.clearInterval(poll);
    };
  }, [boardId, refresh, scheduleRefresh]);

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

  async function doShare(title: string, url: string) {
    const r = await shareLink(title, title + " – shared shopping list", url);
    if (r === "copied") setBanner("Link copied! You can paste it into a message.");
    else if (r === "failed") setBanner("Could not copy automatically. Link: " + url);
  }

  if (loading) {
    return (
      <>
        <Header size={size} setSize={setSize} showHome />
        <main className="page">
          <p className="lead">Loading your list…</p>
        </main>
      </>
    );
  }

  if (!snap) {
    return (
      <>
        <Header size={size} setSize={setSize} showHome />
        <main className="page">
          <section className="card">
            <h1>List not available</h1>
            <p className="error">{error || "This list could not be loaded."}</p>
            <a className="btn btn-primary" href="#/">
              Go to My Lists
            </a>
          </section>
        </main>
      </>
    );
  }

  const isBoard = snap.scope === "board";
  const visibleStores = isBoard ? snap.stores : snap.stores.filter((s) => s.id === snap.focus_store_id);
  const boardToken = snap.board_token;

  async function addStoreNamed(name: string) {
    const n = name.trim();
    if (!n) return null;
    return run(() => api.addStore(token, n));
  }

  return (
    <>
      <Header size={size} setSize={setSize} status={status} showHome />
      {banner && <Banner message={banner} onClose={() => setBanner("")} />}
      <main className="page">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        <div className="top-actions">
          {isBoard && boardToken ? (
            <button
              type="button"
              className="btn btn-share btn-big"
              onClick={() => doShare("Shopping List – all stores", boardLink(boardToken))}
            >
              ↗ Share All Stores
            </button>
          ) : (
            <h1 className="page-title">{visibleStores[0]?.name ?? "Store"} list</h1>
          )}
        </div>
        {!isBoard && visibleStores[0] && (
          <p className="hint">You are viewing the {visibleStores[0].name} list. Changes show up live for everyone who has it.</p>
        )}

        {visibleStores.map((store) => (
          <StoreCard
            key={store.id}
            store={store}
            items={snap.items.filter((i) => i.store_id === store.id)}
            isBoard={isBoard}
            onAdd={async (names) => {
              await run(() => api.addItems(token, store.id, names));
            }}
            onToggle={(item) => void run(() => api.setChecked(token, item.id, !item.checked))}
            onMove={(item) => {
                setAddingStoreInMove(false);
                setMoveItem(item);
              }}
            onDeleteItem={(item) => void run(() => api.deleteItem(token, item.id))}
            onShare={() => void doShare(store.name + " shopping list", storeLink(store.share_token ?? ""))}
            onRename={() => {
              setRenameStore(store);
              setRenameValue(store.name);
            }}
            onDeleteStore={() => setDeleteStore(store)}
            onClearChecked={() => setClearStore(store)}
          />
        ))}

        {isBoard && (
          <section className="card">
            <h2>{snap.stores.length === 0 ? "Add your first store" : "Add Another Store"}</h2>
            <div className="chips">
              {STARTER_STORES.filter(
                (n) => !snap.stores.some((s) => s.name.toLowerCase() === n.toLowerCase()),
              ).map((n) => (
                <button key={n} type="button" className="btn btn-chip" onClick={() => void addStoreNamed(n)}>
                  ＋ {n}
                </button>
              ))}
            </div>
            <form
              className="addrow"
              onSubmit={(e) => {
                e.preventDefault();
                void addStoreNamed(customStore).then(() => setCustomStore(""));
              }}
            >
              <label className="sr-only" htmlFor="new-store">
                New store name
              </label>
              <input
                id="new-store"
                className="input"
                value={customStore}
                onChange={(e) => setCustomStore(e.target.value)}
                placeholder="Other store name"
                autoComplete="off"
              />
              <button type="submit" className="btn btn-primary" disabled={!customStore.trim()}>
                Add Store
              </button>
            </form>
          </section>
        )}
      </main>

      {moveItem && (
        <Modal title={"Move “" + moveItem.name + "” to which store?"} onClose={() => setMoveItem(null)}>
          <p className="hint">Use this when the item was not found at this store.</p>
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
                      if (r) setBanner("Moved “" + it.name + "” to " + s.name + ".");
                    });
                  }}
                >
                  {s.name}
                </button>
              ))}
            {!addingStoreInMove && (
              <button
                type="button"
                className="btn btn-chip"
                onClick={() => {
                  setAddingStoreInMove(true);
                  setNewStoreName("");
                }}
              >
                ＋ New Store
              </button>
            )}
          </div>
          {addingStoreInMove && (
            <NewStoreForm
              value={newStoreName}
              setValue={setNewStoreName}
              onCancel={() => setAddingStoreInMove(false)}
              onSave={async () => {
                const it = moveItem;
                const name = newStoreName.trim();
                if (!name) return;
                setAddingStoreInMove(false);
                setMoveItem(null);
                const added = await run(() => api.addStore(token, name));
                if (added?.new_store_id) {
                  const to = added.new_store_id;
                  const r = await run(() => api.moveItem(token, it.id, to));
                  if (r) setBanner("Moved “" + it.name + "” to " + name + ".");
                }
              }}
            />
          )}
          <button
            type="button"
            className="btn btn-secondary btn-block"
            onClick={() => {
              setMoveItem(null);
              setAddingStoreInMove(false);
            }}
          >
            Cancel
          </button>
        </Modal>
      )}

      {renameStore && (
        <Modal title="Rename store" onClose={() => setRenameStore(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const s = renameStore;
              setRenameStore(null);
              void run(() => api.renameStore(token, s.id, renameValue));
            }}
          >
            <input
              className="input input-block"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              aria-label="Store name"
              autoFocus
            />
            <div className="modal-actions">
              <button type="submit" className="btn btn-primary" disabled={!renameValue.trim()}>
                Save Name
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setRenameStore(null)}>
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}

      {deleteStore && (
        <Modal title={"Delete " + deleteStore.name + "?"} onClose={() => setDeleteStore(null)}>
          <p>This removes the {deleteStore.name} heading and all items in it, for everyone.</p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                const s = deleteStore;
                setDeleteStore(null);
                void run(() => api.deleteStore(token, s.id));
              }}
            >
              Yes, Delete Store
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setDeleteStore(null)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}

      {clearStore && (
        <Modal title="Clear crossed off items?" onClose={() => setClearStore(null)}>
          <p>This removes the crossed off items from {clearStore.name}, for everyone.</p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                const s = clearStore;
                setClearStore(null);
                void run(() => api.clearChecked(token, s.id));
              }}
            >
              Yes, Clear Them
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setClearStore(null)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

function NewStoreForm({
  value,
  setValue,
  onSave,
  onCancel,
}: {
  value: string;
  setValue: (v: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      <input
        className="input input-block"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        aria-label="New store name"
        autoFocus
      />
      <div className="modal-actions">
        <button type="submit" className="btn btn-primary" disabled={!value.trim()}>
          Add Store
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export default function App() {
  const route = useRoute();
  const [size, setSizeState] = useState<TextSize>(loadTextSize);
  const setSize = (s: TextSize) => {
    setSizeState(s);
    saveTextSize(s);
  };
  useEffect(() => {
    document.documentElement.dataset.size = size;
  }, [size]);

  if (route.kind === "board" || route.kind === "store")
    return <ListView key={route.kind + route.token} token={route.token} size={size} setSize={setSize} />;
  if (route.kind === "unknown")
    return (
      <>
        <Header size={size} setSize={setSize} />
        <main className="page">
          <section className="card">
            <h1>Page not found</h1>
            <a className="btn btn-primary" href="#/">
              Go to My Lists
            </a>
          </section>
        </main>
      </>
    );
  return <Home size={size} setSize={setSize} />;
}
