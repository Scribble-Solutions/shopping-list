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
  /** Name as last seen from the server. */
  name: string;
  items: number;
  savedAt: number;
  /**
   * Name chosen on this phone while the server could not be updated yet
   * (sl_rename_template not installed). Shown instead of "name" until the
   * server reports the same name or a rename reaches the server.
   */
  customName?: string;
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

/** The name to show for a saved template (a local rename wins until the server catches up). */
export function templateDisplayName(t: SavedTemplate): string {
  return t.customName?.trim() ? t.customName : t.name;
}

/** Local rename override for a template, if any. */
export function templateCustomName(token: string): string | undefined {
  const c = loadTemplates().find((x) => x.token === token)?.customName?.trim();
  return c ? c : undefined;
}

export function rememberTemplate(t: Omit<SavedTemplate, "savedAt" | "customName">): void {
  try {
    const all = loadTemplates();
    const prev = all.find((x) => x.token === t.token);
    const list = all.filter((x) => x.token !== t.token);
    const entry: SavedTemplate = { token: t.token, name: t.name, items: t.items, savedAt: Date.now() };
    // Keep a local rename unless the server now has that same name.
    const custom = prev?.customName?.trim();
    if (custom && custom !== t.name.trim()) entry.customName = custom;
    list.unshift(entry);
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

/**
 * Rename a template on this phone.
 * synced = true: the server accepted the new name, so store it as the name and drop any override.
 * synced = false: the server could not be updated yet, so keep a local customName override.
 */
export function renameSavedTemplate(
  token: string,
  name: string,
  synced: boolean,
  fallback?: { name: string; items: number },
): void {
  try {
    const n = name.trim().replace(/\s+/g, " ").slice(0, 80);
    if (!n) return;
    const all = loadTemplates();
    const idx = all.findIndex((x) => x.token === token);
    const next: SavedTemplate =
      idx >= 0 ? { ...all[idx] } : { token, name: fallback?.name ?? n, items: fallback?.items ?? 0, savedAt: Date.now() };
    if (synced) {
      next.name = n;
      delete next.customName;
    } else if (n === next.name.trim()) {
      delete next.customName;
    } else {
      next.customName = n;
    }
    if (idx >= 0) all[idx] = next;
    else all.unshift(next);
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(all.slice(0, 50)));
  } catch {
    /* ignore */
  }
}

/* Template Preparation / Notes kept on this phone.
   Used while the database does not have template notes yet (before
   migration_template_notes.sql is run), and as a cache afterwards.
   pending = true means the notes still need to be sent to the server. */
export interface LocalNotes {
  notes: string;
  pending: boolean;
}
const NOTES_KEY = "sl.templateNotes";

function loadAllNotes(): Record<string, LocalNotes> {
  try {
    const raw = localStorage.getItem(NOTES_KEY);
    const v = raw ? (JSON.parse(raw) as Record<string, LocalNotes>) : {};
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export function loadLocalNotes(token: string): LocalNotes | null {
  const v = loadAllNotes()[token];
  return v && typeof v.notes === "string" ? { notes: v.notes, pending: Boolean(v.pending) } : null;
}

export function saveLocalNotes(token: string, notes: string, pending: boolean): void {
  try {
    const all = loadAllNotes();
    all[token] = { notes, pending };
    localStorage.setItem(NOTES_KEY, JSON.stringify(all));
  } catch {
    /* ignore */
  }
}

export const NOTES_MAX = 10000;

/** Same clean-up as the server: normalise line endings, trim ends, cap length. */
export function cleanNotes(notes: string): string {
  return (notes ?? "").replace(/\r\n?/g, "\n").trim().slice(0, NOTES_MAX);
}

/* Remember (on this phone) that the database does not have template notes yet,
   so later visits do not repeat calls that would fail. Rechecked after 10 minutes
   so notes sync soon after migration_template_notes.sql is run. */
const NOTES_MISSING_KEY = "sl.templateNotesMissing";
export function notesRpcKnownMissing(): boolean {
  try {
    const v = Number(localStorage.getItem(NOTES_MISSING_KEY) || 0);
    return v > 0 && Date.now() - v < 10 * 60 * 1000;
  } catch {
    return false;
  }
}
export function setNotesRpcMissing(missing: boolean): void {
  try {
    if (missing) localStorage.setItem(NOTES_MISSING_KEY, String(Date.now()));
    else localStorage.removeItem(NOTES_MISSING_KEY);
  } catch {
    /* ignore */
  }
}
