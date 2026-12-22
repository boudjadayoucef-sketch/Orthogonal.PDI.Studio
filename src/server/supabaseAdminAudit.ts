/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-01 (LOT 1)
 * Service serveur centralisé de journalisation d'audit administratif (`public.audit_logs`)
 * ============================================================================
 *
 * Garanties de sécurité non négociables (SA-01 Section 7) :
 * 1. Strictement serveur (`src/server/`) : réutilise la table existante `public.audit_logs`
 *    via `service_role` sans créer de table redondante.
 * 2. L'identité de l'acteur (`actor_user_id`) provient EXCLUSIVEMENT de la session
 *    serveur Supabase vérifiée (`SupabaseVerifiedSession`). Toute tentative de fournir
 *    ou surcharger l'acteur depuis le client est refusée (HTTP 403).
 * 3. Assainissement récursif strict : aucun mot de passe, JWT, refresh token, clé API,
 *    clé `sb_secret_` ou secret ne peut être écrit dans `metadata` ou `resource_id`.
 * 4. Comportement fail-closed : aucune erreur d'écriture dans `public.audit_logs` n'est
 *    masquée. Si l'insertion échoue ou retourne une erreur PostgreSQL/Supabase, une
 *    exception typée `SupabaseAdminAuditError` (HTTP 503) est levée immédiatement.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isVerifiedActiveSuperAdminSubject,
  type SupabaseAdminCapability,
} from "../pdi/superadmin/supabaseSuperAdminFoundation.js";
import { redactSupabaseSecret, sanitizeSupabaseAdminError } from "./supabaseAdmin.js";
import type { SupabaseVerifiedSession } from "./supabaseAuth.js";

export type SupabaseAdminAuditSeverity = "info" | "warning" | "critical";
export type SupabaseAdminAuditOutcome = "success" | "denied" | "failure";

export type SupabaseAdminAuditErrorCode =
  | "admin/unverified-actor-session"
  | "admin/forbidden-client-actor-override"
  | "admin/invalid-audit-event"
  | "admin/audit-write-failed";

export class SupabaseAdminAuditError extends Error {
  public readonly code: SupabaseAdminAuditErrorCode;
  public readonly httpStatus: 401 | 403 | 400 | 503;
  public readonly statusCode: 401 | 403 | 400 | 503;

  constructor(
    code: SupabaseAdminAuditErrorCode,
    httpStatus: 401 | 403 | 400 | 503,
    message: string
  ) {
    super(message);
    this.name = "SupabaseAdminAuditError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.statusCode = httpStatus;
  }
}

export interface RecordSupabaseAdminAuditEventInput {
  /** Session Super Admin vérifiée côté serveur (source unique de `actor_user_id`). */
  readonly actorSession: SupabaseVerifiedSession;
  /** Action administrative exécutée -> colonne `event_type` (1..128 caractères). */
  readonly action?: string;
  /** Alias explicite de `action` -> colonne `event_type` (1..128 caractères). */
  readonly eventType?: string;
  /** Type de ressource concernée -> colonne `resource_type` (1..64 caractères). */
  readonly resourceType: string;
  /** Identifiant de ressource -> colonne `resource_id` (optionnel, <= 128 caractères). */
  readonly resourceId?: string | null;
  /** Utilisateur cible éventuel -> colonne `target_user_id` (UUID optionnel). */
  readonly targetUserId?: string | null;
  /** Niveau de gravité -> colonne `severity` (`info` | `warning` | `critical`). */
  readonly severity?: SupabaseAdminAuditSeverity;
  /** Résultat de l'opération -> stocké dans `metadata.outcome`. */
  readonly outcome?: SupabaseAdminAuditOutcome;
  /** Capacité administrative exercée -> stockée dans `metadata.capability`. */
  readonly capability?: SupabaseAdminCapability | null;
  /** Contexte technique minimal non sensible -> assaini et stocké dans `metadata`. */
  readonly context?: Record<string, unknown> | null;
  /** Alias explicite de `context` -> assaini et stocké dans `metadata`. */
  readonly metadata?: Record<string, unknown> | null;
  /**
   * Champ de garde : si une requête cliente a tenté de transmettre un identifiant d'acteur
   * dans le body/query/headers, le passer ici déclenche un rejet immédiat 403.
   */
  readonly forbiddenClientActorOverride?: unknown;
  /** Alias de `forbiddenClientActorOverride`. */
  readonly clientSuppliedActorId?: unknown;
}

export interface RecordedSupabaseAdminAuditEvent {
  readonly id: string | null;
  readonly actorUserId: string;
  readonly targetUserId: string | null;
  readonly eventType: string;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly severity: SupabaseAdminAuditSeverity;
  readonly outcome: SupabaseAdminAuditOutcome;
  readonly capability: SupabaseAdminCapability | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string;
}

const SENSITIVE_AUDIT_KEY_REGEX =
  /(?:password|passwd|pwd|secret|token|jwt|api[-_]?key|private[-_]?key|client[-_]?secret|authorization|cookie|session[-_]?key|refresh[-_]?token|access[-_]?token|service[-_]?role|sb_secret|sbp_|credential)/i;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sanitizeAuditStringValue(raw: string): string {
  let cleaned = redactSupabaseSecret(raw);
  cleaned = cleaned.replace(
    /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi,
    "Bearer [REDACTED_SECRET]"
  );
  cleaned = cleaned.replace(
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g,
    "[REDACTED_SECRET]"
  );
  cleaned = cleaned.replace(
    /((?:access_token|refresh_token|provider_token|token_hash|api_key|apikey|secret|password)\s*[=:]\s*)[^\s&;,"']+/gi,
    "$1[REDACTED_SECRET]"
  );
  cleaned = cleaned.replace(/sk_(?:live|test)_[0-9a-zA-Z]+/g, "[REDACTED_SECRET]");
  cleaned = cleaned.replace(/pdl_ntfset_[0-9a-zA-Z_]+/g, "[REDACTED_SECRET]");
  return cleaned.slice(0, 1000);
}

/**
 * Nettoie récursivement tout objet de métadonnées d'audit afin de garantir
 * qu'aucun secret, mot de passe, JWT, refresh token ou clé API ne soit stocké.
 */
export function sanitizeAdminAuditMetadata(
  input: unknown,
  depth = 0
): Record<string, unknown> {
  if (depth > 4 || !input || typeof input !== "object" || Array.isArray(input)) {
    return {};
  }

  const output: Record<string, unknown> = {};
  for (const [rawKey, rawVal] of Object.entries(input as Record<string, unknown>)) {
    const key = rawKey.trim().slice(0, 64);
    if (!key) continue;

    if (SENSITIVE_AUDIT_KEY_REGEX.test(key)) {
      output[key] = "[REDACTED_SECRET]";
      continue;
    }

    if (rawVal === null || rawVal === undefined) {
      output[key] = null;
    } else if (typeof rawVal === "boolean") {
      output[key] = rawVal;
    } else if (typeof rawVal === "number") {
      output[key] = Number.isFinite(rawVal) ? rawVal : null;
    } else if (typeof rawVal === "string") {
      output[key] = sanitizeAuditStringValue(rawVal);
    } else if (Array.isArray(rawVal)) {
      output[key] = rawVal.slice(0, 25).map((item) => {
        if (typeof item === "string") return sanitizeAuditStringValue(item);
        if (typeof item === "number" && Number.isFinite(item)) return item;
        if (typeof item === "boolean") return item;
        if (item && typeof item === "object" && !Array.isArray(item)) {
          return sanitizeAdminAuditMetadata(item, depth + 1);
        }
        return null;
      });
    } else if (typeof rawVal === "object") {
      output[key] = sanitizeAdminAuditMetadata(rawVal, depth + 1);
    }
  }

  return output;
}

/**
 * Enregistre de façon autoritative et fail-closed un événement d'audit administratif
 * dans `public.audit_logs`.
 */
export async function recordSupabaseAdminAuditEvent(
  adminClient: SupabaseClient,
  input: RecordSupabaseAdminAuditEventInput
): Promise<RecordedSupabaseAdminAuditEvent> {
  const forbiddenOverride =
    input.forbiddenClientActorOverride !== undefined
      ? input.forbiddenClientActorOverride
      : input.clientSuppliedActorId;

  if (
    forbiddenOverride !== undefined &&
    forbiddenOverride !== null &&
    String(forbiddenOverride).trim().length > 0
  ) {
    throw new SupabaseAdminAuditError(
      "admin/forbidden-client-actor-override",
      403,
      "Forbidden: Actor identity cannot be supplied or overridden by client requests."
    );
  }

  const session = input.actorSession;
  if (!session || !isVerifiedActiveSuperAdminSubject(session)) {
    throw new SupabaseAdminAuditError(
      "admin/unverified-actor-session",
      403,
      "Forbidden: Verified active super_admin server session is required to record administrative audit logs."
    );
  }

  const actorUserId = session.userId.trim();
  if (!UUID_REGEX.test(actorUserId)) {
    throw new SupabaseAdminAuditError(
      "admin/unverified-actor-session",
      403,
      "Forbidden: Invalid actor UUID in verified session."
    );
  }

  const rawEventType = input.action ?? input.eventType ?? "";
  const eventType = sanitizeAuditStringValue(rawEventType.trim()).slice(0, 128);
  const resourceType = sanitizeAuditStringValue((input.resourceType ?? "").trim()).slice(
    0,
    64
  );

  if (!eventType || !resourceType) {
    throw new SupabaseAdminAuditError(
      "admin/invalid-audit-event",
      400,
      "Invalid audit event: action/eventType (event_type) and resourceType (resource_type) are mandatory."
    );
  }

  const rawResourceId =
    typeof input.resourceId === "string" && input.resourceId.trim().length > 0
      ? sanitizeAuditStringValue(input.resourceId.trim()).slice(0, 128)
      : null;

  const rawTargetUserId =
    typeof input.targetUserId === "string" && input.targetUserId.trim().length > 0
      ? input.targetUserId.trim()
      : null;
  if (rawTargetUserId !== null && !UUID_REGEX.test(rawTargetUserId)) {
    throw new SupabaseAdminAuditError(
      "admin/invalid-audit-event",
      400,
      "Invalid audit event: targetUserId must be a valid UUID when provided."
    );
  }

  const severity: SupabaseAdminAuditSeverity =
    input.severity === "critical" || input.severity === "warning" || input.severity === "info"
      ? input.severity
      : "info";

  const outcome: SupabaseAdminAuditOutcome =
    input.outcome === "success" || input.outcome === "denied" || input.outcome === "failure"
      ? input.outcome
      : "success";

  const nowIso = new Date().toISOString();
  const safeContext = sanitizeAdminAuditMetadata(input.context ?? input.metadata ?? {});
  const metadata: Record<string, unknown> = {
    outcome,
    capability: input.capability ?? null,
    actorRole: session.role,
    recordedAt: nowIso,
    ...safeContext,
  };

  const insertPayload = {
    actor_user_id: actorUserId,
    target_user_id: rawTargetUserId,
    event_type: eventType,
    resource_type: resourceType,
    resource_id: rawResourceId,
    severity,
    metadata,
  };

  let rawResult: unknown;
  try {
    const insertCall = adminClient.from("audit_logs").insert(insertPayload) as unknown as {
      select?: () => { single?: () => Promise<unknown> };
      then?: Promise<unknown>["then"];
    };
    if (
      insertCall &&
      typeof insertCall === "object" &&
      typeof insertCall.select === "function" &&
      typeof insertCall.then !== "function"
    ) {
      const selected = insertCall.select();
      if (selected && typeof selected.single === "function") {
        rawResult = await selected.single();
      } else {
        rawResult = await (selected as unknown as Promise<unknown>);
      }
    } else {
      rawResult = await (insertCall as unknown as Promise<unknown>);
    }
  } catch (err) {
    throw new SupabaseAdminAuditError(
      "admin/audit-write-failed",
      503,
      `Audit log write failed: ${sanitizeSupabaseAdminError(err)}`
    );
  }

  if (
    rawResult === null ||
    rawResult === undefined ||
    typeof rawResult !== "object" ||
    Array.isArray(rawResult) ||
    !("error" in rawResult)
  ) {
    throw new SupabaseAdminAuditError(
      "admin/audit-write-failed",
      503,
      "Audit log write failed: invalid response from public.audit_logs insert."
    );
  }

  const typedResult = rawResult as {
    data?: { id?: unknown; created_at?: unknown } | Array<{ id?: unknown; created_at?: unknown }> | null;
    error?: unknown;
  };

  if (typedResult.error !== null && typedResult.error !== undefined) {
    throw new SupabaseAdminAuditError(
      "admin/audit-write-failed",
      503,
      `Audit log write failed: ${sanitizeSupabaseAdminError(typedResult.error)}`
    );
  }

  const firstRow = Array.isArray(typedResult.data)
    ? typedResult.data[0]
    : typedResult.data;
  const recordedId =
    firstRow && typeof firstRow === "object" && typeof firstRow.id === "string"
      ? firstRow.id
      : null;
  const createdAt =
    firstRow && typeof firstRow === "object" && typeof firstRow.created_at === "string"
      ? firstRow.created_at
      : nowIso;

  return {
    id: recordedId,
    actorUserId,
    targetUserId: rawTargetUserId,
    eventType,
    resourceType,
    resourceId: rawResourceId,
    severity,
    outcome,
    capability: input.capability ?? null,
    metadata,
    createdAt,
  };
}

export interface RecordSupabaseAdminDeniedAccessInput {
  /** Session serveur vérifiée (même non-super_admin) : source unique de `actor_user_id`. */
  readonly actorSession: SupabaseVerifiedSession;
  readonly eventType: string;
  readonly resourceType: string;
  readonly resourceId?: string | null;
  readonly capability?: SupabaseAdminCapability | null;
  readonly reason: string;
  readonly context?: Record<string, unknown> | null;
}

/**
 * Enregistre en best-effort (sans jamais masquer la réponse HTTP 403) un refus d'accès
 * ou une tentative de falsification d'acteur sur une route d'administration protégée.
 * Utilise EXCLUSIVEMENT l'identité de session serveur vérifiée et l'assainissement récursif.
 */
export async function recordSupabaseAdminDeniedAccessBestEffort(
  adminClient: SupabaseClient | null | undefined,
  input: RecordSupabaseAdminDeniedAccessInput
): Promise<{ recorded: boolean }> {
  if (!adminClient || typeof adminClient.from !== "function") {
    return { recorded: false };
  }
  const actorUserId =
    typeof input.actorSession?.userId === "string"
      ? input.actorSession.userId.trim()
      : "";
  if (!UUID_REGEX.test(actorUserId)) {
    return { recorded: false };
  }

  const eventType = sanitizeAuditStringValue((input.eventType ?? "").trim()).slice(0, 128);
  const resourceType = sanitizeAuditStringValue((input.resourceType ?? "").trim()).slice(
    0,
    64
  );
  if (!eventType || !resourceType) {
    return { recorded: false };
  }

  const rawResourceId =
    typeof input.resourceId === "string" && input.resourceId.trim().length > 0
      ? sanitizeAuditStringValue(input.resourceId.trim()).slice(0, 128)
      : null;

  const nowIso = new Date().toISOString();
  const safeContext = sanitizeAdminAuditMetadata(input.context ?? {});
  const insertPayload = {
    actor_user_id: actorUserId,
    target_user_id: null,
    event_type: eventType,
    resource_type: resourceType,
    resource_id: rawResourceId,
    severity: "warning" as const,
    metadata: {
      outcome: "denied" as const,
      capability: input.capability ?? null,
      actorRole: input.actorSession.role,
      reason: sanitizeAuditStringValue(input.reason).slice(0, 200),
      recordedAt: nowIso,
      ...safeContext,
    },
  };

  try {
    const res = (await adminClient.from("audit_logs").insert(insertPayload)) as {
      error?: unknown;
    } | null;
    const ok =
      res !== null &&
      res !== undefined &&
      typeof res === "object" &&
      !Array.isArray(res) &&
      "error" in res &&
      (res.error === null || res.error === undefined);
    return { recorded: ok };
  } catch {
    return { recorded: false };
  }
}

export function createSupabaseAdminAuditService(adminClient: SupabaseClient) {
  return {
    recordEvent: (input: RecordSupabaseAdminAuditEventInput) =>
      recordSupabaseAdminAuditEvent(adminClient, input),
    recordDeniedAccessBestEffort: (input: RecordSupabaseAdminDeniedAccessInput) =>
      recordSupabaseAdminDeniedAccessBestEffort(adminClient, input),
    sanitizeMetadata: sanitizeAdminAuditMetadata,
  };
}
