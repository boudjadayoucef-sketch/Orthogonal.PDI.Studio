import {
  getSupabaseAccessToken,
  PdiSupabaseAuthError,
  sanitizeSupabaseAuthErrorText,
  type SupabaseAuthDependencies,
} from "./supabaseAuth";

export interface ClientAnnouncementNotification {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly content: string;
  readonly tag: "feature" | "maintenance" | "info";
  readonly priority: "normal" | "important" | "urgent";
  readonly author: string | null;
  readonly publishedAt: string | null;
  readonly readAt: string | null;
}

async function callNotifications<T>(path: string, init: RequestInit = {}, deps: SupabaseAuthDependencies = {}): Promise<T> {
  const token = await getSupabaseAccessToken(false, deps);
  if (!token) throw new PdiSupabaseAuthError("Session Supabase requise.", "auth/missing-token", 401);
  const fetchFn = deps.fetchImpl ?? fetch;
  const response = await fetchFn(path, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
      Authorization: `Bearer ${token}`,
    },
    cache: "no-store",
  });
  let body: Record<string, unknown> = {};
  try { body = await response.json() as Record<string, unknown>; } catch { body = {}; }
  if (!response.ok || body.ok !== true) {
    const code = typeof body.code === "string" ? body.code : "notifications/request-failed";
    const message = typeof body.error === "string" ? sanitizeSupabaseAuthErrorText(body.error) : "Service de notifications indisponible.";
    throw new PdiSupabaseAuthError(message, code, response.status);
  }
  return body as T;
}

export function listClientAnnouncementNotifications(deps: SupabaseAuthDependencies = {}) {
  return callNotifications<{ ok: true; notifications: ClientAnnouncementNotification[]; unreadCount: number }>(
    "/api/client/notifications", { method: "GET" }, deps
  );
}

export function markClientAnnouncementNotificationRead(id: string, deps: SupabaseAuthDependencies = {}) {
  return callNotifications<{ ok: true; announcementId: string; readAt: string }>(
    `/api/client/notifications/${encodeURIComponent(id)}/read`, { method: "POST" }, deps
  );
}

export function markAllClientAnnouncementNotificationsRead(deps: SupabaseAuthDependencies = {}) {
  return callNotifications<{ ok: true; updatedCount: number; readAt: string }>(
    "/api/client/notifications/read-all", { method: "POST" }, deps
  );
}
