import { supabase } from "./supabase";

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
};

export function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes("LIST_NOT_FOUND")) return "This list link was not found. It may have been deleted.";
  if (msg.includes("NOT_CONFIGURED")) return "The list service is not set up yet.";
  if (msg.includes("NOT_ALLOWED")) return "This link does not allow that change.";
  if (/fetch|network|Failed to fetch/i.test(msg)) return "No connection. Please check your internet and try again.";
  return "Something went wrong. Please try again.";
}
