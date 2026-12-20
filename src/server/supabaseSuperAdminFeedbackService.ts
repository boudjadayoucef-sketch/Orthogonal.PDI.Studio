/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 03 (WORKFLOW 4.3)
 * Service serveur autoritatif de gestion des retours utilisateurs (`public.feedback`) :
 * - Liste paginée, filtrage strict, recherche assainie et agrégations réelles
 * - Détail complet avec contexte profil en lecture seule
 * - Triage / mise à jour contrôlée (`status`, `admin_notes`) avec concurrence
 *   optimiste, préservation des champs non modifiés et audit fail-closed
 *   (sans exposer le texte complet du message utilisateur dans `audit_logs`)
 * - Compensation rollback vérifiée si l'audit échoue
 *
 * Module 100 % portable Node.js : zéro SDK Vercel, zéro lecture `process.env`.
 * ============================================================================
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { isVerifiedActiveSuperAdminSubject } from "../pdi/superadmin/supabaseSuperAdminFoundation.js";
import {
  getAllowedFeedbackStatusTransitions,
  isAllowedFeedbackStatusTransition,
  isValidSa04FeedbackCategory,
  isValidSa04FeedbackStatus,
  SA04_FEEDBACK_CATEGORIES,
  SA04_FEEDBACK_FORBIDDEN_ACTOR_OVERRIDE_FIELDS,
  SA04_FEEDBACK_IMMUTABLE_CLIENT_FIELDS,
  SA04_FEEDBACK_MAX_ADMIN_NOTES_LENGTH,
  SA04_FEEDBACK_STATUSES,
  type Sa04FeedbackCategory,
  type Sa04FeedbackStatus,
} from "../pdi/superadmin/sa04FeedbackFoundation.js";
import { containsExposedSupabaseSecretCredential } from "../security/sec01SecurityService.js";
import { sanitizeSupabaseAdminError } from "./supabaseAdmin.js";
import {
  recordSupabaseAdminAuditEvent,
  SupabaseAdminAuditError,
} from "./supabaseAdminAudit.js";
import type { SupabaseVerifiedSession } from "./supabaseAuth.js";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ALLOWED_PATCH_BODY_KEYS = new Set([
  "status",
  "adminNotes",
  "admin_notes",
  "expectedUpdatedAt",
  "expectedVersionToken",
  "reason",
]);

export type Sa04FeedbackErrorCode =
  | "admin/forbidden-client-actor-override"
  | "admin/unverified-actor-session"
  | "admin/audit-write-failed"
  | "admin/rollback-conflict"
  | "admin/rollback-failed"
  | "feedback/invalid-query"
  | "feedback/invalid-id"
  | "feedback/not-found"
  | "feedback/invalid-payload"
  | "feedback/immutable-field-forbidden"
  | "feedback/invalid-status"
  | "feedback/invalid-status-transition"
  | "feedback/admin-notes-too-long"
  | "feedback/forbidden-sensitive-content"
  | "feedback/no-changes"
  | "feedback/concurrent-mutation-conflict"
  | "feedback/update-failed"
  | "server/supabase-database-unavailable";

export interface Sa04FeedbackRollbackDiagnostic {
  readonly feedbackId: string;
  readonly action: string;
  readonly outcome:
    | "rollback_conflict"
    | "rollback_db_error"
    | "rollback_verification_failed"
    | "missing_written_version";
  readonly conflictCause?:
    | "concurrent_mutation"
    | "row_not_found"
    | "unverified_zero_rows";
  readonly expectedStatus: string;
  readonly expectedUpdatedAt: string | null;
  readonly observedStatus?: string | null;
  readonly observedUpdatedAt?: string | null;
  readonly dbError?: string;
}

export class SupabaseAdminFeedbackError extends Error {
  public readonly code: Sa04FeedbackErrorCode;
  public readonly statusCode: 400 | 403 | 404 | 409 | 503;
  public readonly diagnostic?: Sa04FeedbackRollbackDiagnostic;

  constructor(
    code: Sa04FeedbackErrorCode,
    statusCode: 400 | 403 | 404 | 409 | 503,
    message: string,
    diagnostic?: Sa04FeedbackRollbackDiagnostic
  ) {
    super(message);
    this.name = "SupabaseAdminFeedbackError";
    this.code = code;
    this.statusCode = statusCode;
    this.diagnostic = diagnostic;
  }
}

export interface Sa04FeedbackListQuery {
  readonly search?: string;
  readonly category?: string;
  readonly status?: string;
  readonly rating?: string | number;
  readonly sortDir?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface Sa04FeedbackItem {
  readonly id: string;
  readonly userId: string;
  readonly userEmail: string;
  readonly userName: string | null;
  readonly userRole: string | null;
  readonly userProfileStatus: string | null;
  readonly category: Sa04FeedbackCategory | string;
  readonly rating: number;
  readonly title: string;
  readonly message: string;
  readonly status: Sa04FeedbackStatus | string;
  readonly adminNotes: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly versionToken: string;
  readonly allowedNextStatuses: readonly Sa04FeedbackStatus[];
}

export interface Sa04FeedbackAggregations {
  readonly totalFeedback: number;
  readonly averageRating: number | null;
  readonly isSampled: boolean;
  readonly byStatus: Readonly<Record<Sa04FeedbackStatus, number>>;
  readonly byCategory: Readonly<Record<Sa04FeedbackCategory, number>>;
}

export interface Sa04FeedbackListPayload {
  readonly hasData: boolean;
  readonly items: readonly Sa04FeedbackItem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly aggregations: Sa04FeedbackAggregations | null;
}

export interface Sa04FeedbackDetailPayload {
  readonly feedback: Sa04FeedbackItem;
  readonly profile: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
    readonly displayName: string | null;
    readonly role: string;
    readonly status: string;
    readonly accountType: string;
    readonly subscriptionPlan: string;
    readonly company: string | null;
    readonly country: string | null;
    readonly countryCode: string | null;
  } | null;
}

export interface Sa04FeedbackUpdateInput {
  readonly actorSession: SupabaseVerifiedSession;
  readonly feedbackId: string;
  readonly body: unknown;
  readonly forbiddenClientActorOverride?: unknown;
}

export interface Sa04FeedbackUpdateResult {
  readonly feedback: Sa04FeedbackItem;
  readonly auditRecorded: boolean;
  readonly auditEventId: string | null;
  readonly previousStatus: Sa04FeedbackStatus | string;
}

interface FeedbackProfileContext {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly displayName: string | null;
  readonly role: string;
  readonly status: string;
  readonly accountType: string;
  readonly subscriptionPlan: string;
  readonly company: string | null;
  readonly country: string | null;
  readonly countryCode: string | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizePostgrestFilterTerm(raw: string): string {
  return raw.replace(/[,()%*\\"'`]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

function computeFeedbackVersionToken(row: Record<string, unknown>): string {
  const updatedAt = typeof row.updated_at === "string" ? row.updated_at : "";
  const status = typeof row.status === "string" ? row.status : "";
  return `${updatedAt}:${status}`;
}

function assertAuthorizedSuperAdminActor(
  actorSession: SupabaseVerifiedSession,
  forbiddenClientActorOverride?: unknown
): void {
  if (
    forbiddenClientActorOverride !== undefined &&
    forbiddenClientActorOverride !== null &&
    String(forbiddenClientActorOverride).trim().length > 0
  ) {
    throw new SupabaseAdminFeedbackError(
      "admin/forbidden-client-actor-override",
      403,
      "Forbidden: Actor identity cannot be supplied or overridden by client requests."
    );
  }

  if (!actorSession || !isVerifiedActiveSuperAdminSubject(actorSession)) {
    throw new SupabaseAdminFeedbackError(
      "admin/unverified-actor-session",
      403,
      "Forbidden: Verified active super_admin server session is required."
    );
  }
}

function throwDatabaseError(err: unknown, context: string): never {
  throw new SupabaseAdminFeedbackError(
    "server/supabase-database-unavailable",
    503,
    `${context} (${sanitizeSupabaseAdminError(err)})`
  );
}

function mapFeedbackRow(
  row: Record<string, unknown>,
  profileMap: Map<string, FeedbackProfileContext>
): Sa04FeedbackItem {
  const userId = String(row.user_id ?? "");
  const profile = profileMap.get(userId);
  const status = String(row.status ?? "new");
  return {
    id: String(row.id ?? ""),
    userId,
    userEmail: String(row.user_email ?? ""),
    userName: typeof row.user_name === "string" ? row.user_name : null,
    userRole: profile?.role ?? null,
    userProfileStatus: profile?.status ?? null,
    category: String(row.category ?? "general_feedback"),
    rating: Number(row.rating ?? 0),
    title: String(row.title ?? ""),
    message: String(row.message ?? ""),
    status,
    adminNotes: typeof row.admin_notes === "string" ? row.admin_notes : null,
    createdAt: typeof row.created_at === "string" ? row.created_at : null,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
    versionToken: computeFeedbackVersionToken(row),
    allowedNextStatuses: getAllowedFeedbackStatusTransitions(status),
  };
}

const FEEDBACK_SELECT_COLUMNS =
  "id, user_id, user_email, user_name, category, rating, title, message, status, admin_notes, created_at, updated_at";

export interface SupabaseSuperAdminFeedbackService {
  listFeedback(query?: Sa04FeedbackListQuery): Promise<Sa04FeedbackListPayload>;
  getFeedbackDetail(feedbackId: string): Promise<Sa04FeedbackDetailPayload>;
  updateFeedback(input: Sa04FeedbackUpdateInput): Promise<Sa04FeedbackUpdateResult>;
}

export function createSupabaseSuperAdminFeedbackService(
  adminClient: SupabaseClient
): SupabaseSuperAdminFeedbackService {
  async function fetchProfilesMap(
    userIds: readonly string[]
  ): Promise<Map<string, FeedbackProfileContext>> {
    const map = new Map<string, FeedbackProfileContext>();
    const uniqueIds = Array.from(
      new Set(userIds.filter((id) => UUID_REGEX.test(id)))
    );
    if (uniqueIds.length === 0) return map;

    try {
      const table = adminClient.from("profiles") as unknown as {
        select?: (cols: string) => {
          in?: (col: string, vals: string[]) => Promise<{
            data: Array<Record<string, unknown>> | null;
            error: unknown;
          }>;
        };
      };
      if (!table || typeof table.select !== "function") return map;
      const selectCall = table.select(
        "id, email, name, display_name, role, status, account_type, subscription_plan, company, country, country_code"
      );
      if (!selectCall || typeof selectCall.in !== "function") return map;

      const { data, error } = await selectCall.in("id", uniqueIds);
      if (error || !Array.isArray(data)) return map;

      for (const p of data) {
        if (typeof p?.id === "string") {
          map.set(p.id, {
            id: p.id,
            email: String(p.email ?? ""),
            name: String(p.name ?? ""),
            displayName: typeof p.display_name === "string" ? p.display_name : null,
            role: String(p.role ?? "client"),
            status: String(p.status ?? "active"),
            accountType: String(p.account_type ?? "basic"),
            subscriptionPlan: String(p.subscription_plan ?? "yearly"),
            company: typeof p.company === "string" ? p.company : null,
            country: typeof p.country === "string" ? p.country : null,
            countryCode: typeof p.country_code === "string" ? p.country_code : null,
          });
        }
      }
    } catch {
      // Lecture profil enrichie non bloquante pour l'affichage feedback
    }
    return map;
  }

  return {
    async listFeedback(
      query: Sa04FeedbackListQuery = {}
    ): Promise<Sa04FeedbackListPayload> {
      if (!adminClient || typeof adminClient.from !== "function") {
        throwDatabaseError(
          new Error("Supabase admin client unavailable"),
          "Impossible d'accéder à public.feedback"
        );
      }

      const rawCategory =
        typeof query.category === "string" ? query.category.trim() : "";
      if (
        rawCategory &&
        rawCategory !== "all" &&
        !isValidSa04FeedbackCategory(rawCategory)
      ) {
        throw new SupabaseAdminFeedbackError(
          "feedback/invalid-query",
          400,
          `Catégorie de feedback invalide : '${rawCategory}'.`
        );
      }

      const rawStatus =
        typeof query.status === "string" ? query.status.trim() : "";
      if (
        rawStatus &&
        rawStatus !== "all" &&
        !isValidSa04FeedbackStatus(rawStatus)
      ) {
        throw new SupabaseAdminFeedbackError(
          "feedback/invalid-query",
          400,
          `Statut de feedback invalide : '${rawStatus}'.`
        );
      }

      let ratingFilter: number | null = null;
      if (
        query.rating !== undefined &&
        query.rating !== null &&
        String(query.rating).trim() !== "" &&
        String(query.rating).trim() !== "all"
      ) {
        const parsed = Number(query.rating);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5) {
          throw new SupabaseAdminFeedbackError(
            "feedback/invalid-query",
            400,
            "Le filtre de note doit être un entier compris entre 1 et 5."
          );
        }
        ratingFilter = parsed;
      }

      const rawSortDir =
        typeof query.sortDir === "string" ? query.sortDir.trim().toLowerCase() : "desc";
      if (rawSortDir !== "asc" && rawSortDir !== "desc") {
        throw new SupabaseAdminFeedbackError(
          "feedback/invalid-query",
          400,
          "Paramètre sortDir invalide (attendu : asc ou desc)."
        );
      }
      const sortAsc = rawSortDir === "asc";

      const pageRaw = Number(query.page ?? 1);
      const page =
        Number.isInteger(pageRaw) && pageRaw >= 1 ? pageRaw : 1;
      const pageSizeRaw = Number(query.pageSize ?? 20);
      const pageSize =
        Number.isInteger(pageSizeRaw) && pageSizeRaw >= 1 && pageSizeRaw <= 100
          ? pageSizeRaw
          : 20;

      const rangeFrom = (page - 1) * pageSize;
      const rangeTo = rangeFrom + pageSize - 1;
      const safeSearch =
        typeof query.search === "string"
          ? sanitizePostgrestFilterTerm(query.search)
          : "";

      const applyFilters = (builder: any) => {
        let next = builder;
        if (rawCategory && rawCategory !== "all") {
          next = next.eq("category", rawCategory);
        }
        if (rawStatus && rawStatus !== "all") {
          next = next.eq("status", rawStatus);
        }
        if (ratingFilter !== null) {
          next = next.eq("rating", ratingFilter);
        }
        if (safeSearch) {
          next = next.or(
            `title.ilike.%${safeSearch}%,message.ilike.%${safeSearch}%,user_email.ilike.%${safeSearch}%,user_name.ilike.%${safeSearch}%,admin_notes.ilike.%${safeSearch}%`
          );
        }
        return next;
      };

      const pagedQuery = applyFilters(
        adminClient
          .from("feedback")
          .select(FEEDBACK_SELECT_COLUMNS, { count: "exact" })
      )
        .order("created_at", { ascending: sortAsc })
        .range(rangeFrom, rangeTo);

      const { data: rows, count, error } = await pagedQuery;
      if (error) {
        throwDatabaseError(error, "Impossible de charger public.feedback");
      }

      const rawRows = (rows ?? []) as Array<Record<string, unknown>>;
      const total = typeof count === "number" ? count : rawRows.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));

      if (total === 0) {
        return {
          hasData: false,
          items: [],
          total: 0,
          page: 1,
          pageSize,
          totalPages: 1,
          aggregations: null,
        };
      }

      const profilesMap = await fetchProfilesMap(
        rawRows.map((r) => String(r.user_id ?? ""))
      );
      const items = rawRows.map((row) => mapFeedbackRow(row, profilesMap));

      // Agrégations réelles calculées strictement sur les lignes existantes
      const aggQuery = applyFilters(
        adminClient.from("feedback").select("status, category, rating")
      )
        .order("created_at", { ascending: false })
        .limit(1000);

      const { data: sampleRows, error: aggErr } = await aggQuery;
      if (aggErr) {
        throwDatabaseError(aggErr, "Impossible d'agréger public.feedback");
      }

      const sample = (sampleRows ?? []) as Array<Record<string, unknown>>;
      const byStatus: Record<Sa04FeedbackStatus, number> = {
        new: 0,
        reviewed: 0,
        in_progress: 0,
        resolved: 0,
      };
      const byCategory: Record<Sa04FeedbackCategory, number> = {
        feature_request: 0,
        bug_report: 0,
        general_feedback: 0,
        satisfaction: 0,
      };

      let ratingSum = 0;
      let ratingCount = 0;

      for (const r of sample) {
        const st = String(r.status ?? "");
        if (isValidSa04FeedbackStatus(st)) {
          byStatus[st] += 1;
        }
        const cat = String(r.category ?? "");
        if (isValidSa04FeedbackCategory(cat)) {
          byCategory[cat] += 1;
        }
        const rt = Number(r.rating);
        if (Number.isFinite(rt) && rt >= 1 && rt <= 5) {
          ratingSum += rt;
          ratingCount += 1;
        }
      }

      return {
        hasData: true,
        items,
        total,
        page,
        pageSize,
        totalPages,
        aggregations: {
          totalFeedback: total,
          averageRating:
            ratingCount > 0
              ? Number((ratingSum / ratingCount).toFixed(2))
              : null,
          isSampled: total > sample.length,
          byStatus,
          byCategory,
        },
      };
    },

    async getFeedbackDetail(
      feedbackId: string
    ): Promise<Sa04FeedbackDetailPayload> {
      const cleanedId = String(feedbackId ?? "").trim();
      if (!UUID_REGEX.test(cleanedId)) {
        throw new SupabaseAdminFeedbackError(
          "feedback/invalid-id",
          400,
          "Identifiant de feedback UUID invalide."
        );
      }

      const { data: row, error } = await adminClient
        .from("feedback")
        .select(FEEDBACK_SELECT_COLUMNS)
        .eq("id", cleanedId)
        .maybeSingle();

      if (error) {
        throwDatabaseError(error, "Impossible de consulter le feedback");
      }
      if (!row) {
        throw new SupabaseAdminFeedbackError(
          "feedback/not-found",
          404,
          "Retour utilisateur introuvable."
        );
      }

      const record = row as Record<string, unknown>;
      const userId = String(record.user_id ?? "");
      const profilesMap = await fetchProfilesMap([userId]);
      const feedback = mapFeedbackRow(record, profilesMap);
      const profile = profilesMap.get(userId) ?? null;

      return {
        feedback,
        profile,
      };
    },

    async updateFeedback(
      input: Sa04FeedbackUpdateInput
    ): Promise<Sa04FeedbackUpdateResult> {
      assertAuthorizedSuperAdminActor(
        input.actorSession,
        input.forbiddenClientActorOverride
      );

      const cleanedId = String(input.feedbackId ?? "").trim();
      if (!UUID_REGEX.test(cleanedId)) {
        throw new SupabaseAdminFeedbackError(
          "feedback/invalid-id",
          400,
          "Identifiant de feedback UUID invalide."
        );
      }

      if (!isPlainRecord(input.body)) {
        throw new SupabaseAdminFeedbackError(
          "feedback/invalid-payload",
          400,
          "Le corps de mise à jour du feedback doit être un objet JSON."
        );
      }

      for (const actorField of SA04_FEEDBACK_FORBIDDEN_ACTOR_OVERRIDE_FIELDS) {
        const val = input.body[actorField];
        if (val !== undefined && val !== null && String(val).trim().length > 0) {
          throw new SupabaseAdminFeedbackError(
            "admin/forbidden-client-actor-override",
            403,
            "Forbidden: Actor identity cannot be supplied or overridden by client requests."
          );
        }
      }

      for (const immutableField of SA04_FEEDBACK_IMMUTABLE_CLIENT_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(input.body, immutableField)) {
          throw new SupabaseAdminFeedbackError(
            "feedback/immutable-field-forbidden",
            400,
            `Le champ '${immutableField}' d'un feedback utilisateur est strictement immuable.`
          );
        }
      }

      for (const bodyKey of Object.keys(input.body)) {
        if (!ALLOWED_PATCH_BODY_KEYS.has(bodyKey)) {
          throw new SupabaseAdminFeedbackError(
            "feedback/invalid-payload",
            400,
            `Propriété inconnue '${bodyKey}' dans la requête de triage feedback.`
          );
        }
      }

      const hasStatusInput = Object.prototype.hasOwnProperty.call(
        input.body,
        "status"
      );
      const hasNotesCamel = Object.prototype.hasOwnProperty.call(
        input.body,
        "adminNotes"
      );
      const hasNotesSnake = Object.prototype.hasOwnProperty.call(
        input.body,
        "admin_notes"
      );

      if (hasNotesCamel && hasNotesSnake) {
        throw new SupabaseAdminFeedbackError(
          "feedback/invalid-payload",
          400,
          "Spécifiez uniquement 'adminNotes' (sans doublon 'admin_notes')."
        );
      }
      const hasNotesInput = hasNotesCamel || hasNotesSnake;

      if (!hasStatusInput && !hasNotesInput) {
        throw new SupabaseAdminFeedbackError(
          "feedback/invalid-payload",
          400,
          "Au moins un champ modifiable ('status' ou 'adminNotes') est requis."
        );
      }

      let requestedStatus: Sa04FeedbackStatus | undefined;
      if (hasStatusInput) {
        const rawStatus = input.body.status;
        if (!isValidSa04FeedbackStatus(rawStatus)) {
          throw new SupabaseAdminFeedbackError(
            "feedback/invalid-status",
            400,
            `Statut de feedback invalide : '${String(rawStatus ?? "")}'. Valeurs autorisées : ${SA04_FEEDBACK_STATUSES.join(", ")}.`
          );
        }
        requestedStatus = rawStatus;
      }

      let requestedAdminNotes: string | null | undefined;
      if (hasNotesInput) {
        const rawNotes: unknown = hasNotesCamel
          ? input.body.adminNotes
          : input.body.admin_notes;
        if (rawNotes === null) {
          requestedAdminNotes = null;
        } else if (typeof rawNotes === "string") {
          if (rawNotes.length > SA04_FEEDBACK_MAX_ADMIN_NOTES_LENGTH) {
            throw new SupabaseAdminFeedbackError(
              "feedback/admin-notes-too-long",
              400,
              `Les notes administratives ne peuvent pas dépasser ${SA04_FEEDBACK_MAX_ADMIN_NOTES_LENGTH} caractères.`
            );
          }
          if (containsExposedSupabaseSecretCredential(rawNotes)) {
            throw new SupabaseAdminFeedbackError(
              "feedback/forbidden-sensitive-content",
              400,
              "Contenu sensible ou jeton secret interdit dans les notes administratives."
            );
          }
          const trimmed = rawNotes.trim();
          requestedAdminNotes = trimmed.length > 0 ? trimmed : null;
        } else {
          throw new SupabaseAdminFeedbackError(
            "feedback/invalid-payload",
            400,
            "Le champ 'adminNotes' doit être une chaîne de caractères ou null."
          );
        }
      }

      let cleanReason: string | null = null;
      if (input.body.reason !== undefined && input.body.reason !== null) {
        if (typeof input.body.reason !== "string") {
          throw new SupabaseAdminFeedbackError(
            "feedback/invalid-payload",
            400,
            "Le champ 'reason' doit être une chaîne de caractères."
          );
        }
        if (containsExposedSupabaseSecretCredential(input.body.reason)) {
          throw new SupabaseAdminFeedbackError(
            "feedback/forbidden-sensitive-content",
            400,
            "Contenu sensible interdit dans le motif d'audit."
          );
        }
        const trimmedReason = input.body.reason.trim().slice(0, 300);
        cleanReason = trimmedReason.length > 0 ? trimmedReason : null;
      }

      const { data: existingRow, error: fetchErr } = await adminClient
        .from("feedback")
        .select(FEEDBACK_SELECT_COLUMNS)
        .eq("id", cleanedId)
        .maybeSingle();

      if (fetchErr) {
        throwDatabaseError(fetchErr, "Impossible de charger le feedback cible");
      }
      if (!existingRow) {
        throw new SupabaseAdminFeedbackError(
          "feedback/not-found",
          404,
          "Retour utilisateur introuvable."
        );
      }

      const prevRecord = existingRow as Record<string, unknown>;
      const prevStatus = String(prevRecord.status ?? "new");
      const prevNotes =
        typeof prevRecord.admin_notes === "string"
          ? prevRecord.admin_notes
          : null;
      const prevUpdatedAt =
        typeof prevRecord.updated_at === "string"
          ? prevRecord.updated_at
          : null;
      const prevVersionToken = computeFeedbackVersionToken(prevRecord);

      if (
        typeof input.body.expectedUpdatedAt === "string" &&
        input.body.expectedUpdatedAt.trim().length > 0 &&
        prevUpdatedAt !== input.body.expectedUpdatedAt.trim()
      ) {
        throw new SupabaseAdminFeedbackError(
          "feedback/concurrent-mutation-conflict",
          409,
          "Conflit de concurrence : ce retour a été modifié entre-temps."
        );
      }

      if (
        typeof input.body.expectedVersionToken === "string" &&
        input.body.expectedVersionToken.trim().length > 0 &&
        prevVersionToken !== input.body.expectedVersionToken.trim()
      ) {
        throw new SupabaseAdminFeedbackError(
          "feedback/concurrent-mutation-conflict",
          409,
          "Conflit de version : ce retour a été modifié entre-temps."
        );
      }

      const statusChanged =
        requestedStatus !== undefined && requestedStatus !== prevStatus;
      if (statusChanged && !isAllowedFeedbackStatusTransition(prevStatus, requestedStatus!)) {
        throw new SupabaseAdminFeedbackError(
          "feedback/invalid-status-transition",
          409,
          `Transition de statut feedback interdite : '${prevStatus}' -> '${requestedStatus}'.`
        );
      }

      const nextStatus = statusChanged ? requestedStatus! : prevStatus;
      const nextAdminNotes = hasNotesInput ? requestedAdminNotes! : prevNotes;
      const notesChanged = hasNotesInput && nextAdminNotes !== prevNotes;

      if (!statusChanged && !notesChanged) {
        throw new SupabaseAdminFeedbackError(
          "feedback/no-changes",
          400,
          "Aucune modification détectée sur le statut ou les notes administratives."
        );
      }

      const nowIso = new Date().toISOString();
      const updatePatch: Record<string, unknown> = {
        updated_at: nowIso,
      };
      if (statusChanged) {
        updatePatch.status = nextStatus;
      }
      if (notesChanged) {
        updatePatch.admin_notes = nextAdminNotes;
      }

      let updQuery: any = adminClient
        .from("feedback")
        .update(updatePatch)
        .eq("id", cleanedId)
        .eq("status", prevStatus);

      if (prevUpdatedAt) {
        updQuery = updQuery.eq("updated_at", prevUpdatedAt);
      }
      if (typeof updQuery.select === "function") {
        updQuery = updQuery.select(FEEDBACK_SELECT_COLUMNS);
      }

      const { data: updatedRows, error: updErr } = await updQuery;
      if (updErr) {
        throwDatabaseError(updErr, "Échec de mise à jour de public.feedback");
      }

      const updatedArray = Array.isArray(updatedRows)
        ? (updatedRows as Array<Record<string, unknown>>)
        : updatedRows
          ? [updatedRows as Record<string, unknown>]
          : [];

      if (updatedArray.length === 0) {
        throw new SupabaseAdminFeedbackError(
          "feedback/concurrent-mutation-conflict",
          409,
          "Conflit de concurrence détecté lors de la mise à jour du feedback."
        );
      }

      const savedRecord = updatedArray[0];

      // Vérification post-écriture explicite sur les champs non modifiés et modifiés
      if (
        String(savedRecord.status ?? "") !== nextStatus ||
        (typeof savedRecord.admin_notes === "string"
          ? savedRecord.admin_notes
          : null) !== nextAdminNotes
      ) {
        throw new SupabaseAdminFeedbackError(
          "feedback/update-failed",
          503,
          "La vérification post-écriture de public.feedback a échoué."
        );
      }

      const writtenStatus: string = nextStatus;
      const writtenAdminNotes: string | null = nextAdminNotes;
      const writtenUpdatedAt =
        typeof savedRecord.updated_at === "string" &&
        savedRecord.updated_at.trim().length > 0
          ? savedRecord.updated_at
          : null;

      const actionName =
        statusChanged && notesChanged
          ? "feedback_triaged"
          : statusChanged
            ? "feedback_status_updated"
            : "feedback_admin_notes_updated";

      // Journalisation d'audit fail-closed sans inclure le contenu texte complet du message utilisateur
      try {
        const auditRes = await recordSupabaseAdminAuditEvent(adminClient, {
          actorSession: input.actorSession,
          action: actionName,
          resourceType: "feedback",
          resourceId: cleanedId,
          targetUserId: String(prevRecord.user_id ?? ""),
          severity: "info",
          outcome: "success",
          capability: "admin.content_communications.manage",
          context: {
            previousStatus: prevStatus,
            nextStatus,
            statusChanged,
            adminNotesUpdated: notesChanged,
            hasAdminNotes: nextAdminNotes !== null,
            adminNotesLength: nextAdminNotes ? nextAdminNotes.length : 0,
            category: String(prevRecord.category ?? ""),
            rating: Number(prevRecord.rating ?? 0),
            reason: cleanReason,
          },
        });

        const profilesMap = await fetchProfilesMap([
          String(savedRecord.user_id ?? ""),
        ]);
        return {
          feedback: mapFeedbackRow(savedRecord, profilesMap),
          auditRecorded: true,
          auditEventId: auditRes.id,
          previousStatus: prevStatus,
        };
      } catch (auditErr) {
        // Compensation rollback conditionnelle (optimistic concurrency guard) :
        // ne restaure l'état précédent que si la ligne contient encore exactement
        // la version écrite par cette mutation (id + status + admin_notes + updated_at).
        if (!writtenUpdatedAt) {
          const diagnostic: Sa04FeedbackRollbackDiagnostic = {
            feedbackId: cleanedId,
            action: actionName,
            outcome: "missing_written_version",
            expectedStatus: writtenStatus,
            expectedUpdatedAt: null,
          };
          console.error(
            "[sa04-feedback] Rollback aborted: written updated_at version is missing.",
            diagnostic
          );
          throw new SupabaseAdminFeedbackError(
            "admin/rollback-failed",
            503,
            "Échec critique : la compensation après erreur d'audit est impossible sans horodatage de version vérifié.",
            diagnostic
          );
        }

        let rollbackQuery: any = adminClient
          .from("feedback")
          .update({
            status: prevStatus,
            admin_notes: prevNotes,
            updated_at: prevUpdatedAt ?? nowIso,
          })
          .eq("id", cleanedId)
          .eq("status", writtenStatus)
          .eq("updated_at", writtenUpdatedAt);

        if (writtenAdminNotes === null) {
          rollbackQuery =
            typeof rollbackQuery.is === "function"
              ? rollbackQuery.is("admin_notes", null)
              : rollbackQuery.eq("admin_notes", null);
        } else {
          rollbackQuery = rollbackQuery.eq("admin_notes", writtenAdminNotes);
        }

        if (typeof rollbackQuery.select === "function") {
          rollbackQuery = rollbackQuery.select("id, status, admin_notes, updated_at");
        }

        const { data: rbData, error: rbErr } = await rollbackQuery;

        if (rbErr) {
          const diagnostic: Sa04FeedbackRollbackDiagnostic = {
            feedbackId: cleanedId,
            action: actionName,
            outcome: "rollback_db_error",
            expectedStatus: writtenStatus,
            expectedUpdatedAt: writtenUpdatedAt,
            dbError: sanitizeSupabaseAdminError(rbErr),
          };
          console.error(
            "[sa04-feedback] Conditional rollback failed due to database error.",
            diagnostic
          );
          throw new SupabaseAdminFeedbackError(
            "admin/rollback-failed",
            503,
            "Échec critique : la compensation après erreur d'audit n'a pas pu restaurer le retour utilisateur.",
            diagnostic
          );
        }

        const rbRows = Array.isArray(rbData)
          ? (rbData as Array<Record<string, unknown>>)
          : rbData
            ? [rbData as Record<string, unknown>]
            : [];

        if (rbRows.length === 0) {
          let conflictCause: Sa04FeedbackRollbackDiagnostic["conflictCause"] =
            "unverified_zero_rows";
          let observedStatus: string | null = null;
          let observedUpdatedAt: string | null = null;

          try {
            const { data: probeRow, error: probeErr } = await adminClient
              .from("feedback")
              .select("id, status, updated_at")
              .eq("id", cleanedId)
              .maybeSingle();

            if (!probeErr) {
              const probeRec = (probeRow ?? null) as Record<string, unknown> | null;
              if (!probeRec) {
                conflictCause = "row_not_found";
              } else {
                conflictCause = "concurrent_mutation";
                observedStatus =
                  typeof probeRec.status === "string" ? probeRec.status : null;
                observedUpdatedAt =
                  typeof probeRec.updated_at === "string"
                    ? probeRec.updated_at
                    : null;
              }
            }
          } catch {
            // Diagnostic secondaire non bloquant : le conflit reste classifié fail-closed.
          }

          const diagnostic: Sa04FeedbackRollbackDiagnostic = {
            feedbackId: cleanedId,
            action: actionName,
            outcome: "rollback_conflict",
            conflictCause,
            expectedStatus: writtenStatus,
            expectedUpdatedAt: writtenUpdatedAt,
            observedStatus,
            observedUpdatedAt,
          };
          console.error(
            "[sa04-feedback] Conditional rollback skipped due to concurrent mutation or missing row.",
            diagnostic
          );
          throw new SupabaseAdminFeedbackError(
            "admin/rollback-conflict",
            503,
            "Conflit de concurrence lors de la compensation après échec d'audit : la version actuelle du retour a été préservée sans écrasement.",
            diagnostic
          );
        }

        const rbRec = rbRows[0];
        const restored =
          rbRows.length === 1 &&
          String(rbRec.id ?? "") === cleanedId &&
          String(rbRec.status ?? "") === prevStatus &&
          (typeof rbRec.admin_notes === "string" ? rbRec.admin_notes : null) ===
            prevNotes;

        if (!restored) {
          const diagnostic: Sa04FeedbackRollbackDiagnostic = {
            feedbackId: cleanedId,
            action: actionName,
            outcome: "rollback_verification_failed",
            expectedStatus: writtenStatus,
            expectedUpdatedAt: writtenUpdatedAt,
            observedStatus:
              typeof rbRec.status === "string" ? rbRec.status : null,
            observedUpdatedAt:
              typeof rbRec.updated_at === "string" ? rbRec.updated_at : null,
          };
          console.error(
            "[sa04-feedback] Conditional rollback returned an unexpected post-compensation state.",
            diagnostic
          );
          throw new SupabaseAdminFeedbackError(
            "admin/rollback-failed",
            503,
            "Échec critique : la compensation après erreur d'audit n'a pas pu restaurer le retour utilisateur.",
            diagnostic
          );
        }

        const safeMsg =
          auditErr instanceof SupabaseAdminAuditError
            ? auditErr.message
            : sanitizeSupabaseAdminError(auditErr);
        throw new SupabaseAdminFeedbackError(
          "admin/audit-write-failed",
          503,
          `Opération annulée (fail-closed) : la journalisation dans public.audit_logs a échoué (${safeMsg}).`
        );
      }
    },
  };
}
