import { describe, it, expect, beforeEach } from "vitest";
import { freshDb } from "./helpers";
import { getDb } from "@/lib/db";
import { AuthError, LoginSchema, SignupSchema, authenticate, createSession, createUser, destroySession, hashPassword, userForToken, verifyPassword } from "@/lib/auth/auth";
import { sha256 } from "@/lib/core/hash";

describe("user accounts and sessions", () => {
  beforeEach(() => freshDb());

  it("hashes passwords with a per-user salt and verifies them", async () => {
    const a = await hashPassword("correct horse 1");
    const b = await hashPassword("correct horse 1");
    expect(a).not.toBe(b); // different salts
    expect(a.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("correct horse 1", a)).toBe(true);
    expect(await verifyPassword("wrong horse 1", a)).toBe(false);
  });

  it("validates signup input", () => {
    expect(SignupSchema.safeParse({ name: "A", email: "a@b.co", password: "abcdefg1" }).success).toBe(true);
    expect(SignupSchema.safeParse({ name: "A", email: "not-an-email", password: "abcdefg1" }).success).toBe(false);
    expect(SignupSchema.safeParse({ name: "A", email: "a@b.co", password: "short1" }).success).toBe(false);
    expect(SignupSchema.safeParse({ name: "A", email: "a@b.co", password: "lettersonly" }).success).toBe(false);
    expect(SignupSchema.parse({ name: " Ada ", email: " ADA@Example.COM ", password: "abcdefg1" }).email).toBe("ada@example.com");
  });

  it("creates accounts, rejects duplicates, and authenticates", async () => {
    const u = await createUser(SignupSchema.parse({ name: "Ada", email: "ada@example.com", password: "s3cretpass" }));
    expect(u.email).toBe("ada@example.com");
    await expect(createUser(SignupSchema.parse({ name: "Ada 2", email: "ADA@example.com", password: "s3cretpass" }))).rejects.toThrow(AuthError);
    const ok = await authenticate(LoginSchema.parse({ email: "ada@example.com", password: "s3cretpass" }), "1.1.1.1");
    expect(ok.id).toBe(u.id);
    await expect(authenticate(LoginSchema.parse({ email: "ada@example.com", password: "wrongpass1" }), "1.1.1.1")).rejects.toThrow(/Incorrect/);
    await expect(authenticate(LoginSchema.parse({ email: "nobody@example.com", password: "whatever1" }), "1.1.1.1")).rejects.toThrow(/Incorrect/);
  });

  it("stores only a hash of the session token, resolves it, expires and revokes it", async () => {
    const u = await createUser(SignupSchema.parse({ name: "Ada", email: "ada@example.com", password: "s3cretpass" }));
    const { token } = createSession(u.id, "test-agent");
    expect(getDb().get("SELECT token_hash FROM sessions WHERE token_hash = ?", token)).toBeUndefined();
    expect(getDb().get("SELECT token_hash FROM sessions WHERE token_hash = ?", sha256(token))).toBeDefined();
    expect(userForToken(token)?.id).toBe(u.id);
    expect(userForToken("forged-token")).toBeNull();
    getDb().run("UPDATE sessions SET expires_at = ?", new Date(Date.now() - 1000).toISOString());
    expect(userForToken(token)).toBeNull();
    const s2 = createSession(u.id, null);
    destroySession(s2.token);
    expect(userForToken(s2.token)).toBeNull();
  });

  it("throttles repeated failed sign-ins", async () => {
    await createUser(SignupSchema.parse({ name: "Bo", email: "bo@example.com", password: "s3cretpass" }));
    let throttled = false;
    for (let i = 0; i < 12; i++) {
      try {
        await authenticate(LoginSchema.parse({ email: "bo@example.com", password: "wrongpass1" }), `ip-${i}`);
      } catch (e) {
        if ((e as AuthError).status === 429) throttled = true;
      }
    }
    expect(throttled).toBe(true);
  });
});
