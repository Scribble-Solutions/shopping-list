import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { cleanPhone, dialablePhone } from "./lib/profile";
import type { Profile } from "./lib/profile";
import { localeFor, useLang, useT } from "./lib/i18n";
import type { Strings } from "./lib/i18n";

export interface Person {
  pid: string;
  name: string;
  phone: string;
  store: string;
}

export interface ChatMessage {
  id: string;
  fromPid: string;
  fromName: string;
  toPid: string | null; // null = everyone on this list
  text: string;
  at: number;
}

export function displayName(p: { name: string }, t?: Strings): string {
  return p.name.trim() || (t ? t.guest : "Guest");
}

/** "All stores" is broadcast in English as a fixed marker; show it in the viewer's language. */
function viewingLabel(store: string, t: Strings): string {
  return store === "All stores" ? t.allStores : store;
}


/* ---------------- Live button in the header ---------------- */

export function LiveButton({
  status,
  count,
  onClick,
}: {
  status: "live" | "connecting" | "offline";
  count: number;
  onClick: () => void;
}) {
  const t = useT();
  const label = status === "live" ? t.liveCount(count) : status === "connecting" ? t.connecting : t.offline;
  return (
    <button
      type="button"
      className={"status status-btn status-" + status}
      onClick={onClick}
      aria-haspopup="dialog"
      aria-label={label + t.seeWho}
    >
      <span className="status-dot" aria-hidden="true" />
      {label}
    </button>
  );
}

/* ---------------- Incoming message banner ---------------- */

export function MessageToast({
  message,
  onDismiss,
  onReply,
}: {
  message: ChatMessage;
  onDismiss: () => void;
  onReply: () => void;
}) {
  const t = useT();
  return (
    <div className="msg-toast" role="alert">
      <div className="msg-toast-text">
        <strong>💬 {message.fromName || t.guest}:</strong> {message.text}
      </div>
      <div className="msg-toast-actions">
        <button type="button" className="btn btn-primary" onClick={onReply}>
          {t.reply}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onDismiss}>
          {t.dismiss}
        </button>
      </div>
    </div>
  );
}

/* ---------------- Message composer ---------------- */

function Composer({
  to,
  onSend,
  onCancel,
}: {
  to: Person | null; // null = everyone
  onSend: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const t = useT();
  function send(t: string) {
    const v = t.trim().slice(0, 200);
    if (!v) return;
    onSend(v);
    setText("");
  }
  return (
    <section className="composer" aria-label={t.sendAMessage}>
      <h3>{to ? t.messageTo(displayName(to, t)) : t.messageEveryoneHere}</h3>
      <div className="chips">
        {t.quickPhrases.map((q) => (
          <button key={q} type="button" className="btn btn-chip" onClick={() => send(q)}>
            {q}
          </button>
        ))}
      </div>
      <form
        className="addrow-line"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          send(text);
        }}
      >
        <label className="sr-only" htmlFor="msg-text">
          {t.yourMessage}
        </label>
        <input
          id="msg-text"
          className="input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t.typeAMessage}
          autoComplete="off"
          enterKeyHint="send"
          maxLength={200}
        />
        <button type="submit" className="btn btn-primary" disabled={!text.trim()}>
          {t.send}
        </button>
      </form>
      <button type="button" className="btn btn-secondary btn-block" onClick={onCancel}>
        {t.cancel}
      </button>
    </section>
  );
}

/* ---------------- Who's Here sheet ---------------- */

export function WhoIsHere({
  people,
  myPid,
  profile,
  onSaveProfile,
  messages,
  onSend,
  onClose,
  initialComposeTo,
  connected,
}: {
  people: Person[];
  myPid: string;
  profile: Profile;
  onSaveProfile: (p: Profile) => void;
  messages: ChatMessage[];
  onSend: (toPid: string | null, text: string) => void;
  onClose: () => void;
  initialComposeTo?: Person | null | undefined;
  connected: boolean;
}) {
  const [name, setName] = useState(profile.name);
  const [phone, setPhone] = useState(profile.phone);
  const [savedNote, setSavedNote] = useState("");
  const [composeTo, setComposeTo] = useState<Person | null | undefined>(initialComposeTo);
  const [editInfo, setEditInfo] = useState(!profile.name);
  const t = useT();
  const lang = useLang();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const sorted = [...people].sort((a, b) => (a.pid === myPid ? -1 : b.pid === myPid ? 1 : displayName(a).localeCompare(displayName(b))));
  const others = people.filter((p) => p.pid !== myPid);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal who" role="dialog" aria-modal="true" aria-label={t.whoIsHereAria} onClick={(e) => e.stopPropagation()}>
        <div className="title-row">
          <h2>{t.whoIsHere}</h2>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {t.close}
          </button>
        </div>
        {!connected && <p className="hint">{t.connecting}</p>}

        {composeTo !== undefined ? (
          <Composer
            to={composeTo}
            onCancel={() => setComposeTo(undefined)}
            onSend={(text) => {
              onSend(composeTo ? composeTo.pid : null, text);
              setComposeTo(undefined);
            }}
          />
        ) : (
          <>
            <section className="who-section">
              <div className="title-row">
                <h3>{t.yourInfo}</h3>
                {!editInfo && (
                  <button type="button" className="btn btn-quiet" onClick={() => setEditInfo(true)}>
                    {t.edit}
                  </button>
                )}
              </div>
              {editInfo ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    onSaveProfile({ name: name.trim().slice(0, 40), phone: cleanPhone(phone) });
                    setEditInfo(false);
                    setSavedNote(t.savedDot);
                  }}
                >
                  <label className="field-label" htmlFor="my-name">
                    {t.yourName}
                  </label>
                  <input id="my-name" className="input input-block" value={name} onChange={(e) => setName(e.target.value)} placeholder={t.namePlaceholder} autoComplete="given-name" maxLength={40} />
                  <label className="field-label" htmlFor="my-phone">
                    {t.yourPhone}
                  </label>
                  <input id="my-phone" className="input input-block" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t.optional} autoComplete="tel" />
                  <p className="hint">{t.infoHint}</p>
                  <div className="modal-actions">
                    <button type="submit" className="btn btn-primary">
                      {t.saveMyInfo}
                    </button>
                  </div>
                </form>
              ) : (
                <p className="who-me">
                  {profile.name || t.guest}
                  {profile.phone ? " · " + profile.phone : ""}
                  {savedNote && <span className="hint"> · {savedNote}</span>}
                </p>
              )}
            </section>

            <section className="who-section">
              <h3>{t.peopleViewing(people.length)}</h3>
              <ul className="people">
                {sorted.map((p) => {
                  const me = p.pid === myPid;
                  const dial = dialablePhone(p.phone || "");
                  return (
                    <li key={p.pid} className="person">
                      <div className="person-info">
                        <span className="person-name">
                          {me ? displayName(profile, t) : displayName(p, t)}
                          {me ? t.youParen : ""}
                        </span>
                        {p.store && <span className="person-store">{t.viewing}{viewingLabel(p.store, t)}</span>}
                      </div>
                      {!me && (
                        <div className="person-actions">
                          {dial && (
                            <>
                              <a className="btn btn-call" href={"tel:" + dial}>
                                {t.call}
                              </a>
                              <a className="btn btn-text" href={"sms:" + dial}>
                                {t.text}
                              </a>
                            </>
                          )}
                          <button type="button" className="btn btn-primary" onClick={() => setComposeTo(p)}>
                            {t.message}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              {others.length > 0 && (
                <button type="button" className="btn btn-secondary btn-block" onClick={() => setComposeTo(null)}>
                  {t.messageEveryoneBtn}
                </button>
              )}
              {others.length === 0 && <p className="hint">{t.nobodyElse}</p>}
            </section>

            {messages.length > 0 && (
              <section className="who-section">
                <h3>{t.recentMessages}</h3>
                <ul className="msg-list">
                  {messages
                    .slice(-10)
                    .reverse()
                    .map((m) => (
                      <li key={m.id} className="msg-item">
                        <strong>{m.fromPid === myPid ? t.you : m.fromName || t.guest}</strong>
                        {m.toPid && m.fromPid === myPid ? " → " + displayName(people.find((p) => p.pid === m.toPid) ?? { name: "" }, t) : ""}
                        {": "}
                        {m.text}
                        <span className="msg-time"> · {new Date(m.at).toLocaleTimeString(localeFor(lang), { hour: "numeric", minute: "2-digit" })}</span>
                      </li>
                    ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
