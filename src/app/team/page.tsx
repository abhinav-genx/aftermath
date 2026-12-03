"use client";
import { useState } from "react";
import { KeyRound, Shield, Trash2, UserPlus, Users } from "lucide-react";
import { api, useApi } from "@/lib/client";
import { cn, timeAgo } from "@/lib/utils";
import { Confirm, Dialog } from "@/components/ui/overlay";
import { initials } from "@/components/TagPeople";
import { useAppStatus } from "@/components/shell/Shell";

interface Member {
  id: string;
  name: string;
  email: string;
  role: "admin" | "member";
  mustChangePassword: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

function tempPassword() {
  const a = "abcdefghjkmnpqrstuvwxyz";
  const pick = (s: string, n: number) => Array.from(crypto.getRandomValues(new Uint32Array(n)), (x) => s[x % s.length]).join("");
  return `${pick(a, 4)}-${pick("23456789", 4)}-${pick(a.toUpperCase(), 4)}`;
}

export default function TeamPage() {
  const { user } = useAppStatus();
  const isAdmin = user?.role === "admin";
  const { data, reload } = useApi<{ members: Member[] }>("/api/team");
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Member | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);

  async function setRole(m: Member, role: string) {
    setErr(null);
    try {
      await api(`/api/team/${m.id}`, { method: "PATCH", body: { role } });
      reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="max-w-5xl">
      <div className="mb-5 flex items-end justify-between gap-4">
        <div>
          <h1 className="text-[22px] text-text">Team</h1>
          <p className="mt-1 text-[13px] text-muted">Everyone here shares the same files. Admins add and remove people and tag them on files so they&apos;re notified about changes.</p>
        </div>
        {isAdmin && (
          <button onClick={() => setAdding(true)} className="flex h-9 cursor-pointer items-center gap-2 rounded-full bg-text px-4 text-[13px] font-medium text-white hover:bg-[#27272a]">
            <UserPlus className="h-4 w-4" /> Add user
          </button>
        )}
      </div>
      {err && <div className="mb-4 rounded-lg border border-red/25 bg-red/[0.05] px-4 py-2.5 text-[13px] text-red">{err}</div>}
      {created && (
        <div className="mb-4 rounded-lg border border-green/30 bg-green/[0.05] px-4 py-3 text-[13px] text-text">
          User added. Share these sign-in details with them privately — they&apos;ll be asked to choose a new password on first sign-in:
          <div className="mono mt-1.5 rounded bg-panel px-3 py-2 text-[12.5px]">
            {created.email} · {created.password}
          </div>
          <button onClick={() => setCreated(null)} className="mt-2 cursor-pointer text-[12px] font-medium text-muted hover:text-text">
            Dismiss
          </button>
        </div>
      )}
      <div className="overflow-hidden rounded-xl border border-line">
        <div className="grid grid-cols-[minmax(0,1fr)_140px_140px_150px] items-center gap-2 border-b border-line bg-panel-2 px-4 py-2.5 text-[12px] font-medium text-text">
          <span>Name</span>
          <span>Role</span>
          <span>Last sign-in</span>
          <span />
        </div>
        {!data && <div className="px-4 py-8 text-center text-[13px] text-muted">Loading…</div>}
        {data?.members.map((m) => (
          <div key={m.id} className="grid grid-cols-[minmax(0,1fr)_140px_140px_150px] items-center gap-2 border-b border-line px-4 py-3 last:border-b-0">
            <span className="flex min-w-0 items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-text text-[12px] font-semibold text-white">{initials(m.name)}</span>
              <span className="min-w-0">
                <span className="block truncate text-[13.5px] text-text">
                  {m.name}
                  {m.id === user?.id && <span className="text-muted"> (you)</span>}
                </span>
                <span className="block truncate text-[12px] text-muted">{m.email}</span>
              </span>
            </span>
            <span>
              {isAdmin && m.id !== user?.id ? (
                <select value={m.role} onChange={(e) => setRole(m, e.target.value)} className="h-8 cursor-pointer rounded-md border border-line-2 bg-panel px-2 text-[12.5px] text-text">
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                </select>
              ) : (
                <span className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px]", m.role === "admin" ? "bg-text text-white" : "bg-raised text-text")}>
                  {m.role === "admin" && <Shield className="h-3 w-3" />}
                  {m.role === "admin" ? "Admin" : "Member"}
                </span>
              )}
            </span>
            <span className="text-[12.5px] text-muted">{m.mustChangePassword ? "Invited — not signed in yet" : timeAgo(m.lastLoginAt)}</span>
            <span className="flex justify-end">
              {isAdmin && m.id !== user?.id && (
                <button onClick={() => setRemoving(m)} className="flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12.5px] text-red hover:bg-red/[0.06]">
                  <Trash2 className="h-3.5 w-3.5" /> Remove
                </button>
              )}
            </span>
          </div>
        ))}
      </div>
      {!isAdmin && (
        <p className="mt-4 flex items-center gap-2 text-[12.5px] text-muted">
          <Users className="h-4 w-4" /> Only admins can add or remove people.
        </p>
      )}
      <AddUserDialog
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={(email, password) => {
          setCreated({ email, password });
          reload();
        }}
      />
      <Confirm
        open={!!removing}
        title={`Remove ${removing?.name}?`}
        body={<>They&apos;ll be signed out and lose access to this workspace. Files they uploaded stay here. You can add them again later.</>}
        confirmLabel="Remove user"
        danger
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          try {
            await api(`/api/team/${removing!.id}`, { method: "DELETE" });
            reload();
          } catch (e) {
            setErr((e as Error).message);
          }
        }}
      />
    </div>
  );
}

function AddUserDialog({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (email: string, password: string) => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState(tempPassword());
  const [role, setRole] = useState<"member" | "admin">("member");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit() {
    setErr(null);
    setBusy(true);
    try {
      await api("/api/team", { body: { name, email, password, role } });
      onAdded(email.trim().toLowerCase(), password);
      setName("");
      setEmail("");
      setPassword(tempPassword());
      setRole("member");
      onClose();
    } catch (e) {
      const d = (e as { data?: { issues?: string[] } }).data;
      setErr(d?.issues?.[0]?.replace(/^\w+: /, "") ?? (e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const field = "h-10 w-full rounded-md border border-line-2 px-3 text-[14px] outline-none focus:border-text focus:ring-2 focus:ring-text/10";
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add user"
      footer={
        <>
          <button onClick={onClose} className="h-9 cursor-pointer rounded-md px-4 text-[13px] font-medium text-text hover:bg-raised">
            Cancel
          </button>
          <button onClick={submit} disabled={busy || !name.trim() || !email.trim()} className="h-9 cursor-pointer rounded-md bg-text px-4 text-[13px] font-medium text-white hover:bg-[#27272a] disabled:opacity-40">
            {busy ? "Adding…" : "Add user"}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-text">Full name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} className={field} autoFocus />
        </label>
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-text">Email</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={field} />
        </label>
        <label className="block">
          <span className="mb-1 flex items-center justify-between text-[12px] font-medium text-text">
            Temporary password
            <button type="button" onClick={() => setPassword(tempPassword())} className="flex cursor-pointer items-center gap-1 text-[11.5px] font-normal text-muted hover:text-text">
              <KeyRound className="h-3 w-3" /> Generate
            </button>
          </span>
          <input value={password} onChange={(e) => setPassword(e.target.value)} className={cn(field, "mono")} />
          <span className="mt-1 block text-[11.5px] text-faint">They must change it the first time they sign in.</span>
        </label>
        <div>
          <span className="mb-1 block text-[12px] font-medium text-text">Role</span>
          <div className="flex gap-2">
            {(["member", "admin"] as const).map((r) => (
              <button key={r} onClick={() => setRole(r)} className={cn("flex-1 cursor-pointer rounded-lg border p-2.5 text-left", role === r ? "border-text ring-1 ring-text" : "border-line-2 hover:bg-raised")}>
                <div className="text-[13px] font-medium text-text">{r === "admin" ? "Admin" : "Member"}</div>
                <div className="text-[11.5px] text-muted">{r === "admin" ? "Manage users and tags, plus everything members can do" : "Upload, edit and create files"}</div>
              </button>
            ))}
          </div>
        </div>
        {err && <p className="text-[12.5px] text-red">{err}</p>}
      </div>
    </Dialog>
  );
}
