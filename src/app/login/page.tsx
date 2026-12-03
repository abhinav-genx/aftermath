"use client";
import Link from "next/link";
import { useState } from "react";
import { ApiError, api } from "@/lib/client";
import { AuthLayout, Field, FormError, SubmitButton, safeNext, useRedirectIfSignedIn } from "@/components/AuthLayout";

export default function LoginPage() {
  useRedirectIfSignedIn();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!email.trim() || !password) {
      setErr("Enter your email address and password.");
      return;
    }
    setBusy(true);
    try {
      await api("/api/auth/login", { body: { email, password } });
      window.location.replace(safeNext());
    } catch (e) {
      const d = (e as ApiError).data as { issues?: string[] } | undefined;
      setErr(d?.issues?.[0]?.replace(/^\w+: /, "") ?? (e as Error).message);
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title="Sign in to AfterMath"
      subtitle="Use the email address and password for your account."
      footer={
        <>
          Don&apos;t have an account?{" "}
          <Link href="/signup" className="font-medium text-text underline underline-offset-4">
            Create an account
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        <FormError>{err}</FormError>
        <Field label="Email address" type="email" value={email} onChange={setEmail} autoComplete="email" autoFocus />
        <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
        <SubmitButton busy={busy}>Sign in</SubmitButton>
      </form>
    </AuthLayout>
  );
}
