"use client";
/** Change password. Shown automatically (and not dismissible) after an admin-created sign-in. */
import { useState } from "react";
import { api } from "@/lib/client";
import { Dialog } from "@/components/ui/overlay";

export function ChangePasswordDialog({ forced, onDone, onClose }: { forced?: boolean; onDone: () => void; onClose?: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit() {
    setErr(null);
    if (next !== confirm) return setErr("The new passwords don't match.");
    setBusy(true);
    try {
      await api("/api/auth/password", { body: { current, next } });
      onDone();
    } catch (e) {
      const d = (e as { data?: { issues?: string[] } }).data;
      setErr(d?.issues?.[0]?.replace(/^\w+: /, "") ?? (e as Error).message);
      setBusy(false);
    }
  }
  const field = "h-10 w-full rounded-md border border-line-2 px-3 text-[14px] outline-none focus:border-text focus:ring-2 focus:ring-text/10";
  return (
    <Dialog
      open
      onClose={forced ? () => {} : (onClose ?? (() => {}))}
      title={forced ? "Choose your password" : "Change password"}
      footer={
        <>
          {!forced && (
            <button onClick={onClose} className="h-9 cursor-pointer rounded-md px-4 text-[13px] font-medium text-text hover:bg-raised">
              Cancel
            </button>
          )}
          <button onClick={submit} disabled={busy || !current || !next} className="h-9 cursor-pointer rounded-md bg-text px-4 text-[13px] font-medium text-white hover:bg-[#27272a] disabled:opacity-40">
            {busy ? "Saving…" : "Save password"}
          </button>
        </>
      }
    >
      {forced && <p className="mb-3 text-[13px] text-muted">An admin created your account with a temporary password. Choose your own password to continue.</p>}
      <div className="space-y-3">
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-text">{forced ? "Temporary password" : "Current password"}</span>
          <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} className={field} autoComplete="current-password" />
        </label>
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-text">New password</span>
          <input type="password" value={next} onChange={(e) => setNext(e.target.value)} className={field} autoComplete="new-password" />
          <span className="mt-1 block text-[11.5px] text-faint">At least 8 characters, with letters and numbers.</span>
        </label>
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-text">Confirm new password</span>
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={field} autoComplete="new-password" />
        </label>
        {err && <p className="text-[12.5px] text-red">{err}</p>}
      </div>
    </Dialog>
  );
}
