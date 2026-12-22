import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { cleanPhone, dialablePhone } from "./lib/profile";
import type { Profile } from "./lib/profile";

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

export function displayName(p: { name: string }): string {
  return p.name.trim() || "Guest";
}

const QUICK_PHRASES = ["I'm here", "At checkout", "Got it", "On my way", "Call me"];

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
  const label = status === "live" ? "Live (" + count + ")" : status === "connecting" ? "Connecting…" : "Offline";
  return (
    <button
      type="button"
      className={"status status-btn status-" + status}
      onClick={onClick}
      aria-haspopup="dialog"
      aria-label={label + ". See who's here now"}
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
  return (
    <div className="msg-toast" role="alert">
      <div className="msg-toast-text">
        <strong>💬 {message.fromName || "Guest"}:</strong> {message.text}
      </div>
      <div className="msg-toast-actions">
        <button type="button" className="btn btn-primary" onClick={onReply}>
          Reply
        </button>
        <button type="button" className="btn btn-secondary" onClick={onDismiss}>
          Dismiss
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
  function send(t: string) {
    const v = t.trim().slice(0, 200);
    if (!v) return;
    onSend(v);
    setText("");
  }
  return (
    <section className="composer" aria-label="Send a message">
      <h3>Message {to ? displayName(to) : "everyone here"}</h3>
      <div className="chips">
        {QUICK_PHRASES.map((q) => (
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
          Your message
        </label>
        <input
          id="msg-text"
          className="input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Type a message"
          autoComplete="off"
          enterKeyHint="send"
          maxLength={200}
        />
        <button type="submit" className="btn btn-primary" disabled={!text.trim()}>
          Send
        </button>
      </form>
      <button type="button" className="btn btn-secondary btn-block" onClick={onCancel}>
        Cancel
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const sorted = [...people].sort((a, b) => (a.pid === myPid ? -1 : b.pid === myPid ? 1 : displayName(a).localeCompare(displayName(b))));
  const others = people.filter((p) => p.pid !== myPid);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal who" role="dialog" aria-modal="true" aria-label="Who's Here Now" onClick={(e) => e.stopPropagation()}>
        <div className="title-row">
          <h2>👥 Who's Here Now</h2>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
        {!connected && <p className="hint">Connecting…</p>}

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
                <h3>Your Info</h3>
                {!editInfo && (
                  <button type="button" className="btn btn-quiet" onClick={() => setEditInfo(true)}>
                    Edit
                  </button>
                )}
              </div>
              {editInfo ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    onSaveProfile({ name: name.trim().slice(0, 40), phone: cleanPhone(phone) });
                    setEditInfo(false);
                    setSavedNote("Saved.");
                  }}
                >
                  <label className="field-label" htmlFor="my-name">
                    Your name
                  </label>
                  <input id="my-name" className="input input-block" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Peter" autoComplete="given-name" maxLength={40} />
                  <label className="field-label" htmlFor="my-phone">
                    Your phone number (optional)
                  </label>
                  <input id="my-phone" className="input input-block" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Optional" autoComplete="tel" />
                  <p className="hint">Saved on this phone only. People on this list can see your name, and your phone number if you add one.</p>
                  <div className="modal-actions">
                    <button type="submit" className="btn btn-primary">
                      Save My Info
                    </button>
                  </div>
                </form>
              ) : (
                <p className="who-me">
                  {profile.name || "Guest"}
                  {profile.phone ? " · " + profile.phone : ""}
                  {savedNote && <span className="hint"> · {savedNote}</span>}
                </p>
              )}
            </section>

            <section className="who-section">
              <h3>People viewing right now ({people.length})</h3>
              <ul className="people">
                {sorted.map((p) => {
                  const me = p.pid === myPid;
                  const dial = dialablePhone(p.phone || "");
                  return (
                    <li key={p.pid} className="person">
                      <div className="person-info">
                        <span className="person-name">
                          {me ? displayName(profile) : displayName(p)}
                          {me ? " (You)" : ""}
                        </span>
                        {p.store && <span className="person-store">Viewing: {p.store}</span>}
                      </div>
                      {!me && (
                        <div className="person-actions">
                          {dial && (
                            <>
                              <a className="btn btn-call" href={"tel:" + dial}>
                                📞 Call
                              </a>
                              <a className="btn btn-text" href={"sms:" + dial}>
                                💬 Text
                              </a>
                            </>
                          )}
                          <button type="button" className="btn btn-primary" onClick={() => setComposeTo(p)}>
                            Message
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              {others.length > 0 && (
                <button type="button" className="btn btn-secondary btn-block" onClick={() => setComposeTo(null)}>
                  Message Everyone Here
                </button>
              )}
              {others.length === 0 && <p className="hint">Nobody else is viewing this list right now.</p>}
            </section>

            {messages.length > 0 && (
              <section className="who-section">
                <h3>Recent Messages</h3>
                <ul className="msg-list">
                  {messages
                    .slice(-10)
                    .reverse()
                    .map((m) => (
                      <li key={m.id} className="msg-item">
                        <strong>{m.fromPid === myPid ? "You" : m.fromName || "Guest"}</strong>
                        {m.toPid && m.fromPid === myPid ? " → " + displayName(people.find((p) => p.pid === m.toPid) ?? { name: "" }) : ""}
                        {": "}
                        {m.text}
                        <span className="msg-time"> · {new Date(m.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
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
