/*
 * Edit lock. When widgets.json has an "editPassword", the server refuses layout saves and widget
 * connection reads/writes without it. This asks for it once and keeps it for the tab (or on this
 * device if "Remember" is ticked). It's a convenience lock for a LAN dashboard, not real auth.
 */
import { api, editPassword } from "./api.js";
import { editLocked, set } from "./state.js";
import { $, toast } from "./util.js";
import { openForm } from "./forms.js";

export const isUnlocked = () => !editLocked || !!editPassword.get();

/* true when editing is allowed (asks for the password if needed) */
export async function ensureUnlocked() {
  return isUnlocked() || unlock();
}

/* Ask for the password. `why` explains the prompt when it's a retry. → true once it's correct. */
export function unlock(why = "") {
  editPassword.clear();
  set({ editLocked: true });
  return new Promise(resolve => {
    let ok = false;
    const form = openForm({
      title: "Unlock editing",
      submitLabel: "Unlock",
      fields: [
        { type: "note", label: why || "This dashboard has an edit password (editPassword in widgets.json)." },
        { name: "password", label: "Edit password", type: "password", required: true },
        { name: "remember", label: "Remember on this device", type: "checkbox", value: false },
      ],
      onSubmit: async v => {
        if (!(await api.checkPassword(v.password))) {
          const el = form.elements.password;
          el.value = ""; el.focus();
          el.closest(".field").classList.add("bad");
          return false;
        }
        editPassword.set(v.password, v.remember);
        ok = true;
        toast("Editing unlocked");
      },
    });
    $("#modal").addEventListener("close", () => resolve(ok), { once: true });
  });
}

/* Forget the saved password on this device. */
export function lockNow() {
  editPassword.clear();
  toast("Editing locked");
}
