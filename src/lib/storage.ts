export type TextSize = "normal" | "large" | "xl";

export interface RecentList {
  token: string;
  kind: "board" | "store";
  label: string;
  /** For single-store links: the board it belongs to (used to group "current list"). */
  boardId?: string;
  lastOpened: number;
}

const RECENT_KEY = "sl.recent";
const SIZE_KEY = "sl.textSize";
const ACTIVE_KEY = "sl.active";

export function loadRecent(): RecentList[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const list = raw ? (JSON.parse(raw) as RecentList[]) : [];
    return Array.isArray(list) ? list.sort((a, b) => b.lastOpened - a.lastOpened) : [];
  } catch {
    return [];
  }
}

export function rememberList(entry: Omit<RecentList, "lastOpened">): void {
  try {
    const existing = loadRecent().find((r) => r.token === entry.token);
    const list = loadRecent().filter((r) => r.token !== entry.token);
    // Keep a name the user typed in "Rename" on My Lists.
    const custom = (existing as (RecentList & { custom?: boolean }) | undefined)?.custom;
    const next = { ...entry, label: custom ? existing!.label : entry.label, lastOpened: Date.now() } as RecentList;
    if (custom) (next as RecentList & { custom?: boolean }).custom = true;
    list.unshift(next);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 20)));
  } catch {
    /* storage unavailable */
  }
}

export function renameRecent(token: string, label: string): void {
  try {
    const list = loadRecent().map((r) =>
      r.token === token ? ({ ...r, label, custom: true } as RecentList) : r,
    );
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

export function forgetList(token: string): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(loadRecent().filter((r) => r.token !== token)));
    const a = loadActive();
    if (a && a.token === token) localStorage.removeItem(ACTIVE_KEY);
  } catch {
    /* ignore */
  }
}

export interface ActiveList {
  token: string;
  kind: "board" | "store";
}

export function loadActive(): ActiveList | null {
  try {
    const raw = localStorage.getItem(ACTIVE_KEY);
    if (!raw) return null;
    const a = JSON.parse(raw) as ActiveList;
    return a && typeof a.token === "string" ? a : null;
  } catch {
    return null;
  }
}

export function saveActive(a: ActiveList): void {
  try {
    localStorage.setItem(ACTIVE_KEY, JSON.stringify(a));
  } catch {
    /* ignore */
  }
}

export function loadTextSize(): TextSize {
  try {
    const v = localStorage.getItem(SIZE_KEY);
    if (v === "large" || v === "xl" || v === "normal") return v;
  } catch {
    /* ignore */
  }
  return "normal";
}

export function saveTextSize(v: TextSize): void {
  try {
    localStorage.setItem(SIZE_KEY, v);
  } catch {
    /* ignore */
  }
}

export function nextTextSize(v: TextSize): TextSize {
  return v === "normal" ? "large" : v === "large" ? "xl" : "normal";
}

export function textSizeLabel(v: TextSize): string {
  return v === "normal" ? "Normal" : v === "large" ? "Large" : "Extra Large";
}

/* Voice drafts: finished spoken lines are kept on the phone until added,
   so nothing is lost if the screen sleeps or the page reloads. */
export function loadVoiceDraft(key: string): string[] {
  try {
    const raw = localStorage.getItem("sl.voice." + key);
    const v = raw ? (JSON.parse(raw) as string[]) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function saveVoiceDraft(key: string, lines: string[]): void {
  try {
    if (lines.length === 0) localStorage.removeItem("sl.voice." + key);
    else localStorage.setItem("sl.voice." + key, JSON.stringify(lines));
  } catch {
    /* ignore */
  }
}

/* Templates saved or opened on this phone (the templates themselves live in the cloud). */
export interface SavedTemplate {
  token: string;
  name: string;
  stores: number;
  items: number;
  savedAt: number;
}

const TEMPLATES_KEY = "sl.templates";

export function loadTemplates(): SavedTemplate[] {
  try {
    const raw = localStorage.getItem(TEMPLATES_KEY);
    const list = raw ? (JSON.parse(raw) as SavedTemplate[]) : [];
    return Array.isArray(list) ? list.sort((a, b) => b.savedAt - a.savedAt) : [];
  } catch {
    return [];
  }
}

export function rememberTemplate(t: Omit<SavedTemplate, "savedAt">): void {
  try {
    const list = loadTemplates().filter((x) => x.token !== t.token);
    list.unshift({ ...t, savedAt: Date.now() });
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(list.slice(0, 50)));
  } catch {
    /* ignore */
  }
}

export function forgetTemplate(token: string): void {
  try {
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(loadTemplates().filter((x) => x.token !== token)));
  } catch {
    /* ignore */
  }
}
