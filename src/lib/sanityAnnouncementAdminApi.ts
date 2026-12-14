/**
 * S02-C3 — Client HTTP du CMS Sanity pour la console Super Admin.
 * Authentification exclusivement par session Supabase ; aucun accès Sanity direct.
 */
import {
  getSupabaseAccessToken,
  PdiSupabaseAuthError,
  sanitizeSupabaseAuthErrorText,
  type SupabaseAuthDependencies,
} from "./supabaseAuth";

export type SanityAnnouncementTag = "feature" | "maintenance" | "info";
export interface SanityAnnouncement {
  readonly id: string;
  readonly revision: string;
  readonly title: string;
  readonly slug: string;
  readonly tag: SanityAnnouncementTag;
  readonly content: string;
  readonly status: "draft" | "published";
  readonly author?: string;
  readonly publishedAt?: string;
  readonly updatedAt?: string;
  readonly nativeState: "draft" | "published";
}
export interface SanityAnnouncementInput {
  readonly title: string;
  readonly slug: string;
  readonly tag: SanityAnnouncementTag;
  readonly content: string;
  readonly author?: string;
  readonly publishedAt?: string;
}
export interface SanityAnnouncementPatch extends Partial<SanityAnnouncementInput> {}
interface ApiSuccess<T> { readonly ok: true; readonly [key: string]: unknown; }
interface MutationResult { readonly transactionId: string; readonly documentIds: readonly string[]; }

async function callSanityAdmin<T>(path: string, init: RequestInit = {}, deps: SupabaseAuthDependencies = {}): Promise<T> {
  const token = await getSupabaseAccessToken(false, deps);
  if (!token) throw new PdiSupabaseAuthError("Missing or expired Supabase authentication session.", "auth/missing-token", 401);
  const fetchFn = deps.fetchImpl ?? fetch;
  const execute = async (bearer: string) => fetchFn(path, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
      Authorization: `Bearer ${bearer}`,
    },
    cache: "no-store",
  });
  let response: Response;
  try { response = await execute(token); }
  catch { throw new PdiSupabaseAuthError("Unable to reach the Sanity administration server.", "server/network-error", 503); }
  if (response.status === 401) {
    const refreshed = await getSupabaseAccessToken(true, deps);
    if (refreshed) {
      try { response = await execute(refreshed); }
      catch { throw new PdiSupabaseAuthError("Unable to reach the Sanity administration server.", "server/network-error", 503); }
    }
  }
  let body: Record<string, unknown> = {};
  try { body = await response.json() as Record<string, unknown>; } catch { body = {}; }
  if (!response.ok || body.ok !== true) {
    const code = typeof body.code === "string" ? body.code : response.status >= 500 ? "server/unavailable" : "sanity/request-failed";
    const message = typeof body.error === "string" ? sanitizeSupabaseAuthErrorText(body.error) : "Sanity administration request rejected by server.";
    throw new PdiSupabaseAuthError(message, code, response.status);
  }
  return body as T;
}

export function listSanityAnnouncements(deps: SupabaseAuthDependencies = {}) {
  return callSanityAdmin<{ ok: true; announcements: SanityAnnouncement[] }>("/api/admin/sanity/announcements", { method: "GET" }, deps);
}
export function createSanityAnnouncement(input: SanityAnnouncementInput, deps: SupabaseAuthDependencies = {}) {
  return callSanityAdmin<{ ok: true; announcement: SanityAnnouncement }>("/api/admin/sanity/announcements", { method: "POST", body: JSON.stringify(input) }, deps);
}
export function updateSanityAnnouncement(id: string, patch: SanityAnnouncementPatch, revision: string, deps: SupabaseAuthDependencies = {}) {
  return callSanityAdmin<{ ok: true; announcement: SanityAnnouncement }>(`/api/admin/sanity/announcements/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ ...patch, ifRevisionId: revision }) }, deps);
}
export function publishSanityAnnouncement(id: string, draftRevision: string, publishedRevision?: string, deps: SupabaseAuthDependencies = {}) {
  return callSanityAdmin<{ ok: true; result: MutationResult }>(`/api/admin/sanity/announcements/${encodeURIComponent(id)}/publish`, { method: "POST", body: JSON.stringify({ ifDraftRevisionId: draftRevision, ...(publishedRevision ? { ifPublishedRevisionId: publishedRevision } : {}) }) }, deps);
}
export function unpublishSanityAnnouncement(id: string, publishedRevision: string, deps: SupabaseAuthDependencies = {}) {
  return callSanityAdmin<{ ok: true; result: MutationResult }>(`/api/admin/sanity/announcements/${encodeURIComponent(id)}/unpublish`, { method: "POST", body: JSON.stringify({ ifPublishedRevisionId: publishedRevision }) }, deps);
}
export function deleteSanityAnnouncement(id: string, confirmation: { confirmed: true; ifDraftRevisionId?: string; ifPublishedRevisionId?: string }, deps: SupabaseAuthDependencies = {}) {
  return callSanityAdmin<{ ok: true; result: MutationResult }>(`/api/admin/sanity/announcements/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify(confirmation) }, deps);
}
