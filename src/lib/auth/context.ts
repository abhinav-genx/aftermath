/** Per-request context (the signed-in user), so data access is always scoped to their drive. */
import { AsyncLocalStorage } from "node:async_hooks";
import type { PublicUser } from "./auth";

export const requestContext = new AsyncLocalStorage<{ user: PublicUser }>();

export function contextUser(): PublicUser | null {
  return requestContext.getStore()?.user ?? null;
}
