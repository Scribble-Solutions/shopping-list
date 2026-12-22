import { supabase } from "./supabase";
import { t } from "./i18n";

export interface Store {
  id: string;
  name: string;
  share_token: string | null;
  position: number;
}

export interface Item {
  id: string;
  store_id: string;
  name: string;
  checked: boolean;
  position: number;
  created_at: string;
}

export interface Snapshot {
  scope: "board" | "store";
  board_id: string;
  board_token: string | null;
  focus_store_id: string | null;
  stores: Store[];
  items: Item[];
  new_store_id?: string;
  applied_items?: number;
  applied_stores?: number;
}

export interface Template {
  id: string;
  share_token: string;
  name: string;
  /** Store-independent flat list of item names. */
  items: string[];
  /** Preparation / notes (present once migration_template_notes.sql is installed). */
  notes?: string;
  created_at: string;
}

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!supabase) throw new Error("NOT_CONFIGURED");
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message || "Request failed");
  return data as T;
}

export const api = {
  createBoard: (storeNames: string[]) => rpc<Snapshot>("sl_create_board", { p_store_names: storeNames }),
  get: (token: string) => rpc<Snapshot>("sl_get", { p_token: token }),
  addStore: (token: string, name: string) => rpc<Snapshot>("sl_add_store", { p_token: token, p_name: name }),
  renameStore: (token: string, storeId: string, name: string) =>
    rpc<Snapshot>("sl_rename_store", { p_token: token, p_store_id: storeId, p_name: name }),
  deleteStore: (token: string, storeId: string) =>
    rpc<Snapshot>("sl_delete_store", { p_token: token, p_store_id: storeId }),
  addItems: (token: string, storeId: string, names: string[]) =>
    rpc<Snapshot>("sl_add_items", { p_token: token, p_store_id: storeId, p_names: names }),
  setChecked: (token: string, itemId: string, checked: boolean) =>
    rpc<Snapshot>("sl_set_checked", { p_token: token, p_item_id: itemId, p_checked: checked }),
  deleteItem: (token: string, itemId: string) => rpc<Snapshot>("sl_delete_item", { p_token: token, p_item_id: itemId }),
  moveItem: (token: string, itemId: string, toStoreId: string) =>
    rpc<Snapshot>("sl_move_item", { p_token: token, p_item_id: itemId, p_to_store_id: toStoreId }),
  clearChecked: (token: string, storeId: string) =>
    rpc<Snapshot>("sl_clear_checked", { p_token: token, p_store_id: storeId }),
  createTemplate: (name: string, items: string[], notes = "") =>
    notes
      ? rpc<Template>("sl_create_template", { p_name: name, p_items: items, p_notes: notes })
      : rpc<Template>("sl_create_template", { p_name: name, p_items: items }),
  updateTemplateNotes: (token: string, notes: string) =>
    rpc<Template>("sl_update_template_notes", { p_token: token, p_notes: notes }),
  getTemplate: (token: string) => rpc<Template>("sl_get_template", { p_token: token }),
  renameTemplate: (token: string, name: string) => rpc<Template>("sl_rename_template", { p_token: token, p_name: name }),
  applyTemplateToStore: (token: string, storeId: string | null, templateToken: string) =>
    rpc<Snapshot>("sl_apply_template_to_store", { p_token: token, p_store_id: storeId, p_template_token: templateToken }),
};

/** True when the server does not have this RPC yet (migration not run). */
export function isMissingFunctionError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /PGRST202|could not find the function|schema cache/i.test(msg);
}

export function friendlyError(e: unknown): string {
  const s = t();
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes("LIST_NOT_FOUND")) return s.errListNotFound;
  if (msg.includes("TEMPLATE_NOT_FOUND")) return s.errTemplateNotFound;
  if (msg.includes("NAME_REQUIRED")) return s.errNameRequired;
  if (msg.includes("TEMPLATE_EMPTY")) return s.errTemplateEmpty;
  if (msg.includes("NOT_CONFIGURED")) return s.errNotConfigured;
  if (msg.includes("STORE_NOT_FOUND")) return s.errStoreNotFound;
  if (msg.includes("NOT_ALLOWED")) return s.errNotAllowed;
  if (msg.includes("NOTES_TOO_LONG")) return s.errNotesTooLong;
  if (/fetch|network|Failed to fetch/i.test(msg)) return s.errNetwork;
  return s.errGeneric;
}
