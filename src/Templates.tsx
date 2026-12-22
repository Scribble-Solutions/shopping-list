import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import QRCode from "qrcode";
import { api, friendlyError } from "./lib/api";
import type { Snapshot, Template, TemplateStore } from "./lib/api";
import { appBaseUrl, shareLink, templateLink } from "./lib/share";
import {
  forgetTemplate,
  loadActive,
  loadRecent,
  loadTemplates,
  rememberList,
  rememberTemplate,
  saveActive,
} from "./lib/storage";
import type { SavedTemplate } from "./lib/storage";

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

export function templateCounts(t: { payload: { stores: TemplateStore[] } }): { stores: number; items: number } {
  const stores = t.payload?.stores ?? [];
  return { stores: stores.length, items: stores.reduce((n, s) => n + (s.items?.length ?? 0), 0) };
}

export function countsLabel(stores: number, items: number): string {
  return (stores === 1 ? "1 store" : stores + " stores") + " · " + (items === 1 ? "1 item" : items + " items");
}

/** Build a template payload from a list snapshot. */
export function buildTemplatePayload(snap: Snapshot, includeChecked: boolean, onlyStoreId?: string): TemplateStore[] {
  return snap.stores
    .filter((s) => !onlyStoreId || s.id === onlyStoreId)
    .map((s) => ({
      name: s.name,
      items: snap.items.filter((i) => i.store_id === s.id && (includeChecked || !i.checked)).map((i) => i.name),
    }));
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
  /** When opened from a single-store share link, only that store is saved. */
  onlyStoreId?: string;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [includeChecked, setIncludeChecked] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<Template | null>(null);
  const [msg, setMsg] = useState("");

  const payload = buildTemplatePayload(snap, includeChecked, onlyStoreId);
  const itemCount = payload.reduce((n, s) => n + s.items.length, 0);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    setError("");
    try {
      const t = await api.createTemplate(n, { stores: payload });
      const c = templateCounts(t);
      rememberTemplate({ token: t.share_token, name: t.name, stores: c.stores, items: c.items });
      setSaved(t);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  if (saved) {
    const c = templateCounts(saved);
    return (
      <SimpleModal title="Template Saved" onClose={onClose}>
        <p className="saved-note">
          ✓ “{saved.name}” is saved ({countsLabel(c.stores, c.items)}). You can find it any time under <strong>Templates</strong> on the Home screen.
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
      <p className="hint">Save these stores and items so you can fill a list with them again later, like for “Christmas Dinner”.</p>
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
          This template will have {countsLabel(payload.length, itemCount)}.
        </p>
        {error && <p className="error">{error}</p>}
        <div className="modal-actions">
          <button type="submit" className="btn btn-primary" disabled={!name.trim() || busy || payload.length === 0}>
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

/* ---------------- Templates screen (#/templates) ---------------- */

export function TemplatesScreen({ header }: { header: React.ReactNode }) {
  const [list, setList] = useState<SavedTemplate[]>(loadTemplates);
  const [editing, setEditing] = useState(false);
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
        <p className="hint">Tap a template to see its items and add them to a list.</p>
        {list.length === 0 ? (
          <p className="empty">
            No templates yet. Open a list, go to Stores, and tap “Save as Template” to save one. Templates people share with you also appear here after you open them.
          </p>
        ) : (
          <ul className="card-list">
            {list.map((t) => (
              <li key={t.token} className="list-card-row">
                <a className="pick-card template-card" href={"#/t/" + t.token}>
                  <span className="pick-title">{t.name}</span>
                  <span className="pick-sub">{countsLabel(t.stores, t.items)}</span>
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

export function TemplateView({ token, header }: { token: string; header: React.ReactNode }) {
  const [tpl, setTpl] = useState<Template | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "current" | "new">("");
  const [msg, setMsg] = useState("");
  const [target] = useState(currentListTarget);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .getTemplate(token)
      .then((t) => {
        if (!alive) return;
        setTpl(t);
        const c = templateCounts(t);
        rememberTemplate({ token: t.share_token, name: t.name, stores: c.stores, items: c.items });
      })
      .catch((e) => alive && setError(friendlyError(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [token]);

  async function addToCurrent() {
    if (!target || !tpl) return;
    setBusy("current");
    setError("");
    try {
      await api.applyTemplate(target.token, tpl.share_token);
      go((target.kind === "board" ? "#/b/" : "#/s/") + target.token);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy("");
    }
  }

  async function startNew() {
    if (!tpl) return;
    setBusy("new");
    setError("");
    try {
      const b = await api.createBoard([]);
      if (!b.board_token) throw new Error("Request failed");
      await api.applyTemplate(b.board_token, tpl.share_token);
      rememberList({ token: b.board_token, kind: "board", label: tpl.name, boardId: b.board_id });
      saveActive({ token: b.board_token, kind: "board" });
      go("#/b/" + b.board_token);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy("");
    }
  }

  const c = tpl ? templateCounts(tpl) : null;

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
        {tpl && c && (
          <>
            <section className="store-title-row">
              <h1 className="store-heading">📄 {tpl.name}</h1>
              <span className="count">{countsLabel(c.stores, c.items)}</span>
            </section>
            <p className="hint">Template</p>

            <div className="stack-actions">
              {target && (
                <button type="button" className="btn btn-primary btn-big" onClick={() => void addToCurrent()} disabled={busy !== ""}>
                  {busy === "current" ? "Adding…" : "＋ Add to My Current List"}
                </button>
              )}
              <button
                type="button"
                className={"btn btn-big " + (target ? "btn-secondary" : "btn-primary")}
                onClick={() => void startNew()}
                disabled={busy !== ""}
              >
                {busy === "new" ? "Creating…" : "Start a New List from This Template"}
              </button>
              <button type="button" className="btn btn-share btn-big" onClick={() => void shareTemplateLink(tpl, setMsg)}>
                ↗ Share Template
              </button>
            </div>
            {msg && (
              <p className="hint" role="status">
                {msg}
              </p>
            )}
            {error && <p className="error">{error}</p>}

            {tpl.payload.stores.map((s, i) => (
              <section className="card template-store" key={s.name + i}>
                <h2 className="section-title">🏬 {s.name}</h2>
                {s.items.length === 0 ? (
                  <p className="empty">No items</p>
                ) : (
                  <ul className="template-items">
                    {s.items.map((it, j) => (
                      <li key={it + j}>{it}</li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </>
        )}
      </main>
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
