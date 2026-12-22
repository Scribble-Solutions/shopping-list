export type TextSize = "normal" | "large" | "xl";

export interface RecentList {
  token: string;
  kind: "board" | "store";
  label: string;
  boardToken?: string;
  lastOpened: number;
}

const RECENT_KEY = "sl.recent";
const SIZE_KEY = "sl.textSize";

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
    const list = loadRecent().filter((r) => r.token !== entry.token);
    list.unshift({ ...entry, lastOpened: Date.now() });
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {
    /* storage unavailable */
  }
}

export function forgetList(token: string): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(loadRecent().filter((r) => r.token !== token)));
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
