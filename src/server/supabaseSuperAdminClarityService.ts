/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 / CLARITY 04-C.2
 * Service serveur autoritatif pour la section Super Admin Microsoft Clarity :
 * - Inspection sûre de la configuration Clarity, CSP SEC-01 et gouvernance 04-C.1
 * - Appels exclusivement serveur vers Microsoft Clarity Data Export API
 *   (`GET https://www.clarity.ms/export-data/api/v1/project-live-insights`)
 * - Protection stricte de `CLARITY_API_TOKEN` (jamais exposé au navigateur)
 * - Validation et normalisation strictes des réponses API (zéro métrique fictive)
 * - Audit administratif fail-closed dans `public.audit_logs`
 *
 * Module 100 % portable Node.js (Vercel Serverless & Hostinger KVM 2).
 * ============================================================================
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CLARITY_CONSENT_MECHANISM_VERSION,
  CLARITY_CONSENT_POLICY_VERSION,
} from "../lib/clarityConsentStorage.js";
import { isValidClarityProjectId } from "../lib/clarityGovernance.js";
import { isStagingSandboxMode } from "../lib/stagingSandbox.js";
import { isVerifiedActiveSuperAdminSubject } from "../pdi/superadmin/supabaseSuperAdminFoundation.js";
import {
  CLARITY_DAILY_REQUEST_QUOTA,
  CLARITY_DATA_EXPORT_API_ENDPOINT,
  CLARITY_MAX_WINDOW_DAYS,
  containsClaritySensitiveSecret,
  detectClarityForbiddenActorOverride,
  isAllowedClarityDimension,
  isAllowedClarityNumOfDays,
  isPlainClarityRecord,
  maskClarityProjectId,
  normalizeClarityExportApiPayload,
  type ClarityAnalyticsSourceState,
  type ClarityAnalyticsUnavailableReason,
  type ClarityExportDimension,
  type ClarityExportNumOfDays,
  type ClarityNormalizedInsightsSnapshot,
  type Sa04ClarityStatusResponse,
} from "../pdi/superadmin/sa04ClarityFoundation.js";
import { buildContentSecurityPolicy } from "../security/sec01SecurityService.js";
import { redactSupabaseSecret } from "./supabaseAdmin.js";
import {
  recordSupabaseAdminAuditEvent,
  SupabaseAdminAuditError,
} from "./supabaseAdminAudit.js";
import type { SupabaseVerifiedSession } from "./supabaseAuth.js";

const ALLOWED_SYNC_BODY_KEYS = new Set<string>([
  "numOfDays",
  "dimension1",
  "reason",
]);
const ALLOWED_VERIFY_BODY_KEYS = new Set<string>(["reason"]);
const DEFAULT_CLARITY_API_TIMEOUT_MS = 10_000;

export type Sa04ClarityErrorCode =
  | "admin/forbidden-client-actor-override"
  | "admin/unverified-actor-session"
  | "admin/audit-write-failed"
  | "clarity/invalid-payload"
  | "clarity/forbidden-secret-in-payload"
  | "clarity/sandbox-blocked"
  | "clarity/api-token-missing"
  | "clarity/upstream-unauthorized"
  | "clarity/upstream-forbidden"
  | "clarity/upstream-rate-limited"
  | "clarity/upstream-timeout"
  | "clarity/upstream-error"
  | "clarity/network-error"
  | "clarity/invalid-response";

export class SupabaseAdminClarityError extends Error {
  public readonly code: Sa04ClarityErrorCode;
  public readonly statusCode: 400 | 403 | 429 | 502 | 503 | 504;

  constructor(
    code: Sa04ClarityErrorCode,
    statusCode: 400 | 403 | 429 | 502 | 503 | 504,
    message: string
  ) {
    super(message);
    this.name = "SupabaseAdminClarityError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface SupabaseSuperAdminClarityServiceDependencies {
  readonly adminClient: SupabaseClient;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly timeoutMs?: number;
}

export interface Sa04ClarityVerifyInput {
  readonly actorSession: SupabaseVerifiedSession;
  readonly body?: unknown;
  readonly forbiddenClientActorOverride?: unknown;
}

export interface Sa04ClaritySyncInput {
  readonly actorSession: SupabaseVerifiedSession;
  readonly body?: unknown;
  readonly forbiddenClientActorOverride?: unknown;
}

export interface Sa04ClarityMutationResult {
  readonly status: Sa04ClarityStatusResponse;
  readonly auditRecorded: true;
  readonly auditEventId: string | null;
}

export interface SupabaseSuperAdminClarityService {
  getStatus(): Promise<Sa04ClarityStatusResponse>;
  verifyConfiguration(
    input: Sa04ClarityVerifyInput
  ): Promise<Sa04ClarityMutationResult>;
  syncInsights(
    input: Sa04ClaritySyncInput
  ): Promise<Sa04ClarityMutationResult>;
}

/**
 * Assainit tout message d'erreur serveur Clarity pour empêcher toute fuite
 * de `CLARITY_API_TOKEN`, de jetons Bearer/JWT ou de secrets Supabase.
 */
export function sanitizeClarityServerMessage(
  raw: unknown,
  secretToken?: string | null
): string {
  let msg =
    raw instanceof Error
      ? raw.message
      : typeof raw === "string"
        ? raw
        : raw && typeof raw === "object" && "message" in raw
          ? String((raw as { message?: unknown }).message ?? "Clarity error")
          : "Clarity server error";

  if (secretToken && secretToken.trim().length > 0) {
    msg = msg.split(secretToken.trim()).join("[REDACTED_CLARITY_TOKEN]");
  }
  msg = redactSupabaseSecret(msg);
  msg = msg.replace(
    /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi,
    "Bearer [REDACTED_TOKEN]"
  );
  msg = msg.replace(
    /((?:clarity[_-]?api[_-]?token|token|authorization)\s*[=:]\s*)[^\s&;,"']+/gi,
    "$1[REDACTED_TOKEN]"
  );
  return msg.slice(0, 300);
}

function resolveRawProjectId(env: NodeJS.ProcessEnv): string {
  const viteId =
    typeof env.VITE_CLARITY_PROJECT_ID === "string"
      ? env.VITE_CLARITY_PROJECT_ID.trim()
      : "";
  if (viteId) return viteId;
  const serverId =
    typeof env.CLARITY_PROJECT_ID === "string"
      ? env.CLARITY_PROJECT_ID.trim()
      : "";
  return serverId;
}

function resolveApiToken(env: NodeJS.ProcessEnv): string {
  return typeof env.CLARITY_API_TOKEN === "string"
    ? env.CLARITY_API_TOKEN.trim()
    : "";
}

function sanitizeOptionalReason(
  rawReason: unknown,
  secretToken?: string | null
): string | null {
  if (rawReason === undefined || rawReason === null) {
    return null;
  }
  if (typeof rawReason !== "string") {
    throw new SupabaseAdminClarityError(
      "clarity/invalid-payload",
      400,
      "Field 'reason' must be a string when provided."
    );
  }
  const trimmed = rawReason.trim().slice(0, 300);
  if (!trimmed) {
    return null;
  }
  if (
    containsClaritySensitiveSecret(trimmed) ||
    (secretToken && secretToken.length > 0 && trimmed.includes(secretToken))
  ) {
    throw new SupabaseAdminClarityError(
      "clarity/forbidden-secret-in-payload",
      400,
      "Forbidden: Sensitive tokens or credentials cannot be passed in payload."
    );
  }
  return trimmed;
}

function assertActorAndOverride(
  actorSession: SupabaseVerifiedSession,
  forbiddenClientActorOverride: unknown,
  body: unknown
): void {
  if (
    forbiddenClientActorOverride !== undefined &&
    forbiddenClientActorOverride !== null &&
    String(forbiddenClientActorOverride).trim().length > 0
  ) {
    throw new SupabaseAdminClarityError(
      "admin/forbidden-client-actor-override",
      403,
      "Forbidden: Actor identity cannot be supplied or overridden by client requests."
    );
  }

  const bodyOverrideField = detectClarityForbiddenActorOverride(body);
  if (bodyOverrideField) {
    throw new SupabaseAdminClarityError(
      "admin/forbidden-client-actor-override",
      403,
      `Forbidden: Client-supplied actor field '${bodyOverrideField}' is rejected.`
    );
  }

  if (!actorSession || !isVerifiedActiveSuperAdminSubject(actorSession)) {
    throw new SupabaseAdminClarityError(
      "admin/unverified-actor-session",
      403,
      "Forbidden: Verified active super_admin server session is required."
    );
  }
}

export function createSupabaseSuperAdminClarityService(
  deps: SupabaseSuperAdminClarityServiceDependencies
): SupabaseSuperAdminClarityService {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowFn = deps.now ?? (() => new Date());
  const timeoutMs =
    typeof deps.timeoutMs === "number" && deps.timeoutMs > 0
      ? deps.timeoutMs
      : DEFAULT_CLARITY_API_TIMEOUT_MS;

  let lastVerifiedAt: string | null = null;
  let lastSyncAt: string | null = null;
  let lastInsights: ClarityNormalizedInsightsSnapshot | null = null;
  let lastSyncFailure: {
    readonly reasonCode: ClarityAnalyticsUnavailableReason;
    readonly message: string;
  } | null = null;

  const buildStatusSnapshot = (): Sa04ClarityStatusResponse => {
    const checkedAt = nowFn().toISOString();
    const rawProjectId = resolveRawProjectId(env);
    const projectConfigured = rawProjectId.length > 0;
    const projectIdValid =
      projectConfigured && isValidClarityProjectId(rawProjectId);
    const maskedProjectId = projectIdValid
      ? maskClarityProjectId(rawProjectId)
      : null;
    const apiTokenConfigured = resolveApiToken(env).length > 0;
    const sandboxActive = isStagingSandboxMode(env);

    const csp = buildContentSecurityPolicy(env);
    const cspScriptSrcReady = csp.scriptSrc.includes("clarity.ms");
    const cspSummary = cspScriptSrcReady
      ? "SEC-01 script-src permits configured Clarity script host."
      : "Blocked by SEC-01 script-src: clarity.ms is excluded until non-wildcard browser verification is completed.";

    const integrationActive =
      !sandboxActive && projectIdValid && cspScriptSrcReady;

    let activationSummary: string;
    if (sandboxActive) {
      activationSummary =
        "Strictly disabled in Staging Sandbox mode (non-overridable safety guard).";
    } else if (!projectConfigured) {
      activationSummary =
        "Disabled: VITE_CLARITY_PROJECT_ID is not configured in the build/runtime environment.";
    } else if (!projectIdValid) {
      activationSummary =
        "Disabled: configured Clarity Project ID failed strict format validation.";
    } else if (!cspScriptSrcReady) {
      activationSummary =
        "Inactive in browser: SEC-01 Content-Security-Policy script-src excludes clarity.ms, and tracking remains opt-in only on public landing.";
    } else {
      activationSummary =
        "Eligible on public unauthenticated landing page only after explicit 04-C.1 user opt-in.";
    }

    let analyticsSource: ClarityAnalyticsSourceState;
    if (sandboxActive) {
      analyticsSource = {
        available: false,
        status: "unavailable",
        reasonCode: "sandbox_blocked",
        message:
          "Clarity Data Export API synchronization is disabled while Staging Sandbox mode is active.",
        officialEndpoint: CLARITY_DATA_EXPORT_API_ENDPOINT,
        dailyQuotaLimit: CLARITY_DAILY_REQUEST_QUOTA,
        maxWindowDays: CLARITY_MAX_WINDOW_DAYS,
      };
    } else if (!apiTokenConfigured) {
      analyticsSource = {
        available: false,
        status: "unavailable",
        reasonCode: "api_token_missing",
        message:
          "Analytics data unavailable: server-side CLARITY_API_TOKEN is not configured.",
        officialEndpoint: CLARITY_DATA_EXPORT_API_ENDPOINT,
        dailyQuotaLimit: CLARITY_DAILY_REQUEST_QUOTA,
        maxWindowDays: CLARITY_MAX_WINDOW_DAYS,
      };
    } else if (lastSyncFailure && !lastInsights) {
      analyticsSource = {
        available: false,
        status: "unavailable",
        reasonCode: lastSyncFailure.reasonCode,
        message: lastSyncFailure.message,
        officialEndpoint: CLARITY_DATA_EXPORT_API_ENDPOINT,
        dailyQuotaLimit: CLARITY_DAILY_REQUEST_QUOTA,
        maxWindowDays: CLARITY_MAX_WINDOW_DAYS,
      };
    } else if (lastInsights) {
      analyticsSource = {
        available: true,
        status: "available",
        reasonCode: null,
        message:
          "Official Microsoft Clarity Data Export API metrics loaded from verified server sync.",
        officialEndpoint: CLARITY_DATA_EXPORT_API_ENDPOINT,
        dailyQuotaLimit: CLARITY_DAILY_REQUEST_QUOTA,
        maxWindowDays: CLARITY_MAX_WINDOW_DAYS,
      };
    } else {
      analyticsSource = {
        available: false,
        status: "unavailable",
        reasonCode: "sync_not_executed",
        message:
          "Analytics data unavailable: CLARITY_API_TOKEN is configured, but no manual Clarity Data Export API sync has been triggered yet (quota limit: 10 req/day).",
        officialEndpoint: CLARITY_DATA_EXPORT_API_ENDPOINT,
        dailyQuotaLimit: CLARITY_DAILY_REQUEST_QUOTA,
        maxWindowDays: CLARITY_MAX_WINDOW_DAYS,
      };
    }

    return {
      ok: true,
      checkedAt,
      lastVerifiedAt,
      lastSyncAt,
      config: {
        projectConfigured,
        projectIdValid,
        maskedProjectId,
        apiTokenConfigured,
        integrationActive,
        activationSummary,
        cspScriptSrcReady,
        cspSummary,
        sandboxActive,
        consentMechanism: {
          policyVersion: CLARITY_CONSENT_POLICY_VERSION,
          mechanismVersion: CLARITY_CONSENT_MECHANISM_VERSION,
          defaultEnabled: false,
          explicitOptInRequired: true,
          revocable: true,
          landingOnly: true,
          excludesAuthenticatedSessions: true,
          excludesSensitiveZones: true,
        },
      },
      analyticsSource,
      insights: lastInsights,
    };
  };

  return {
    async getStatus(): Promise<Sa04ClarityStatusResponse> {
      return buildStatusSnapshot();
    },

    async verifyConfiguration(
      input: Sa04ClarityVerifyInput
    ): Promise<Sa04ClarityMutationResult> {
      const apiToken = resolveApiToken(env);
      assertActorAndOverride(
        input.actorSession,
        input.forbiddenClientActorOverride,
        input.body
      );

      let reason: string | null = null;
      if (input.body !== undefined && input.body !== null) {
        if (!isPlainClarityRecord(input.body)) {
          throw new SupabaseAdminClarityError(
            "clarity/invalid-payload",
            400,
            "Verification request body must be a JSON object."
          );
        }
        for (const key of Object.keys(input.body)) {
          if (!ALLOWED_VERIFY_BODY_KEYS.has(key)) {
            throw new SupabaseAdminClarityError(
              "clarity/invalid-payload",
              400,
              `Unsupported property '${key}' in Clarity verification payload.`
            );
          }
        }
        reason = sanitizeOptionalReason(input.body.reason, apiToken);
      }

      const previousVerifiedAt = lastVerifiedAt;
      const nextVerifiedAt = nowFn().toISOString();
      const snapshotBeforeCommit = buildStatusSnapshot();

      let auditEventId: string | null = null;
      try {
        const auditRes = await recordSupabaseAdminAuditEvent(deps.adminClient, {
          actorSession: input.actorSession,
          eventType: "clarity_config_verified",
          resourceType: "clarity_integration",
          resourceId:
            snapshotBeforeCommit.config.maskedProjectId ?? "clarity_unconfigured",
          severity: "info",
          outcome: "success",
          capability: "admin.content_communications.manage",
          context: {
            projectConfigured: snapshotBeforeCommit.config.projectConfigured,
            projectIdValid: snapshotBeforeCommit.config.projectIdValid,
            apiTokenConfigured: snapshotBeforeCommit.config.apiTokenConfigured,
            cspScriptSrcReady: snapshotBeforeCommit.config.cspScriptSrcReady,
            sandboxActive: snapshotBeforeCommit.config.sandboxActive,
            verifiedAt: nextVerifiedAt,
            ...(reason ? { reason } : {}),
          },
        });
        auditEventId = auditRes.id;
      } catch (err) {
        lastVerifiedAt = previousVerifiedAt;
        if (err instanceof SupabaseAdminAuditError) {
          throw new SupabaseAdminClarityError(
            "admin/audit-write-failed",
            503,
            "Clarity configuration verification aborted: mandatory audit log write failed (fail-closed)."
          );
        }
        throw new SupabaseAdminClarityError(
          "admin/audit-write-failed",
          503,
          "Clarity configuration verification aborted: audit subsystem unavailable."
        );
      }

      lastVerifiedAt = nextVerifiedAt;
      return {
        status: buildStatusSnapshot(),
        auditRecorded: true,
        auditEventId,
      };
    },

    async syncInsights(
      input: Sa04ClaritySyncInput
    ): Promise<Sa04ClarityMutationResult> {
      const apiToken = resolveApiToken(env);
      assertActorAndOverride(
        input.actorSession,
        input.forbiddenClientActorOverride,
        input.body
      );

      let numOfDays: ClarityExportNumOfDays = 1;
      let dimension1: ClarityExportDimension | null = null;
      let reason: string | null = null;

      if (input.body !== undefined && input.body !== null) {
        if (!isPlainClarityRecord(input.body)) {
          throw new SupabaseAdminClarityError(
            "clarity/invalid-payload",
            400,
            "Clarity sync payload must be a plain JSON object."
          );
        }
        for (const key of Object.keys(input.body)) {
          if (
            /token|secret|password|key|authorization/i.test(key)
          ) {
            throw new SupabaseAdminClarityError(
              "clarity/forbidden-secret-in-payload",
              400,
              `Forbidden: Secret or token property '${key}' cannot be submitted in sync payload.`
            );
          }
          if (!ALLOWED_SYNC_BODY_KEYS.has(key)) {
            throw new SupabaseAdminClarityError(
              "clarity/invalid-payload",
              400,
              `Unsupported property '${key}' in Clarity sync payload.`
            );
          }
        }

        if (input.body.numOfDays !== undefined) {
          if (!isAllowedClarityNumOfDays(input.body.numOfDays)) {
            throw new SupabaseAdminClarityError(
              "clarity/invalid-payload",
              400,
              "Parameter 'numOfDays' must strictly be 1, 2, or 3."
            );
          }
          numOfDays = input.body.numOfDays;
        }

        if (
          input.body.dimension1 !== undefined &&
          input.body.dimension1 !== null &&
          input.body.dimension1 !== ""
        ) {
          if (!isAllowedClarityDimension(input.body.dimension1)) {
            throw new SupabaseAdminClarityError(
              "clarity/invalid-payload",
              400,
              "Parameter 'dimension1' is not in the supported Clarity dimension allowlist."
            );
          }
          dimension1 = input.body.dimension1;
        }

        reason = sanitizeOptionalReason(input.body.reason, apiToken);
      }

      if (isStagingSandboxMode(env)) {
        throw new SupabaseAdminClarityError(
          "clarity/sandbox-blocked",
          403,
          "Clarity Data Export API calls are strictly disabled in Staging Sandbox mode."
        );
      }

      if (!apiToken) {
        throw new SupabaseAdminClarityError(
          "clarity/api-token-missing",
          503,
          "Clarity Data Export API is unavailable: CLARITY_API_TOKEN is not configured on the server."
        );
      }

      const query = new URLSearchParams({ numOfDays: String(numOfDays) });
      if (dimension1) {
        query.set("dimension1", dimension1);
      }
      const targetUrl = `${CLARITY_DATA_EXPORT_API_ENDPOINT}?${query.toString()}`;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Response;

      try {
        response = await fetchImpl(targetUrl, {
          method: "GET",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiToken}`,
          },
          signal: controller.signal,
        });
      } catch (err: unknown) {
        clearTimeout(timer);
        const isAbort =
          err instanceof Error &&
          (err.name === "AbortError" || /abort|timeout/i.test(err.message));
        if (isAbort) {
          lastSyncFailure = {
            reasonCode: "upstream_timeout",
            message:
              "Microsoft Clarity Data Export API request timed out before returning a response.",
          };
          throw new SupabaseAdminClarityError(
            "clarity/upstream-timeout",
            504,
            lastSyncFailure.message
          );
        }
        lastSyncFailure = {
          reasonCode: "network_error",
          message: `Unable to reach Microsoft Clarity Data Export API (${sanitizeClarityServerMessage(err, apiToken)}).`,
        };
        throw new SupabaseAdminClarityError(
          "clarity/network-error",
          502,
          lastSyncFailure.message
        );
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        if (response.status === 401) {
          lastSyncFailure = {
            reasonCode: "upstream_unauthorized",
            message:
              "Microsoft Clarity Data Export API rejected server authentication (HTTP 401).",
          };
          throw new SupabaseAdminClarityError(
            "clarity/upstream-unauthorized",
            502,
            lastSyncFailure.message
          );
        }
        if (response.status === 403) {
          lastSyncFailure = {
            reasonCode: "upstream_forbidden",
            message:
              "Microsoft Clarity Data Export API refused access for this project token (HTTP 403).",
          };
          throw new SupabaseAdminClarityError(
            "clarity/upstream-forbidden",
            502,
            lastSyncFailure.message
          );
        }
        if (response.status === 429) {
          lastSyncFailure = {
            reasonCode: "upstream_rate_limited",
            message:
              "Microsoft Clarity Data Export API daily quota exceeded (HTTP 429 — max 10 requests/project/day).",
          };
          throw new SupabaseAdminClarityError(
            "clarity/upstream-rate-limited",
            429,
            lastSyncFailure.message
          );
        }
        lastSyncFailure = {
          reasonCode: "upstream_error",
          message: `Microsoft Clarity Data Export API returned HTTP ${response.status}.`,
        };
        throw new SupabaseAdminClarityError(
          "clarity/upstream-error",
          502,
          lastSyncFailure.message
        );
      }

      let rawJson: unknown;
      try {
        rawJson = await response.json();
      } catch {
        lastSyncFailure = {
          reasonCode: "invalid_response",
          message:
            "Microsoft Clarity Data Export API returned malformed non-JSON data.",
        };
        throw new SupabaseAdminClarityError(
          "clarity/invalid-response",
          502,
          lastSyncFailure.message
        );
      }

      const collectedAt = nowFn().toISOString();
      const normalized = normalizeClarityExportApiPayload(rawJson, {
        numOfDays,
        dimension1,
        collectedAt,
      });

      if (!normalized.ok) {
        const failure = normalized as {
          readonly ok: false;
          readonly error: string;
        };
        lastSyncFailure = {
          reasonCode: "invalid_response",
          message: sanitizeClarityServerMessage(failure.error, apiToken),
        };
        throw new SupabaseAdminClarityError(
          "clarity/invalid-response",
          502,
          lastSyncFailure.message
        );
      }

      const previousSyncAt = lastSyncAt;
      const previousInsights = lastInsights;
      const previousFailure = lastSyncFailure;
      const maskedId = maskClarityProjectId(resolveRawProjectId(env));

      let auditEventId: string | null = null;
      try {
        const auditRes = await recordSupabaseAdminAuditEvent(deps.adminClient, {
          actorSession: input.actorSession,
          eventType: "clarity_insights_synced",
          resourceType: "clarity_integration",
          resourceId: maskedId ?? "clarity_project",
          severity: "info",
          outcome: "success",
          capability: "admin.content_communications.manage",
          context: {
            periodDays: numOfDays,
            dimension1,
            metricGroupCount: normalized.data.metrics.length,
            collectedAt,
            ...(reason ? { reason } : {}),
          },
        });
        auditEventId = auditRes.id;
      } catch {
        lastSyncAt = previousSyncAt;
        lastInsights = previousInsights;
        lastSyncFailure = previousFailure;
        throw new SupabaseAdminClarityError(
          "admin/audit-write-failed",
          503,
          "Clarity analytics sync aborted: mandatory audit log write failed (fail-closed)."
        );
      }

      lastSyncAt = collectedAt;
      lastInsights = normalized.data;
      lastSyncFailure = null;

      return {
        status: buildStatusSnapshot(),
        auditRecorded: true,
        auditEventId,
      };
    },
  };
}
