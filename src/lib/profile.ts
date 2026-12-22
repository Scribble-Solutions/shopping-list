
/* "Who's Here" profile: name and optional phone, saved only on this phone. */
export interface Profile {
  name: string;
  phone: string;
}

const PROFILE_KEY = "sl.profile";
const PID_KEY = "sl.pid";

export function loadProfile(): Profile {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<Profile>;
      return { name: typeof p.name === "string" ? p.name : "", phone: typeof p.phone === "string" ? p.phone : "" };
    }
  } catch {
    /* ignore */
  }
  return { name: "", phone: "" };
}

export function saveProfile(p: Profile): void {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

/** Random id for this phone, used as the presence key. Not a secret, not a token. */
export function getPersonId(): string {
  try {
    const existing = localStorage.getItem(PID_KEY);
    if (existing) return existing;
    const id = randomId();
    localStorage.setItem(PID_KEY, id);
    return id;
  } catch {
    return randomId();
  }
}

function randomId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Keep digits, spaces, +, -, parentheses for display; strip to dialable form for tel:/sms:. */
export function cleanPhone(raw: string): string {
  return raw.replace(/[^\d+\-() ]/g, "").trim().slice(0, 25);
}

export function dialablePhone(raw: string): string {
  const cleaned = raw.replace(/[^\d+]/g, "");
  return cleaned.replace(/(?!^)\+/g, "");
}
