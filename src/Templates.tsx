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
import { cleanNotes, loadLocalNotes, notesRpcKnownMissing, saveLocalNotes, setNotesRpcMissing } from "./lib/storage";
import { t as strings, useT } from "./lib/i18n";
import type { Strings } from "./lib/i18n";
import { TranslateButton, useTranslator } from "./Translate";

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

export function itemsLabel(items: number, t: Strings): string {
  return t.itemsLabel(items);
}

function starterLabel(n: string, t: Strings): string {
  return n === "Pharmacy" ? t.pharmacy : n;
}

/**
 * Notes for a template: the server value when the server supports notes
 * (migration_template_notes.sql installed), otherwise the copy kept on this phone.
 * Local notes not yet sent to the server (pending) win until they are synced.
 */
export function resolveNotes(token: string, t: Template): { notes: string; serverSupports: boolean } {
  const serverSupports = typeof t.notes === "string";
  const local = loadLocalNotes(token);
  if (!serverSupports) return { notes: local?.notes ?? "", serverSupports };
  if (local?.pending) return { notes: local.notes, serverSupports };
  return { notes: t.notes ?? "", serverSupports };
}

export async function saveTemplateNotes(
  token: string,
  notes: string,
  serverSupports?: boolean,
): Promise<{ notes: string; synced: boolean }> {
  const n = cleanNotes(notes);
  if (serverSupports ?? !notesRpcKnownMissing()) {
    try {
      const r = await api.updateTemplateNotes(token, n);
      setNotesRpcMissing(false);
      const saved = typeof r?.notes === "string" ? r.notes : n;
      saveLocalNotes(token, saved, false);
      return { notes: saved, synced: true };
    } catch (e) {
      if (!isMissingFunctionError(e)) throw e;
      setNotesRpcMissing(true);
    }
  }
  saveLocalNotes(token, n, true);
  return { notes: n, synced: false };
}

/** Send notes kept on this phone to the server once the notes migration is installed. */
async function syncPendingNotes(token: string, serverSupports: boolean): Promise<void> {
  const local = loadLocalNotes(token);
  if (!serverSupports || !local?.pending || notesRpcKnownMissing()) return;
  try {
    await api.updateTemplateNotes(token, local.notes);
    saveLocalNotes(token, local.notes, false);
  } catch {
    /* still pending; try again next time */
  }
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
  const s = strings();
  const r = await shareLink(s.templateShareTitle(t.name), s.templateShareText(t.name), url);
  if (r === "copied") setMsg(s.templateLinkCopied);
  else if (r === "failed") setMsg(s.couldNotCopy + url);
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
  const [notes, setNotes] = useState("");
  const [notesLocalOnly, setNotesLocalOnly] = useState(false);
  const t = useT();

  const items = buildTemplateItems(snap, includeChecked, onlyStoreId);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n || items.length === 0) return;
    setBusy(true);
    setError("");
    try {
      const noteText = cleanNotes(notes);
      let t: Template;
      // Always create with the 2-argument call: the response tells us whether the
      // database supports notes yet (a "notes" field), without a failing request.
      t = await api.createTemplate(n, items);
      const list = templateItems(t);
      rememberTemplate({ token: t.share_token, name: t.name, items: list.length });
      if (noteText) {
        if (typeof t.notes === "string") {
          setNotesRpcMissing(false);
          const r = await saveTemplateNotes(t.share_token, noteText, true);
          setNotesLocalOnly(!r.synced);
          t = { ...t, notes: noteText };
        } else {
          saveLocalNotes(t.share_token, noteText, true);
          setNotesRpcMissing(true);
          setNotesLocalOnly(true);
          t = { ...t, notes: noteText };
        }
      }
      setSaved({ ...t, items: list });
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  if (saved) {
    return (
      <SimpleModal title={t.templateSaved} onClose={onClose}>
        <p className="saved-note">
          {t.savedNoteA(saved.name)}{itemsLabel(saved.items.length, t)}{t.savedNoteB}<strong>{t.templates}</strong>{t.savedNoteC}
        </p>
        <div className="stack-actions">
          <button type="button" className="btn btn-share btn-big" onClick={() => void shareTemplateLink(saved, setMsg)}>
            {t.shareTemplate}
          </button>
          <a className="btn btn-secondary" href={"#/t/" + saved.share_token} onClick={onClose}>
            {t.openTemplate}
          </a>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {t.done}
          </button>
        </div>
        {notesLocalOnly && <p className="hint">{t.notesLocalOnly}</p>}
        {msg && (
          <p className="hint" role="status">
            {msg}
          </p>
        )}
      </SimpleModal>
    );
  }

  return (
    <SimpleModal title={t.saveTemplateTitle} onClose={onClose}>
      <p className="hint">
        {onlyStoreId
          ? t.saveTemplateHintStore
          : t.saveTemplateHintAll}
      </p>
      <form onSubmit={save}>
        <label className="field-label" htmlFor="template-name">
          {t.templateName}
        </label>
        <input
          id="template-name"
          className="input input-block"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t.templateNamePlaceholder}
          autoComplete="off"
          maxLength={80}
          autoFocus
        />
        <label className="check-option">
          <input type="checkbox" checked={includeChecked} onChange={(e) => setIncludeChecked(e.target.checked)} />
          <span>{t.includeCrossed}</span>
        </label>
        <label className="field-label" htmlFor="template-notes">
          {t.prepNotesOptional}
        </label>
        <textarea
          id="template-notes"
          className="input input-block notes-textarea"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder={t.prepNotesPlaceholder}
          rows={5}
          maxLength={10000}
        />
        <p className="hint">
          {name.trim() ? "“" + name.trim() + "” · " : t.willHave}
          {itemsLabel(items.length, t)}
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
            {busy ? t.saving : t.saveTemplateBtn}
          </button>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {t.cancel}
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
  const t = useT();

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
    <SimpleModal title={t.renameTemplate} onClose={onClose}>
      <form onSubmit={save}>
        <label className="field-label" htmlFor="rename-template-name">
          {t.templateName}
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
            {busy ? t.saving : t.save}
          </button>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            {t.cancel}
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
  const t = useT();
  return (
    <>
      {header}
      <main className="page">
        <a className="btn btn-back" href="#/">
          {t.backToHome}
        </a>
        <div className="title-row">
          <h1>{t.templates}</h1>
          {list.length > 0 && (
            <button type="button" className="btn btn-quiet" onClick={() => setEditing((v) => !v)} aria-pressed={editing}>
              {editing ? t.doneEditing : t.editTemplates}
            </button>
          )}
        </div>
        <p className="hint">{t.tapTemplateHint}</p>
        {list.length === 0 ? (
          <p className="empty">
            {t.noTemplatesYet}
          </p>
        ) : (
          <ul className="card-list">
            {list.map((tp) => (
              <li key={tp.token} className="list-card-row">
                <a className="pick-card template-card" href={"#/t/" + tp.token}>
                  <span className="pick-title">{templateDisplayName(tp)}</span>
                  <span className="pick-sub">{itemsLabel(Number(tp.items) || 0, t)}</span>
                  <span className="hub-arrow" aria-hidden="true">
                    ›
                  </span>
                </a>
                {editing && (
                  <div className="row-actions">
                    <button type="button" className="btn btn-secondary" onClick={() => setRenaming(tp)}>
                      {t.rename}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        forgetTemplate(tp.token);
                        setList(loadTemplates());
                      }}
                    >
                      {t.removeFromPhone}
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
  const t = useT();
  const [notes, setNotes] = useState("");
  const [notesSupported, setNotesSupported] = useState(false);
  const [notesLocalOnly, setNotesLocalOnly] = useState(false);
  const [editingNotes, setEditingNotes] = useState(false);
  const tr = useTranslator(tpl?.items ?? [], notes);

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
        const rn = resolveNotes(t.share_token, t);
        setNotes(rn.notes);
        setNotesSupported(rn.serverSupports);
        setNotesRpcMissing(!rn.serverSupports);
        setNotesLocalOnly(!rn.serverSupports && Boolean(rn.notes));
        void syncPendingNotes(t.share_token, rn.serverSupports).then(() => {
          if (alive && rn.serverSupports) setNotesLocalOnly(false);
        });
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
              onClick={() => setStoreName(starterLabel(n, t))}
            >
              {starterLabel(n, t)}
            </button>
          ))}
        </div>
        <label className="field-label" htmlFor="template-store-name">
          {t.orTypeStoreName}
        </label>
        <input
          id="template-store-name"
          className="input input-block"
          value={storeName}
          onChange={(e) => setStoreName(e.target.value)}
          placeholder={t.storeName}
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
            {t.backArrow}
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
          {t.backTemplates}
        </a>
        {loading && <p className="lead">{t.loadingTemplate}</p>}
        {!loading && !tpl && (
          <section className="card">
            <h1>{t.templateNotAvailable}</h1>
            <p className="error">{error || t.templateCouldNotLoad}</p>
          </section>
        )}
        {tpl && (
          <>
            <section className="store-title-row">
              <h1 className="store-heading">📄 {tpl.name}</h1>
              <span className="count">{itemsLabel(tpl.items.length, t)}</span>
            </section>
            <div className="template-meta-row">
              <p className="hint">{t.templateNotTied}</p>
              {mode === "view" && (
                <button type="button" className="btn btn-quiet btn-rename" onClick={() => setRenaming(true)}>
                  {t.rename}
                </button>
              )}
            </div>

            {mode === "view" && (
              <div className="stack-actions">
                <button type="button" className="btn btn-primary btn-big" onClick={onAddToStore} disabled={!listChecked || busy}>
                  {listChecked ? t.addToAStore : t.loading}
                </button>
                <button type="button" className="btn btn-share btn-big" onClick={() => void shareTemplateLink(tpl, setMsg)}>
                  {t.shareTemplate}
                </button>
              </div>
            )}

            {mode === "pick" && (
              <section className="card" aria-label={t.chooseStoreAria}>
                <h2 className="section-title">{t.whichStore}</h2>
                <ul className="card-list">
                  {stores.map((s) => (
                    <li key={s.id}>
                      <button type="button" className="pick-card store-card pick-button" onClick={() => void addToStore(s)} disabled={busy}>
                        <span className="pick-title">🏬 {s.name}</span>
                        <span className="pick-sub">{t.addItemsHere(tpl.items.length)}</span>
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
                    {t.newStoreChip}
                  </button>
                )}
                <button type="button" className="btn btn-secondary btn-block" onClick={() => setMode("view")} disabled={busy}>
                  {t.backArrow}
                </button>
                {busy && <p className="hint">{t.adding}</p>}
                {error && <p className="error">{error}</p>}
              </section>
            )}

            {mode === "newstore" && (
              <section className="card" aria-label={t.newStoreAria}>
                <h2 className="section-title">{t.newStore}</h2>
                <p className="hint">{t.pickOrTypeStore(tpl.items.length)}</p>
                {storeNameForm(addToNewStore, t.createStoreAddItems, t.adding)}
              </section>
            )}

            {mode === "newlist" && (
              <section className="card" aria-label={t.startNewListAria}>
                <h2 className="section-title">{t.startNewList}</h2>
                <p className="hint">{t.whichStoreShopping}</p>
                {storeNameForm(startNewList, t.startNewList, t.creating)}
              </section>
            )}

            {msg && (
              <p className="hint" role="status">
                {msg}
              </p>
            )}
            {mode === "view" && error && <p className="error">{error}</p>}

            {mode === "view" && <TranslateButton tr={tr} disabled={tpl.items.length === 0 && !notes.trim()} />}

            <section className="card template-store">
              <h2 className="section-title">{t.itemsCount(tpl.items.length)}</h2>
              {tpl.items.length === 0 ? (
                <p className="empty">{t.noItems}</p>
              ) : (
                <ul className="template-items">
                  {tpl.items.map((it, j) => (
                    <li key={it + j}>{tr.show(it)}</li>
                  ))}
                </ul>
              )}
            </section>

            {mode === "view" &&
              (notes.trim() ? (
                <section className="card notes-card" aria-label={t.prepNotes}>
                  <div className="title-row">
                    <h2 className="section-title">{t.prepNotes}</h2>
                    <button type="button" className="btn btn-quiet btn-rename" onClick={() => setEditingNotes(true)}>
                      {t.editNotes}
                    </button>
                  </div>
                  <p className="notes-text">{tr.notes(notes)}</p>
                  {notesLocalOnly && !notesSupported && <p className="hint">{t.notesLocalOnly}</p>}
                </section>
              ) : (
                <button type="button" className="btn btn-secondary btn-big notes-add-btn" onClick={() => setEditingNotes(true)}>
                  {t.addPrepNotes}
                </button>
              ))}
          </>
        )}
      </main>
      {tpl && editingNotes && (
        <NotesModal
          token={tpl.share_token}
          initial={notes}
          onClose={() => setEditingNotes(false)}
          onSaved={(n, synced) => {
            setNotes(n);
            setNotesLocalOnly(!synced);
            if (synced) setNotesSupported(true);
          }}
        />
      )}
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
  const t = useT();
  useEffect(() => {
    // Generated on the phone itself; no network request.
    QRCode.toString(url, { type: "svg", errorCorrectionLevel: "M", margin: 2, color: { dark: "#000000", light: "#ffffff" } })
      .then(setSvg)
      .catch(() => setSvg(""));
  }, [url]);

  async function share() {
    const r = await shareLink(t.appName, t.shareAppText, url);
    if (r === "copied") setMsg(t.appLinkCopied);
    else if (r === "failed") setMsg(t.couldNotCopy + url);
    else setMsg("");
  }

  return (
    <SimpleModal title={t.shareAppTitle} onClose={onClose}>
      <p className="hint">{t.shareAppHint}</p>
      <div className="qr-box" data-qr-url={url} role="img" aria-label={t.qrFor(url)}>
        {svg ? <div className="qr-svg" dangerouslySetInnerHTML={{ __html: svg }} /> : <p className="hint">{t.makingQr}</p>}
      </div>
      <p className="qr-url">{url}</p>
      <div className="stack-actions">
        <button type="button" className="btn btn-share btn-big" onClick={() => void share()}>
          {t.shareAppLink}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          {t.close}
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

/* ---------------- Preparation / Notes modal ---------------- */

function NotesModal({
  token,
  initial,
  onClose,
  onSaved,
}: {
  token: string;
  initial: string;
  onClose: () => void;
  onSaved: (notes: string, synced: boolean) => void;
}) {
  const t = useT();
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      let supports: boolean | undefined;
      if (notesRpcKnownMissing()) {
        // Recheck cheaply: sl_get_template includes "notes" once the migration is installed.
        try {
          const cur = await api.getTemplate(token);
          supports = typeof cur.notes === "string";
          setNotesRpcMissing(!supports);
        } catch {
          supports = false;
        }
      }
      const r = await saveTemplateNotes(token, value, supports);
      onSaved(r.notes, r.synced);
      onClose();
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  return (
    <SimpleModal title={t.prepNotes} onClose={onClose}>
      <form onSubmit={save}>
        <label className="sr-only" htmlFor="edit-template-notes">
          {t.prepNotes}
        </label>
        <textarea
          id="edit-template-notes"
          className="input input-block notes-textarea notes-textarea-large"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={t.prepNotesPlaceholder}
          rows={10}
          maxLength={10000}
          autoFocus
        />
        {error && <p className="error">{error}</p>}
        <div className="modal-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? t.saving : t.save}
          </button>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            {t.cancel}
          </button>
        </div>
      </form>
    </SimpleModal>
  );
}
