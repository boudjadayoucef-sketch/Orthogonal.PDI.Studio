/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 04-B2-1 (R1)
 * Configuration serveur Sanity CMS, passerelle injectable `@sanity/client`
 * et assainissement strict des erreurs / secrets.
 * ============================================================================
 *
 * Garanties d'architecture et de sécurité :
 * - Module STRICTEMENT serveur (`src/server/`) : refuse toute exécution si
 *   `window` ou `document` sont présents.
 * - Aucun accès réseau à l'importation du module ni à l'instanciation de la
 *   passerelle (`createSanityGateway`) : initialisation paresseuse de `@sanity/client`.
 * - Rejet strict de toute variable sensible `VITE_SANITY_*` et de tout secret
 *   exposé dans une variable `VITE_*`.
 * - Distinction explicite : `unconfigured` | `misconfigured` | `token_missing` | `configured`.
 * - `useCdn: false` imposé pour toutes les opérations administratives.
 * - Aucune fuite de token (`SANITY_API_TOKEN`, `SANITY_WEBHOOK_SECRET`, headers
 *   `Authorization`/`Bearer`, tokens `sk...`) dans les messages d'erreur, logs
 *   ou métadonnées.
 * - Portable Vercel Serverless & Hostinger KVM 2 (aucune dépendance Vercel).
 * - Aucun schéma éditorial Sanity supposé dans ce sous-lot.
 * ============================================================================
 */

import {
  createClient,
  isHttpError,
  isTimeoutError,
  type ClientConfig,
  type SanityClient,
} from "@sanity/client";
import { containsExposedSupabaseSecretCredential } from "../security/sec01SecurityService.js";

export const SANITY_DEFAULT_TIMEOUT_MS = 8_000 as const;
export const SANITY_MIN_TIMEOUT_MS = 250 as const;
export const SANITY_MAX_TIMEOUT_MS = 30_000 as const;
export const SANITY_MAX_ERROR_MESSAGE_LENGTH = 220 as const;

export type SanityServerErrorCode =
  | "sanity/browser-context-forbidden"
  | "sanity/unconfigured"
  | "sanity/misconfigured"
  | "sanity/token-missing"
  | "sanity/network-error"
  | "sanity/timeout"
  | "sanity/unauthorized"
  | "sanity/forbidden"
  | "sanity/not-found"
  | "sanity/conflict"
  | "sanity/rate-limited"
  | "sanity/upstream-error";

export type SanityConfigStatus =
  | "unconfigured"
  | "misconfigured"
  | "token_missing"
  | "configured";

export type SanityConfigReasonCode =
  | "UNCONFIGURED"
  | "BROWSER_CONTEXT_FORBIDDEN"
  | "FORBIDDEN_VITE_SECRET"
  | "MISSING_PROJECT_ID"
  | "INVALID_PROJECT_ID"
  | "MISSING_DATASET"
  | "INVALID_DATASET"
  | "MISSING_API_VERSION"
  | "INVALID_API_VERSION"
  | "INVALID_API_TOKEN"
  | "INVALID_WEBHOOK_SECRET"
  | "TOKEN_MISSING"
  | "CONFIGURED";

export interface SanityConfigInspection {
  readonly status: SanityConfigStatus;
  readonly reasonCode: SanityConfigReasonCode;
  readonly isConfigured: boolean;
  readonly canReadPublic: boolean;
  readonly canWriteAdmin: boolean;
  readonly hasToken: boolean;
  readonly hasWebhookSecret: boolean;
  readonly projectId: string | null;
  readonly dataset: string | null;
  readonly apiVersion: string | null;
  readonly message: string;
}

export interface ValidatedSanityServerConfig {
  readonly projectId: string;
  readonly dataset: string;
  readonly apiVersion: string;
  readonly apiToken: string | null;
  readonly hasWebhookSecret: boolean;
  readonly webhookSecret: string | null;
  readonly timeoutMs: number;
}

export interface SanityPublicErrorPayload {
  readonly code: SanityServerErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly message: string;
}

export interface SanitySafeLogMetadata {
  readonly code: SanityServerErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly operation?: string;
  readonly upstreamStatus?: number | null;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface SanityServerConfigOptions {
  readonly isBrowserRuntime?: boolean;
  readonly timeoutMs?: number;
}

export interface SanityQueryOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface SanityAdminQueryOptions extends SanityQueryOptions {
  readonly perspective?: "raw" | "published" | "drafts";
}

export interface SanityMutationCallOptions extends SanityQueryOptions {
  readonly ifRevisionId?: string;
}

export interface SanityDocumentWritePayload {
  readonly _id?: string;
  readonly _type: string;
  readonly [field: string]: unknown;
}

export interface SanityPatchSpecification {
  readonly set?: Readonly<Record<string, unknown>>;
  readonly unset?: readonly string[];
  readonly setIfMissing?: Readonly<Record<string, unknown>>;
}

export interface SanityPublishParams {
  readonly draftId: string;
  readonly publishedId: string;
  readonly document: SanityDocumentWritePayload & { readonly _id?: string };
  readonly ifDraftRevisionId?: string;
  readonly ifPublishedRevisionId?: string;
}

export interface SanityUnpublishParams {
  readonly draftId: string;
  readonly publishedId: string;
  readonly document: SanityDocumentWritePayload & { readonly _id?: string };
  readonly ifPublishedRevisionId?: string;
}

export interface SanityDeleteParams {
  readonly documentIds: readonly string[];
  readonly ifRevisionIds?: Readonly<Record<string, string>>;
}

export interface SanityMutationResultSummary {
  readonly transactionId: string | null;
  readonly documentIds: readonly string[];
}

/**
 * Contrat structurel minimal compatible avec `SanityClient` de `@sanity/client`
 * permettant d'injecter un client simulé déterministe dans les tests.
 */
export interface SanitySdkPatchBuilderLike {
  ifRevisionId(rev: string): SanitySdkPatchBuilderLike;
  set(attributes: Record<string, unknown>): SanitySdkPatchBuilderLike;
  setIfMissing(attributes: Record<string, unknown>): SanitySdkPatchBuilderLike;
  unset(attrs: string[]): SanitySdkPatchBuilderLike;
  commit(options?: Record<string, unknown>): Promise<unknown>;
}

export interface SanitySdkTransactionBuilderLike {
  createOrReplace(doc: Record<string, unknown>): SanitySdkTransactionBuilderLike;
  createIfNotExists(doc: Record<string, unknown>): SanitySdkTransactionBuilderLike;
  delete(id: string): SanitySdkTransactionBuilderLike;
  patch(
    documentId: string,
    patchOps: Record<string, unknown>
  ): SanitySdkTransactionBuilderLike;
  commit(options?: Record<string, unknown>): Promise<{
    transactionId?: string;
    results?: Array<{ id?: string }>;
  }>;
}

export interface SanitySdkClientLike {
  fetch<R = unknown>(
    query: string,
    params?: Record<string, unknown>,
    options?: Record<string, unknown>
  ): Promise<R>;
  getDocument<R = unknown>(
    id: string,
    options?: Record<string, unknown>
  ): Promise<R | undefined>;
  create<R = unknown>(
    doc: Record<string, unknown>,
    options?: Record<string, unknown>
  ): Promise<R>;
  patch(documentId: string): SanitySdkPatchBuilderLike;
  transaction(): SanitySdkTransactionBuilderLike;
  delete(
    id: string,
    options?: Record<string, unknown>
  ): Promise<{ transactionId?: string; results?: Array<{ id?: string }> }>;
}

export type SanitySdkClientFactory = (config: ClientConfig) => SanitySdkClientLike;

export interface CreateSanityGatewayOptions {
  readonly env?:
    | Record<string, string | undefined>
    | (() => Record<string, string | undefined>);
  readonly isBrowserRuntime?: boolean;
  readonly timeoutMs?: number;
  readonly publicUseCdn?: boolean;
  readonly clientFactory?: SanitySdkClientFactory;
  readonly publicClient?: SanitySdkClientLike;
  readonly adminClient?: SanitySdkClientLike;
}

export interface SanityGateway {
  getConfigStatus(): SanityConfigInspection;
  queryPublic<T = unknown>(
    groqQuery: string,
    params?: Record<string, unknown>,
    options?: SanityQueryOptions
  ): Promise<T>;
  queryAdmin<T = unknown>(
    groqQuery: string,
    params?: Record<string, unknown>,
    options?: SanityAdminQueryOptions
  ): Promise<T>;
  getDocumentById<T extends Record<string, unknown> = Record<string, unknown>>(
    documentId: string,
    options?: SanityQueryOptions
  ): Promise<T | null>;
  createDocument<T extends Record<string, unknown> = Record<string, unknown>>(
    document: SanityDocumentWritePayload,
    options?: SanityMutationCallOptions
  ): Promise<T>;
  patchDocument<T extends Record<string, unknown> = Record<string, unknown>>(
    documentId: string,
    patchSpec: SanityPatchSpecification,
    options?: SanityMutationCallOptions
  ): Promise<T>;
  publishDocument(
    params: SanityPublishParams,
    options?: SanityQueryOptions
  ): Promise<SanityMutationResultSummary>;
  unpublishDocument(
    params: SanityUnpublishParams,
    options?: SanityQueryOptions
  ): Promise<SanityMutationResultSummary>;
  deleteDocuments(
    params: SanityDeleteParams,
    options?: SanityQueryOptions
  ): Promise<SanityMutationResultSummary>;
}

const SANITY_PROJECT_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,63}$/;
const SANITY_DATASET_REGEX = /^~?[a-z0-9][a-z0-9_-]{0,63}$/;
const SANITY_API_VERSION_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const PRINTABLE_NON_WHITESPACE_REGEX = /^[\x21-\x7e]+$/;
const CONTROL_OR_WHITESPACE_REGEX = /[\x00-\x1f\x7f\s]/;
const SAFE_DOCUMENT_ID_CHAR_REGEX = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/;

const FORBIDDEN_VITE_SANITY_KEY_REGEX =
  /^VITE_SANITY_.*(?:TOKEN|SECRET|KEY|AUTH|WRITE|ADMIN|PRIVATE|CREDENTIAL|PASSWORD|SIGNING)/i;

const PLACEHOLDER_SECRETS = new Set<string>([
  "undefined",
  "null",
  "changeme",
  "replace_me",
  "replace-me",
  "your_token_here",
  "your-token-here",
]);

const SENSITIVE_LOG_KEY_REGEX =
  /(?:token|secret|password|passwd|pwd|authorization|cookie|credential|api[-_]?key|private[-_]?key|headers?|responsebody|rawbody|rawerror|body)/i;

const NETWORK_ERROR_CODES = new Set<string>([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ERR_NETWORK",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
]);

const TIMEOUT_ERROR_CODES = new Set<string>([
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "ABORT_ERR",
]);

export class SanityServerError extends Error {
  public readonly code: SanityServerErrorCode;
  public readonly httpStatus: number;
  public readonly retryable: boolean;
  public readonly reasonCode?: SanityConfigReasonCode;
  public readonly safeMessage: string;
  private readonly safeLogMetadata: SanitySafeLogMetadata;

  constructor(params: {
    code: SanityServerErrorCode;
    httpStatus: number;
    retryable: boolean;
    message: string;
    reasonCode?: SanityConfigReasonCode;
    operation?: string;
    upstreamStatus?: number | null;
    details?: Readonly<Record<string, unknown>>;
    knownSecrets?: readonly (string | undefined | null)[];
  }) {
    const cleanMessage = redactSanitySecrets(
      params.message,
      params.knownSecrets
    ).slice(0, SANITY_MAX_ERROR_MESSAGE_LENGTH);

    super(cleanMessage);
    this.name = "SanityServerError";
    this.code = params.code;
    this.httpStatus = params.httpStatus;
    this.retryable = params.retryable;
    this.reasonCode = params.reasonCode;
    this.safeMessage = cleanMessage;
    this.safeLogMetadata = {
      code: params.code,
      httpStatus: params.httpStatus,
      retryable: params.retryable,
      ...(params.operation ? { operation: params.operation } : {}),
      ...(params.upstreamStatus !== undefined
        ? { upstreamStatus: params.upstreamStatus }
        : {}),
      message: cleanMessage,
      ...(params.details
        ? {
            details: createSanitySafeLogMetadata(
              params.details,
              params.knownSecrets
            ),
          }
        : {}),
    };
  }

  public toPublicErrorPayload(): SanityPublicErrorPayload {
    return {
      code: this.code,
      httpStatus: this.httpStatus,
      retryable: this.retryable,
      message: this.safeMessage,
    };
  }

  public toSafeLogMetadata(): SanitySafeLogMetadata {
    return this.safeLogMetadata;
  }
}

function detectBrowserRuntime(override?: boolean): boolean {
  if (typeof override === "boolean") {
    return override;
  }
  return (
    typeof globalThis.window !== "undefined" ||
    typeof globalThis.document !== "undefined"
  );
}

function clampTimeoutMs(rawTimeout?: number): number {
  if (typeof rawTimeout !== "number" || !Number.isFinite(rawTimeout)) {
    return SANITY_DEFAULT_TIMEOUT_MS;
  }
  const rounded = Math.trunc(rawTimeout);
  if (rounded < SANITY_MIN_TIMEOUT_MS) return SANITY_MIN_TIMEOUT_MS;
  if (rounded > SANITY_MAX_TIMEOUT_MS) return SANITY_MAX_TIMEOUT_MS;
  return rounded;
}

function isValidIsoCalendarDate(value: string): boolean {
  if (!SANITY_API_VERSION_REGEX.test(value)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = value.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 2018 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

function containsSanityTokenShape(value: unknown): boolean {
  if (typeof value !== "string" || value.trim().length === 0) {
    return false;
  }
  return (
    containsExposedSupabaseSecretCredential(value) ||
    /\bsk[A-Za-z0-9_-]{24,}\b/.test(value) ||
    /\bsk_(?:live|test)?_?[A-Za-z0-9_-]{12,}\b/i.test(value) ||
    /\bBearer\s+[A-Za-z0-9._~+/-]{10,}=*/i.test(value) ||
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/.test(
      value
    )
  );
}

function extractKnownEnvSecrets(
  env: Record<string, string | undefined>
): string[] {
  const secrets: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed.length < 4) continue;
    if (
      key === "SANITY_API_TOKEN" ||
      key === "SANITY_WEBHOOK_SECRET" ||
      /^VITE_SANITY_.*(?:TOKEN|SECRET|AUTH|WRITE|KEY)/i.test(key)
    ) {
      secrets.push(trimmed);
    }
  }
  return secrets;
}

/**
 * Masque strictement la valeur exacte de `SANITY_API_TOKEN`,
 * `SANITY_WEBHOOK_SECRET`, les tokens Sanity (`sk...` avec ou sans `_live_`),
 * les en-têtes `Authorization` / `Bearer`, les JWT et les secrets Supabase.
 */
export function redactSanitySecrets(
  rawValue: unknown,
  knownSecrets: readonly (string | undefined | null)[] = []
): string {
  if (typeof rawValue !== "string") {
    return "[non-string]";
  }

  let sanitized = rawValue;

  const uniqueSecrets = Array.from(
    new Set(
      knownSecrets
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => item.length >= 4)
    )
  ).sort((a, b) => b.length - a.length);

  for (const secret of uniqueSecrets) {
    if (sanitized.includes(secret)) {
      sanitized = sanitized.split(secret).join("[REDACTED_SANITY_SECRET]");
    }
  }

  sanitized = sanitized.replace(
    /(["']?authorization["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|token)\s+)?[^\s"',;}\]]+/gi,
    "$1[REDACTED_AUTHORIZATION]"
  );
  sanitized = sanitized.replace(
    /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
    "Bearer [REDACTED_SANITY_SECRET]"
  );
  sanitized = sanitized.replace(
    /(["']?(?:sanity_api_token|sanity_webhook_secret|api_token|apiToken|webhook_secret|webhookSecret|x-sanity-webhook-signature|token)["']?\s*[:=]\s*["']?)[^\s"',;&}\]]+/gi,
    "$1[REDACTED_SANITY_SECRET]"
  );
  sanitized = sanitized.replace(
    /\bsk_(?:live|test)?_?[0-9a-zA-Z_-]{10,}\b/gi,
    "[REDACTED_SANITY_TOKEN]"
  );
  sanitized = sanitized.replace(
    /\bsk[0-9a-zA-Z_-]{20,}\b/g,
    "[REDACTED_SANITY_TOKEN]"
  );
  sanitized = sanitized.replace(
    /\bsb_secret_[0-9a-zA-Z_-]+/g,
    "[REDACTED_SUPABASE_SECRET]"
  );
  sanitized = sanitized.replace(
    /\bsbp_[0-9a-zA-Z_-]+/g,
    "[REDACTED_SUPABASE_PAT]"
  );
  sanitized = sanitized.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g,
    "[REDACTED_JWT]"
  );

  return sanitized;
}

/**
 * Nettoie récursivement tout objet destiné aux journaux serveur afin
 * d'empêcher le stockage de tokens, headers `Authorization` ou réponses
 * upstream brutes volumineuses.
 */
export function createSanitySafeLogMetadata(
  input: unknown,
  knownSecrets: readonly (string | undefined | null)[] = [],
  depth = 0
): Record<string, unknown> {
  if (
    depth > 3 ||
    input === null ||
    input === undefined ||
    typeof input !== "object" ||
    Array.isArray(input)
  ) {
    return {};
  }

  const output: Record<string, unknown> = {};
  for (const [rawKey, rawVal] of Object.entries(
    input as Record<string, unknown>
  )) {
    const key = rawKey.trim().slice(0, 64);
    if (!key) continue;

    if (SENSITIVE_LOG_KEY_REGEX.test(key)) {
      output[key] = "[REDACTED_SANITY_SECRET]";
      continue;
    }

    if (rawVal === null || rawVal === undefined) {
      output[key] = null;
    } else if (typeof rawVal === "boolean") {
      output[key] = rawVal;
    } else if (typeof rawVal === "number") {
      output[key] = Number.isFinite(rawVal) ? rawVal : null;
    } else if (typeof rawVal === "string") {
      output[key] = redactSanitySecrets(rawVal, knownSecrets).slice(
        0,
        SANITY_MAX_ERROR_MESSAGE_LENGTH
      );
    } else if (Array.isArray(rawVal)) {
      output[key] = rawVal.slice(0, 20).map((item) => {
        if (typeof item === "string") {
          return redactSanitySecrets(item, knownSecrets).slice(
            0,
            SANITY_MAX_ERROR_MESSAGE_LENGTH
          );
        }
        if (typeof item === "number" && Number.isFinite(item)) return item;
        if (typeof item === "boolean") return item;
        if (item && typeof item === "object" && !Array.isArray(item)) {
          return createSanitySafeLogMetadata(item, knownSecrets, depth + 1);
        }
        return null;
      });
    } else if (typeof rawVal === "object") {
      output[key] = createSanitySafeLogMetadata(
        rawVal,
        knownSecrets,
        depth + 1
      );
    }
  }

  return output;
}

function readHttpStatusFromError(error: unknown): number | null {
  if (isHttpError(error)) {
    return typeof error.statusCode === "number" ? error.statusCode : null;
  }
  if (!error || typeof error !== "object") {
    return null;
  }
  const obj = error as Record<string, unknown>;
  if (typeof obj.statusCode === "number" && Number.isInteger(obj.statusCode)) {
    return obj.statusCode;
  }
  if (typeof obj.status === "number" && Number.isInteger(obj.status)) {
    return obj.status;
  }
  if (obj.response && typeof obj.response === "object") {
    const resp = obj.response as Record<string, unknown>;
    if (
      typeof resp.statusCode === "number" &&
      Number.isInteger(resp.statusCode)
    ) {
      return resp.statusCode;
    }
    if (typeof resp.status === "number" && Number.isInteger(resp.status)) {
      return resp.status;
    }
  }
  return null;
}

function readErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") {
    return null;
  }
  const obj = error as Record<string, unknown>;
  if (typeof obj.code === "string" && obj.code.trim().length > 0) {
    return obj.code.trim().toUpperCase();
  }
  if (obj.cause && typeof obj.cause === "object") {
    const causeObj = obj.cause as Record<string, unknown>;
    if (typeof causeObj.code === "string" && causeObj.code.trim().length > 0) {
      return causeObj.code.trim().toUpperCase();
    }
  }
  return null;
}

function isTimeoutLikeError(error: unknown): boolean {
  if (isTimeoutError(error)) {
    return true;
  }
  if (error instanceof SanityServerError && error.code === "sanity/timeout") {
    return true;
  }
  if (!error || typeof error !== "object") {
    return false;
  }
  const obj = error as Record<string, unknown>;
  if (obj.timeout === true) {
    return true;
  }
  if (obj.name === "AbortError" || obj.name === "TimeoutError") {
    return true;
  }
  const code = readErrorCode(error);
  if (code && TIMEOUT_ERROR_CODES.has(code)) {
    return true;
  }
  const msg = typeof obj.message === "string" ? obj.message : "";
  return /\btimed?\s*out\b|\btimeout\b|\baborted\b/i.test(msg);
}

function isNetworkLikeError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const code = readErrorCode(error);
  if (code && NETWORK_ERROR_CODES.has(code)) {
    return true;
  }
  const obj = error as Record<string, unknown>;
  if (obj instanceof TypeError) {
    return true;
  }
  const name = typeof obj.name === "string" ? obj.name : "";
  const msg = typeof obj.message === "string" ? obj.message : "";
  return (
    name === "FetchError" ||
    /\bfetch failed\b|\bfailed to fetch\b|\bnetwork\b|\bsocket hang up\b|\bECONN/i.test(
      msg
    )
  );
}

/**
 * Classifie et assainit toute exception levée par `@sanity/client`, `fetch` ou
 * une passerelle injectée sans jamais propager de message brut SDK, de corps
 * upstream ou de secret au navigateur.
 */
export function classifySanityServerError(
  error: unknown,
  options: {
    readonly knownSecrets?: readonly (string | undefined | null)[];
    readonly operation?: string;
  } = {}
): SanityServerError {
  const knownSecrets = options.knownSecrets ?? [];

  if (error instanceof SanityServerError) {
    const safeMsg = redactSanitySecrets(error.safeMessage, knownSecrets);
    if (safeMsg === error.safeMessage) {
      return error;
    }
    return new SanityServerError({
      code: error.code,
      httpStatus: error.httpStatus,
      retryable: error.retryable,
      reasonCode: error.reasonCode,
      operation: options.operation,
      message: safeMsg,
      knownSecrets,
    });
  }

  if (isTimeoutLikeError(error)) {
    return new SanityServerError({
      code: "sanity/timeout",
      httpStatus: 504,
      retryable: true,
      operation: options.operation,
      message: "Sanity CMS upstream request timed out.",
      knownSecrets,
    });
  }

  const httpStatus = readHttpStatusFromError(error);
  if (httpStatus !== null) {
    if (httpStatus === 401) {
      return new SanityServerError({
        code: "sanity/unauthorized",
        httpStatus: 401,
        retryable: false,
        operation: options.operation,
        upstreamStatus: 401,
        message: "Sanity CMS authentication was rejected by the upstream service.",
        knownSecrets,
      });
    }
    if (httpStatus === 403) {
      return new SanityServerError({
        code: "sanity/forbidden",
        httpStatus: 403,
        retryable: false,
        operation: options.operation,
        upstreamStatus: 403,
        message: "Sanity CMS rejected the request due to insufficient permissions.",
        knownSecrets,
      });
    }
    if (httpStatus === 404) {
      return new SanityServerError({
        code: "sanity/not-found",
        httpStatus: 404,
        retryable: false,
        operation: options.operation,
        upstreamStatus: 404,
        message: "Requested Sanity CMS document or dataset was not found.",
        knownSecrets,
      });
    }
    if (httpStatus === 409) {
      return new SanityServerError({
        code: "sanity/conflict",
        httpStatus: 409,
        retryable: false,
        operation: options.operation,
        upstreamStatus: 409,
        message: "Sanity CMS detected a document revision conflict.",
        knownSecrets,
      });
    }
    if (httpStatus === 429) {
      return new SanityServerError({
        code: "sanity/rate-limited",
        httpStatus: 429,
        retryable: true,
        operation: options.operation,
        upstreamStatus: 429,
        message: "Sanity CMS upstream rate limit exceeded. Please retry later.",
        knownSecrets,
      });
    }

    const isServerSide = httpStatus >= 500;
    return new SanityServerError({
      code: "sanity/upstream-error",
      httpStatus: isServerSide ? 502 : httpStatus,
      retryable: isServerSide,
      operation: options.operation,
      upstreamStatus: httpStatus,
      message: isServerSide
        ? `Sanity CMS upstream service returned HTTP ${httpStatus}.`
        : `Sanity CMS rejected the request with HTTP ${httpStatus}.`,
      knownSecrets,
    });
  }

  if (isNetworkLikeError(error)) {
    return new SanityServerError({
      code: "sanity/network-error",
      httpStatus: 503,
      retryable: true,
      operation: options.operation,
      message: "Network failure while communicating with Sanity CMS.",
      knownSecrets,
    });
  }

  return new SanityServerError({
    code: "sanity/upstream-error",
    httpStatus: 502,
    retryable: false,
    operation: options.operation,
    message: "Unexpected error while executing Sanity CMS server operation.",
    knownSecrets,
  });
}

function findForbiddenViteSanityVariable(
  env: Record<string, string | undefined>
): string | null {
  for (const [key, val] of Object.entries(env)) {
    if (!key.startsWith("VITE_")) continue;
    const hasNonEmptyValue =
      typeof val === "string" && val.trim().length > 0;
    if (!hasNonEmptyValue) continue;

    if (FORBIDDEN_VITE_SANITY_KEY_REGEX.test(key)) {
      return key;
    }
    if (key.startsWith("VITE_SANITY_") && containsSanityTokenShape(val)) {
      return key;
    }
    if (containsSanityTokenShape(val)) {
      return key;
    }
  }
  return null;
}

/**
 * Inspecte de manière non destructive l'état de configuration Sanity côté serveur.
 * Refuse immédiatement tout contexte navigateur (`window` / `document`) et signale
 * explicitement `unconfigured` | `misconfigured` | `token_missing` | `configured`.
 * Ne retourne JAMAIS aucun secret.
 */
export function inspectSanityServerConfig(
  env: Record<string, string | undefined> = process.env,
  options: SanityServerConfigOptions = {}
): SanityConfigInspection {
  if (detectBrowserRuntime(options.isBrowserRuntime)) {
    throw new SanityServerError({
      code: "sanity/browser-context-forbidden",
      httpStatus: 403,
      retryable: false,
      reasonCode: "BROWSER_CONTEXT_FORBIDDEN",
      message:
        "Sanity server gateway cannot be initialized or inspected in a browser context.",
    });
  }

  const forbiddenViteKey = findForbiddenViteSanityVariable(env);
  if (forbiddenViteKey) {
    return {
      status: "misconfigured",
      reasonCode: "FORBIDDEN_VITE_SECRET",
      isConfigured: false,
      canReadPublic: false,
      canWriteAdmin: false,
      hasToken: false,
      hasWebhookSecret: false,
      projectId: null,
      dataset: null,
      apiVersion: null,
      message: `Forbidden client-exposed variable (${forbiddenViteKey}) detected. Sanity tokens and secrets must remain server-only.`,
    };
  }

  const projectId = (env.SANITY_PROJECT_ID ?? "").trim();
  const dataset = (env.SANITY_DATASET ?? "").trim();
  const apiVersion = (env.SANITY_API_VERSION ?? "").trim();
  const apiToken = (env.SANITY_API_TOKEN ?? "").trim();
  const webhookSecret = (env.SANITY_WEBHOOK_SECRET ?? "").trim();

  const hasAnySanityVar =
    projectId.length > 0 ||
    dataset.length > 0 ||
    apiVersion.length > 0 ||
    apiToken.length > 0 ||
    webhookSecret.length > 0;

  if (!hasAnySanityVar) {
    return {
      status: "unconfigured",
      reasonCode: "UNCONFIGURED",
      isConfigured: false,
      canReadPublic: false,
      canWriteAdmin: false,
      hasToken: false,
      hasWebhookSecret: false,
      projectId: null,
      dataset: null,
      apiVersion: null,
      message: "Sanity CMS server configuration is not set.",
    };
  }

  const hasToken = apiToken.length > 0;
  const hasWebhookSecret = webhookSecret.length > 0;

  if (!projectId) {
    return {
      status: "misconfigured",
      reasonCode: "MISSING_PROJECT_ID",
      isConfigured: false,
      canReadPublic: false,
      canWriteAdmin: false,
      hasToken,
      hasWebhookSecret,
      projectId: null,
      dataset: dataset || null,
      apiVersion: apiVersion || null,
      message: "SANITY_PROJECT_ID is required when Sanity CMS is enabled.",
    };
  }

  if (!SANITY_PROJECT_ID_REGEX.test(projectId)) {
    return {
      status: "misconfigured",
      reasonCode: "INVALID_PROJECT_ID",
      isConfigured: false,
      canReadPublic: false,
      canWriteAdmin: false,
      hasToken,
      hasWebhookSecret,
      projectId: null,
      dataset: dataset || null,
      apiVersion: apiVersion || null,
      message:
        "SANITY_PROJECT_ID format is invalid (expected lowercase alphanumeric characters and dashes).",
    };
  }

  if (!dataset) {
    return {
      status: "misconfigured",
      reasonCode: "MISSING_DATASET",
      isConfigured: false,
      canReadPublic: false,
      canWriteAdmin: false,
      hasToken,
      hasWebhookSecret,
      projectId,
      dataset: null,
      apiVersion: apiVersion || null,
      message: "SANITY_DATASET is required when Sanity CMS is enabled.",
    };
  }

  if (!SANITY_DATASET_REGEX.test(dataset)) {
    return {
      status: "misconfigured",
      reasonCode: "INVALID_DATASET",
      isConfigured: false,
      canReadPublic: false,
      canWriteAdmin: false,
      hasToken,
      hasWebhookSecret,
      projectId,
      dataset: null,
      apiVersion: apiVersion || null,
      message:
        "SANITY_DATASET format is invalid (expected lowercase dataset identifier, max 64 chars).",
    };
  }

  if (!apiVersion) {
    return {
      status: "misconfigured",
      reasonCode: "MISSING_API_VERSION",
      isConfigured: false,
      canReadPublic: false,
      canWriteAdmin: false,
      hasToken,
      hasWebhookSecret,
      projectId,
      dataset,
      apiVersion: null,
      message:
        "SANITY_API_VERSION is required (ISO date YYYY-MM-DD, no silent fallback).",
    };
  }

  if (!isValidIsoCalendarDate(apiVersion)) {
    return {
      status: "misconfigured",
      reasonCode: "INVALID_API_VERSION",
      isConfigured: false,
      canReadPublic: false,
      canWriteAdmin: false,
      hasToken,
      hasWebhookSecret,
      projectId,
      dataset,
      apiVersion: null,
      message:
        "SANITY_API_VERSION must be a valid ISO calendar date in YYYY-MM-DD format.",
    };
  }

  if (hasToken) {
    const lowerToken = apiToken.toLowerCase();
    if (
      CONTROL_OR_WHITESPACE_REGEX.test(apiToken) ||
      !PRINTABLE_NON_WHITESPACE_REGEX.test(apiToken) ||
      apiToken.length < 16 ||
      apiToken.length > 512 ||
      PLACEHOLDER_SECRETS.has(lowerToken)
    ) {
      return {
        status: "misconfigured",
        reasonCode: "INVALID_API_TOKEN",
        isConfigured: false,
        canReadPublic: false,
        canWriteAdmin: false,
        hasToken: false,
        hasWebhookSecret,
        projectId,
        dataset,
        apiVersion,
        message: "SANITY_API_TOKEN format is invalid.",
      };
    }
  }

  if (hasWebhookSecret) {
    const lowerWebhook = webhookSecret.toLowerCase();
    if (
      CONTROL_OR_WHITESPACE_REGEX.test(webhookSecret) ||
      webhookSecret.length < 8 ||
      webhookSecret.length > 512 ||
      PLACEHOLDER_SECRETS.has(lowerWebhook)
    ) {
      return {
        status: "misconfigured",
        reasonCode: "INVALID_WEBHOOK_SECRET",
        isConfigured: false,
        canReadPublic: false,
        canWriteAdmin: false,
        hasToken,
        hasWebhookSecret: false,
        projectId,
        dataset,
        apiVersion,
        message: "SANITY_WEBHOOK_SECRET format is invalid.",
      };
    }
  }

  if (!hasToken) {
    return {
      status: "token_missing",
      reasonCode: "TOKEN_MISSING",
      isConfigured: true,
      canReadPublic: true,
      canWriteAdmin: false,
      hasToken: false,
      hasWebhookSecret,
      projectId,
      dataset,
      apiVersion,
      message:
        "Sanity CMS base configuration is valid for public reads, but SANITY_API_TOKEN is missing for protected operations.",
    };
  }

  return {
    status: "configured",
    reasonCode: "CONFIGURED",
    isConfigured: true,
    canReadPublic: true,
    canWriteAdmin: true,
    hasToken: true,
    hasWebhookSecret,
    projectId,
    dataset,
    apiVersion,
    message: "Sanity CMS server configuration is valid.",
  };
}

/**
 * Valide strictement la configuration serveur Sanity et lève une exception
 * typée `SanityServerError` en cas de contexte navigateur, variable `VITE_SANITY_*`,
 * configuration absente/invalide ou token manquant (si `requireToken: true`).
 */
export function validateSanityServerConfig(
  env: Record<string, string | undefined> = process.env,
  options: SanityServerConfigOptions & { readonly requireToken?: boolean } = {}
): ValidatedSanityServerConfig {
  const knownSecrets = extractKnownEnvSecrets(env);
  const inspection = inspectSanityServerConfig(env, options);

  if (inspection.status === "unconfigured") {
    throw new SanityServerError({
      code: "sanity/unconfigured",
      httpStatus: 503,
      retryable: false,
      reasonCode: inspection.reasonCode,
      message: inspection.message,
      knownSecrets,
    });
  }

  if (inspection.status === "misconfigured") {
    throw new SanityServerError({
      code: "sanity/misconfigured",
      httpStatus: 503,
      retryable: false,
      reasonCode: inspection.reasonCode,
      message: inspection.message,
      knownSecrets,
    });
  }

  if (options.requireToken === true && inspection.status === "token_missing") {
    throw new SanityServerError({
      code: "sanity/token-missing",
      httpStatus: 503,
      retryable: false,
      reasonCode: "TOKEN_MISSING",
      message:
        "SANITY_API_TOKEN is required for authenticated Sanity CMS operations.",
      knownSecrets,
    });
  }

  const rawToken = (env.SANITY_API_TOKEN ?? "").trim();
  const rawWebhook = (env.SANITY_WEBHOOK_SECRET ?? "").trim();

  return {
    projectId: inspection.projectId!,
    dataset: inspection.dataset!,
    apiVersion: inspection.apiVersion!,
    apiToken: rawToken.length > 0 ? rawToken : null,
    hasWebhookSecret: rawWebhook.length > 0,
    webhookSecret: rawWebhook.length > 0 ? rawWebhook : null,
    timeoutMs: clampTimeoutMs(options.timeoutMs),
  };
}

function defaultSanityClientFactory(config: ClientConfig): SanitySdkClientLike {
  const client: SanityClient = createClient(config);
  return client as unknown as SanitySdkClientLike;
}

function validateSafeDocumentIdFormat(
  rawId: string,
  operation: string,
  knownSecrets: readonly (string | undefined | null)[]
): string {
  const trimmed = typeof rawId === "string" ? rawId.trim() : "";
  if (
    !trimmed ||
    trimmed.includes("..") ||
    !SAFE_DOCUMENT_ID_CHAR_REGEX.test(trimmed)
  ) {
    throw new SanityServerError({
      code: "sanity/misconfigured",
      httpStatus: 400,
      retryable: false,
      operation,
      message: "Sanity document identifier format is invalid.",
      knownSecrets,
    });
  }
  return trimmed;
}

async function executeWithTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  knownSecrets: readonly (string | undefined | null)[],
  operation: string,
  externalSignal?: AbortSignal
): Promise<T> {
  const controller = new AbortController();
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new SanityServerError({
        code: "sanity/timeout",
        httpStatus: 504,
        retryable: true,
        operation,
        message: "Sanity CMS request was aborted before completion.",
        knownSecrets,
      });
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutHandle = setTimeout(() => {
      controller.abort();
      reject(
        new SanityServerError({
          code: "sanity/timeout",
          httpStatus: 504,
          retryable: true,
          operation,
          message: `Sanity CMS request timed out after ${timeoutMs}ms.`,
          knownSecrets,
        })
      );
    }, timeoutMs);
  });

  try {
    return await Promise.race([task(controller.signal), timeoutPromise]);
  } catch (err) {
    throw classifySanityServerError(err, { knownSecrets, operation });
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

/**
 * Construit une passerelle Sanity injectable et paresseuse.
 * Aucune connexion ni initialisation `@sanity/client` n'est exécutée lors de
 * l'import du module ou de l'appel à `createSanityGateway()`.
 */
export function createSanityGateway(
  options: CreateSanityGatewayOptions = {}
): SanityGateway {
  const resolveEnv = (): Record<string, string | undefined> => {
    if (typeof options.env === "function") {
      return options.env();
    }
    return options.env ?? process.env;
  };

  const clientFactory: SanitySdkClientFactory =
    options.clientFactory ?? defaultSanityClientFactory;

  let cachedPublicKey: string | null = null;
  let cachedPublicClient: SanitySdkClientLike | null = null;
  let cachedAdminKey: string | null = null;
  let cachedAdminClient: SanitySdkClientLike | null = null;

  const getValidatedConfig = (
    requireToken: boolean
  ): { config: ValidatedSanityServerConfig; knownSecrets: string[] } => {
    const env = resolveEnv();
    const knownSecrets = extractKnownEnvSecrets(env);
    const config = validateSanityServerConfig(env, {
      isBrowserRuntime: options.isBrowserRuntime,
      timeoutMs: options.timeoutMs,
      requireToken,
    });
    return { config, knownSecrets };
  };

  const getOrCreatePublicClient = (
    config: ValidatedSanityServerConfig
  ): SanitySdkClientLike => {
    if (options.publicClient) {
      return options.publicClient;
    }
    const useCdn = options.publicUseCdn === true && config.apiToken === null;
    const cacheKey = `${config.projectId}|${config.dataset}|${config.apiVersion}|${config.timeoutMs}|${String(useCdn)}|${config.apiToken ?? ""}`;
    if (cachedPublicClient && cachedPublicKey === cacheKey) {
      return cachedPublicClient;
    }

    const sdkConfig: ClientConfig = {
      projectId: config.projectId,
      dataset: config.dataset,
      apiVersion: config.apiVersion,
      useCdn,
      perspective: "published",
      timeout: config.timeoutMs,
      maxRetries: 1,
      ...(config.apiToken ? { token: config.apiToken } : {}),
    };

    cachedPublicClient = clientFactory(sdkConfig);
    cachedPublicKey = cacheKey;
    return cachedPublicClient;
  };

  const getOrCreateAdminClient = (
    config: ValidatedSanityServerConfig
  ): SanitySdkClientLike => {
    if (options.adminClient) {
      return options.adminClient;
    }
    if (!config.apiToken) {
      throw new SanityServerError({
        code: "sanity/token-missing",
        httpStatus: 503,
        retryable: false,
        reasonCode: "TOKEN_MISSING",
        message:
          "SANITY_API_TOKEN is required for authenticated Sanity CMS operations.",
      });
    }

    const cacheKey = `${config.projectId}|${config.dataset}|${config.apiVersion}|${config.timeoutMs}|${config.apiToken}`;
    if (cachedAdminClient && cachedAdminKey === cacheKey) {
      return cachedAdminClient;
    }

    const sdkConfig: ClientConfig = {
      projectId: config.projectId,
      dataset: config.dataset,
      apiVersion: config.apiVersion,
      useCdn: false,
      perspective: "raw",
      token: config.apiToken,
      timeout: config.timeoutMs,
      maxRetries: 0,
    };

    cachedAdminClient = clientFactory(sdkConfig);
    cachedAdminKey = cacheKey;
    return cachedAdminClient;
  };

  return {
    getConfigStatus(): SanityConfigInspection {
      const env = resolveEnv();
      return inspectSanityServerConfig(env, {
        isBrowserRuntime: options.isBrowserRuntime,
        timeoutMs: options.timeoutMs,
      });
    },

    async queryPublic<T = unknown>(
      groqQuery: string,
      params: Record<string, unknown> = {},
      callOptions: SanityQueryOptions = {}
    ): Promise<T> {
      const { config, knownSecrets } = getValidatedConfig(false);
      const client = getOrCreatePublicClient(config);
      const timeoutMs = clampTimeoutMs(callOptions.timeoutMs ?? config.timeoutMs);

      return executeWithTimeout(
        (signal) =>
          client.fetch<T>(groqQuery, params, {
            perspective: "published",
            useCdn: options.publicUseCdn === true && config.apiToken === null,
            signal,
          }),
        timeoutMs,
        knownSecrets,
        "queryPublic",
        callOptions.signal
      );
    },

    async queryAdmin<T = unknown>(
      groqQuery: string,
      params: Record<string, unknown> = {},
      callOptions: SanityAdminQueryOptions = {}
    ): Promise<T> {
      const { config, knownSecrets } = getValidatedConfig(true);
      const client = getOrCreateAdminClient(config);
      const timeoutMs = clampTimeoutMs(callOptions.timeoutMs ?? config.timeoutMs);

      return executeWithTimeout(
        (signal) =>
          client.fetch<T>(groqQuery, params, {
            perspective: callOptions.perspective ?? "raw",
            useCdn: false,
            signal,
          }),
        timeoutMs,
        knownSecrets,
        "queryAdmin",
        callOptions.signal
      );
    },

    async getDocumentById<
      T extends Record<string, unknown> = Record<string, unknown>,
    >(
      documentId: string,
      callOptions: SanityQueryOptions = {}
    ): Promise<T | null> {
      const { config, knownSecrets } = getValidatedConfig(true);
      const cleanId = validateSafeDocumentIdFormat(
        documentId,
        "getDocumentById",
        knownSecrets
      );
      const client = getOrCreateAdminClient(config);
      const timeoutMs = clampTimeoutMs(callOptions.timeoutMs ?? config.timeoutMs);

      return executeWithTimeout(
        async (signal) => {
          const doc = await client.getDocument<T>(cleanId, { signal });
          return doc ?? null;
        },
        timeoutMs,
        knownSecrets,
        "getDocumentById",
        callOptions.signal
      );
    },

    async createDocument<
      T extends Record<string, unknown> = Record<string, unknown>,
    >(
      document: SanityDocumentWritePayload,
      callOptions: SanityMutationCallOptions = {}
    ): Promise<T> {
      const { config, knownSecrets } = getValidatedConfig(true);
      if (document._id !== undefined) {
        validateSafeDocumentIdFormat(
          document._id,
          "createDocument",
          knownSecrets
        );
      }
      const client = getOrCreateAdminClient(config);
      const timeoutMs = clampTimeoutMs(callOptions.timeoutMs ?? config.timeoutMs);

      return executeWithTimeout(
        (signal) =>
          client.create<T>(document, {
            returnDocuments: true,
            visibility: "sync",
            signal,
          }),
        timeoutMs,
        knownSecrets,
        "createDocument",
        callOptions.signal
      );
    },

    async patchDocument<
      T extends Record<string, unknown> = Record<string, unknown>,
    >(
      documentId: string,
      patchSpec: SanityPatchSpecification,
      callOptions: SanityMutationCallOptions = {}
    ): Promise<T> {
      const { config, knownSecrets } = getValidatedConfig(true);
      const cleanId = validateSafeDocumentIdFormat(
        documentId,
        "patchDocument",
        knownSecrets
      );
      const client = getOrCreateAdminClient(config);
      const timeoutMs = clampTimeoutMs(callOptions.timeoutMs ?? config.timeoutMs);

      return executeWithTimeout(
        async (signal) => {
          let builder = client.patch(cleanId);
          if (callOptions.ifRevisionId) {
            builder = builder.ifRevisionId(callOptions.ifRevisionId);
          }
          if (patchSpec.setIfMissing && Object.keys(patchSpec.setIfMissing).length > 0) {
            builder = builder.setIfMissing({ ...patchSpec.setIfMissing });
          }
          if (patchSpec.set && Object.keys(patchSpec.set).length > 0) {
            builder = builder.set({ ...patchSpec.set });
          }
          if (patchSpec.unset && patchSpec.unset.length > 0) {
            builder = builder.unset([...patchSpec.unset]);
          }
          const committed = await builder.commit({
            returnDocuments: true,
            visibility: "sync",
            signal,
          });
          return committed as T;
        },
        timeoutMs,
        knownSecrets,
        "patchDocument",
        callOptions.signal
      );
    },

    async publishDocument(
      params: SanityPublishParams,
      callOptions: SanityQueryOptions = {}
    ): Promise<SanityMutationResultSummary> {
      const { config, knownSecrets } = getValidatedConfig(true);
      const draftId = validateSafeDocumentIdFormat(
        params.draftId,
        "publishDocument",
        knownSecrets
      );
      const publishedId = validateSafeDocumentIdFormat(
        params.publishedId,
        "publishDocument",
        knownSecrets
      );
      const client = getOrCreateAdminClient(config);
      const timeoutMs = clampTimeoutMs(callOptions.timeoutMs ?? config.timeoutMs);

      return executeWithTimeout(
        async (signal) => {
          let tx = client.transaction();
          if (params.ifDraftRevisionId) {
            tx = tx.patch(draftId, {
              ifRevisionID: params.ifDraftRevisionId,
            });
          }
          if (params.ifPublishedRevisionId) {
            tx = tx.patch(publishedId, {
              ifRevisionID: params.ifPublishedRevisionId,
            });
          }
          tx = tx
            .createOrReplace({
              ...params.document,
              _id: publishedId,
            })
            .delete(draftId);

          const res = await tx.commit({ visibility: "sync", signal });
          return {
            transactionId:
              typeof res?.transactionId === "string" ? res.transactionId : null,
            documentIds: Array.isArray(res?.results)
              ? res.results
                  .map((r) => (typeof r?.id === "string" ? r.id : null))
                  .filter((id): id is string => id !== null)
              : [publishedId, draftId],
          };
        },
        timeoutMs,
        knownSecrets,
        "publishDocument",
        callOptions.signal
      );
    },

    async unpublishDocument(
      params: SanityUnpublishParams,
      callOptions: SanityQueryOptions = {}
    ): Promise<SanityMutationResultSummary> {
      const { config, knownSecrets } = getValidatedConfig(true);
      const draftId = validateSafeDocumentIdFormat(
        params.draftId,
        "unpublishDocument",
        knownSecrets
      );
      const publishedId = validateSafeDocumentIdFormat(
        params.publishedId,
        "unpublishDocument",
        knownSecrets
      );
      const client = getOrCreateAdminClient(config);
      const timeoutMs = clampTimeoutMs(callOptions.timeoutMs ?? config.timeoutMs);

      return executeWithTimeout(
        async (signal) => {
          let tx = client.transaction();
          if (params.ifPublishedRevisionId) {
            tx = tx.patch(publishedId, {
              ifRevisionID: params.ifPublishedRevisionId,
            });
          }
          tx = tx
            .createOrReplace({
              ...params.document,
              _id: draftId,
            })
            .delete(publishedId);

          const res = await tx.commit({ visibility: "sync", signal });
          return {
            transactionId:
              typeof res?.transactionId === "string" ? res.transactionId : null,
            documentIds: Array.isArray(res?.results)
              ? res.results
                  .map((r) => (typeof r?.id === "string" ? r.id : null))
                  .filter((id): id is string => id !== null)
              : [draftId, publishedId],
          };
        },
        timeoutMs,
        knownSecrets,
        "unpublishDocument",
        callOptions.signal
      );
    },

    async deleteDocuments(
      params: SanityDeleteParams,
      callOptions: SanityQueryOptions = {}
    ): Promise<SanityMutationResultSummary> {
      const { config, knownSecrets } = getValidatedConfig(true);
      const cleanIds = params.documentIds.map((docId) =>
        validateSafeDocumentIdFormat(docId, "deleteDocuments", knownSecrets)
      );
      if (cleanIds.length === 0) {
        throw new SanityServerError({
          code: "sanity/misconfigured",
          httpStatus: 400,
          retryable: false,
          operation: "deleteDocuments",
          message: "At least one Sanity document ID must be provided for deletion.",
          knownSecrets,
        });
      }

      const client = getOrCreateAdminClient(config);
      const timeoutMs = clampTimeoutMs(callOptions.timeoutMs ?? config.timeoutMs);

      return executeWithTimeout(
        async (signal) => {
          let tx = client.transaction();
          for (const docId of cleanIds) {
            const rev = params.ifRevisionIds?.[docId];
            if (rev) {
              tx = tx.patch(docId, { ifRevisionID: rev });
            }
            tx = tx.delete(docId);
          }
          const res = await tx.commit({ visibility: "sync", signal });
          return {
            transactionId:
              typeof res?.transactionId === "string" ? res.transactionId : null,
            documentIds: Array.isArray(res?.results)
              ? res.results
                  .map((r) => (typeof r?.id === "string" ? r.id : null))
                  .filter((id): id is string => id !== null)
              : cleanIds,
          };
        },
        timeoutMs,
        knownSecrets,
        "deleteDocuments",
        callOptions.signal
      );
    },
  };
}
