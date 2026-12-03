"use client";
import Link from "next/link";
import { useState } from "react";
import { ApiError, api } from "@/lib/client";
import { AuthLayout, Field, FormError, SubmitButton, safeNext, useRedirectIfSignedIn } from "@/components/AuthLayout";

export default function SignupPage() {
  useRedirectIfSignedIn();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});

  function validate() {
    const f: Record<string, string> = {};
    if (!name.trim()) f.name = "Name is required";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) f.email = "Enter a valid email address";
    if (password.length < 8) f.password = "Use at least 8 characters";
    else if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) f.password = "Include both letters and numbers";
    if (confirm !== password) f.confirm = "Passwords do not match";
    setFieldErr(f);
    return Object.keys(f).length === 0;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!validate()) return;
    if (!agree) {
      setErr("Please confirm you will only upload documents you are authorised to share.");
      return;
    }
    setBusy(true);
    try {
      await api("/api/auth/signup", { body: { name, email, password } });
      window.location.replace(safeNext());
    } catch (e) {
      const d = (e as ApiError).data as { issues?: string[] } | undefined;
      setErr(d?.issues?.[0]?.replace(/^\w+: /, "") ?? (e as Error).message);
      setBusy(false);
    }
  }

  const strength = [password.length >= 8, /[A-Za-z]/.test(password) && /\d/.test(password), password.length >= 12, /[^A-Za-z0-9]/.test(password)].filter(Boolean).length;

  return (
    <AuthLayout
      title="Create your account"
      subtitle="Set up access to your AfterMath workspace."
      footer={
        <>
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-text underline underline-offset-4">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        <FormError>{err}</FormError>
        <Field label="Full name" value={name} onChange={setName} autoComplete="name" error={fieldErr.name} autoFocus />
        <Field label="Work email" type="email" value={email} onChange={setEmail} autoComplete="email" error={fieldErr.email} />
        <div>
          <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="new-password" error={fieldErr.password} hint="At least 8 characters, with letters and numbers." />
          {password && (
            <div className="mt-2 flex items-center gap-1.5">
              {[0, 1, 2, 3].map((i) => (
                <span key={i} className={`h-1 flex-1 rounded-full ${i < strength ? "bg-text" : "bg-line"}`} />
              ))}
              <span className="ml-1 w-14 text-right text-[11px] text-muted">{["Weak", "Weak", "Fair", "Good", "Strong"][strength]}</span>
            </div>
          )}
        </div>
        <Field label="Confirm password" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" error={fieldErr.confirm} />
        <label className="flex cursor-pointer items-start gap-2.5 text-[12.5px] leading-snug text-muted">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5 h-4 w-4 accent-black" />
          I will only upload documents I am authorised to share. Uploaded text is processed with Google Gemini.
        </label>
        <SubmitButton busy={busy}>Create account</SubmitButton>
      </form>
    </AuthLayout>
  );
}
