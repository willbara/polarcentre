/* Shared state. Other modules read these live bindings directly and change them with set(). */

export let cfg = null;           // the layout on screen (normalized data/dashboard.json)
export let server = false;       // server.py is answering
export let editing = false;      // edit mode is on
export let dirty = false;        // edit-mode changes not saved yet
export let snapshot = null;      // layout as it was when edit mode started (for Discard)
export let editLocked = false;   // the server has an edit password (widgets.json → editPassword)
export let readOnly = false;     // the demo serves a fixed layout
export let hostSource = null;    // { source: "glances" | "netdata", error, since } from /api/health
let demoTime = null;            // reference time in milliseconds for the simulated snapshot

export const dashboardTime = () => demoTime ?? Date.now();

export const index = new Map();        // item id → { item, cat }
export const results = new Map();      // item id → { data, wState, wErr, ping, hist }
export const pendingConn = new Map();  // widget connections waiting for Save (id → conn | null)

export function set(patch) {
  for (const [k, v] of Object.entries(patch)) {
    switch (k) {
      case "cfg": cfg = v; break;
      case "server": server = v; break;
      case "editing": editing = v; break;
      case "dirty": dirty = v; break;
      case "snapshot": snapshot = v; break;
      case "editLocked": editLocked = v; break;
      case "readOnly": readOnly = v; break;
      case "hostSource": hostSource = v; break;
      case "demoTime": demoTime = v; break;
      default: throw new Error(`unknown state "${k}"`);
    }
  }
}
