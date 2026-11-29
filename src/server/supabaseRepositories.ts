/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — MIG-06
 * Couche de dépôts et services backend 100 % Supabase (PostgreSQL + Storage)
 * ============================================================================
 *
 * Remplace intégralement Firestore (`payment_transactions`, `payment_webhook_events`,
 * `settings`, `license_keys`, `user_feedbacks`, `projects`, `users`) et Cloud SQL
 * hérité par les tables et RPC atomiques PostgreSQL Supabase (`public.*`) ainsi que
 * le bucket privé Supabase Storage (`pdi-project-files`).
 *
 * Garanties Zero-Trust :
 * - Strictement serveur (`src/server/`), utilise uniquement `service_role` / `sb_secret_`.
 * - Zéro import Firebase / Firestore.
 * - Zéro secret ou clé dans les logs ou réponses d'erreur (`sanitizeSupabaseAdminError`).
 * - Protection absolue du compte Super Admin immuable (`7243efe7-113d-45f2-8f2e-044799b25ff0`).
 */

import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PdiAccountType, PdiSubscriptionPlan } from "../types/pdiAuthTypes.js";
import type { PdiPaymentProvider } from "../pdi/payment/pdiPaymentGateway.js";
import {
  deriveWebhookEventDocumentId,
  generateAuthoritativeOrderId,
  type PendingOrderRepository,
} from "../security/webhooks/pendingOrderRepository.js";
import {
  DEFAULT_WEBHOOK_LEASE_DURATION_MS,
  generateSecureLeaseToken,
  type WebhookIdempotencyRepository,
} from "../security/webhooks/webhookIdempotencyRepository.js";
import type {
  AcquireWebhookEventLeaseInput,
  AcquireWebhookEventLeaseResult,
  AuthoritativePendingOrder,
  CompleteWebhookEventLeaseInput,
  CompleteWebhookEventLeaseResult,
  CreateAuthoritativePendingOrderInput,
  FailWebhookEventLeaseInput,
  FailWebhookEventLeaseResult,
  FencedOrderAssociationInput,
  FencedOrderAssociationResult,
  RecordOrderAssociationInput,
  WebhookAdminAuth,
  WebhookIdempotencyEventRecord,
  WebhookIdempotencyEventStatus,
} from "../security/webhooks/webhookTypes.js";
import {
  sanitizeSupabaseAdminError,
  SupabaseAdminConfigError,
} from "./supabaseAdmin.js";
import type { SupabaseServerAuthGateway } from "./supabaseAuth.js";
import { PDI_DEFAULT_COUNTRIES, type PdiCountryConfig } from "../pdi/data/pdiGeoData.js";

/** UUID immuable du Super Admin principal (protection absolue contre toute altération). */
export const PROTECTED_PRIMARY_SUPER_ADMIN_UUID =
  "7243efe7-113d-45f2-8f2e-044799b25ff0" as const;

export const PDI_STORAGE_BUCKET = "pdi-project-files" as const;
export const PDI_MAX_UPLOAD_BYTES = 52_428_800; // 50 MB

export const PDI_ALLOWED_STORAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  "application/json",
  "application/pdf",
  "application/zip",
  "application/dxf",
  "application/octet-stream",
  "application/vnd.google-earth.kml+xml",
  "application/vnd.google-earth.kmz",
  "text/plain",
  "text/csv",
  "image/png",
  "image/jpeg",
  "image/svg+xml",
  "image/webp",
]);

export const PDI_ALLOWED_STORAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".json",
  ".pdf",
  ".zip",
  ".dxf",
  ".dwg",
  ".pcf",
  ".iso",
  ".stp",
  ".step",
  ".igs",
  ".iges",
  ".ifc",
  ".kml",
  ".kmz",
  ".txt",
  ".csv",
  ".png",
  ".jpg",
  ".jpeg",
  ".svg",
  ".webp",
]);

export const PDI_FORBIDDEN_EXECUTABLE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".msi",
  ".apk",
  ".bat",
  ".cmd",
  ".sh",
  ".bash",
  ".ps1",
  ".vbs",
  ".vbe",
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".html",
  ".htm",
  ".xhtml",
  ".shtml",
  ".php",
  ".phtml",
  ".py",
  ".rb",
  ".pl",
  ".jar",
  ".war",
  ".com",
  ".scr",
  ".pif",
  ".hta",
  ".cpl",
  ".reg",
  ".inf",
  ".scf",
  ".lnk",
  ".jsp",
  ".asp",
  ".aspx",
  ".cgi",
  ".wasm",
]);

/**
 * Correspondance stricte entre chaque type MIME autorisé et les seules extensions autorisées pour ce MIME.
 * `application/octet-stream` est strictement restreint aux formats CAO/piping/géospatiaux dépourvus de MIME navigateur universel.
 */
export const PDI_MIME_TO_ALLOWED_EXTENSIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  "application/json": new Set([".json"]),
  "application/pdf": new Set([".pdf"]),
  "application/zip": new Set([".zip", ".kmz"]),
  "application/dxf": new Set([".dxf"]),
  "application/vnd.google-earth.kml+xml": new Set([".kml"]),
  "application/vnd.google-earth.kmz": new Set([".kmz"]),
  "text/plain": new Set([
    ".txt",
    ".dxf",
    ".pcf",
    ".iso",
    ".stp",
    ".step",
    ".igs",
    ".iges",
    ".ifc",
  ]),
  "text/csv": new Set([".csv"]),
  "image/png": new Set([".png"]),
  "image/jpeg": new Set([".jpg", ".jpeg"]),
  "image/svg+xml": new Set([".svg"]),
  "image/webp": new Set([".webp"]),
  "application/octet-stream": new Set([
    ".dxf",
    ".dwg",
    ".pcf",
    ".iso",
    ".stp",
    ".step",
    ".igs",
    ".iges",
    ".ifc",
    ".kmz",
  ]),
};

export function extractNormalizedFileExtension(fileName: string): string {
  const trimmed = String(fileName ?? "").trim();
  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === trimmed.length - 1) {
    return "";
  }
  return trimmed.slice(lastDot).toLowerCase();
}

/**
 * Inspecte tous les segments séparés par `.` d'un nom de fichier pour détecter et bloquer
 * toute double extension ou extension intermédiaire dangereuse (ex: `doc.exe.json`, `script.js.pdf`).
 */
export function assertNoForbiddenIntermediateOrFinalExtensions(fileName: string): string {
  const trimmed = String(fileName ?? "").trim();
  if (!trimmed || trimmed.startsWith(".") || trimmed.endsWith(".") || trimmed.includes("..")) {
    throw new Error("Invalid file name: missing extension or leading/trailing dot.");
  }

  const segments = trimmed.split(".");
  if (segments.length < 2 || segments.some((seg) => seg.trim().length === 0)) {
    throw new Error("Invalid file name: a valid file extension is required.");
  }

  for (let i = 1; i < segments.length; i++) {
    const extCandidate = `.${segments[i].toLowerCase()}`;
    if (PDI_FORBIDDEN_EXECUTABLE_EXTENSIONS.has(extCandidate)) {
      throw new Error(
        `Invalid file name: forbidden executable or script extension '${extCandidate}' detected in '${trimmed}'.`
      );
    }
  }

  const finalExt = `.${segments[segments.length - 1].toLowerCase()}`;
  if (!PDI_ALLOWED_STORAGE_EXTENSIONS.has(finalExt)) {
    throw new Error(
      `Invalid file name extension '${finalExt}'. Extension is not in the engineering allowlist.`
    );
  }
  return finalExt;
}

/**
 * Vérifie la cohérence stricte entre l'extension finale, le type MIME déclaré et la signature réelle (magic bytes / structure) du contenu.
 */
export function validateUploadedFileContentAndMime(
  buffer: Buffer,
  mimeType: string,
  fileExt: string
): void {
  const normalizedMime = String(mimeType ?? "").trim().toLowerCase();
  if (!normalizedMime || !PDI_ALLOWED_STORAGE_MIME_TYPES.has(normalizedMime)) {
    throw new Error(`Unsupported MIME type '${normalizedMime || "(empty)"}' for project file storage.`);
  }

  const allowedExtsForMime = PDI_MIME_TO_ALLOWED_EXTENSIONS[normalizedMime];
  if (!allowedExtsForMime || !allowedExtsForMime.has(fileExt)) {
    throw new Error(
      `Unsupported MIME type '${normalizedMime}' for file extension '${fileExt}': MIME and extension mismatch.`
    );
  }

  // 1. Garde-fou universel contre les binaires exécutables (PE/MZ, ELF, Mach-O, Wasm) et scripts shebang (#!)
  if (buffer.byteLength >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) {
    throw new Error("Unsupported MIME type or content: Windows PE/MZ executable content is strictly forbidden.");
  }
  if (
    buffer.byteLength >= 4 &&
    buffer[0] === 0x7f &&
    buffer[1] === 0x45 &&
    buffer[2] === 0x4c &&
    buffer[3] === 0x46
  ) {
    throw new Error("Unsupported MIME type or content: ELF executable binary content is strictly forbidden.");
  }
  if (
    buffer.byteLength >= 4 &&
    buffer[0] === 0x00 &&
    buffer[1] === 0x61 &&
    buffer[2] === 0x73 &&
    buffer[3] === 0x6d
  ) {
    throw new Error("Unsupported MIME type or content: WebAssembly binary content is strictly forbidden.");
  }
  if (buffer.byteLength >= 4) {
    const magic32 = buffer.readUInt32BE(0);
    if (
      magic32 === 0xfeedface ||
      magic32 === 0xfeedfacf ||
      magic32 === 0xcefaedfe ||
      magic32 === 0xcffaedfe
    ) {
      throw new Error("Unsupported MIME type or content: Mach-O executable binary content is strictly forbidden.");
    }
  }
  if (buffer.byteLength >= 2 && buffer[0] === 0x23 && buffer[1] === 0x21) {
    throw new Error("Unsupported MIME type or content: shell script shebang (#!) content is strictly forbidden.");
  }

  const headSample = buffer.subarray(0, Math.min(buffer.byteLength, 4096)).toString("utf8");
  const trimmedHeadLower = headSample.trimStart().toLowerCase();
  if (
    trimmedHeadLower.startsWith("<!doctype html") ||
    trimmedHeadLower.startsWith("<html") ||
    trimmedHeadLower.startsWith("<script") ||
    trimmedHeadLower.startsWith("<?php")
  ) {
    throw new Error("Unsupported MIME type or content: active HTML/JS/PHP content is strictly forbidden.");
  }

  // 2. Validation structurelle et magic-bytes par format
  if (fileExt === ".pdf" || normalizedMime === "application/pdf") {
    if (!headSample.trimStart().startsWith("%PDF-")) {
      throw new Error("Unsupported MIME type or content: file content does not match PDF signature (%PDF-).");
    }
    return;
  }

  if (fileExt === ".png" || normalizedMime === "image/png") {
    const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (
      buffer.byteLength < 8 ||
      !pngSig.every((byte, idx) => buffer[idx] === byte)
    ) {
      throw new Error("Unsupported MIME type or content: file content does not match PNG signature.");
    }
    return;
  }

  if (fileExt === ".jpg" || fileExt === ".jpeg" || normalizedMime === "image/jpeg") {
    if (
      buffer.byteLength < 3 ||
      buffer[0] !== 0xff ||
      buffer[1] !== 0xd8 ||
      buffer[2] !== 0xff
    ) {
      throw new Error("Unsupported MIME type or content: file content does not match JPEG signature.");
    }
    return;
  }

  if (fileExt === ".webp" || normalizedMime === "image/webp") {
    if (
      buffer.byteLength < 12 ||
      buffer.subarray(0, 4).toString("ascii") !== "RIFF" ||
      buffer.subarray(8, 12).toString("ascii") !== "WEBP"
    ) {
      throw new Error("Unsupported MIME type or content: file content does not match WEBP (RIFF/WEBP) signature.");
    }
    return;
  }

  if (
    fileExt === ".zip" ||
    fileExt === ".kmz" ||
    normalizedMime === "application/zip" ||
    normalizedMime === "application/vnd.google-earth.kmz"
  ) {
    const isPkZip =
      buffer.byteLength >= 4 &&
      buffer[0] === 0x50 &&
      buffer[1] === 0x4b &&
      ((buffer[2] === 0x03 && buffer[3] === 0x04) ||
        (buffer[2] === 0x05 && buffer[3] === 0x06) ||
        (buffer[2] === 0x07 && buffer[3] === 0x08));
    if (!isPkZip) {
      throw new Error("Unsupported MIME type or content: file content does not match ZIP/KMZ (PK) archive signature.");
    }
    return;
  }

  if (fileExt === ".json" || normalizedMime === "application/json") {
    if (buffer.includes(0x00)) {
      throw new Error("Unsupported MIME type or content: JSON file must not contain binary NUL bytes.");
    }
    try {
      const parsed = JSON.parse(buffer.toString("utf8"));
      if (parsed === null || typeof parsed !== "object") {
        throw new Error("JSON root must be an object or array.");
      }
    } catch {
      throw new Error("Unsupported MIME type or content: invalid JSON payload.");
    }
    return;
  }

  if (fileExt === ".svg" || normalizedMime === "image/svg+xml") {
    const fullSvgLower = buffer.toString("utf8").toLowerCase();
    if (!fullSvgLower.includes("<svg")) {
      throw new Error("Unsupported MIME type or content: SVG file must contain an <svg> root element.");
    }
    if (
      fullSvgLower.includes("<script") ||
      fullSvgLower.includes("<iframe") ||
      fullSvgLower.includes("<object") ||
      fullSvgLower.includes("<embed") ||
      fullSvgLower.includes("<foreignobject") ||
      fullSvgLower.includes("javascript:") ||
      fullSvgLower.includes("vbscript:") ||
      fullSvgLower.includes("data:text/html") ||
      fullSvgLower.includes("<!entity") ||
      fullSvgLower.includes("<xi:include") ||
      fullSvgLower.includes("xmlns:xi=") ||
      /<!doctype\b[^>]*(?:\bsystem\b|\bpublic\b|\[)/i.test(fullSvgLower) ||
      /<use\b[^>]*\b(?:xlink:)?href\s*=\s*["']\s*(?:https?:|\/\/|data:)/i.test(fullSvgLower) ||
      /\bon[a-z]+\s*=/.test(fullSvgLower)
    ) {
      throw new Error(
        "Unsupported MIME type or content: active scripts, event handlers, external references, XInclude, or XXE/DTD entities are forbidden in SVG."
      );
    }
    return;
  }

  if (fileExt === ".kml" || normalizedMime === "application/vnd.google-earth.kml+xml") {
    const fullKmlLower = buffer.toString("utf8").toLowerCase();
    if (!fullKmlLower.includes("<kml")) {
      throw new Error("Unsupported MIME type or content: KML file must contain a <kml> element.");
    }
    if (
      fullKmlLower.includes("<script") ||
      fullKmlLower.includes("<iframe") ||
      fullKmlLower.includes("<object") ||
      fullKmlLower.includes("<embed") ||
      fullKmlLower.includes("javascript:") ||
      fullKmlLower.includes("vbscript:") ||
      fullKmlLower.includes("data:text/html") ||
      fullKmlLower.includes("<!entity") ||
      fullKmlLower.includes("<xi:include") ||
      fullKmlLower.includes("xmlns:xi=") ||
      /<!doctype\b[^>]*(?:\bsystem\b|\bpublic\b|\[)/i.test(fullKmlLower) ||
      /\bon[a-z]+\s*=/.test(fullKmlLower)
    ) {
      throw new Error(
        "Unsupported MIME type or content: scripts, event handlers, XInclude, or XXE/DTD entities are forbidden in KML."
      );
    }
    return;
  }

  // Note de périmètre sécurité CAD : l'inspection d'en-tête / signature ci-dessous vérifie la
  // conformité structurelle de premier niveau (magic bytes AutoCAD AC10xx, absence d'octets NUL
  // dans les formats CAD ASCII, présence de marqueurs de section DXF). Elle ne prétend pas
  // garantir l'innocuité sémantique complète d'un fichier CAD vis-à-vis d'un parseur CAO tiers.
  if (fileExt === ".dwg") {
    const dwgMagic = buffer.subarray(0, Math.min(buffer.byteLength, 6)).toString("ascii");
    if (!/^AC10[0-9]{2}$/.test(dwgMagic)) {
      throw new Error("Unsupported MIME type or content: DWG file must start with a valid AutoCAD 'AC10xx' header.");
    }
    return;
  }

  if (fileExt === ".dxf") {
    const isBinaryDxf = headSample.startsWith("AutoCAD Binary DXF");
    if (!isBinaryDxf) {
      if (buffer.includes(0x00)) {
        throw new Error("Unsupported MIME type or content: ASCII DXF file must not contain binary NUL bytes.");
      }
      // Fenêtre d'inspection étendue à 64 Ko pour supporter les fichiers DXF commençant par de longs commentaires (groupe 999)
      const dxfSample = buffer.subarray(0, Math.min(buffer.byteLength, 65536)).toString("utf8");
      if (!/\b(SECTION|HEADER|ENTITIES|TABLES|BLOCKS|EOF)\b/i.test(dxfSample)) {
        throw new Error("Unsupported MIME type or content: DXF file does not contain valid DXF section markers.");
      }
    }
    return;
  }

  // Formats texte / ingénierie ASCII (.txt, .csv, .pcf, .iso, .stp, .step, .igs, .iges, .ifc)
  if (buffer.includes(0x00)) {
    throw new Error(
      `Unsupported MIME type or content: text/CAD file (${fileExt}) contains unexpected binary NUL bytes.`
    );
  }
}

export type ServerDatabaseErrorCode =
  | "server/supabase-unconfigured"
  | "server/supabase-database-unavailable";

export class ServerDatabaseUnavailableError extends Error {
  public readonly code: ServerDatabaseErrorCode;
  public readonly httpStatus = 503 as const;

  constructor(code: ServerDatabaseErrorCode, message: string) {
    super(message);
    this.name = "ServerDatabaseUnavailableError";
    this.code = code;
  }
}

export function classifyServerDatabaseError(
  error: unknown
): { code: ServerDatabaseErrorCode; httpStatus: 503; message: string } | null {
  if (error instanceof ServerDatabaseUnavailableError) {
    return {
      code: error.code,
      httpStatus: 503,
      message: error.message,
    };
  }
  if (error instanceof SupabaseAdminConfigError) {
    return {
      code: "server/supabase-unconfigured",
      httpStatus: 503,
      message:
        "Service Unavailable: Supabase server configuration (SUPABASE_URL / SUPABASE_SECRET_KEY) is missing or invalid.",
    };
  }
  const msg =
    error instanceof Error
      ? error.message
      : typeof error === "object" && error !== null && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : String(error ?? "");

  if (
    /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|network error|socket hang up|service unavailable|SUPABASE_SECRET_KEY|SUPABASE_URL/i.test(
      msg
    )
  ) {
    return {
      code: "server/supabase-database-unavailable",
      httpStatus: 503,
      message:
        "Service Unavailable: Supabase database backend is temporarily unreachable.",
    };
  }
  return null;
}

function mapPaymentRowToPendingOrder(row: Record<string, unknown>): AuthoritativePendingOrder {
  const orderId = String(row.order_id ?? row.orderId ?? row.id ?? "");
  const userId = String(row.user_id ?? row.userId ?? row.userUid ?? "");
  const metadata =
    row.provider_metadata && typeof row.provider_metadata === "object"
      ? (row.provider_metadata as Record<string, unknown>)
      : {};
  const provider = (row.provider === "slickpay_baridimob"
    ? "slickpay_baridimob"
    : "paddle") as PdiPaymentProvider;
  const plan = (typeof row.plan === "string" ? row.plan : "basic") as PdiAccountType;
  const billingCycle = (row.billing_cycle === "monthly"
    ? "monthly"
    : "yearly") as PdiSubscriptionPlan;
  const currency = (
    row.currency === "DZD" || row.currency === "USD" ? row.currency : "EUR"
  ) as "DZD" | "EUR" | "USD";

  return {
    id: orderId,
    orderId,
    userId,
    userUid: userId,
    userEmail: String(row.user_email ?? ""),
    userName: typeof row.user_name === "string" ? row.user_name : "",
    company: typeof row.company === "string" ? row.company : "",
    country: typeof row.country === "string" ? row.country : "",
    countryCode: typeof row.country_code === "string" ? row.country_code : "FR",
    city: typeof row.city === "string" ? row.city : "",
    plan,
    accountType: plan,
    billingCycle,
    amount: Number(row.amount ?? 0),
    currency,
    provider,
    status: (row.status === "completed" ||
    row.status === "failed" ||
    row.status === "refunded"
      ? row.status
      : "pending") as AuthoritativePendingOrder["status"],
    associationStatus:
      row.association_status === "associated" ? "associated" : "unassociated",
    ...(typeof row.provider_transaction_id === "string" && row.provider_transaction_id
      ? { providerTransactionId: row.provider_transaction_id }
      : {}),
    ...(typeof row.last_event_id === "string" && row.last_event_id
      ? { lastEventId: row.last_event_id }
      : {}),
    ...(typeof row.last_event_type === "string" && row.last_event_type
      ? { lastEventType: row.last_event_type }
      : {}),
    ...(typeof row.associated_at === "string" && row.associated_at
      ? { associatedAt: row.associated_at }
      : {}),
    ...(provider === "paddle" &&
    (typeof metadata.checkoutId === "string" || typeof row.provider_transaction_id === "string")
      ? {
          paddleDetails: {
            checkoutId: typeof metadata.checkoutId === "string" ? metadata.checkoutId : "",
            ...(typeof row.provider_transaction_id === "string"
              ? { paddleOrderId: row.provider_transaction_id }
              : {}),
            ...(typeof metadata.customerEmail === "string"
              ? { customerEmail: metadata.customerEmail }
              : {}),
          },
        }
      : {}),
    createdAt:
      typeof row.created_at === "string" ? row.created_at : new Date().toISOString(),
    updatedAt:
      typeof row.updated_at === "string" ? row.updated_at : new Date().toISOString(),
  };
}

function mapWebhookEventRowToRecord(
  row: Record<string, unknown>,
  fallbackProvider: "paddle",
  fallbackEventId: string
): WebhookIdempotencyEventRecord {
  const statusRaw = row.status;
  const status: WebhookIdempotencyEventStatus =
    statusRaw === "completed" || statusRaw === "failed" || statusRaw === "processing"
      ? statusRaw
      : "processing";
  return {
    provider: (row.provider === "paddle" ? "paddle" : fallbackProvider) as "paddle",
    eventId: typeof row.event_id === "string" ? row.event_id : fallbackEventId,
    eventType:
      typeof row.event_type === "string" ? row.event_type : "transaction.completed",
    status,
    attemptCount:
      typeof row.attempt_count === "number" && row.attempt_count >= 1
        ? Math.floor(row.attempt_count)
        : 1,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
    leaseExpiresAt: row.lease_expires_at ?? null,
    leaseToken: typeof row.lease_token === "string" ? row.lease_token : null,
    completedAt: row.completed_at ?? null,
    lastErrorCode: typeof row.last_error_code === "string" ? row.last_error_code : null,
  };
}

/**
 * Dépôt autoritatif des commandes de paiement sur `public.payments` (Supabase PostgreSQL).
 */
export function createSupabasePendingOrderRepository(
  adminClient: SupabaseClient,
  options: { nowMs?: () => number } = {}
): PendingOrderRepository {
  const nowMs = options.nowMs ?? (() => Date.now());

  return {
    async createPendingOrder(
      input: CreateAuthoritativePendingOrderInput
    ): Promise<AuthoritativePendingOrder> {
      const uid = typeof input.verifiedUserUid === "string" ? input.verifiedUserUid.trim() : "";
      if (!uid) {
        throw new Error(
          "Cannot create authoritative pending order without a verified Supabase userId."
        );
      }

      const email =
        typeof input.verifiedUserEmail === "string"
          ? input.verifiedUserEmail.trim().toLowerCase()
          : "";
      if (!email) {
        throw new Error(
          "Cannot create authoritative pending order without a verified userEmail."
        );
      }

      if (input.provider !== "paddle" && input.provider !== "slickpay_baridimob") {
        throw new Error(`Unsupported payment provider: ${String(input.provider)}`);
      }

      const orderId = generateAuthoritativeOrderId(input.provider);
      const nowIso = new Date(nowMs()).toISOString();

      const insertRow = {
        order_id: orderId,
        user_id: uid,
        user_email: email,
        user_name: (input.userName || email.split("@")[0] || "Client PD&I").trim(),
        company: input.company ? input.company.trim() : "",
        country:
          input.country ||
          (input.provider === "slickpay_baridimob" ? "Algérie" : "International"),
        country_code: (
          input.countryCode || (input.provider === "slickpay_baridimob" ? "DZ" : "FR")
        ).toUpperCase(),
        city: input.city || "",
        plan: input.plan,
        billing_cycle: input.billingCycle,
        amount: input.amount,
        currency: input.currency,
        provider: input.provider,
        status: "pending",
        association_status: "unassociated",
        provider_transaction_id: input.expectedProviderTransactionId?.trim() || null,
        provider_metadata: {},
        created_at: nowIso,
        updated_at: nowIso,
      };

      const { data, error } = await adminClient
        .from("payments")
        .insert(insertRow)
        .select("*")
        .single();

      if (error || !data) {
        throw new Error(
          `Supabase payments.insert failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }

      return mapPaymentRowToPendingOrder(data as Record<string, unknown>);
    },

    async getOrderById(orderId: string): Promise<AuthoritativePendingOrder | null> {
      const trimmedId = typeof orderId === "string" ? orderId.trim() : "";
      if (!trimmedId) return null;

      const { data, error } = await adminClient
        .from("payments")
        .select("*")
        .eq("order_id", trimmedId)
        .maybeSingle();

      if (error) {
        throw new Error(
          `Supabase payments.select(order_id) failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }
      if (!data) return null;
      return mapPaymentRowToPendingOrder(data as Record<string, unknown>);
    },

    async findOrderByProviderTransactionId(
      provider: PdiPaymentProvider,
      providerTransactionId: string
    ): Promise<AuthoritativePendingOrder | null> {
      const trimmedTxId =
        typeof providerTransactionId === "string" ? providerTransactionId.trim() : "";
      if (!trimmedTxId) return null;

      const { data, error } = await adminClient
        .from("payments")
        .select("*")
        .eq("provider", provider)
        .eq("provider_transaction_id", trimmedTxId)
        .maybeSingle();

      if (error) {
        throw new Error(
          `Supabase payments.select(provider_transaction_id) failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }
      if (!data) return null;
      return mapPaymentRowToPendingOrder(data as Record<string, unknown>);
    },

    async associateOrderWithLeaseFencing(
      input: FencedOrderAssociationInput
    ): Promise<FencedOrderAssociationResult> {
      const documentId = deriveWebhookEventDocumentId(input.provider, input.eventId);
      const metadata: Record<string, unknown> = {};
      if (input.checkoutId) metadata.checkoutId = input.checkoutId;
      if (input.webhookCustomerEmail) {
        metadata.customerEmail = input.webhookCustomerEmail.toLowerCase();
      }

      const { data, error } = await adminClient.rpc("associate_paddle_order_atomic", {
        p_document_id: documentId,
        p_provider: input.provider,
        p_event_id: input.eventId,
        p_lease_token: input.leaseToken ?? null,
        p_order_id: input.orderId,
        p_user_id: input.userUid,
        p_provider_transaction_id: input.providerTransactionId,
        p_event_type: input.eventType,
        p_custom_data_user_uid: input.customDataUserUid ?? null,
        p_metadata: metadata,
      });

      if (error) {
        throw new Error(
          `Supabase RPC associate_paddle_order_atomic failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }

      const payload = (data ?? {}) as Record<string, unknown>;
      if (payload.ok !== true) {
        return {
          ok: false,
          statusCode: (Number(payload.statusCode) || 409) as 400 | 403 | 404 | 409 | 422,
          code: String(payload.code || "LEASE_CONFLICT") as any,
          error: String(payload.error || "Order association rejected by PostgreSQL transaction."),
        };
      }

      return {
        ok: true,
        statusCode: 200,
        alreadyAssociatedForSameEvent: Boolean(payload.alreadyAssociatedForSameEvent),
        order: mapPaymentRowToPendingOrder((payload.order ?? {}) as Record<string, unknown>),
      };
    },

    async recordOrderTransactionAssociation(
      input: RecordOrderAssociationInput
    ): Promise<AuthoritativePendingOrder> {
      const res = await this.associateOrderWithLeaseFencing({
        provider: input.provider,
        eventId: input.eventId,
        leaseToken: input.leaseToken,
        orderId: input.orderId,
        userUid: input.userUid,
        providerTransactionId: input.providerTransactionId,
        eventType: input.eventType,
        customDataUserUid: input.customDataUserUid,
        checkoutId: input.checkoutId,
        webhookCustomerEmail: input.webhookCustomerEmail,
        associatedAt: input.associatedAt,
        nowMs: input.nowMs ?? nowMs,
      });

      if (res.ok === false) {
        const err: Error & { code?: string; statusCode?: number } = new Error(res.error);
        err.code = res.code;
        err.statusCode = res.statusCode;
        throw err;
      }
      return res.order;
    },
  };
}

/**
 * Dépôt durable et atomique d'idempotence webhook sur `public.payment_webhook_events` (Supabase PostgreSQL).
 */
export function createSupabaseWebhookIdempotencyRepository(
  adminClient: SupabaseClient,
  options: {
    nowMs?: () => number;
    defaultLeaseDurationMs?: number;
    generateLeaseToken?: () => string;
  } = {}
): WebhookIdempotencyRepository {
  const nowMs = options.nowMs ?? (() => Date.now());
  const defaultLeaseDurationMs =
    options.defaultLeaseDurationMs && options.defaultLeaseDurationMs > 0
      ? options.defaultLeaseDurationMs
      : DEFAULT_WEBHOOK_LEASE_DURATION_MS;
  const generateToken = options.generateLeaseToken ?? generateSecureLeaseToken;

  return {
    deriveDocumentId(provider: "paddle", eventId: string): string {
      return deriveWebhookEventDocumentId(provider, eventId);
    },

    getNowMs(): number {
      return nowMs();
    },

    async acquireEventLease(
      input: AcquireWebhookEventLeaseInput
    ): Promise<AcquireWebhookEventLeaseResult> {
      const eventId = typeof input.eventId === "string" ? input.eventId.trim() : "";
      const eventType = typeof input.eventType === "string" ? input.eventType.trim() : "";
      if (input.provider !== "paddle" || !eventId || !eventType) {
        throw new Error(
          "Valid provider, eventId, and eventType are required to acquire a webhook lease."
        );
      }

      const documentId = deriveWebhookEventDocumentId(input.provider, eventId);
      const leaseToken = generateToken();
      const leaseDurationMs =
        typeof input.leaseDurationMs === "number" && input.leaseDurationMs > 0
          ? input.leaseDurationMs
          : defaultLeaseDurationMs;

      const { data, error } = await adminClient.rpc("acquire_webhook_event_lease", {
        p_document_id: documentId,
        p_provider: input.provider,
        p_event_id: eventId,
        p_event_type: eventType,
        p_lease_token: leaseToken,
        p_lease_duration_ms: leaseDurationMs,
      });

      if (error || !data) {
        throw new Error(
          `Supabase RPC acquire_webhook_event_lease failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }

      const payload = data as Record<string, unknown>;
      const record = mapWebhookEventRowToRecord(
        (payload.record ?? {}) as Record<string, unknown>,
        "paddle",
        eventId
      );

      if (payload.outcome === "already_processed") {
        return {
          outcome: "already_processed",
          documentId: String(payload.documentId ?? documentId),
          record,
        };
      }
      if (payload.outcome === "in_progress") {
        return {
          outcome: "in_progress",
          documentId: String(payload.documentId ?? documentId),
          record,
        };
      }

      return {
        outcome: "acquired",
        documentId: String(payload.documentId ?? documentId),
        leaseToken: String(payload.leaseToken ?? leaseToken),
        attemptCount: Number(payload.attemptCount ?? record.attemptCount),
        record,
      };
    },

    async completeEventLease(
      input: CompleteWebhookEventLeaseInput
    ): Promise<CompleteWebhookEventLeaseResult> {
      const documentId = deriveWebhookEventDocumentId(input.provider, input.eventId);
      const { data, error } = await adminClient.rpc("complete_webhook_event_lease", {
        p_document_id: documentId,
        p_lease_token: input.leaseToken,
      });

      if (error || !data) {
        throw new Error(
          `Supabase RPC complete_webhook_event_lease failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }

      const payload = data as Record<string, unknown>;
      if (payload.ok !== true) {
        return {
          ok: false,
          code: payload.code === "EVENT_NOT_FOUND" ? "EVENT_NOT_FOUND" : "LEASE_CONFLICT",
          error: String(payload.error || "Webhook lease completion conflict."),
        };
      }

      return {
        ok: true,
        documentId: String(payload.documentId ?? documentId),
        record: mapWebhookEventRowToRecord(
          (payload.record ?? {}) as Record<string, unknown>,
          "paddle",
          input.eventId
        ),
      };
    },

    async failEventLease(
      input: FailWebhookEventLeaseInput
    ): Promise<FailWebhookEventLeaseResult> {
      const documentId = deriveWebhookEventDocumentId(input.provider, input.eventId);
      const { data, error } = await adminClient.rpc("fail_webhook_event_lease", {
        p_document_id: documentId,
        p_lease_token: input.leaseToken,
        p_error_code: input.errorCode,
      });

      if (error || !data) {
        throw new Error(
          `Supabase RPC fail_webhook_event_lease failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }

      const payload = data as Record<string, unknown>;
      if (payload.ok !== true) {
        return {
          ok: false,
          code: payload.code === "EVENT_NOT_FOUND" ? "EVENT_NOT_FOUND" : "LEASE_CONFLICT",
          error: String(payload.error || "Webhook lease failure conflict."),
        };
      }

      return {
        ok: true,
        documentId: String(payload.documentId ?? documentId),
        record: mapWebhookEventRowToRecord(
          (payload.record ?? {}) as Record<string, unknown>,
          "paddle",
          input.eventId
        ),
      };
    },

    async getEventRecord(
      provider: "paddle",
      eventId: string
    ): Promise<WebhookIdempotencyEventRecord | null> {
      const cleanEventId = typeof eventId === "string" ? eventId.trim() : "";
      if (provider !== "paddle" || !cleanEventId) return null;
      const documentId = deriveWebhookEventDocumentId(provider, cleanEventId);

      const { data, error } = await adminClient
        .from("payment_webhook_events")
        .select("*")
        .eq("document_id", documentId)
        .maybeSingle();

      if (error) {
        throw new Error(
          `Supabase payment_webhook_events.select failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }
      if (!data) return null;
      return mapWebhookEventRowToRecord(data as Record<string, unknown>, provider, cleanEventId);
    },
  };
}

/**
 * Adaptateur d'identité webhook 100 % Supabase (`public.profiles` uniquement, zéro Firebase Auth).
 */
export function createSupabaseWebhookAuthAdapter(
  gateway: SupabaseServerAuthGateway
): WebhookAdminAuth {
  return {
    async getUser(uid: string) {
      const cleanUid = typeof uid === "string" ? uid.trim() : "";
      if (!cleanUid) return null;
      const profile = await gateway.findProfileByUserId(cleanUid);
      if (!profile || profile.id !== cleanUid) {
        return null;
      }
      return {
        uid: profile.id,
        email: profile.email,
        disabled: profile.status !== "active",
      };
    },
  };
}

/**
 * Service serveur Projets & Profil sur Supabase PostgreSQL (`public.projects` & `public.profiles`).
 */
export function createSupabaseProjectsService(adminClient: SupabaseClient) {
  return {
    async syncUserProfile(
      userId: string,
      email: string,
      displayName?: string,
      photoUrl?: string
    ) {
      const updatePayload: Record<string, unknown> = {
        last_login_at: new Date().toISOString(),
      };
      if (typeof displayName === "string" && displayName.trim().length > 0) {
        updatePayload.display_name = displayName.trim().slice(0, 120);
      }
      if (typeof photoUrl === "string" && photoUrl.trim().length > 0) {
        updatePayload.photo_url = photoUrl.trim().slice(0, 500);
      }

      const { data, error } = await adminClient
        .from("profiles")
        .update(updatePayload)
        .eq("id", userId)
        .select(
          "id, email, name, display_name, photo_url, role, status, account_type, subscription_plan, company, country, country_code, city, updated_at"
        )
        .maybeSingle();

      if (error) {
        throw new Error(
          `Supabase profiles.update failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }
      if (!data) {
        return {
          uid: userId,
          email,
          displayName: displayName ?? null,
          photoUrl: photoUrl ?? null,
        };
      }
      return data;
    },

    async getUserProjects(userId: string) {
      const { data, error } = await adminClient
        .from("projects")
        .select("*")
        .eq("owner_id", userId)
        .order("updated_at", { ascending: false });

      if (error) {
        throw new Error(
          `Supabase projects.select failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }
      return data ?? [];
    },

    async createOrUpdateProject(userId: string, payload: Record<string, any>) {
      const name =
        typeof payload?.name === "string" && payload.name.trim().length > 0
          ? payload.name.trim().slice(0, 200)
          : "Projet PD&I";
      const description =
        typeof payload?.description === "string" ? payload.description.slice(0, 2000) : null;
      const moduleName =
        typeof payload?.module === "string" && payload.module.trim().length > 0
          ? payload.module.trim().slice(0, 64)
          : "isometric";
      const validStatuses = new Set([
        "draft",
        "in_progress",
        "approved",
        "as_built",
        "archived",
        "published",
      ]);
      const status =
        typeof payload?.status === "string" && validStatuses.has(payload.status)
          ? payload.status
          : "draft";
      const dataJson =
        payload?.data && typeof payload.data === "object" ? payload.data : {};

      const existingId =
        typeof payload?.id === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.id)
          ? payload.id
          : null;

      if (existingId) {
        const { data, error } = await adminClient
          .from("projects")
          .update({
            name,
            description,
            module: moduleName,
            status,
            drive_file_id:
              typeof payload?.driveFileId === "string" ? payload.driveFileId : null,
            drive_folder_id:
              typeof payload?.driveFolderId === "string" ? payload.driveFolderId : null,
            drive_web_view_link:
              typeof payload?.driveWebViewLink === "string"
                ? payload.driveWebViewLink
                : null,
            data: dataJson,
            updated_at: new Date().toISOString(),
          })
          .eq("id", existingId)
          .eq("owner_id", userId)
          .select("*")
          .maybeSingle();

        if (error) {
          throw new Error(
            `Supabase projects.update failed: ${sanitizeSupabaseAdminError(error)}`
          );
        }
        if (data) return data;
      }

      const { data, error } = await adminClient
        .from("projects")
        .insert({
          owner_id: userId,
          name,
          description,
          module: moduleName,
          status,
          drive_file_id:
            typeof payload?.driveFileId === "string" ? payload.driveFileId : null,
          drive_folder_id:
            typeof payload?.driveFolderId === "string" ? payload.driveFolderId : null,
          drive_web_view_link:
            typeof payload?.driveWebViewLink === "string"
              ? payload.driveWebViewLink
              : null,
          data: dataJson,
        })
        .select("*")
        .single();

      if (error) {
        throw new Error(
          `Supabase projects.insert failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }
      return data;
    },

    async deleteUserProject(userId: string, projectId: string) {
      const cleanId = String(projectId ?? "").trim();
      if (!cleanId) {
        throw new Error("Invalid project id");
      }
      const { error } = await adminClient
        .from("projects")
        .delete()
        .eq("id", cleanId)
        .eq("owner_id", userId);

      if (error) {
        throw new Error(
          `Supabase projects.delete failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }
      return true;
    },
  };
}

/**
 * Normalise et confine un chemin Supabase Storage sous `{userId}/{safeFileName}` (anti-path-traversal).
 */
export function buildSafeUserStoragePath(
  userId: string,
  fileName: string,
  projectId?: string
): { storagePath: string; safeFileName: string } {
  const cleanUserId = userId.trim();
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanUserId)
  ) {
    throw new Error("Invalid owner UUID for storage path.");
  }

  const rawName = typeof fileName === "string" ? fileName.trim() : "";
  if (!rawName || rawName.length > 140) {
    throw new Error("Invalid file name: must be between 1 and 140 characters.");
  }

  // Rejet des caractères de contrôle, NUL bytes, overrides bidirectionnels Unicode (RLO) et encodages URL suspects (%00, %2e, %2f, %5c)
  if (
    rawName.includes("..") ||
    rawName.includes("/") ||
    rawName.includes("\\") ||
    rawName.includes("\0") ||
    /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/.test(rawName) ||
    /%(?:00|2e|2f|5c)/i.test(rawName)
  ) {
    throw new Error("Invalid file name: path traversal, control, or encoded characters are forbidden.");
  }

  const safeFileName = rawName.replace(/[^A-Za-z0-9._-]/g, "_");
  if (
    !safeFileName ||
    safeFileName === "." ||
    safeFileName === ".." ||
    safeFileName.startsWith(".") ||
    safeFileName.endsWith(".") ||
    safeFileName.includes("..")
  ) {
    throw new Error("Invalid file name: leading, trailing, or consecutive dots are forbidden.");
  }

  // Vérifie qu'aucune extension intermédiaire dangereuse (ex: doc.exe.json, script.js.pdf) n'est présente
  const segments = safeFileName.split(".");
  for (let i = 1; i < segments.length; i++) {
    const segExt = `.${segments[i].toLowerCase()}`;
    if (PDI_FORBIDDEN_EXECUTABLE_EXTENSIONS.has(segExt)) {
      throw new Error(
        `Invalid file name: forbidden executable or script extension '${segExt}' in '${safeFileName}'.`
      );
    }
  }

  const cleanProject =
    typeof projectId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId.trim())
      ? projectId.trim()
      : "workspace";

  const uniquePrefix = crypto.randomBytes(6).toString("hex");
  const storagePath = `${cleanUserId}/${cleanProject}/${uniquePrefix}_${safeFileName}`;
  return { storagePath, safeFileName };
}

export class StorageAuthorizationError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "StorageAuthorizationError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

const UUID_V4_OR_GENERIC_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ResolvedProjectAccess {
  exists: boolean;
  allowed: boolean;
  canRead: boolean;
  canEdit: boolean;
  role: "owner" | "editor" | "viewer" | "super_admin" | null;
}

/**
 * Vérifie de manière autoritative côté serveur qu'un projet existe dans `public.projects`
 * et résout les droits de l'utilisateur authentifié (`owner`, `editor`, `viewer` via `public.project_members`, ou `super_admin`).
 * Ne révèle jamais l'existence d'un projet tiers dans les messages d'erreur renvoyés aux clients non autorisés.
 */
export async function resolveUserProjectAccess(
  adminClient: SupabaseClient,
  userId: string,
  projectId: string,
  isSuperAdmin: boolean = false
): Promise<ResolvedProjectAccess> {
  const cleanUserId = typeof userId === "string" ? userId.trim() : "";
  const cleanProjectId = typeof projectId === "string" ? projectId.trim() : "";

  if (
    !UUID_V4_OR_GENERIC_REGEX.test(cleanUserId) ||
    !UUID_V4_OR_GENERIC_REGEX.test(cleanProjectId)
  ) {
    return {
      exists: false,
      allowed: false,
      canRead: false,
      canEdit: false,
      role: null,
    };
  }

  const { data: project, error: projErr } = await adminClient
    .from("projects")
    .select("id, owner_id")
    .eq("id", cleanProjectId)
    .maybeSingle();

  if (projErr) {
    throw new Error(
      `Supabase projects.select failed: ${sanitizeSupabaseAdminError(projErr)}`
    );
  }

  if (!project || !project.id) {
    return {
      exists: false,
      allowed: false,
      canRead: false,
      canEdit: false,
      role: null,
    };
  }

  if (isSuperAdmin) {
    return {
      exists: true,
      allowed: true,
      canRead: true,
      canEdit: true,
      role: "super_admin",
    };
  }

  if (String(project.owner_id) === cleanUserId) {
    return {
      exists: true,
      allowed: true,
      canRead: true,
      canEdit: true,
      role: "owner",
    };
  }

  const { data: membership, error: memberErr } = await adminClient
    .from("project_members")
    .select("member_role")
    .eq("project_id", cleanProjectId)
    .eq("user_id", cleanUserId)
    .maybeSingle();

  if (memberErr) {
    throw new Error(
      `Supabase project_members.select failed: ${sanitizeSupabaseAdminError(memberErr)}`
    );
  }

  const memberRole = membership?.member_role;
  if (memberRole === "owner" || memberRole === "editor") {
    return {
      exists: true,
      allowed: true,
      canRead: true,
      canEdit: true,
      role: memberRole,
    };
  }

  if (memberRole === "viewer") {
    return {
      exists: true,
      allowed: true,
      canRead: true,
      canEdit: false,
      role: "viewer",
    };
  }

  return {
    exists: true,
    allowed: false,
    canRead: false,
    canEdit: false,
    role: null,
  };
}

/**
 * Service serveur Supabase Storage (`pdi-project-files` privé + `public.project_files`).
 * LOT P0-03 : Protection anti-IDOR stricte sur l'ensemble des opérations (`list`, `upload`, `signed-url`, `delete`).
 */
export function createSupabaseStorageService(adminClient: SupabaseClient) {
  return {
    async listUserFiles(
      userId: string,
      projectId?: string,
      isSuperAdmin: boolean = false
    ) {
      if (projectId && projectId.trim().length > 0) {
        const cleanProjectId = projectId.trim();
        const access = await resolveUserProjectAccess(
          adminClient,
          userId,
          cleanProjectId,
          isSuperAdmin
        );
        if (!access.canRead) {
          throw new StorageAuthorizationError(
            403,
            "storage/forbidden-project-access",
            "Forbidden: You do not have permission to access files for this project."
          );
        }

        const { data, error } = await adminClient
          .from("project_files")
          .select("*")
          .eq("project_id", cleanProjectId)
          .order("updated_at", { ascending: false })
          .limit(100);

        if (error) {
          throw new Error(
            `Supabase project_files.select failed: ${sanitizeSupabaseAdminError(error)}`
          );
        }
        return data ?? [];
      }

      const { data, error } = await adminClient
        .from("project_files")
        .select("*")
        .eq("owner_id", userId)
        .order("updated_at", { ascending: false })
        .limit(100);

      if (error) {
        throw new Error(
          `Supabase project_files.select failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }
      return data ?? [];
    },

    async uploadProjectFile(input: {
      userId: string;
      projectId: string;
      fileName: string;
      mimeType: string;
      contentBase64: string;
      isSuperAdmin?: boolean;
      requestedOwnerId?: string;
    }) {
      // Rejet strict si le client tente d'injecter un ownerId différent du JWT
      if (
        typeof input.requestedOwnerId === "string" &&
        input.requestedOwnerId.trim().length > 0 &&
        input.requestedOwnerId.trim() !== input.userId
      ) {
        throw new StorageAuthorizationError(
          403,
          "storage/forbidden-owner-override",
          "Forbidden: Client ownerId override is strictly prohibited."
        );
      }

      const cleanProjectId = typeof input.projectId === "string" ? input.projectId.trim() : "";
      const access = await resolveUserProjectAccess(
        adminClient,
        input.userId,
        cleanProjectId,
        Boolean(input.isSuperAdmin)
      );

      // Seuls owner, editor ou super_admin (sur un projet existant) peuvent téléverser un fichier
      if (!access.exists || !access.canEdit) {
        throw new StorageAuthorizationError(
          403,
          "storage/forbidden-project-access",
          "Forbidden: You do not have permission to upload files to this project."
        );
      }

      const mimeType = typeof input.mimeType === "string" ? input.mimeType.trim().toLowerCase() : "";
      if (!mimeType || !PDI_ALLOWED_STORAGE_MIME_TYPES.has(mimeType)) {
        throw new Error(`Unsupported MIME type '${mimeType || "(empty)"}' for project file storage.`);
      }

      const buffer = Buffer.from(input.contentBase64, "base64");
      if (buffer.byteLength === 0 || buffer.byteLength > PDI_MAX_UPLOAD_BYTES) {
        throw new Error("File size must be between 1 byte and 50 MB.");
      }

      const { storagePath, safeFileName } = buildSafeUserStoragePath(
        input.userId,
        input.fileName,
        cleanProjectId
      );
      const fileExt = assertNoForbiddenIntermediateOrFinalExtensions(safeFileName);
      validateUploadedFileContentAndMime(buffer, mimeType, fileExt);
      const checksumSha256 = crypto.createHash("sha256").update(buffer).digest("hex");

      const uploadRes = await adminClient.storage
        .from(PDI_STORAGE_BUCKET)
        .upload(storagePath, buffer, {
          contentType: mimeType,
          upsert: false,
        });

      if (uploadRes.error) {
        throw new Error(
          `Supabase Storage upload failed: ${sanitizeSupabaseAdminError(uploadRes.error)}`
        );
      }

      const { data, error } = await adminClient
        .from("project_files")
        .insert({
          project_id: cleanProjectId,
          owner_id: input.userId,
          file_kind: "storage_file",
          name: safeFileName,
          mime_type: mimeType,
          size_bytes: buffer.byteLength,
          storage_bucket: PDI_STORAGE_BUCKET,
          storage_path: storagePath,
          checksum_sha256: checksumSha256,
          status: "draft",
        })
        .select("*")
        .single();

      if (error) {
        // Rollback storage object if DB insert fails
        await adminClient.storage.from(PDI_STORAGE_BUCKET).remove([storagePath]);
        throw new Error(
          `Supabase project_files.insert failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }

      return data;
    },

    async createSignedDownloadUrl(
      userId: string,
      fileId: string,
      isSuperAdmin: boolean,
      expectedProjectId?: string
    ) {
      const { data, error } = await adminClient
        .from("project_files")
        .select("*")
        .eq("id", fileId)
        .maybeSingle();

      if (error) {
        throw new Error(
          `Supabase project_files lookup failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }
      if (!data || typeof data.storage_path !== "string" || !data.storage_path) {
        return null;
      }

      if (
        typeof expectedProjectId === "string" &&
        expectedProjectId.trim().length > 0 &&
        String(data.project_id) !== expectedProjectId.trim()
      ) {
        throw new StorageAuthorizationError(
          403,
          "storage/forbidden-file-access",
          "Forbidden: File does not belong to the specified project."
        );
      }

      let canDownload = isSuperAdmin || String(data.owner_id) === userId;
      if (!canDownload && typeof data.project_id === "string" && data.project_id) {
        const access = await resolveUserProjectAccess(
          adminClient,
          userId,
          String(data.project_id),
          isSuperAdmin
        );
        canDownload = access.canRead;
      }

      if (!canDownload) {
        throw new StorageAuthorizationError(
          403,
          "storage/forbidden-file-access",
          "Forbidden: You do not have permission to download this file."
        );
      }

      const signed = await adminClient.storage
        .from(String(data.storage_bucket || PDI_STORAGE_BUCKET))
        .createSignedUrl(data.storage_path, 300);

      if (signed.error || !signed.data?.signedUrl) {
        throw new Error(
          `Supabase signed URL failed: ${sanitizeSupabaseAdminError(signed.error)}`
        );
      }
      return {
        fileId: data.id,
        name: data.name,
        signedUrl: signed.data.signedUrl,
        expiresInSeconds: 300,
      };
    },

    async deleteProjectFile(
      userId: string,
      fileId: string,
      isSuperAdmin: boolean,
      expectedProjectId?: string
    ) {
      const { data, error } = await adminClient
        .from("project_files")
        .select("*")
        .eq("id", fileId)
        .maybeSingle();

      if (error) {
        throw new Error(
          `Supabase project_files lookup failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }
      if (!data) return false;

      if (
        typeof expectedProjectId === "string" &&
        expectedProjectId.trim().length > 0 &&
        String(data.project_id) !== expectedProjectId.trim()
      ) {
        throw new StorageAuthorizationError(
          403,
          "storage/forbidden-file-access",
          "Forbidden: File does not belong to the specified project."
        );
      }

      let canDelete = isSuperAdmin;
      if (!canDelete && typeof data.project_id === "string" && data.project_id) {
        const access = await resolveUserProjectAccess(
          adminClient,
          userId,
          String(data.project_id),
          isSuperAdmin
        );
        canDelete = access.canEdit;
      } else if (!canDelete && String(data.owner_id) === userId) {
        canDelete = true;
      }

      if (!canDelete) {
        throw new StorageAuthorizationError(
          403,
          "storage/forbidden-file-access",
          "Forbidden: You do not have permission to delete this file."
        );
      }

      if (typeof data.storage_path === "string" && data.storage_path) {
        await adminClient.storage
          .from(String(data.storage_bucket || PDI_STORAGE_BUCKET))
          .remove([data.storage_path]);
      }

      const { error: delError } = await adminClient
        .from("project_files")
        .delete()
        .eq("id", fileId);
      if (delError) {
        throw new Error(
          `Supabase project_files.delete failed: ${sanitizeSupabaseAdminError(delError)}`
        );
      }
      return true;
    },
  };
}

/**
 * Services métier Supabase (Gestion rôles, activation licences, inscription, partage diagrammes, feedback, pays).
 */
export function createSupabaseBusinessActionsService(adminClient: SupabaseClient) {
  async function rollbackCreatedAuthUserSafely(userId: string, reason: string) {
    try {
      const deleteFn = adminClient.auth?.admin?.deleteUser;
      if (typeof deleteFn === "function") {
        await deleteFn.call(adminClient.auth.admin, userId);
      }
    } catch (cleanupErr) {
      console.error(
        `[SupabaseRegistrationRollback] Failed to cleanup newly created Auth user (${reason}):`,
        sanitizeSupabaseAdminError(cleanupErr)
      );
    }
  }

  return {
    async setUserRole(input: {
      actorUserId: string;
      targetUserId: string;
      role: "super_admin" | "admin" | "client" | "guest" | "demo";
    }) {
      const targetUid = input.targetUserId.trim();

      // Protection absolue du Super Admin principal immuable
      if (
        targetUid === PROTECTED_PRIMARY_SUPER_ADMIN_UUID &&
        input.role !== "super_admin"
      ) {
        return {
          ok: false as const,
          statusCode: 403,
          code: "auth/protected-super-admin-immutable",
          error:
            "Le compte Super Administrateur principal est protégé et ne peut pas être rétrogradé.",
        };
      }

      if (input.actorUserId === targetUid && input.role !== "super_admin") {
        return {
          ok: false as const,
          statusCode: 400,
          code: "auth/self-demotion-forbidden",
          error:
            "Un super-administrateur ne peut pas rétrograder son propre compte via cette route.",
        };
      }

      const { data, error } = await adminClient
        .from("profiles")
        .update({
          role: input.role,
          updated_at: new Date().toISOString(),
        })
        .eq("id", targetUid)
        .select("id, email, role, status")
        .maybeSingle();

      if (error) {
        throw new Error(
          `Supabase profiles.update(role) failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }
      if (!data) {
        return {
          ok: false as const,
          statusCode: 404,
          code: "auth/profile-not-found",
          error: "Profil utilisateur cible introuvable dans Supabase.",
        };
      }

      await adminClient.from("audit_logs").insert({
        actor_user_id: input.actorUserId,
        target_user_id: targetUid,
        event_type: "admin_role_updated",
        resource_type: "profiles",
        resource_id: targetUid,
        severity: input.role === "super_admin" ? "critical" : "warning",
        metadata: { newRole: input.role },
      });

      return {
        ok: true as const,
        statusCode: 200,
        profile: data,
      };
    },

    async activateLicenseKey(input: {
      userId: string;
      userEmail: string;
      licenseCode: string;
    }) {
      const cleanCode = typeof input.licenseCode === "string" ? input.licenseCode.trim() : "";
      if (cleanCode.length < 6 || cleanCode.length > 64) {
        return {
          ok: false,
          statusCode: 400,
          code: "license/invalid-code",
          error: "Code de licence invalide (format compris entre 6 et 64 caractères requis).",
        };
      }

      const { data, error } = await adminClient.rpc("activate_license_key_atomic", {
        p_user_id: input.userId,
        p_user_email: input.userEmail,
        p_license_code: cleanCode,
      });

      if (error || !data) {
        throw new Error(
          `Supabase RPC activate_license_key_atomic failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }

      return data as {
        ok: boolean;
        statusCode: number;
        code?: string;
        error?: string;
        profile?: Record<string, unknown>;
        licenseKey?: Record<string, unknown>;
      };
    },

    async registerUserAccount(input: {
      email: string;
      password: string;
      name: string;
      company?: string;
      country?: string;
      countryCode?: string;
      city?: string;
      requestedPlan?: string;
      activationKey?: string;
    }) {
      const cleanEmail = input.email.trim().toLowerCase();
      const cleanName = input.name.trim().slice(0, 120) || "Utilisateur PD&I";
      const allowedPlans = new Set(["basic", "pro", "team", "enterprise"]);
      const requestedPlan =
        typeof input.requestedPlan === "string" && allowedPlans.has(input.requestedPlan)
          ? input.requestedPlan
          : "basic";
      const countryCode =
        typeof input.countryCode === "string" && /^[A-Za-z]{2}$/.test(input.countryCode.trim())
          ? input.countryCode.trim().toUpperCase()
          : "FR";

      const rawActivationKey =
        typeof input.activationKey === "string" ? input.activationKey.trim() : "";

      // Validation préliminaire stricte si une clé d'activation est fournie lors de l'inscription :
      // CORRECTION A-02 : La clé est vérifiée en LECTURE SEULE avant toute création de compte Auth,
      // et n'est JAMAIS consommée ni activée tant que l'adresse email n'a pas été confirmée (`email_confirmed_at IS NOT NULL`).
      if (rawActivationKey.length > 0) {
        if (rawActivationKey.length < 6 || rawActivationKey.length > 64) {
          return {
            ok: false as const,
            statusCode: 400,
            code: "license/invalid-code",
            error: "La clé de licence fournie est invalide (format 6 à 64 caractères requis).",
          };
        }

        const normalizedKey = rawActivationKey.toUpperCase();
        const licenseTable = adminClient.from("license_keys") as unknown as {
          select?: (cols: string) => {
            eq?: (col: string, val: string) => {
              maybeSingle?: () => Promise<{
                data: {
                  id?: string;
                  code?: string;
                  plan?: string;
                  status?: string;
                  assigned_to_email?: string | null;
                  expires_at?: string | null;
                } | null;
                error: unknown;
              }>;
            };
          };
        };

        if (typeof licenseTable?.select === "function") {
          const selectBuilder = licenseTable.select(
            "id, code, plan, status, assigned_to_email, expires_at"
          );
          if (typeof selectBuilder?.eq === "function") {
            const eqBuilder = selectBuilder.eq("code", normalizedKey);
            if (typeof eqBuilder?.maybeSingle === "function") {
              const { data: keyRow, error: keyErr } = await eqBuilder.maybeSingle();
              if (keyErr) {
                throw new Error(
                  `Supabase license_keys precheck failed: ${sanitizeSupabaseAdminError(keyErr)}`
                );
              }
              if (!keyRow) {
                return {
                  ok: false as const,
                  statusCode: 404,
                  code: "license/not-found",
                  error: "Clé de licence introuvable.",
                };
              }
              if (keyRow.status && keyRow.status !== "generated") {
                return {
                  ok: false as const,
                  statusCode: 409,
                  code: "license/already-used",
                  error: `Cette clé de licence n'est plus activable (statut: ${keyRow.status}).`,
                };
              }
              if (
                keyRow.expires_at &&
                Number.isFinite(Date.parse(keyRow.expires_at)) &&
                Date.parse(keyRow.expires_at) <= Date.now()
              ) {
                return {
                  ok: false as const,
                  statusCode: 410,
                  code: "license/expired",
                  error: "Cette clé de licence a expiré.",
                };
              }
              if (
                keyRow.assigned_to_email &&
                keyRow.assigned_to_email.trim().toLowerCase() !== cleanEmail
              ) {
                return {
                  ok: false as const,
                  statusCode: 403,
                  code: "license/email-mismatch",
                  error: "Cette clé de licence est assignée à une autre adresse email.",
                };
              }
            }
          }
        }
      }

      const createdAuth = await adminClient.auth.admin.createUser({
        email: cleanEmail,
        password: input.password,
        email_confirm: false,
      });

      if (createdAuth.error || !createdAuth.data?.user?.id) {
        return {
          ok: false as const,
          statusCode: 400,
          code: "auth/registration-failed",
          error: sanitizeSupabaseAdminError(
            createdAuth.error ?? "Impossible de créer le compte utilisateur Supabase."
          ),
        };
      }

      const newUserId = createdAuth.data.user.id;

      // Déclenchement explicite du flux d'envoi d'email de confirmation Supabase Auth.
      // Règle de sécurité : `admin.generateLink()` génère uniquement un lien en mémoire et N'ENVOIE PAS d'email.
      // `confirmationEmailDispatched` ne passe à `true` que si un mécanisme réel d'envoi (`auth.resend`) a confirmé la remise au fournisseur Auth/SMTP.
      let confirmationEmailDispatched = false;
      try {
        const authAny = adminClient.auth as unknown as {
          resend?: (params: { type: "signup"; email: string }) => Promise<{ error?: unknown }>;
        };
        if (typeof authAny?.resend === "function") {
          const resendRes = await authAny.resend({ type: "signup", email: cleanEmail });
          confirmationEmailDispatched = !resendRes?.error;
        }
      } catch (mailErr) {
        console.warn(
          "[SupabaseRegistration] Confirmation email dispatch warning:",
          sanitizeSupabaseAdminError(mailErr)
        );
      }

      const { data: profile, error: profileErr } = await adminClient
        .from("profiles")
        .upsert(
          {
            id: newUserId,
            email: cleanEmail,
            name: cleanName,
            display_name: cleanName,
            company: input.company?.trim() || null,
            country: input.country?.trim() || null,
            country_code: countryCode,
            city: input.city?.trim() || null,
            payment_gateway: countryCode === "DZ" ? "slickpay_baridimob" : "paddle",
            currency: countryCode === "DZ" ? "DZD" : "EUR",
            // Sécurité Zero-Trust : toute auto-inscription est STRICTEMENT `client` / `pending_activation`
            role: "client",
            account_type: requestedPlan,
            subscription_plan: "trial",
            status: "pending_activation",
          },
          { onConflict: "id" }
        )
        .select("*")
        .single();

      if (profileErr || !profile) {
        // Compensation atomique : suppression de l'utilisateur Auth nouvellement créé pour éviter tout compte orphelin
        await rollbackCreatedAuthUserSafely(newUserId, "profile_upsert_failed");
        return {
          ok: false as const,
          statusCode: 500,
          code: "server/profile-creation-failed",
          error: "Le profil utilisateur n'a pas pu être initialisé dans Supabase.",
        };
      }

      // CORRECTION A-02 : Aucune consommation ni activation de la clé de licence lors de l'inscription.
      // L'utilisateur nouvellement inscrit a `email_confirmed_at = NULL`. La clé validée reste au statut `generated`
      // et ne pourra être consommée via `POST /api/licenses/activate` qu'après confirmation effective de l'email.
      return {
        ok: true as const,
        statusCode: 201,
        profile,
        emailConfirmationRequired: true,
        confirmationEmailDispatched,
        licenseActivationDeferred: rawActivationKey.length > 0,
      };
    },

    async setInteractiveDiagramSharing(input: {
      actorUserId: string;
      isSuperAdmin: boolean;
      diagramId: string;
      isShared: boolean;
      projectId?: string | null;
    }) {
      const cleanDiagramId = typeof input.diagramId === "string" ? input.diagramId.trim() : "";
      if (!cleanDiagramId) {
        return {
          ok: false as const,
          statusCode: 400,
          code: "diagram/invalid-id",
          error: "Identifiant de diagramme manquant.",
        };
      }

      const { data: diagram, error: lookupErr } = await adminClient
        .from("interactive_diagrams")
        .select("id, owner_id, project_id, is_shared")
        .eq("id", cleanDiagramId)
        .maybeSingle();

      if (lookupErr) {
        throw new Error(
          `Supabase interactive_diagrams.select failed: ${sanitizeSupabaseAdminError(lookupErr)}`
        );
      }

      if (!diagram) {
        return {
          ok: false as const,
          statusCode: 404,
          code: "diagram/not-found",
          error: "Diagramme introuvable.",
        };
      }

      // Seul le propriétaire du diagramme ou un Super Admin peut modifier son état de partage
      if (!input.isSuperAdmin && String(diagram.owner_id) !== input.actorUserId) {
        return {
          ok: false as const,
          statusCode: 403,
          code: "diagram/forbidden-share",
          error: "Vous n'êtes pas autorisé à modifier le partage de ce diagramme.",
        };
      }

      const targetProjectId =
        input.projectId !== undefined
          ? typeof input.projectId === "string" && input.projectId.trim().length > 0
            ? input.projectId.trim()
            : null
          : typeof diagram.project_id === "string" && diagram.project_id.trim().length > 0
            ? diagram.project_id.trim()
            : null;

      // LOT P0-04 : Le partage doit être limité au projet / équipe autorisée (jamais global à tous les utilisateurs)
      if (input.isShared) {
        if (!targetProjectId) {
          return {
            ok: false as const,
            statusCode: 400,
            code: "diagram/project-required-for-share",
            error:
              "Le partage global est interdit : un projet cible valide doit être associé au diagramme pour le partager avec ses membres.",
          };
        }

        const projectAccess = await resolveUserProjectAccess(
          adminClient,
          input.actorUserId,
          targetProjectId,
          input.isSuperAdmin
        );
        if (!projectAccess.exists || !projectAccess.canEdit) {
          return {
            ok: false as const,
            statusCode: 403,
            code: "diagram/forbidden-project-share",
            error: "Vous n'avez pas les droits requis sur le projet cible pour y partager ce diagramme.",
          };
        }
      }

      const { data: updated, error: updateErr } = await adminClient
        .from("interactive_diagrams")
        .update({
          is_shared: Boolean(input.isShared),
          project_id: targetProjectId,
          updated_at: new Date().toISOString(),
        })
        .eq("id", cleanDiagramId)
        .select("*")
        .single();

      if (updateErr || !updated) {
        throw new Error(
          `Supabase interactive_diagrams.update(is_shared) failed: ${sanitizeSupabaseAdminError(updateErr)}`
        );
      }

      return {
        ok: true as const,
        statusCode: 200,
        diagram: updated,
      };
    },

    async submitFeedback(input: {
      userId: string;
      userEmail: string;
      userName?: string;
      category: string;
      rating: number;
      title: string;
      message: string;
    }) {
      const validCategories = new Set([
        "bug_report",
        "feature_request",
        "general_feedback",
        "satisfaction",
      ]);
      const category = validCategories.has(input.category)
        ? input.category
        : "general_feedback";
      const rating = Math.min(5, Math.max(1, Math.round(Number(input.rating) || 5)));

      const { data, error } = await adminClient
        .from("feedback")
        .insert({
          user_id: input.userId,
          user_email: input.userEmail,
          user_name: (input.userName || "Utilisateur PD&I").slice(0, 120),
          category,
          rating,
          title: input.title.trim().slice(0, 160),
          message: input.message.trim().slice(0, 4000),
          status: "new",
        })
        .select("*")
        .single();

      if (error) {
        throw new Error(
          `Supabase feedback.insert failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }
      return data;
    },

    async getPublicCountryRestrictions(): Promise<PdiCountryConfig[]> {
      const { data, error } = await adminClient
        .from("app_settings")
        .select("value")
        .eq("key", "country_restrictions")
        .eq("is_public", true)
        .maybeSingle();

      if (error || !data || !data.value) {
        return PDI_DEFAULT_COUNTRIES;
      }

      const raw = data.value as { countries?: PdiCountryConfig[] } | PdiCountryConfig[];
      if (Array.isArray(raw) && raw.length > 0) {
        return raw;
      }
      if (!Array.isArray(raw) && Array.isArray(raw.countries) && raw.countries.length > 0) {
        return raw.countries;
      }
      return PDI_DEFAULT_COUNTRIES;
    },
  };
}
