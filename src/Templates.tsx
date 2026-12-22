import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import QRCode from "qrcode";
import { api, friendlyError, isMissingFunctionError } from "./lib/api";
import type { Snapshot, Store, Template } from "./lib/api";
import { appBaseUrl, shareLink, templateLink } from "./lib/share";
import {
  forgetTemplate,
  loadActive,
  loadRecent,
  loadTemplates,
  rememberList,
  rememberTemplate,
  renameSavedTemplate,
  saveActive,
  templateCustomName,
  templateDisplayName,
} from "./lib/storage";
import type { SavedTemplate } from "./lib/storage";

const STARTER_STORES = ["Costco", "Maxi", "IGA", "Pharmacy"];

/* Shared modal shell (same look as the rest of the app). */
export function SimpleModal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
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

function go(hash: string) {
  window.location.hash = hash;
}

export function itemsLabel(items: number): string {
  return items === 1 ? "1 item" : items + " items";
}

/** Accept a template from the server, tolerating the earlier store-grouped shape. */
function templateItems(t: Template | (Omit<Template, "items"> & { items?: unknown; payload?: { stores?: { items?: string[] }[] } })): string[] {
  const anyT = t as { items?: unknown; payload?: { stores?: { items?: string[] }[] } };
  if (Array.isArray(anyT.items)) return anyT.items.filter((x): x is string => typeof x === "string");
  const out: string[] = [];
  for (const s of anyT.payload?.stores ?? []) for (const it of s.items ?? []) out.push(it);
  return out;
}

/**
 * Build a store-independent item list from a list snapshot: every unique item name
 * (case-insensitive), optionally limited to one store.
 */
export function buildTemplateItems(snap: Snapshot, includeChecked: boolean, onlyStoreId?: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const storeIds = snap.stores.filter((s) => !onlyStoreId || s.id === onlyStoreId).map((s) => s.id);
  for (const storeId of storeIds) {
    for (const i of snap.items) {
      if (i.store_id !== storeId) continue;
      if (!includeChecked && i.checked) continue;
      const name = i.name.trim().replace(/\s+/g, " ");
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      out.push(name);
    }
  }
  return out;
}

async function shareTemplateLink(t: { share_token: string; name: string }, setMsg: (s: string) => void) {
  const url = templateLink(t.share_token);
  const r = await shareLink("Shopping List template: " + t.name, "Shopping list template “" + t.name + "”", url);
  if (r === "copied") setMsg("Template link copied! You can paste it into a message.");
  else if (r === "failed") setMsg("Could not copy automatically. Link: " + url);
  else setMsg("");
}

/* ---------------- Save as Template modal ---------------- */

export function SaveTemplateModal({
  snap,
  onlyStoreId,
  onClose,
}: {
  snap: Snapshot;
  /** When opened from a single store screen, only that store's items are saved. */
  onlyStoreId?: string;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [includeChecked, setIncludeChecked] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<Template | null>(null);
  const [msg, setMsg] = useState("");

  const items = buildTemplateItems(snap, includeChecked, onlyStoreId);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n || items.length === 0) return;
    setBusy(true);
    setError("");
    try {
      const t = await api.createTemplate(n, items);
      const list = templateItems(t);
      rememberTemplate({ token: t.share_token, name: t.name, items: list.length });
      setSaved({ ...t, items: list });
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  if (saved) {
    return (
      <SimpleModal title="Template Saved" onClose={onClose}>
        <p className="saved-note">
          ✓ “{saved.name}” is saved ({itemsLabel(saved.items.length)}). You can find it any time under <strong>Templates</strong> on the Home screen.
        </p>
        <div className="stack-actions">
          <button type="button" className="btn btn-share btn-big" onClick={() => void shareTemplateLink(saved, setMsg)}>
            ↗ Share Template
          </button>
          <a className="btn btn-secondary" href={"#/t/" + saved.share_token} onClick={onClose}>
            Open Template
          </a>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
        {msg && (
          <p className="hint" role="status">
            {msg}
          </p>
        )}
      </SimpleModal>
    );
  }

  return (
    <SimpleModal title="Save as Template" onClose={onClose}>
      <p className="hint">
        {onlyStoreId
          ? "Save this store’s items as a template so you can add them to any store again later, like for “Christmas Dinner”."
          : "Save all the items on this list (from every store) as one template, so you can add them to any store again later, like for “Christmas Dinner”."}
      </p>
      <form onSubmit={save}>
        <label className="field-label" htmlFor="template-name">
          Template name
        </label>
        <input
          id="template-name"
          className="input input-block"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Christmas Dinner"
          autoComplete="off"
          maxLength={80}
          autoFocus
        />
        <label className="check-option">
          <input type="checkbox" checked={includeChecked} onChange={(e) => setIncludeChecked(e.target.checked)} />
          <span>Include crossed-off items too</span>
        </label>
        <p className="hint">
          {name.trim() ? "“" + name.trim() + "” · " : "This template will have "}
          {itemsLabel(items.length)}
          {name.trim() ? "" : "."}
        </p>
        {items.length > 0 && (
          <ul className="template-items template-preview">
            {items.map((it, j) => (
              <li key={it + j}>{it}</li>
            ))}
          </ul>
        )}
        {error && <p className="error">{error}</p>}
        <div className="modal-actions">
          <button type="submit" className="btn btn-primary" disabled={!name.trim() || busy || items.length === 0}>
            {busy ? "Saving…" : "Save Template"}
          </button>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </SimpleModal>
  );
}

/* ---------------- Rename Template modal ---------------- */

/**
 * Rename on the server when sl_rename_template exists; otherwise keep the new
 * name on this phone only (local override) so renaming works right away.
 */
async function renameTemplateNow(token: string, name: string, fallback: { name: string; items: number }): Promise<string> {
  const n = name.trim().replace(/\s+/g, " ").slice(0, 80);
  try {
    const t = await api.renameTemplate(token, n);
    const saved = (t && typeof t.name === "string" && t.name) || n;
    renameSavedTemplate(token, saved, true, fallback);
    return saved;
  } catch (e) {
    if (!isMissingFunctionError(e)) throw e;
    renameSavedTemplate(token, n, false, fallback);
    return n;
  }
}

export function RenameTemplateModal({
  token,
  currentName,
  items,
  onClose,
  onRenamed,
}: {
  token: string;
  currentName: string;
  items: number;
  onClose: () => void;
  onRenamed: (name: string) => void;
}) {
  const [value, setValue] = useState(currentName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const n = value.trim();
    if (!n || busy) return;
    if (n === currentName) {
      onClose();
      return;
    }
    setBusy(true);
    setError("");
    try {
      const saved = await renameTemplateNow(token, n, { name: currentName, items });
      onRenamed(saved);
      onClose();
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  return (
    <SimpleModal title="Rename Template" onClose={onClose}>
      <form onSubmit={save}>
        <label className="field-label" htmlFor="rename-template-name">
          Template name
        </label>
        <input
          id="rename-template-name"
          className="input input-block"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoComplete="off"
          maxLength={80}
          autoFocus
        />
        {error && <p className="error">{error}</p>}
        <div className="modal-actions">
          <button type="submit" className="btn btn-primary" disabled={!value.trim() || busy}>
            {busy ? "Saving…" : "Save"}
          </button>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
        </div>
      </form>
    </SimpleModal>
  );
}

/* ---------------- Templates screen (#/templates) ---------------- */

export function TemplatesScreen({ header }: { header: React.ReactNode }) {
  const [list, setList] = useState<SavedTemplate[]>(loadTemplates);
  const [editing, setEditing] = useState(false);
  const [renaming, setRenaming] = useState<SavedTemplate | null>(null);
  return (
    <>
      {header}
      <main className="page">
        <a className="btn btn-back" href="#/">
          ← Back to Home
        </a>
        <div className="title-row">
          <h1>Templates</h1>
          {list.length > 0 && (
            <button type="button" className="btn btn-quiet" onClick={() => setEditing((v) => !v)} aria-pressed={editing}>
              {editing ? "Done Editing" : "Edit Templates"}
            </button>
          )}
        </div>
        <p className="hint">Tap a template to see its items and add them to a store.</p>
        {list.length === 0 ? (
          <p className="empty">
            No templates yet. Open a list and tap “Save as Template” to save one. Templates people share with you also appear here after you open them.
          </p>
        ) : (
          <ul className="card-list">
            {list.map((t) => (
              <li key={t.token} className="list-card-row">
                <a className="pick-card template-card" href={"#/t/" + t.token}>
                  <span className="pick-title">{templateDisplayName(t)}</span>
                  <span className="pick-sub">{itemsLabel(Number(t.items) || 0)}</span>
                  <span className="hub-arrow" aria-hidden="true">
                    ›
                  </span>
                </a>
                {editing && (
                  <div className="row-actions">
                    <button type="button" className="btn btn-secondary" onClick={() => setRenaming(t)}>
                      Rename
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        forgetTemplate(t.token);
                        setList(loadTemplates());
                      }}
                    >
                      Remove from this phone
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </main>
      {renaming && (
        <RenameTemplateModal
          token={renaming.token}
          currentName={templateDisplayName(renaming)}
          items={Number(renaming.items) || 0}
          onClose={() => setRenaming(null)}
          onRenamed={() => setList(loadTemplates())}
        />
      )}
    </>
  );
}

/* ---------------- Template view (#/t/<token>) ---------------- */

function currentListTarget(): { token: string; kind: "board" | "store" } | null {
  const active = loadActive();
  if (active && /^[A-Za-z0-9_-]{16,64}$/.test(active.token)) return active;
  const r = loadRecent()[0];
  return r ? { token: r.token, kind: r.kind } : null;
}

type Mode = "view" | "pick" | "newstore" | "newlist";

export function TemplateView({ token, header }: { token: string; header: React.ReactNode }) {
  const [tpl, setTpl] = useState<Template | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [target] = useState(currentListTarget);
  const [listSnap, setListSnap] = useState<Snapshot | null>(null);
  const [listChecked, setListChecked] = useState(false);
  const [mode, setMode] = useState<Mode>("view");
  const [storeName, setStoreName] = useState("");
  const [renaming, setRenaming] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .getTemplate(token)
      .then((t) => {
        if (!alive) return;
        const items = templateItems(t);
        rememberTemplate({ token: t.share_token, name: t.name, items: items.length });
        // If this phone renamed the template while the server could not be updated,
        // keep showing the local name until the server has it.
        const local = templateCustomName(t.share_token);
        setTpl({ ...t, items, name: local ?? t.name });
      })
      .catch((e) => alive && setError(friendlyError(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [token]);

  // Look up the list this phone used last, to offer its stores.
  useEffect(() => {
    let alive = true;
    if (!target) {
      setListChecked(true);
      return;
    }
    api
      .get(target.token)
      .then((s) => alive && setListSnap(s))
      .catch(() => alive && setListSnap(null))
      .finally(() => alive && setListChecked(true));
    return () => {
      alive = false;
    };
  }, [target]);

  const stores: Store[] = listSnap
    ? listSnap.scope === "store"
      ? listSnap.stores.filter((s) => s.id === listSnap.focus_store_id)
      : listSnap.stores
    : [];
  const hasList = Boolean(target && listSnap);

  function storeHash(storeId: string): string {
    if (!target || !listSnap) return "#/";
    if (listSnap.scope === "store") return "#/s/" + target.token;
    return "#/b/" + target.token + "/s/" + storeId;
  }

  async function addToStore(store: Store) {
    if (!tpl || !target) return;
    setBusy(true);
    setError("");
    try {
      await api.applyTemplateToStore(target.token, store.id, tpl.share_token);
      saveActive({ token: target.token, kind: target.kind });
      go(storeHash(store.id));
    } catch (e) {
      setError(friendlyError(e));
      setBusy(false);
    }
  }

  async function addToNewStore(e?: React.FormEvent) {
    e?.preventDefault();
    const n = storeName.trim();
    if (!tpl || !target || !n) return;
    setBusy(true);
    setError("");
    try {
      const s = await api.addStore(target.token, n);
      const id = s.new_store_id;
      if (!id) throw new Error("Request failed");
      await api.applyTemplateToStore(target.token, id, tpl.share_token);
      saveActive({ token: target.token, kind: target.kind });
      go(storeHash(id));
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  async function startNewList(e?: React.FormEvent) {
    e?.preventDefault();
    const n = storeName.trim();
    if (!tpl || !n) return;
    setBusy(true);
    setError("");
    try {
      const b = await api.createBoard([n]);
      if (!b.board_token || !b.stores[0]) throw new Error("Request failed");
      await api.applyTemplateToStore(b.board_token, b.stores[0].id, tpl.share_token);
      rememberList({ token: b.board_token, kind: "board", label: tpl.name, boardId: b.board_id });
      saveActive({ token: b.board_token, kind: "board" });
      go("#/b/" + b.board_token + "/s/" + b.stores[0].id);
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  function onAddToStore() {
    setError("");
    setStoreName("");
    if (hasList && stores.length > 0) setMode("pick");
    else if (hasList && listSnap?.scope === "board") setMode("newstore");
    else setMode("newlist");
  }

  function storeNameForm(onSubmit: (e?: React.FormEvent) => void, submitLabel: string, busyLabel: string) {
    return (
      <form onSubmit={onSubmit}>
        <div className="chips">
          {STARTER_STORES.map((n) => (
            <button
              key={n}
              type="button"
              className={"btn btn-chip" + (storeName === n ? " btn-chip-selected" : "")}
              aria-pressed={storeName === n}
              onClick={() => setStoreName(n)}
            >
              {n}
            </button>
          ))}
        </div>
        <label className="field-label" htmlFor="template-store-name">
          Or type a store name
        </label>
        <input
          id="template-store-name"
          className="input input-block"
          value={storeName}
          onChange={(e) => setStoreName(e.target.value)}
          placeholder="Store name"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={60}
        />
        {error && <p className="error">{error}</p>}
        <div className="stack-actions">
          <button type="submit" className="btn btn-primary btn-big" disabled={!storeName.trim() || busy}>
            {busy ? busyLabel : submitLabel}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setError("");
              setMode(mode === "newstore" && stores.length > 0 ? "pick" : "view");
            }}
            disabled={busy}
          >
            ← Back
          </button>
        </div>
      </form>
    );
  }

  return (
    <>
      {header}
      <main className="page">
        <a className="btn btn-back" href="#/templates">
          ← Templates
        </a>
        {loading && <p className="lead">Loading template…</p>}
        {!loading && !tpl && (
          <section className="card">
            <h1>Template not available</h1>
            <p className="error">{error || "This template could not be loaded."}</p>
          </section>
        )}
        {tpl && (
          <>
            <section className="store-title-row">
              <h1 className="store-heading">📄 {tpl.name}</h1>
              <span className="count">{itemsLabel(tpl.items.length)}</span>
            </section>
            <div className="template-meta-row">
              <p className="hint">Template (not tied to any store)</p>
              {mode === "view" && (
                <button type="button" className="btn btn-quiet btn-rename" onClick={() => setRenaming(true)}>
                  Rename
                </button>
              )}
            </div>

            {mode === "view" && (
              <div className="stack-actions">
                <button type="button" className="btn btn-primary btn-big" onClick={onAddToStore} disabled={!listChecked || busy}>
                  {listChecked ? "＋ Add to a Store" : "Loading…"}
                </button>
                <button type="button" className="btn btn-share btn-big" onClick={() => void shareTemplateLink(tpl, setMsg)}>
                  ↗ Share Template
                </button>
              </div>
            )}

            {mode === "pick" && (
              <section className="card" aria-label="Choose a store">
                <h2 className="section-title">Which store should get these items?</h2>
                <ul className="card-list">
                  {stores.map((s) => (
                    <li key={s.id}>
                      <button type="button" className="pick-card store-card pick-button" onClick={() => void addToStore(s)} disabled={busy}>
                        <span className="pick-title">🏬 {s.name}</span>
                        <span className="pick-sub">Add {itemsLabel(tpl.items.length)} here</span>
                        <span className="hub-arrow" aria-hidden="true">
                          ›
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                {listSnap?.scope === "board" && (
                  <button
                    type="button"
                    className="btn btn-add-store btn-big"
                    onClick={() => {
                      setStoreName("");
                      setMode("newstore");
                    }}
                    disabled={busy}
                  >
                    ＋ New Store
                  </button>
                )}
                <button type="button" className="btn btn-secondary btn-block" onClick={() => setMode("view")} disabled={busy}>
                  ← Back
                </button>
                {busy && <p className="hint">Adding…</p>}
                {error && <p className="error">{error}</p>}
              </section>
            )}

            {mode === "newstore" && (
              <section className="card" aria-label="New store">
                <h2 className="section-title">New Store</h2>
                <p className="hint">Pick or type the store that should get these {itemsLabel(tpl.items.length)}.</p>
                {storeNameForm(addToNewStore, "Create Store & Add Items", "Adding…")}
              </section>
            )}

            {mode === "newlist" && (
              <section className="card" aria-label="Start a new list">
                <h2 className="section-title">Start a New List with This Template</h2>
                <p className="hint">Which store are you shopping at? Pick one or type a name, and the items will be added there.</p>
                {storeNameForm(startNewList, "Start a New List with This Template", "Creating…")}
              </section>
            )}

            {msg && (
              <p className="hint" role="status">
                {msg}
              </p>
            )}
            {mode === "view" && error && <p className="error">{error}</p>}

            <section className="card template-store">
              <h2 className="section-title">Items ({tpl.items.length})</h2>
              {tpl.items.length === 0 ? (
                <p className="empty">No items</p>
              ) : (
                <ul className="template-items">
                  {tpl.items.map((it, j) => (
                    <li key={it + j}>{it}</li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </main>
      {tpl && renaming && (
        <RenameTemplateModal
          token={tpl.share_token}
          currentName={tpl.name}
          items={tpl.items.length}
          onClose={() => setRenaming(false)}
          onRenamed={(name) => setTpl((cur) => (cur ? { ...cur, name } : cur))}
        />
      )}
    </>
  );
}

/* ---------------- Share App (QR Code) modal ---------------- */

export function ShareAppModal({ onClose }: { onClose: () => void }) {
  const [svg, setSvg] = useState("");
  const [msg, setMsg] = useState("");
  const url = appBaseUrl();
  useEffect(() => {
    // Generated on the phone itself; no network request.
    QRCode.toString(url, { type: "svg", errorCorrectionLevel: "M", margin: 2, color: { dark: "#000000", light: "#ffffff" } })
      .then(setSvg)
      .catch(() => setSvg(""));
  }, [url]);

  async function share() {
    const r = await shareLink("Shopping List", "Shopping List app", url);
    if (r === "copied") setMsg("App link copied! You can paste it into a message.");
    else if (r === "failed") setMsg("Could not copy automatically. Link: " + url);
    else setMsg("");
  }

  return (
    <SimpleModal title="Share the Shopping List App" onClose={onClose}>
      <p className="hint">Point the other phone’s camera at this code, then tap the link that appears.</p>
      <div className="qr-box" data-qr-url={url} role="img" aria-label={"QR code for " + url}>
        {svg ? <div className="qr-svg" dangerouslySetInnerHTML={{ __html: svg }} /> : <p className="hint">Making QR code…</p>}
      </div>
      <p className="qr-url">{url}</p>
      <div className="stack-actions">
        <button type="button" className="btn btn-share btn-big" onClick={() => void share()}>
          ↗ Share App Link
        </button>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
      </div>
      {msg && (
        <p className="hint" role="status">
          {msg}
        </p>
      )}
    </SimpleModal>
  );
}
