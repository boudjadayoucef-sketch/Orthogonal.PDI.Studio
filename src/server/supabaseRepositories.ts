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
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
import {
  hashLicenseCodeSha256,
  isRawLicenseHashInput,
  maskStoredLicenseCodeForDisplay,
  normalizeLicenseCodeForHash,
  toHashedLicenseStorageCode,
} from "./supabaseSuperAdminSa03Service.js";
import {
  evaluateCountryEligibility,
  getCanonicalCountryRestrictionsState,
  isCountryEligibilityFailure,
  SupabaseAdminSa04Error,
} from "./supabaseSuperAdminSa04Service.js";
import type { PdiCountryConfig } from "../pdi/data/pdiGeoData.js";

/** UUID immuable du Super Admin principal (protection absolue contre toute altération). */
export const PROTECTED_PRIMARY_SUPER_ADMIN_UUID =
  "7243efe7-113d-45f2-8f2e-044799b25ff0" as const;

export const PDI_STORAGE_BUCKET = "pdi-project-files" as const;
/** Capacité maximale du bucket Storage et cible Hostinger KVM 2 (50 MB = 52 428 800 octets). */
export const PDI_MAX_UPLOAD_BYTES = 52_428_800; // 50 MB
/** Limite effective MVP Vercel (3 MB = 3 145 728 octets) pour tenir compte du plafond Serverless 4.5 MB et du surcoût JSON/Base64 (~33.3 %). */
export const PDI_VERCEL_MVP_MAX_UPLOAD_BYTES = 3_145_728; // 3 MB
export const PDI_VERCEL_MVP_HTTP_BODY_LIMIT = "4352kb" as const; // 4.25 MB (< 4.5 MB Vercel limit)
/** Limite contrôlée de développement (5 MB = 5 242 880 octets — aucune élévation implicite à 50 MB). */
export const PDI_DEVELOPMENT_MAX_UPLOAD_BYTES = 5_242_880; // 5 MB
export const PDI_DEVELOPMENT_HTTP_BODY_LIMIT = "7mb" as const;
export const PDI_HOSTINGER_KVM2_DEFAULT_HTTP_BODY_LIMIT = "68mb" as const;
export const PDI_DEFAULT_UPLOAD_TIMEOUT_MS = 60_000;
export const PDI_VERCEL_MVP_DEFAULT_MAX_CONCURRENT_UPLOADS = 2;
export const PDI_DEVELOPMENT_DEFAULT_MAX_CONCURRENT_UPLOADS = 4;
export const PDI_HOSTINGER_KVM2_DEFAULT_MAX_CONCURRENT_UPLOADS = 4;
/** Plafond JSON.parse en mémoire (10 Mo) pour éviter tout déni de service V8 sur gros fichiers JSON. */
export const PDI_MAX_JSON_PARSE_BYTES = 10_485_760;

export type PdiUploadDeploymentTarget = "vercel_mvp" | "hostinger_kvm2" | "development";

export class UploadRuntimeConfigError extends Error {
  readonly statusCode = 500;
  readonly code = "storage/invalid-upload-config";

  constructor(message: string) {
    super(message);
    this.name = "UploadRuntimeConfigError";
  }
}

export interface PdiServerUploadRuntimeConfig {
  readonly deploymentTarget: PdiUploadDeploymentTarget;
  readonly explicitTargetConfigured: boolean;
  readonly maxUploadBytes: number;
  readonly maxUploadLabel: string;
  readonly httpBodyLimit: string;
  readonly reverseProxyMaxBodyBytes: number | null;
  readonly uploadTimeoutMs: number;
  readonly maxConcurrentUploads: number;
  readonly useDiskSpoolForStreams: boolean;
  readonly spoolDirectory: string | null;
  readonly preferredTransport: "json_base64" | "binary_stream";
}

function parseStrictPositiveIntEnv(
  raw: string | undefined,
  varName: string,
  min: number,
  max: number
): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new UploadRuntimeConfigError(
      `Invalid ${varName}='${trimmed}': must be a positive integer between ${min} and ${max}.`
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new UploadRuntimeConfigError(
      `Invalid ${varName}='${trimmed}': must be between ${min} and ${max}.`
    );
  }
  return parsed;
}

export function resolveUploadSpoolDirectory(
  env: Record<string, string | undefined> = process.env
): string {
  const configured = (env.PDI_UPLOAD_SPOOL_DIR ?? "").trim();
  if (!configured) {
    return path.resolve(os.tmpdir(), "orthogonal-pdi-upload-spool");
  }
  if (
    configured.includes("\0") ||
    configured.split(/[\\/]/).includes("..") ||
    configured === "/"
  ) {
    throw new UploadRuntimeConfigError(
      "Invalid PDI_UPLOAD_SPOOL_DIR: root directory, NUL bytes, or path traversal segments are forbidden."
    );
  }
  return path.resolve(configured);
}

/**
 * Résout et valide de manière stricte la configuration d'upload serveur selon 3 cibles explicites :
 * - `PDI_UPLOAD_TARGET=vercel_mvp` : 3 Mo max (3 145 728 octets), transport JSON/Base64, HTTP `4352kb` (< 4.5 Mo).
 * - `PDI_UPLOAD_TARGET=hostinger_kvm2` : jusqu'à 50 Mo (52 428 800 octets), flux binaire avec spool disque borné, timeout & reverse proxy configurables.
 * - `PDI_UPLOAD_TARGET=development` : environnement de test distinct (5 Mo max, aucune élévation implicite à 50 Mo).
 *
 * Garanties :
 * - Ne bascule JAMAIS automatiquement vers `hostinger_kvm2` ni 50 Mo simplement parce que `VERCEL` est absente.
 * - Refuse toute valeur `PDI_UPLOAD_TARGET` inconnue et toute combinaison contradictoire (ex: `VERCEL=1` + `hostinger_kvm2`,
 *   plafond supérieur à la cible, ou `PDI_MAX_UPLOAD_BYTES` supérieur à `PDI_UPLOAD_REVERSE_PROXY_MAX_BODY_BYTES`).
 * - Ignore totalement toute variable client `VITE_*`.
 */
export function resolveServerUploadRuntimeConfig(
  env: Record<string, string | undefined> = process.env
): PdiServerUploadRuntimeConfig {
  const isVercelRuntime =
    env.VERCEL === "1" ||
    env.VERCEL === "true" ||
    Boolean(env.VERCEL_ENV && env.VERCEL_ENV.trim().length > 0);

  const rawTarget = (env.PDI_UPLOAD_TARGET ?? "").trim().toLowerCase();
  const explicitTargetConfigured = rawTarget.length > 0;

  let deploymentTarget: PdiUploadDeploymentTarget;
  if (explicitTargetConfigured) {
    if (
      rawTarget !== "vercel_mvp" &&
      rawTarget !== "hostinger_kvm2" &&
      rawTarget !== "development"
    ) {
      throw new UploadRuntimeConfigError(
        `Invalid PDI_UPLOAD_TARGET='${rawTarget}'. Allowed explicit values are: 'vercel_mvp', 'hostinger_kvm2', 'development'.`
      );
    }
    deploymentTarget = rawTarget;
  } else if (isVercelRuntime) {
    deploymentTarget = "vercel_mvp";
  } else {
    const nodeEnv = (env.NODE_ENV ?? "").trim().toLowerCase();
    const pdiEnv = (env.PDI_ENV ?? "").trim().toLowerCase();
    const isProductionOrStaging =
      nodeEnv === "production" || pdiEnv === "production" || pdiEnv === "staging";
    // Sécurité par défaut : jamais d'élévation implicite à Hostinger KVM 2 (50 Mo).
    // Hors Vercel : `development` (5 Mo) en dev/test, et plafond conservateur `vercel_mvp` (3 Mo) si prod/staging sans PDI_UPLOAD_TARGET explicite.
    deploymentTarget = isProductionOrStaging ? "vercel_mvp" : "development";
  }

  // Détection des combinaisons contradictoires d'environnement
  if (isVercelRuntime && deploymentTarget !== "vercel_mvp") {
    throw new UploadRuntimeConfigError(
      `Contradictory upload configuration: Vercel runtime (VERCEL/VERCEL_ENV) cannot be combined with PDI_UPLOAD_TARGET='${deploymentTarget}'.`
    );
  }

  const targetMaxCeiling =
    deploymentTarget === "hostinger_kvm2"
      ? PDI_MAX_UPLOAD_BYTES
      : deploymentTarget === "development"
        ? PDI_DEVELOPMENT_MAX_UPLOAD_BYTES
        : PDI_VERCEL_MVP_MAX_UPLOAD_BYTES;

  const configuredMaxBytes = parseStrictPositiveIntEnv(
    env.PDI_MAX_UPLOAD_BYTES,
    "PDI_MAX_UPLOAD_BYTES",
    1024,
    PDI_MAX_UPLOAD_BYTES
  );

  if (configuredMaxBytes !== null && configuredMaxBytes > targetMaxCeiling) {
    throw new UploadRuntimeConfigError(
      `Contradictory upload configuration: PDI_MAX_UPLOAD_BYTES (${configuredMaxBytes}) exceeds the maximum allowed ceiling (${targetMaxCeiling} bytes) for target '${deploymentTarget}'.`
    );
  }

  const effectiveMaxBytes = configuredMaxBytes ?? targetMaxCeiling;

  const reverseProxyMaxBodyBytes = parseStrictPositiveIntEnv(
    env.PDI_UPLOAD_REVERSE_PROXY_MAX_BODY_BYTES,
    "PDI_UPLOAD_REVERSE_PROXY_MAX_BODY_BYTES",
    1024,
    104_857_600
  );

  const preferredTransport: "json_base64" | "binary_stream" =
    deploymentTarget === "vercel_mvp" ? "json_base64" : "binary_stream";

  if (reverseProxyMaxBodyBytes !== null) {
    const minRequiredProxyBytes =
      preferredTransport === "json_base64"
        ? Math.ceil((effectiveMaxBytes * 4) / 3)
        : effectiveMaxBytes;
    if (reverseProxyMaxBodyBytes < minRequiredProxyBytes) {
      throw new UploadRuntimeConfigError(
        `Contradictory upload configuration: PDI_UPLOAD_REVERSE_PROXY_MAX_BODY_BYTES (${reverseProxyMaxBodyBytes}) is smaller than the required payload size (${minRequiredProxyBytes} bytes) for '${deploymentTarget}'.`
      );
    }
  }

  const rawDiskSpool = (env.PDI_UPLOAD_USE_DISK_SPOOL ?? "").trim().toLowerCase();
  if (
    rawDiskSpool.length > 0 &&
    rawDiskSpool !== "true" &&
    rawDiskSpool !== "false" &&
    rawDiskSpool !== "1" &&
    rawDiskSpool !== "0"
  ) {
    throw new UploadRuntimeConfigError(
      `Invalid PDI_UPLOAD_USE_DISK_SPOOL='${rawDiskSpool}': expected 'true' or 'false'.`
    );
  }
  const diskSpoolExplicitlyEnabled = rawDiskSpool === "true" || rawDiskSpool === "1";
  const diskSpoolExplicitlyDisabled = rawDiskSpool === "false" || rawDiskSpool === "0";

  if (deploymentTarget === "vercel_mvp" && diskSpoolExplicitlyEnabled) {
    throw new UploadRuntimeConfigError(
      "Contradictory upload configuration: PDI_UPLOAD_USE_DISK_SPOOL=true cannot be combined with PDI_UPLOAD_TARGET='vercel_mvp'."
    );
  }

  const useDiskSpoolForStreams =
    deploymentTarget === "vercel_mvp"
      ? false
      : diskSpoolExplicitlyDisabled
        ? false
        : true;

  const spoolDirectory = useDiskSpoolForStreams ? resolveUploadSpoolDirectory(env) : null;

  const configuredHttpBodyLimit = (env.PDI_UPLOAD_HTTP_BODY_LIMIT ?? "").trim();
  const httpBodyLimit =
    configuredHttpBodyLimit.length > 0
      ? configuredHttpBodyLimit
      : deploymentTarget === "hostinger_kvm2"
        ? PDI_HOSTINGER_KVM2_DEFAULT_HTTP_BODY_LIMIT
        : deploymentTarget === "development"
          ? PDI_DEVELOPMENT_HTTP_BODY_LIMIT
          : PDI_VERCEL_MVP_HTTP_BODY_LIMIT;

  const configuredTimeout = parseStrictPositiveIntEnv(
    env.PDI_UPLOAD_TIMEOUT_MS,
    "PDI_UPLOAD_TIMEOUT_MS",
    5_000,
    600_000
  );
  const uploadTimeoutMs = configuredTimeout ?? PDI_DEFAULT_UPLOAD_TIMEOUT_MS;

  const defaultMaxConcurrent =
    deploymentTarget === "hostinger_kvm2"
      ? PDI_HOSTINGER_KVM2_DEFAULT_MAX_CONCURRENT_UPLOADS
      : deploymentTarget === "development"
        ? PDI_DEVELOPMENT_DEFAULT_MAX_CONCURRENT_UPLOADS
        : PDI_VERCEL_MVP_DEFAULT_MAX_CONCURRENT_UPLOADS;

  const configuredMaxConcurrent = parseStrictPositiveIntEnv(
    env.PDI_UPLOAD_MAX_CONCURRENT,
    "PDI_UPLOAD_MAX_CONCURRENT",
    1,
    32
  );
  const maxConcurrentUploads = configuredMaxConcurrent ?? defaultMaxConcurrent;

  const maxUploadMb = Number((effectiveMaxBytes / (1024 * 1024)).toFixed(2));
  const maxUploadLabel = `${maxUploadMb} MB`;

  return {
    deploymentTarget,
    explicitTargetConfigured,
    maxUploadBytes: effectiveMaxBytes,
    maxUploadLabel,
    httpBodyLimit,
    reverseProxyMaxBodyBytes,
    uploadTimeoutMs,
    maxConcurrentUploads,
    useDiskSpoolForStreams,
    spoolDirectory,
    preferredTransport,
  };
}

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
  | "server/supabase-database-unavailable"
  | "admin/audit-write-failed";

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

      // MIG-06 Phase 2 FIX-01 (Section 4) :
      // Avant toute suppression du projet parent (qui déclenche ON DELETE CASCADE sur public.project_files),
      // purger ou réconcilier tous les fichiers Storage non purgés (`active` ou `deletion_pending`)
      // appartenant au projet via le cycle de vie de bail distribué (`active -> deletion_pending -> deleted`).
      // Si un fichier Storage ne peut pas atteindre l'état terminal `deleted`, la suppression du projet
      // est interrompue en mode fail-closed (et le trigger SQL `guard_project_file_immutability()` bloque
      // également toute suppression physique d'une ligne Storage non purgée).
      const { data: projectRow, error: projectErr } = await adminClient
        .from("projects")
        .select("id, owner_id")
        .eq("id", cleanId)
        .eq("owner_id", userId)
        .maybeSingle();

      if (projectErr) {
        throw new Error(
          `Supabase projects.select failed: ${sanitizeSupabaseAdminError(projectErr)}`
        );
      }
      if (!projectRow) {
        return true;
      }

      const { data: childFiles, error: filesErr } = await adminClient
        .from("project_files")
        .select("id, file_kind, storage_path, deletion_state")
        .eq("project_id", cleanId);

      if (filesErr) {
        throw new Error(
          `Supabase project_files.select before project delete failed: ${sanitizeSupabaseAdminError(
            filesErr
          )}`
        );
      }

      const storageFilesToPurge = (childFiles ?? []).filter((row: any) => {
        const isStorage =
          row?.file_kind === "storage_file" ||
          (typeof row?.storage_path === "string" && row.storage_path.trim().length > 0);
        const state = typeof row?.deletion_state === "string" ? row.deletion_state : "active";
        return (isStorage && state !== "deleted") || state === "deletion_pending";
      });

      if (storageFilesToPurge.length > 0) {
        const storageService = createSupabaseStorageService(adminClient);
        for (const fileRow of storageFilesToPurge) {
          const purgeRes = await storageService.deleteProjectFile(
            userId,
            String(fileRow.id),
            false,
            cleanId
          );
          if (purgeRes.state !== "deleted") {
            throw new StorageDeletionPendingError(
              String(fileRow.id),
              `Cannot delete project ${cleanId} while project_file ${String(
                fileRow.id
              )} remains in state '${purgeRes.state}'.`,
              "storage/deletion-pending-reconciliation"
            );
          }
        }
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

const DECEPTIVE_UNICODE_OR_CONTROL_REGEX =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/;

const CANONICAL_SAFE_FILENAME_SEGMENT_REGEX =
  /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/;

/**
 * Normalise et confine un chemin Supabase Storage sous `{userId}/{projectId}/{uniquePrefix}_{safeFileName}` (anti-path-traversal).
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

  // Rejet des caractères de contrôle, NUL bytes, overrides bidirectionnels/invisibles Unicode (RLO/zero-width) et séquences URL encodées (%xx)
  if (
    rawName.includes("..") ||
    rawName.includes("/") ||
    rawName.includes("\\") ||
    rawName.includes("\0") ||
    rawName.includes("%") ||
    DECEPTIVE_UNICODE_OR_CONTROL_REGEX.test(rawName) ||
    /%[0-9a-f]{2}/i.test(rawName)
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

/**
 * MIG-06-REMOTE-ALIGNMENT-07 & 08 (Section 5) :
 * Vérifie de manière stricte qu'un chemin Storage (`storage_path`) et un bucket (`storage_bucket`)
 * correspondent exactement à la hiérarchie canonique à 3 segments `<owner_uuid>/<project_uuid>/<safe_filename>`
 * du bucket privé `pdi-project-files`.
 *
 * Contrôles appliqués sur upload, téléchargement signé et suppression :
 * - bucket strictement égal à `pdi-project-files` (aucun fallback implicite si une valeur non nulle différente est fournie) ;
 * - absence d'espaces englobants, de `..`, de slash encodé (`%2f`), d'antislash (`\` ou `%5c`), de `%00`, `%2e` ou de toute séquence `%` ;
 * - absence de caractères de contrôle ASCII/C1, de caractères Unicode bidirectionnels ou invisibles (RLO/LRO/ZWSP/BOM) ;
 * - exactement 3 segments séparés par `/` ;
 * - segments 1 et 2 : UUIDs valides correspondant exactement à `expectedOwnerId` et `expectedProjectId` ;
 * - segment 3 : longueur 1..155, liste blanche stricte `^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$`,
 *   extension finale parmi les 21 autorisées et absence totale des 44 extensions exécutables/scripts sur tous les segments.
 */
export function assertCanonicalProjectStorageObjectPath(
  storagePath: string,
  expectedOwnerId: string,
  expectedProjectId: string,
  storageBucket?: string | null
): void {
  const bucket =
    storageBucket === undefined || storageBucket === null || storageBucket === ""
      ? PDI_STORAGE_BUCKET
      : typeof storageBucket === "string"
        ? storageBucket.trim()
        : "";

  if (bucket !== PDI_STORAGE_BUCKET) {
    throw new StorageAuthorizationError(
      403,
      "storage/invalid-storage-path",
      "Forbidden: Storage bucket does not match the private project files bucket."
    );
  }

  if (typeof storagePath !== "string" || storagePath.length === 0 || storagePath !== storagePath.trim()) {
    throw new StorageAuthorizationError(
      403,
      "storage/invalid-storage-path",
      "Forbidden: Storage object path is empty or contains leading/trailing whitespace."
    );
  }

  const rawPath = storagePath;
  if (
    rawPath.includes("..") ||
    rawPath.includes("\\") ||
    rawPath.includes("\0") ||
    rawPath.includes("?") ||
    rawPath.includes("#") ||
    rawPath.includes("%") ||
    DECEPTIVE_UNICODE_OR_CONTROL_REGEX.test(rawPath) ||
    /%[0-9a-f]{2}/i.test(rawPath)
  ) {
    throw new StorageAuthorizationError(
      403,
      "storage/invalid-storage-path",
      "Forbidden: Storage object path contains invalid, encoded, deceptive Unicode, or traversal characters."
    );
  }

  const parts = rawPath.split("/");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new StorageAuthorizationError(
      403,
      "storage/invalid-storage-path",
      "Forbidden: Storage object path must strictly follow the 3-segment <owner_uuid>/<project_uuid>/<filename> hierarchy."
    );
  }

  const [segOwnerId, segProjectId, segFileName] = parts;
  const cleanExpectedOwner = typeof expectedOwnerId === "string" ? expectedOwnerId.trim() : "";
  const cleanExpectedProject = typeof expectedProjectId === "string" ? expectedProjectId.trim() : "";

  if (
    !UUID_V4_OR_GENERIC_REGEX.test(segOwnerId) ||
    !UUID_V4_OR_GENERIC_REGEX.test(segProjectId) ||
    !UUID_V4_OR_GENERIC_REGEX.test(cleanExpectedOwner) ||
    !UUID_V4_OR_GENERIC_REGEX.test(cleanExpectedProject) ||
    segOwnerId.toLowerCase() !== cleanExpectedOwner.toLowerCase() ||
    segProjectId.toLowerCase() !== cleanExpectedProject.toLowerCase()
  ) {
    throw new StorageAuthorizationError(
      403,
      "storage/invalid-storage-path",
      "Forbidden: Storage object path prefix does not match the file owner_id and project_id."
    );
  }

  if (
    segFileName.length < 3 ||
    segFileName.length > 155 ||
    !CANONICAL_SAFE_FILENAME_SEGMENT_REGEX.test(segFileName)
  ) {
    throw new StorageAuthorizationError(
      403,
      "storage/invalid-storage-path",
      "Forbidden: Storage object filename does not match the canonical allowed character whitelist."
    );
  }

  try {
    assertNoForbiddenIntermediateOrFinalExtensions(segFileName);
  } catch (err: any) {
    throw new StorageAuthorizationError(
      403,
      "storage/invalid-storage-path",
      err?.message || "Forbidden: Storage object filename violates extension security policy."
    );
  }
}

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

export type ProjectFileDeletionState = "active" | "deletion_pending" | "deleted";

export type StorageRemoveClassification =
  | "deleted"
  | "already_absent"
  | "ambiguous_error"
  | "definite_error";

export class StoragePayloadTooLargeError extends Error {
  readonly statusCode = 413;
  readonly code = "storage/file-too-large";
  readonly maxUploadBytes: number;
  readonly deploymentTarget: PdiUploadDeploymentTarget;

  constructor(message: string, maxUploadBytes: number, deploymentTarget: PdiUploadDeploymentTarget) {
    super(message);
    this.name = "StoragePayloadTooLargeError";
    this.maxUploadBytes = maxUploadBytes;
    this.deploymentTarget = deploymentTarget;
  }
}

export class StorageConcurrencyError extends Error {
  readonly statusCode = 429;
  readonly code = "storage/too-many-concurrent-uploads";
  readonly maxConcurrentUploads: number;

  constructor(maxConcurrentUploads: number) {
    super(
      `Too many concurrent file uploads in progress (maximum ${maxConcurrentUploads}). Please retry shortly.`
    );
    this.name = "StorageConcurrencyError";
    this.maxConcurrentUploads = maxConcurrentUploads;
  }
}

export class StorageUploadTimeoutError extends Error {
  readonly statusCode = 408;
  readonly code = "storage/upload-timeout";

  constructor(timeoutMs: number) {
    super(`File upload stream timed out after ${timeoutMs} ms.`);
    this.name = "StorageUploadTimeoutError";
  }
}

export class StorageUploadAbortedError extends Error {
  readonly statusCode = 400;
  readonly code = "storage/upload-aborted";

  constructor(message = "File upload stream was interrupted before completion.") {
    super(message);
    this.name = "StorageUploadAbortedError";
  }
}

export type StorageDeletionPendingErrorCode =
  | "storage/deletion-pending-reconciliation"
  | "storage/deletion-reconciliation-error"
  | "storage/deletion-lease-rpc-unavailable"
  | "storage/deletion-lease-conflict";

export class StorageDeletionPendingError extends Error {
  readonly statusCode: 409 | 503;
  readonly code: StorageDeletionPendingErrorCode;
  readonly fileId: string;
  readonly deletionState: "deletion_pending";
  readonly retryable = true;

  constructor(
    fileId: string,
    message: string,
    code: StorageDeletionPendingErrorCode = "storage/deletion-pending-reconciliation",
    statusCode?: 409 | 503
  ) {
    super(message);
    this.name = "StorageDeletionPendingError";
    this.fileId = fileId;
    this.deletionState = "deletion_pending";
    this.code = code;
    this.statusCode =
      statusCode ?? (code === "storage/deletion-lease-conflict" ? 409 : 503);
  }
}

export const DEFAULT_FILE_DELETION_LEASE_DURATION_MS = 60_000;

export type UploadCompensationOutcome =
  | "removed"
  | "remove_error"
  | "remove_exception";

export type UploadCompensationErrorCategory =
  | "none"
  | "storage_api_error"
  | "storage_exception"
  | "storage_invalid_response";

export interface StorageUploadCompensationEvent {
  readonly correlationId: string;
  readonly operation: "upload_metadata_insert_compensation";
  readonly uploadTransport: "disk_spool_stream" | "buffer_or_base64";
  readonly bucket: typeof PDI_STORAGE_BUCKET;
  readonly outcome: UploadCompensationOutcome;
  readonly errorCategory: UploadCompensationErrorCategory;
  readonly compensationConfirmed: boolean;
  readonly sanitizedError: string | null;
  readonly timestamp: string;
}

export class StorageUploadMetadataInsertError extends Error {
  readonly code = "storage/metadata-insert-failed" as const;
  readonly correlationId: string;
  readonly compensationOutcome: UploadCompensationOutcome;
  readonly compensationConfirmed: boolean;
  readonly compensationErrorCategory: UploadCompensationErrorCategory;

  constructor(
    initialSanitizedError: string,
    compensation: {
      correlationId: string;
      outcome: UploadCompensationOutcome;
      compensationConfirmed: boolean;
      errorCategory: UploadCompensationErrorCategory;
    }
  ) {
    super(`Supabase project_files.insert failed: ${initialSanitizedError}`);
    this.name = "StorageUploadMetadataInsertError";
    this.correlationId = compensation.correlationId;
    this.compensationOutcome = compensation.outcome;
    this.compensationConfirmed = compensation.compensationConfirmed;
    this.compensationErrorCategory = compensation.errorCategory;
  }
}

export type DeleteProjectFileResult =
  | {
      readonly found: false;
      readonly deleted: false;
      readonly state: "not_found";
      readonly alreadyDeleted: false;
      readonly storageOutcome: "no_storage_object";
      readonly attempts: 0;
    }
  | {
      readonly found: true;
      readonly deleted: true;
      readonly state: "deleted";
      readonly alreadyDeleted: false;
      readonly storageOutcome: "deleted" | "already_absent" | "no_storage_object";
      readonly attempts: number;
    }
  | {
      readonly found: true;
      readonly deleted: true;
      readonly state: "deleted";
      readonly alreadyDeleted: true;
      readonly storageOutcome: "already_absent" | "no_storage_object";
      readonly attempts: number;
    };

export interface PendingStorageReconciliationReport {
  readonly scanned: number;
  readonly finalized: number;
  readonly alreadyAbsent: number;
  readonly stillPending: number;
  readonly leaseConflicts?: number;
  readonly errors: Array<{ fileId: string; reason: string }>;
}

export function generateFileDeletionLeaseToken(prefix = "del"): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9_:-]/g, "_").slice(0, 24) || "del";
  return `${cleanPrefix}_${Date.now()}_${crypto.randomBytes(12).toString("hex")}`;
}

export interface PortableProjectFileUploadInput {
  userId: string;
  projectId: string;
  fileName: string;
  mimeType: string;
  /** Transport Phase A (MVP Vercel / JSON Base64) */
  contentBase64?: string;
  /** Transport Phase B (Cible Hostinger KVM 2 : Buffer binaire direct ou flux Readable, sans encodage Base64) */
  contentBuffer?: Buffer | Uint8Array;
  contentStream?: AsyncIterable<Uint8Array | Buffer>;
  /** Réservé aux tests / contraintes serveur plus strictes (JAMAIS au-dessus de la limite serveur de la cible) */
  maxAllowedBytes?: number;
  isSuperAdmin?: boolean;
  requestedOwnerId?: string;
  forbiddenClientPathOverride?: string;
  abortSignal?: AbortSignal;
}

export interface SpooledStreamIngestionResult {
  readonly spoolPath: string;
  readonly totalBytes: number;
  readonly checksumSha256: string;
  readonly headBuffer: Buffer;
  readonly containsNulByte: boolean;
  readonly xmlRootSeen: boolean;
  readonly cleanup: () => Promise<void>;
}

const STREAM_HEAD_SAMPLE_BYTES = 65_536; // 64 Ko max en RAM pour magic bytes + marqueurs DXF
const XML_SLIDING_WINDOW_OVERLAP = 512;

function scanSlidingXmlWindowForForbiddenPatterns(
  windowLower: string,
  fileExt: string
): void {
  if (fileExt === ".svg") {
    if (
      windowLower.includes("<script") ||
      windowLower.includes("<iframe") ||
      windowLower.includes("<object") ||
      windowLower.includes("<embed") ||
      windowLower.includes("<foreignobject") ||
      windowLower.includes("javascript:") ||
      windowLower.includes("vbscript:") ||
      windowLower.includes("data:text/html") ||
      windowLower.includes("<!entity") ||
      windowLower.includes("<xi:include") ||
      windowLower.includes("xmlns:xi=") ||
      /<!doctype\b[^>]*(?:\bsystem\b|\bpublic\b|\[)/i.test(windowLower) ||
      /<use\b[^>]*\b(?:xlink:)?href\s*=\s*["']\s*(?:https?:|\/\/|data:)/i.test(windowLower) ||
      /\bon[a-z]+\s*=/.test(windowLower)
    ) {
      throw new Error(
        "Unsupported MIME type or content: active scripts, event handlers, external references, XInclude, or XXE/DTD entities are forbidden in SVG."
      );
    }
  } else if (fileExt === ".kml") {
    if (
      windowLower.includes("<script") ||
      windowLower.includes("<iframe") ||
      windowLower.includes("<object") ||
      windowLower.includes("<embed") ||
      windowLower.includes("javascript:") ||
      windowLower.includes("vbscript:") ||
      windowLower.includes("data:text/html") ||
      windowLower.includes("<!entity") ||
      windowLower.includes("<xi:include") ||
      windowLower.includes("xmlns:xi=") ||
      /<!doctype\b[^>]*(?:\bsystem\b|\bpublic\b|\[)/i.test(windowLower) ||
      /\bon[a-z]+\s*=/.test(windowLower)
    ) {
      throw new Error(
        "Unsupported MIME type or content: scripts, event handlers, XInclude, or XXE/DTD entities are forbidden in KML."
      );
    }
  }
}

/**
 * Ingère un flux binaire en streaming borné vers un fichier temporaire de spool disque
 * (nom généré serveur uniquement, permissions 0700 / 0600, confinement `path.resolve`),
 * calcule le SHA-256 à la volée, contrôle la taille maximale sur chaque chunk,
 * capture uniquement 64 Ko d'en-tête en mémoire et garantit le nettoyage disque sur erreur/timeout/annulation.
 */
export async function spoolBinaryStreamToDisk(
  stream: AsyncIterable<Uint8Array | Buffer>,
  options: {
    spoolDir: string;
    maxAllowedBytes: number;
    maxUploadLabel: string;
    deploymentTarget: PdiUploadDeploymentTarget;
    timeoutMs: number;
    fileExt: string;
    abortSignal?: AbortSignal;
  }
): Promise<SpooledStreamIngestionResult> {
  const resolvedBaseDir = path.resolve(options.spoolDir);
  await fs.promises.mkdir(resolvedBaseDir, { recursive: true, mode: 0o700 });
  try {
    await fs.promises.chmod(resolvedBaseDir, 0o700);
  } catch {
    // Certains systèmes de fichiers virtuels ignorent chmod ; le répertoire est créé avec mode 0o700.
  }

  const tempFileName = `pdi_spool_${Date.now()}_${crypto.randomBytes(12).toString("hex")}.tmp`;
  const spoolPath = path.resolve(resolvedBaseDir, tempFileName);
  if (!spoolPath.startsWith(resolvedBaseDir + path.sep)) {
    throw new UploadRuntimeConfigError("Spool temporary file escaped controlled spool directory.");
  }

  const fh = await fs.promises.open(
    spoolPath,
    fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
    0o600
  );

  let closed = false;
  let cleaned = false;

  const closeHandle = async () => {
    if (!closed) {
      closed = true;
      await fh.close().catch(() => {});
    }
  };

  const cleanup = async () => {
    await closeHandle();
    if (!cleaned) {
      cleaned = true;
      await fs.promises.unlink(spoolPath).catch(() => {});
    }
  };

  const destroySourceStream = () => {
    const maybeStream = stream as any;
    if (maybeStream && typeof maybeStream.destroy === "function") {
      try {
        maybeStream.destroy();
      } catch {
        // ignore
      }
    }
  };

  const hash = crypto.createHash("sha256");
  const headChunks: Buffer[] = [];
  let headLength = 0;
  let totalBytes = 0;
  let containsNulByte = false;
  let xmlRootSeen = false;
  let xmlOverlapTail = "";
  let timedOut = false;

  const isSvgOrKml = options.fileExt === ".svg" || options.fileExt === ".kml";
  const expectedXmlTag = options.fileExt === ".svg" ? "<svg" : "<kml";

  const timeoutHandle = setTimeout(() => {
    timedOut = true;
    destroySourceStream();
  }, options.timeoutMs);

  const onAbort = () => {
    destroySourceStream();
  };
  if (options.abortSignal) {
    if (options.abortSignal.aborted) {
      clearTimeout(timeoutHandle);
      await cleanup();
      throw new StorageUploadAbortedError("File upload aborted before streaming began.");
    }
    options.abortSignal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    for await (const rawChunk of stream) {
      if (timedOut) {
        throw new StorageUploadTimeoutError(options.timeoutMs);
      }
      if (options.abortSignal?.aborted) {
        throw new StorageUploadAbortedError("File upload aborted by client.");
      }

      const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      if (buf.byteLength === 0) continue;

      if (totalBytes + buf.byteLength > options.maxAllowedBytes) {
        destroySourceStream();
        throw new StoragePayloadTooLargeError(
          `File size exceeds the maximum allowed limit of ${options.maxUploadLabel} (${options.maxAllowedBytes} bytes max for ${options.deploymentTarget}).`,
          options.maxAllowedBytes,
          options.deploymentTarget
        );
      }

      totalBytes += buf.byteLength;
      hash.update(buf);

      if (!containsNulByte && buf.includes(0x00)) {
        containsNulByte = true;
      }

      if (headLength < STREAM_HEAD_SAMPLE_BYTES) {
        const remaining = STREAM_HEAD_SAMPLE_BYTES - headLength;
        const slice = buf.byteLength <= remaining ? buf : buf.subarray(0, remaining);
        headChunks.push(Buffer.from(slice));
        headLength += slice.byteLength;
      }

      if (isSvgOrKml) {
        const chunkLower = buf.toString("utf8").toLowerCase();
        const combined = xmlOverlapTail + chunkLower;
        if (!xmlRootSeen && combined.includes(expectedXmlTag)) {
          xmlRootSeen = true;
        }
        scanSlidingXmlWindowForForbiddenPatterns(combined, options.fileExt);
        xmlOverlapTail =
          combined.length > XML_SLIDING_WINDOW_OVERLAP
            ? combined.slice(-XML_SLIDING_WINDOW_OVERLAP)
            : combined;
      }

      await fh.write(buf, 0, buf.byteLength);
    }

    if (timedOut) {
      throw new StorageUploadTimeoutError(options.timeoutMs);
    }
    if (options.abortSignal?.aborted) {
      throw new StorageUploadAbortedError("File upload aborted before completion.");
    }

    await closeHandle();

    return {
      spoolPath,
      totalBytes,
      checksumSha256: hash.digest("hex"),
      headBuffer: Buffer.concat(headChunks, headLength),
      containsNulByte,
      xmlRootSeen,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    if (timedOut) {
      throw new StorageUploadTimeoutError(options.timeoutMs);
    }
    if (
      err instanceof StoragePayloadTooLargeError ||
      err instanceof StorageUploadTimeoutError ||
      err instanceof StorageUploadAbortedError
    ) {
      throw err;
    }
    if (err instanceof Error && /Unsupported MIME type|Invalid file name/i.test(err.message)) {
      throw err;
    }
    throw new StorageUploadAbortedError(
      `File upload stream interrupted: ${sanitizeSupabaseAdminError(err)}`
    );
  } finally {
    clearTimeout(timeoutHandle);
    if (options.abortSignal) {
      options.abortSignal.removeEventListener("abort", onAbort);
    }
  }
}

async function validateSpooledFileContentAndMime(
  spooled: SpooledStreamIngestionResult,
  mimeType: string,
  fileExt: string
): Promise<void> {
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

  if (fileExt === ".svg" || normalizedMime === "image/svg+xml") {
    if (!spooled.xmlRootSeen) {
      throw new Error("Unsupported MIME type or content: SVG file must contain an <svg> root element.");
    }
    // Vérifie aussi les magic bytes exécutables sur l'en-tête
    validateUploadedFileContentAndMime(spooled.headBuffer, "text/plain", ".txt");
    return;
  }

  if (fileExt === ".kml" || normalizedMime === "application/vnd.google-earth.kml+xml") {
    if (!spooled.xmlRootSeen) {
      throw new Error("Unsupported MIME type or content: KML file must contain a <kml> element.");
    }
    validateUploadedFileContentAndMime(spooled.headBuffer, "text/plain", ".txt");
    return;
  }

  if (fileExt === ".json" || normalizedMime === "application/json") {
    if (spooled.containsNulByte) {
      throw new Error("Unsupported MIME type or content: JSON file must not contain binary NUL bytes.");
    }
    if (spooled.totalBytes > PDI_MAX_JSON_PARSE_BYTES) {
      throw new Error(
        `Unsupported MIME type or content: JSON file exceeds the ${PDI_MAX_JSON_PARSE_BYTES} bytes memory-safe parsing ceiling.`
      );
    }
    const rawJson = await fs.promises.readFile(spooled.spoolPath, "utf8");
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed === null || typeof parsed !== "object") {
        throw new Error("JSON root must be an object or array.");
      }
    } catch {
      throw new Error("Unsupported MIME type or content: invalid JSON payload.");
    }
    return;
  }

  // Validation des magic bytes et en-têtes depuis le tampon borné à 64 Ko
  validateUploadedFileContentAndMime(spooled.headBuffer, normalizedMime, fileExt);

  // Contrôle intégral NUL-byte sur l'ensemble du flux pour les formats texte/CAD ASCII
  const isAsciiFormat =
    fileExt === ".txt" ||
    fileExt === ".csv" ||
    fileExt === ".pcf" ||
    fileExt === ".iso" ||
    fileExt === ".stp" ||
    fileExt === ".step" ||
    fileExt === ".igs" ||
    fileExt === ".iges" ||
    fileExt === ".ifc" ||
    (fileExt === ".dxf" &&
      !spooled.headBuffer.subarray(0, 32).toString("utf8").startsWith("AutoCAD Binary DXF"));

  if (isAsciiFormat && spooled.containsNulByte) {
    throw new Error(
      `Unsupported MIME type or content: text/CAD file (${fileExt}) contains unexpected binary NUL bytes.`
    );
  }
}

export function classifyStorageRemoveOutcome(
  removeRes: { data?: unknown; error?: any } | null | undefined,
  thrownError?: unknown
): StorageRemoveClassification {
  const err = thrownError ?? removeRes?.error ?? null;
  if (!err) {
    if (removeRes && (removeRes as any).alreadyAbsent === true) {
      return "already_absent";
    }
    return "deleted";
  }

  const statusCode = Number(err?.statusCode ?? err?.status ?? err?.code ?? NaN);
  const rawMsg =
    typeof err === "string"
      ? err
      : typeof err?.message === "string"
        ? err.message
        : String(err ?? "");
  const codeStr = typeof err?.code === "string" ? err.code : "";
  const combined = `${codeStr} ${rawMsg}`.toLowerCase();

  if (
    statusCode === 404 ||
    /not[\s_-]?found|no[\s_-]?such[\s_-]?key|does not exist|object_not_found/i.test(combined)
  ) {
    return "already_absent";
  }

  if (
    statusCode === 408 ||
    statusCode === 429 ||
    (Number.isFinite(statusCode) && statusCode >= 500) ||
    /timeout|timed out|etimedout|econnreset|econnrefused|epipe|enotfound|ehostunreach|abort|network|fetch failed|socket hang up|headers_timeout|body_timeout|gateway|temporar|unavailable/i.test(
      combined
    )
  ) {
    return "ambiguous_error";
  }

  return "definite_error";
}

export function createUploadConcurrencyLimiter(maxConcurrent: number) {
  let active = 0;
  return {
    getActiveCount(): number {
      return active;
    },
    getMaxConcurrent(): number {
      return maxConcurrent;
    },
    acquire(): () => void {
      if (active >= maxConcurrent) {
        throw new StorageConcurrencyError(maxConcurrent);
      }
      active += 1;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          active = Math.max(0, active - 1);
        }
      };
    },
  };
}

/**
 * Réconciliation périodique sans service externe payant (cron Node / timer systemd sur Hostinger KVM 2
 * ou déclenchement Super Admin sur Vercel MVP) des suppressions Storage restées en
 * `deletion_state = 'deletion_pending'` suite à un timeout réseau ambigu ou une panne PostgreSQL.
 *
 * MIG-06-REMOTE-ALIGNMENT-10 (Sections 6 & 7) :
 * - Acquisition atomique par lot via `claim_pending_project_file_deletion_batch` (`FOR UPDATE SKIP LOCKED`)
 *   avec jeton de bail unique (`deletion_lease_token`) et expiration (`deletion_lease_expires_at`).
 * - Deux workers ou instances concurrents ne traitent jamais la même ligne simultanément.
 * - Toutes les mises à jour de finalisation (`complete_project_file_deletion_lease`) ou d'erreur
 *   (`fail_project_file_deletion_lease`) vérifient que le worker détient toujours son jeton de bail
 *   et interdisent toute régression depuis `deleted`.
 */
export async function reconcilePendingStorageDeletions(
  adminClient: SupabaseClient,
  options?: {
    batchSize?: number;
    minPendingAgeMs?: number;
    leaseDurationMs?: number;
    workerId?: string;
    now?: Date;
  }
): Promise<PendingStorageReconciliationReport> {
  const batchSize = Math.max(1, Math.min(200, Math.floor(options?.batchSize ?? 50)));
  const minPendingAgeMs = Math.max(0, Math.floor(options?.minPendingAgeMs ?? 0));
  const leaseDurationMs = Math.max(
    1_000,
    Math.min(600_000, Math.floor(options?.leaseDurationMs ?? DEFAULT_FILE_DELETION_LEASE_DURATION_MS))
  );
  const nowDate = options?.now ?? new Date();
  const nowMs = nowDate.getTime();
  const cutoffIso = new Date(nowMs - minPendingAgeMs).toISOString();
  const workerPrefix = generateFileDeletionLeaseToken(options?.workerId || "recon");

  if (typeof (adminClient as any)?.rpc !== "function") {
    throw new StorageDeletionPendingError(
      "batch_reconciliation",
      "Mandatory PostgreSQL lease RPC claim_pending_project_file_deletion_batch is unavailable on Supabase client (fail-closed).",
      "storage/deletion-lease-rpc-unavailable"
    );
  }

  let rpcRes: { data?: any; error?: any };
  try {
    rpcRes = await adminClient.rpc("claim_pending_project_file_deletion_batch", {
      p_worker_token_prefix: workerPrefix,
      p_batch_size: batchSize,
      p_min_pending_age_ms: minPendingAgeMs,
      p_lease_duration_ms: leaseDurationMs,
    });
  } catch (rpcErr) {
    throw new StorageDeletionPendingError(
      "batch_reconciliation",
      `Mandatory PostgreSQL lease RPC claim_pending_project_file_deletion_batch failed (fail-closed): ${sanitizeSupabaseAdminError(
        rpcErr
      )}`,
      "storage/deletion-lease-rpc-unavailable"
    );
  }

  if (rpcRes?.error || !Array.isArray(rpcRes?.data)) {
    throw new StorageDeletionPendingError(
      "batch_reconciliation",
      `Mandatory PostgreSQL lease RPC claim_pending_project_file_deletion_batch failed (fail-closed): ${sanitizeSupabaseAdminError(
        rpcRes?.error || "invalid RPC payload"
      )}`,
      "storage/deletion-lease-rpc-unavailable"
    );
  }

  const pendingRows = rpcRes.data as Array<Record<string, any>>;

  let finalized = 0;
  let alreadyAbsent = 0;
  let stillPending = 0;
  let leaseConflicts = 0;
  const errors: Array<{ fileId: string; reason: string }> = [];

  const finalizeClaimedRow = async (
    fileId: string,
    leaseToken: string
  ): Promise<{
    ok: boolean;
    outcome: "completed" | "already_deleted" | "lease_conflict" | "rpc_error";
    conflict?: boolean;
    errorMsg?: string;
  }> => {
    let rpcFin: { data?: any; error?: any };
    try {
      rpcFin = await adminClient.rpc("complete_project_file_deletion_lease", {
        p_file_id: fileId,
        p_lease_token: leaseToken,
      });
    } catch (rpcErr) {
      return {
        ok: false,
        outcome: "rpc_error",
        errorMsg: `Mandatory RPC complete_project_file_deletion_lease failed (fail-closed): ${sanitizeSupabaseAdminError(
          rpcErr
        )}`,
      };
    }

    if (
      !rpcFin ||
      typeof rpcFin !== "object" ||
      rpcFin.error ||
      !rpcFin.data ||
      typeof rpcFin.data !== "object" ||
      Array.isArray(rpcFin.data)
    ) {
      return {
        ok: false,
        outcome: "rpc_error",
        errorMsg: `Mandatory RPC complete_project_file_deletion_lease failed (fail-closed): ${sanitizeSupabaseAdminError(
          rpcFin?.error || "invalid RPC payload"
        )}`,
      };
    }

    const payload = rpcFin.data as Record<string, any>;
    if (
      payload.ok === true &&
      (payload.outcome === "completed" || payload.outcome === "already_deleted")
    ) {
      return { ok: true, outcome: payload.outcome };
    }
    if (payload.outcome === "lease_conflict") {
      return {
        ok: false,
        outcome: "lease_conflict",
        conflict: true,
        errorMsg: "Deletion lease token superseded",
      };
    }
    return {
      ok: false,
      outcome: "rpc_error",
      errorMsg: String(
        payload.code ??
          `Finalize RPC rejected (ok=${String(payload.ok)}, outcome=${String(payload.outcome)})`
      ),
    };
  };

  const failClaimedRow = async (
    fileId: string,
    leaseToken: string,
    formattedError: string
  ): Promise<{
    ok: boolean;
    outcome:
      | "recorded_pending"
      | "already_deleted"
      | "lease_conflict"
      | "not_found"
      | "invalid_payload"
      | "rpc_error";
    code?: string;
    errorMsg?: string;
  }> => {
    let rpcFail: { data?: any; error?: any };
    try {
      rpcFail = await adminClient.rpc("fail_project_file_deletion_lease", {
        p_file_id: fileId,
        p_lease_token: leaseToken,
        p_error_message: formattedError,
      });
    } catch (rpcErr) {
      return {
        ok: false,
        outcome: "rpc_error",
        code: "FAIL_LEASE_RPC_EXCEPTION",
        errorMsg: `Mandatory RPC fail_project_file_deletion_lease failed (fail-closed): ${sanitizeSupabaseAdminError(
          rpcErr
        )}`,
      };
    }

    if (
      !rpcFail ||
      typeof rpcFail !== "object" ||
      rpcFail.error ||
      !rpcFail.data ||
      typeof rpcFail.data !== "object" ||
      Array.isArray(rpcFail.data)
    ) {
      return {
        ok: false,
        outcome: "rpc_error",
        code: "FAIL_LEASE_RPC_ERROR",
        errorMsg: `Mandatory RPC fail_project_file_deletion_lease failed (fail-closed): ${sanitizeSupabaseAdminError(
          rpcFail?.error || "invalid RPC payload"
        )}`,
      };
    }

    const payload = rpcFail.data as Record<string, any>;

    // Seul un résultat positif explicite (`ok === true` ET `outcome === 'recorded_pending'`) est accepté comme succès
    if (payload.ok === true && payload.outcome === "recorded_pending") {
      return {
        ok: true,
        outcome: "recorded_pending",
      };
    }

    if (payload.outcome === "already_deleted") {
      return {
        ok: false,
        outcome: "already_deleted",
        code: String(payload.code ?? "ALREADY_TERMINAL_DELETED"),
        errorMsg:
          "fail_project_file_deletion_lease rejected: record is already in terminal state 'deleted'.",
      };
    }

    if (payload.outcome === "lease_conflict") {
      return {
        ok: false,
        outcome: "lease_conflict",
        code: String(payload.code ?? "DELETION_LEASE_CONFLICT"),
        errorMsg:
          "fail_project_file_deletion_lease rejected: deletion lease token conflict or superseded.",
      };
    }

    if (payload.outcome === "not_found") {
      return {
        ok: false,
        outcome: "not_found",
        code: String(payload.code ?? "FILE_NOT_FOUND"),
        errorMsg: "fail_project_file_deletion_lease rejected: target project_files row not found.",
      };
    }

    return {
      ok: false,
      outcome: "invalid_payload",
      code: String(payload.code ?? "INVALID_FAIL_LEASE_RPC_PAYLOAD"),
      errorMsg: `fail_project_file_deletion_lease returned unexpected or incomplete payload (ok=${String(
        payload.ok
      )}, outcome=${String(payload.outcome)})`,
    };
  };

  for (const row of pendingRows) {
    const fileId = String(row.id ?? "");
    const leaseToken =
      typeof row.deletion_lease_token === "string" ? row.deletion_lease_token.trim() : "";

    if (!fileId || !leaseToken) {
      stillPending += 1;
      errors.push({
        fileId: fileId || "unknown_file",
        reason: "Missing atomic lease token from claim_pending_project_file_deletion_batch (fail-closed).",
      });
      continue;
    }

    const hasStoragePath = typeof row.storage_path === "string" && row.storage_path.length > 0;

    try {
      if (hasStoragePath || row.file_kind === "storage_file") {
        assertCanonicalProjectStorageObjectPath(
          String(row.storage_path ?? ""),
          String(row.owner_id ?? ""),
          String(row.project_id ?? ""),
          typeof row.storage_bucket === "string" ? row.storage_bucket : PDI_STORAGE_BUCKET
        );
      }

      let outcome: StorageRemoveClassification = "deleted";
      let rawErr: unknown = null;

      if (hasStoragePath) {
        let removeRes: any = null;
        try {
          removeRes = await adminClient.storage
            .from(PDI_STORAGE_BUCKET)
            .remove([String(row.storage_path)]);
        } catch (err) {
          rawErr = err;
        }
        outcome = classifyStorageRemoveOutcome(removeRes, rawErr);
        if (!rawErr && removeRes?.error) {
          rawErr = removeRes.error;
        }
      }

      if (outcome === "deleted" || outcome === "already_absent") {
        const finResult = await finalizeClaimedRow(fileId, leaseToken);
        if (!finResult.ok) {
          if (finResult.conflict) {
            leaseConflicts += 1;
          } else {
            stillPending += 1;
            errors.push({
              fileId,
              reason: `Finalize DB update failed: ${finResult.errorMsg || "unknown"}`,
            });
          }
        } else {
          finalized += 1;
          if (outcome === "already_absent") {
            alreadyAbsent += 1;
          }
        }
      } else {
        const errSummary = sanitizeSupabaseAdminError(rawErr).slice(0, 480);
        const formattedErr = `[${outcome}] ${errSummary}`.slice(0, 500);
        const failRes = await failClaimedRow(fileId, leaseToken, formattedErr);

        if (failRes.ok) {
          stillPending += 1;
          errors.push({
            fileId,
            reason: `[${outcome}] ${errSummary}`,
          });
        } else {
          if (failRes.outcome === "lease_conflict") {
            leaseConflicts += 1;
          } else if (failRes.outcome === "already_deleted") {
            // Un autre worker ayant repris un bail expiré a déjà finalisé la ligne en `deleted` :
            // l'état `deleted` ne régresse jamais, mais l'échec de la RPC d'enregistrement est tracé distinctement.
            finalized += 1;
          } else {
            stillPending += 1;
          }
          // Entrée 1 : l'erreur Storage initiale
          errors.push({
            fileId,
            reason: `[${outcome}] ${errSummary}`,
          });
          // Entrée 2 distincte : l'échec explicite de la RPC fail_project_file_deletion_lease
          errors.push({
            fileId,
            reason: `[fail_lease_rpc_failed:${failRes.outcome}] ${
              failRes.errorMsg || failRes.code || "fail_project_file_deletion_lease failed"
            }`,
          });
        }
      }
    } catch (err) {
      const errSummary = sanitizeSupabaseAdminError(err).slice(0, 480);
      const failRes = await failClaimedRow(
        fileId,
        leaseToken,
        `[exception] ${errSummary}`
      );
      if (failRes.ok) {
        stillPending += 1;
        errors.push({ fileId, reason: errSummary });
      } else {
        if (failRes.outcome === "lease_conflict") {
          leaseConflicts += 1;
        } else if (failRes.outcome === "already_deleted") {
          finalized += 1;
        } else {
          stillPending += 1;
        }
        errors.push({ fileId, reason: errSummary });
        errors.push({
          fileId,
          reason: `[fail_lease_rpc_failed:${failRes.outcome}] ${
            failRes.errorMsg || failRes.code || "fail_project_file_deletion_lease failed"
          }`,
        });
      }
    }
  }

  return {
    scanned: pendingRows.length,
    finalized,
    alreadyAbsent,
    stillPending,
    ...(leaseConflicts > 0 ? { leaseConflicts } : {}),
    errors,
  };
}

/**
 * Worker périodique autonome (Phase B — Hostinger KVM 2 / processus Node persistant) :
 * permet d'exécuter `reconcilePendingStorageDeletions()` à intervalle régulier sans dépendance
 * externe payante, en complément ou en remplacement d'un timer systemd / cron système.
 */
export function startPeriodicStorageDeletionReconciliationWorker(
  adminClientOrGetter: (() => SupabaseClient) | SupabaseClient,
  options?: {
    intervalMs?: number;
    batchSize?: number;
    minPendingAgeMs?: number;
    leaseDurationMs?: number;
    onReport?: (report: PendingStorageReconciliationReport) => void;
    onError?: (err: unknown) => void;
  }
) {
  const resolveClient =
    typeof adminClientOrGetter === "function"
      ? (adminClientOrGetter as () => SupabaseClient)
      : () => adminClientOrGetter;
  const intervalMs = Math.max(5_000, Math.min(3_600_000, Math.floor(options?.intervalMs ?? 60_000)));
  let stopped = false;
  let tickInFlight = false;

  const runTick = async (): Promise<PendingStorageReconciliationReport | null> => {
    if (stopped || tickInFlight) return null;
    tickInFlight = true;
    try {
      const report = await reconcilePendingStorageDeletions(resolveClient(), {
        batchSize: options?.batchSize ?? 25,
        minPendingAgeMs: options?.minPendingAgeMs ?? 5_000,
        leaseDurationMs: options?.leaseDurationMs ?? DEFAULT_FILE_DELETION_LEASE_DURATION_MS,
      });
      options?.onReport?.(report);
      return report;
    } catch (err) {
      options?.onError?.(err);
      return null;
    } finally {
      tickInFlight = false;
    }
  };

  const timer = setInterval(() => {
    void runTick();
  }, intervalMs);
  if (typeof (timer as any).unref === "function") {
    (timer as any).unref();
  }

  return {
    runTick,
    runOnce: runTick,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    isRunning() {
      return !stopped;
    },
    isTickInFlight() {
      return tickInFlight;
    },
  };
}

/**
 * Service serveur Supabase Storage (`pdi-project-files` privé + `public.project_files`).
 * LOT P0-03, MIG-06-REMOTE-ALIGNMENT-07, 08 & 09 :
 * - Sélection explicite et stricte de la cible d'upload (`vercel_mvp`, `hostinger_kvm2`, `development`).
 * - Ingestion en flux binaire avec spool disque temporaire borné (permissions 0700/0600,
 *   limitation de concurrence, SHA-256 à la volée, nettoyage garanti en `finally`,
 *   envoi en flux `Readable` + `duplex: "half"` vers `@supabase/storage-js` v2.119.0).
 * - Suppression idempotente par machine à états (`active` -> `deletion_pending` -> `deleted`)
 *   avec classification des erreurs réseau ambiguës, sérialisation concurrente et réconciliation.
 */
export function createSupabaseStorageService(
  adminClient: SupabaseClient,
  runtimeEnv: Record<string, string | undefined> = process.env,
  serviceOptions?: {
    concurrencyLimiter?: ReturnType<typeof createUploadConcurrencyLimiter>;
    inFlightDeletions?: Map<string, Promise<DeleteProjectFileResult>>;
    onUploadCompensationFailure?: (
      event: StorageUploadCompensationEvent
    ) => void | Promise<void>;
  }
) {
  const initialConfig = resolveServerUploadRuntimeConfig(runtimeEnv);
  const concurrencyLimiter =
    serviceOptions?.concurrencyLimiter ??
    createUploadConcurrencyLimiter(initialConfig.maxConcurrentUploads);
  const inFlightDeletions =
    serviceOptions?.inFlightDeletions ?? new Map<string, Promise<DeleteProjectFileResult>>();
  const onUploadCompensationFailure = serviceOptions?.onUploadCompensationFailure;

  const compensateFailedMetadataInsert = async (
    storagePath: string,
    uploadTransport: "disk_spool_stream" | "buffer_or_base64",
    initialInsertError: unknown
  ): Promise<never> => {
    const correlationId = `upcomp_${crypto.randomBytes(8).toString("hex")}`;
    const timestamp = new Date().toISOString();
    const initialSanitizedError = sanitizeSupabaseAdminError(initialInsertError);

    let outcome: UploadCompensationOutcome = "removed";
    let errorCategory: UploadCompensationErrorCategory = "none";
    let compensationConfirmed = false;
    let sanitizedCompensationError: string | null = null;

    try {
      const removeRes = (await adminClient.storage
        .from(PDI_STORAGE_BUCKET)
        .remove([storagePath])) as { data?: unknown; error?: unknown } | null | undefined;

      if (!removeRes || typeof removeRes !== "object" || Array.isArray(removeRes)) {
        outcome = "remove_error";
        errorCategory = "storage_invalid_response";
        compensationConfirmed = false;
        sanitizedCompensationError =
          "Storage remove() returned an invalid or empty response during upload compensation.";
      } else if (removeRes.error !== null && removeRes.error !== undefined) {
        outcome = "remove_error";
        errorCategory = "storage_api_error";
        compensationConfirmed = false;
        sanitizedCompensationError = sanitizeSupabaseAdminError(removeRes.error).slice(0, 300);
      } else {
        outcome = "removed";
        errorCategory = "none";
        compensationConfirmed = true;
        sanitizedCompensationError = null;
      }
    } catch (removeErr) {
      outcome = "remove_exception";
      errorCategory = "storage_exception";
      compensationConfirmed = false;
      sanitizedCompensationError = sanitizeSupabaseAdminError(removeErr).slice(0, 300);
    }

    if (!compensationConfirmed) {
      const failureEvent: StorageUploadCompensationEvent = {
        correlationId,
        operation: "upload_metadata_insert_compensation",
        uploadTransport,
        bucket: PDI_STORAGE_BUCKET,
        outcome,
        errorCategory,
        compensationConfirmed: false,
        sanitizedError: sanitizedCompensationError,
        timestamp,
      };
      console.error("[StorageUploadCompensationFailed]", JSON.stringify(failureEvent));
      if (typeof onUploadCompensationFailure === "function") {
        try {
          await onUploadCompensationFailure(failureEvent);
        } catch {
          // Ne jamais masquer l'erreur initiale d'insertion si l'observateur d'audit échoue.
        }
      }
    }

    throw new StorageUploadMetadataInsertError(initialSanitizedError, {
      correlationId,
      outcome,
      compensationConfirmed,
      errorCategory,
    });
  };

  /**
   * Enregistrement atomique PostgreSQL 17 (SA-04 LOT05 FIX-04) :
   * Insère la ligne `public.project_files` (`file_kind = 'storage_file'`, `deletion_state = 'active'`)
   * et synchronise le compteur de quota Storage du profil côté PostgreSQL dans la même transaction
   * verrouillée par `owner_id` (`FOR NO KEY UPDATE`). En cas d'échec ou de réponse invalide, déclenche
   * immédiatement `compensateFailedMetadataInsert()` pour purger l'objet Storage physique.
   */
  const registerStorageUploadAtomically = async (params: {
    projectId: string;
    ownerId: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    storageBucket: string;
    storagePath: string;
    checksumSha256: string;
    uploadTransport: "disk_spool_stream" | "buffer_or_base64";
  }): Promise<Record<string, any>> => {
    if (typeof (adminClient as any)?.rpc !== "function") {
      return await compensateFailedMetadataInsert(
        params.storagePath,
        params.uploadTransport,
        new Error(
          "Mandatory PostgreSQL RPC register_project_file_storage_upload is unavailable on Supabase client (fail-closed)."
        )
      );
    }

    let rpcRes: { data?: any; error?: any };
    try {
      rpcRes = await adminClient.rpc("register_project_file_storage_upload", {
        p_project_id: params.projectId,
        p_owner_id: params.ownerId,
        p_name: params.name,
        p_mime_type: params.mimeType,
        p_size_bytes: params.sizeBytes,
        p_storage_bucket: params.storageBucket,
        p_storage_path: params.storagePath,
        p_checksum_sha256: params.checksumSha256,
        p_status: "draft",
      });
    } catch (rpcErr) {
      return await compensateFailedMetadataInsert(
        params.storagePath,
        params.uploadTransport,
        rpcErr
      );
    }

    const payload = rpcRes?.data;
    const record =
      payload &&
      typeof payload === "object" &&
      !Array.isArray(payload) &&
      payload.ok === true &&
      payload.record &&
      typeof payload.record === "object" &&
      !Array.isArray(payload.record)
        ? (payload.record as Record<string, any>)
        : null;

    if (rpcRes?.error || !record) {
      return await compensateFailedMetadataInsert(
        params.storagePath,
        params.uploadTransport,
        rpcRes?.error ??
          new Error(
            "Missing inserted metadata record from register_project_file_storage_upload."
          )
      );
    }

    return record;
  };

  return {
    getUploadRuntimeConfig(): PdiServerUploadRuntimeConfig {
      return resolveServerUploadRuntimeConfig(runtimeEnv);
    },

    getActiveUploadCount(): number {
      return concurrencyLimiter.getActiveCount();
    },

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
        return (data ?? []).filter(
          (row: any) => !row?.deletion_state || row.deletion_state === "active"
        );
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
      return (data ?? []).filter(
        (row: any) => !row?.deletion_state || row.deletion_state === "active"
      );
    },

    async uploadProjectFile(input: PortableProjectFileUploadInput) {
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

      // Rejet strict si le client tente d'imposer un chemin Storage, un bucket ou une URL signée pré-existante
      if (
        typeof input.forbiddenClientPathOverride === "string" &&
        input.forbiddenClientPathOverride.trim().length > 0
      ) {
        throw new StorageAuthorizationError(
          403,
          "storage/forbidden-path-override",
          "Forbidden: Client-supplied storage paths or signed upload URLs are strictly prohibited."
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

      const uploadConfig = resolveServerUploadRuntimeConfig(runtimeEnv);
      // Une option interne `maxAllowedBytes` ne peut JAMAIS dépasser le plafond serveur résolu de la cible
      const effectiveMaxBytes =
        typeof input.maxAllowedBytes === "number" &&
        Number.isFinite(input.maxAllowedBytes) &&
        input.maxAllowedBytes > 0 &&
        input.maxAllowedBytes < uploadConfig.maxUploadBytes
          ? Math.floor(input.maxAllowedBytes)
          : uploadConfig.maxUploadBytes;
      const effectiveMaxLabel =
        effectiveMaxBytes === uploadConfig.maxUploadBytes
          ? uploadConfig.maxUploadLabel
          : `${Number((effectiveMaxBytes / (1024 * 1024)).toFixed(2))} MB`;

      // Pré-validation du nom de fichier, des extensions et du chemin canonique AVANT toute lecture de flux
      const { storagePath, safeFileName } = buildSafeUserStoragePath(
        input.userId,
        input.fileName,
        cleanProjectId
      );
      const fileExt = assertNoForbiddenIntermediateOrFinalExtensions(safeFileName);
      assertCanonicalProjectStorageObjectPath(
        storagePath,
        input.userId,
        cleanProjectId,
        PDI_STORAGE_BUCKET
      );

      const releaseSlot = concurrencyLimiter.acquire();
      try {
        // Voie 1 : Flux binaire avec spool disque temporaire borné (Hostinger KVM 2 & Développement)
        if (input.contentStream !== undefined && uploadConfig.useDiskSpoolForStreams && uploadConfig.spoolDirectory) {
          const spooled = await spoolBinaryStreamToDisk(input.contentStream, {
            spoolDir: uploadConfig.spoolDirectory,
            maxAllowedBytes: effectiveMaxBytes,
            maxUploadLabel: effectiveMaxLabel,
            deploymentTarget: uploadConfig.deploymentTarget,
            timeoutMs: uploadConfig.uploadTimeoutMs,
            fileExt,
            abortSignal: input.abortSignal,
          });

          let readStream: fs.ReadStream | null = null;
          try {
            if (spooled.totalBytes === 0) {
              throw new Error(
                `File size must be between 1 byte and ${effectiveMaxLabel} (${effectiveMaxBytes} bytes max for ${uploadConfig.deploymentTarget}).`
              );
            }

            await validateSpooledFileContentAndMime(spooled, mimeType, fileExt);

            readStream = fs.createReadStream(spooled.spoolPath, { highWaterMark: 64 * 1024 });
            const uploadRes = await adminClient.storage
              .from(PDI_STORAGE_BUCKET)
              .upload(storagePath, readStream as any, {
                contentType: mimeType,
                upsert: false,
                duplex: "half",
              } as any);

            if (uploadRes.error) {
              throw new Error(
                `Supabase Storage upload failed: ${sanitizeSupabaseAdminError(uploadRes.error)}`
              );
            }

            return await registerStorageUploadAtomically({
              projectId: cleanProjectId,
              ownerId: input.userId,
              name: safeFileName,
              mimeType,
              sizeBytes: spooled.totalBytes,
              storageBucket: PDI_STORAGE_BUCKET,
              storagePath,
              checksumSha256: spooled.checksumSha256,
              uploadTransport: "disk_spool_stream",
            });
          } finally {
            if (readStream) {
              readStream.destroy();
            }
            await spooled.cleanup();
          }
        }

        // Voie 2 : Buffer direct, flux mémoire borné (si spool désactivé) ou JSON/Base64 (Phase A MVP Vercel <= 3 Mo)
        let buffer: Buffer;
        if (input.contentBuffer !== undefined) {
          buffer = Buffer.isBuffer(input.contentBuffer)
            ? input.contentBuffer
            : Buffer.from(input.contentBuffer);
        } else if (input.contentStream !== undefined) {
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          for await (const chunk of input.contentStream) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (totalBytes + buf.byteLength > effectiveMaxBytes) {
              throw new StoragePayloadTooLargeError(
                `File size exceeds the maximum allowed limit of ${effectiveMaxLabel} (${effectiveMaxBytes} bytes max for ${uploadConfig.deploymentTarget}).`,
                effectiveMaxBytes,
                uploadConfig.deploymentTarget
              );
            }
            totalBytes += buf.byteLength;
            chunks.push(buf);
          }
          buffer = Buffer.concat(chunks, totalBytes);
        } else if (typeof input.contentBase64 === "string") {
          const cleanB64 = input.contentBase64.trim();
          const estimatedBytes = Math.floor((cleanB64.length * 3) / 4);
          if (estimatedBytes > effectiveMaxBytes + 4) {
            throw new StoragePayloadTooLargeError(
              `File size must be between 1 byte and ${effectiveMaxLabel} (${effectiveMaxBytes} bytes max for ${uploadConfig.deploymentTarget}).`,
              effectiveMaxBytes,
              uploadConfig.deploymentTarget
            );
          }
          buffer = Buffer.from(cleanB64, "base64");
        } else {
          throw new Error("Invalid file upload payload: missing binary or base64 content.");
        }

        if (buffer.byteLength === 0) {
          throw new Error(
            `File size must be between 1 byte and ${effectiveMaxLabel} (${effectiveMaxBytes} bytes max for ${uploadConfig.deploymentTarget}).`
          );
        }
        if (buffer.byteLength > effectiveMaxBytes) {
          throw new StoragePayloadTooLargeError(
            `File size must be between 1 byte and ${effectiveMaxLabel} (${effectiveMaxBytes} bytes max for ${uploadConfig.deploymentTarget}).`,
            effectiveMaxBytes,
            uploadConfig.deploymentTarget
          );
        }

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

        return await registerStorageUploadAtomically({
          projectId: cleanProjectId,
          ownerId: input.userId,
          name: safeFileName,
          mimeType,
          sizeBytes: buffer.byteLength,
          storageBucket: PDI_STORAGE_BUCKET,
          storagePath,
          checksumSha256,
          uploadTransport: "buffer_or_base64",
        });
      } finally {
        releaseSlot();
      }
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
      if (data.deletion_state && data.deletion_state !== "active") {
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

      let canDownload = isSuperAdmin;
      if (!canDownload && typeof data.project_id === "string" && data.project_id) {
        const access = await resolveUserProjectAccess(
          adminClient,
          userId,
          String(data.project_id),
          isSuperAdmin
        );
        canDownload = access.canRead;
      } else if (!canDownload && String(data.owner_id) === userId) {
        canDownload = true;
      }

      if (!canDownload) {
        throw new StorageAuthorizationError(
          403,
          "storage/forbidden-file-access",
          "Forbidden: You do not have permission to download this file."
        );
      }

      assertCanonicalProjectStorageObjectPath(
        String(data.storage_path),
        String(data.owner_id ?? ""),
        String(data.project_id ?? ""),
        typeof data.storage_bucket === "string" ? data.storage_bucket : PDI_STORAGE_BUCKET
      );

      const signed = await adminClient.storage
        .from(PDI_STORAGE_BUCKET)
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

    /**
     * MIG-06-REMOTE-ALIGNMENT-09 & 10 (Section 6 — P0) :
     * Suppression idempotente par machine à états (`active` -> `deletion_pending` -> `deleted`)
     * sécurisée entre plusieurs instances/processus (Vercel multi-instance & Hostinger multi-processus)
     * par réservation atomique PostgreSQL (`acquire_project_file_deletion_lease`) avec jeton de bail
     * (`deletion_lease_token`), expiration (`deletion_lease_expires_at`), et finalisation/erreur
     * conditionnée au jeton propriétaire (`complete_project_file_deletion_lease` / `fail_project_file_deletion_lease`).
     */
    async deleteProjectFile(
      userId: string,
      fileId: string,
      isSuperAdmin: boolean,
      expectedProjectId?: string,
      deletionOptions?: {
        leaseDurationMs?: number;
        leaseToken?: string;
      }
    ): Promise<DeleteProjectFileResult> {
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
      if (!data) {
        return {
          found: false,
          deleted: false,
          state: "not_found",
          alreadyDeleted: false,
          storageOutcome: "no_storage_object",
          attempts: 0,
        };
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

      const hasStoragePath =
        typeof data.storage_path === "string" && data.storage_path.length > 0;

      // 3. Validation préalable stricte du bucket et du chemin canonique avant toute transition d'état
      if (hasStoragePath || data.file_kind === "storage_file") {
        assertCanonicalProjectStorageObjectPath(
          String(data.storage_path ?? ""),
          String(data.owner_id ?? ""),
          String(data.project_id ?? ""),
          typeof data.storage_bucket === "string" ? data.storage_bucket : PDI_STORAGE_BUCKET
        );
      }

      // Coalescence intra-processus optionnelle (évite les requêtes redondantes au sein du même worker Node)
      const existingInFlight = inFlightDeletions.get(fileId);
      if (existingInFlight) {
        const leaderResult = await existingInFlight;
        if (!leaderResult.found) {
          return leaderResult;
        }
        return {
          found: true,
          deleted: true,
          state: "deleted",
          alreadyDeleted: true,
          storageOutcome:
            leaderResult.storageOutcome === "no_storage_object"
              ? "no_storage_object"
              : "already_absent",
          attempts: leaderResult.attempts,
        };
      }

      const leaseDurationMs = Math.max(
        1_000,
        Math.min(
          600_000,
          Math.floor(deletionOptions?.leaseDurationMs ?? DEFAULT_FILE_DELETION_LEASE_DURATION_MS)
        )
      );
      const leaseToken =
        typeof deletionOptions?.leaseToken === "string" &&
        deletionOptions.leaseToken.trim().length >= 8
          ? deletionOptions.leaseToken.trim().slice(0, 128)
          : generateFileDeletionLeaseToken("del");
      const acquireDeletionLease = async (): Promise<{
        outcome: "not_found" | "already_deleted" | "in_progress" | "acquired";
        attempts: number;
        record: Record<string, any> | null;
      }> => {
        if (typeof (adminClient as any)?.rpc !== "function") {
          throw new StorageDeletionPendingError(
            fileId,
            "Mandatory PostgreSQL lease RPC acquire_project_file_deletion_lease is unavailable on Supabase client (fail-closed).",
            "storage/deletion-lease-rpc-unavailable"
          );
        }

        let rpcRes: { data?: any; error?: any };
        try {
          rpcRes = await adminClient.rpc("acquire_project_file_deletion_lease", {
            p_file_id: fileId,
            p_actor_user_id: userId,
            p_lease_token: leaseToken,
            p_lease_duration_ms: leaseDurationMs,
          });
        } catch (rpcErr) {
          throw new StorageDeletionPendingError(
            fileId,
            `Mandatory PostgreSQL lease RPC acquire_project_file_deletion_lease failed (fail-closed): ${sanitizeSupabaseAdminError(
              rpcErr
            )}`,
            "storage/deletion-lease-rpc-unavailable"
          );
        }

        if (rpcRes?.error || !rpcRes?.data || typeof rpcRes.data !== "object") {
          throw new StorageDeletionPendingError(
            fileId,
            `Mandatory PostgreSQL lease RPC acquire_project_file_deletion_lease failed (fail-closed): ${sanitizeSupabaseAdminError(
              rpcRes?.error || "invalid RPC payload"
            )}`,
            "storage/deletion-lease-rpc-unavailable"
          );
        }

        const payload = rpcRes.data as Record<string, any>;
        const outcome = payload.outcome as
          | "not_found"
          | "already_deleted"
          | "in_progress"
          | "acquired";

        if (
          outcome !== "not_found" &&
          outcome !== "already_deleted" &&
          outcome !== "in_progress" &&
          outcome !== "acquired"
        ) {
          throw new StorageDeletionPendingError(
            fileId,
            `Mandatory PostgreSQL lease RPC acquire_project_file_deletion_lease returned invalid outcome (fail-closed): ${String(
              payload.outcome ?? "unknown"
            )}`,
            "storage/deletion-lease-rpc-unavailable"
          );
        }

        return {
          outcome,
          attempts: Number(payload.attempts ?? payload.record?.deletion_attempts ?? 0),
          record: (payload.record as Record<string, any>) ?? null,
        };
      };

      const completeDeletionLease = async (): Promise<{
        ok: boolean;
        outcome: string;
        errorMsg?: string;
      }> => {
        if (typeof (adminClient as any)?.rpc !== "function") {
          return {
            ok: false,
            outcome: "rpc_unavailable",
            errorMsg:
              "Mandatory PostgreSQL lease RPC complete_project_file_deletion_lease is unavailable (fail-closed).",
          };
        }

        let rpcRes: { data?: any; error?: any };
        try {
          rpcRes = await adminClient.rpc("complete_project_file_deletion_lease", {
            p_file_id: fileId,
            p_lease_token: leaseToken,
          });
        } catch (rpcErr) {
          return {
            ok: false,
            outcome: "db_error",
            errorMsg: `Mandatory PostgreSQL lease RPC complete_project_file_deletion_lease failed (fail-closed): ${sanitizeSupabaseAdminError(
              rpcErr
            )}`,
          };
        }

        if (
          !rpcRes ||
          typeof rpcRes !== "object" ||
          rpcRes.error ||
          !rpcRes.data ||
          typeof rpcRes.data !== "object" ||
          Array.isArray(rpcRes.data)
        ) {
          return {
            ok: false,
            outcome: "db_error",
            errorMsg: `Mandatory PostgreSQL lease RPC complete_project_file_deletion_lease failed (fail-closed): ${sanitizeSupabaseAdminError(
              rpcRes?.error || "invalid RPC payload"
            )}`,
          };
        }

        const payload = rpcRes.data as Record<string, any>;
        if (
          payload.ok === true &&
          (payload.outcome === "completed" || payload.outcome === "already_deleted")
        ) {
          return { ok: true, outcome: payload.outcome };
        }
        if (payload.outcome === "lease_conflict") {
          return {
            ok: false,
            outcome: "lease_conflict",
            errorMsg: String(payload.code ?? "DELETION_LEASE_CONFLICT"),
          };
        }
        return {
          ok: false,
          outcome: "db_error",
          errorMsg: String(
            payload.code ??
              `complete_project_file_deletion_lease rejected (ok=${String(
                payload.ok
              )}, outcome=${String(payload.outcome)})`
          ),
        };
      };

      const failDeletionLease = async (
        expectedAttempts: number,
        formattedError: string
      ): Promise<{
        ok: boolean;
        outcome: "recorded_pending" | "already_deleted" | "lease_conflict" | "db_error";
        attempts?: number;
        errorMsg?: string;
      }> => {
        if (typeof (adminClient as any)?.rpc !== "function") {
          return {
            ok: false,
            outcome: "db_error",
            errorMsg:
              "Mandatory PostgreSQL lease RPC fail_project_file_deletion_lease is unavailable (fail-closed).",
          };
        }

        let rpcRes: { data?: any; error?: any };
        try {
          rpcRes = await adminClient.rpc("fail_project_file_deletion_lease", {
            p_file_id: fileId,
            p_lease_token: leaseToken,
            p_error_message: formattedError,
          });
        } catch (rpcErr) {
          return {
            ok: false,
            outcome: "db_error",
            errorMsg: `Mandatory PostgreSQL lease RPC fail_project_file_deletion_lease failed (fail-closed): ${sanitizeSupabaseAdminError(
              rpcErr
            )}`,
          };
        }

        if (
          !rpcRes ||
          typeof rpcRes !== "object" ||
          rpcRes.error ||
          !rpcRes.data ||
          typeof rpcRes.data !== "object" ||
          Array.isArray(rpcRes.data)
        ) {
          return {
            ok: false,
            outcome: "db_error",
            errorMsg: `Mandatory PostgreSQL lease RPC fail_project_file_deletion_lease failed (fail-closed): ${sanitizeSupabaseAdminError(
              rpcRes?.error || "invalid RPC payload"
            )}`,
          };
        }

        const payload = rpcRes.data as Record<string, any>;
        if (payload.ok === true && payload.outcome === "recorded_pending") {
          return {
            ok: true,
            outcome: "recorded_pending",
            attempts: Number(payload.attempts ?? expectedAttempts),
          };
        }
        if (payload.outcome === "already_deleted") {
          return {
            ok: false,
            outcome: "already_deleted",
            attempts: Number(payload.attempts ?? expectedAttempts),
          };
        }
        if (payload.outcome === "lease_conflict") {
          return {
            ok: false,
            outcome: "lease_conflict",
            attempts: Number(payload.attempts ?? expectedAttempts),
          };
        }
        return {
          ok: false,
          outcome: "db_error",
          errorMsg: String(
            payload.code ??
              `fail_project_file_deletion_lease rejected (ok=${String(
                payload.ok
              )}, outcome=${String(payload.outcome)})`
          ),
        };
      };

      const runStateMachine = async (): Promise<DeleteProjectFileResult> => {
        const leaseAcquisition = await acquireDeletionLease();

        if (leaseAcquisition.outcome === "not_found") {
          return {
            found: false,
            deleted: false,
            state: "not_found",
            alreadyDeleted: false,
            storageOutcome: "no_storage_object",
            attempts: 0,
          };
        }

        if (leaseAcquisition.outcome === "already_deleted") {
          return {
            found: true,
            deleted: true,
            state: "deleted",
            alreadyDeleted: true,
            storageOutcome: "already_absent",
            attempts: leaseAcquisition.attempts,
          };
        }

        // Concurrence inter-instances : une autre instance serveur détient un bail actif non expiré sur ce fichier.
        // On attend brièvement sa finalisation ; si elle termine en `deleted`, on retourne un succès idempotent (alreadyDeleted: true)
        // sans effectuer un second appel Storage !
        if (leaseAcquisition.outcome === "in_progress") {
          for (let poll = 0; poll < 8; poll++) {
            await new Promise((r) => setTimeout(r, 25));
            const { data: polledRow } = await adminClient
              .from("project_files")
              .select("*")
              .eq("id", fileId)
              .maybeSingle();
            if (!polledRow || polledRow.deletion_state === "deleted") {
              return {
                found: true,
                deleted: true,
                state: "deleted",
                alreadyDeleted: true,
                storageOutcome: "already_absent",
                attempts: Number(polledRow?.deletion_attempts ?? leaseAcquisition.attempts),
              };
            }
          }
          throw new StorageDeletionPendingError(
            fileId,
            "A concurrent server instance is currently processing the deletion lease for this file; record is in deletion_pending.",
            "storage/deletion-pending-reconciliation"
          );
        }

        const nextAttempts = leaseAcquisition.attempts;
        const leasedRecord = leaseAcquisition.record ?? data;

        // 5-6. Suppression Storage côté serveur (`service_role`) et classification exacte du résultat
        let storageOutcome: StorageRemoveClassification | "no_storage_object" = "no_storage_object";
        let storageRawError: unknown = null;

        if (hasStoragePath) {
          let removeRes: any = null;
          try {
            removeRes = await adminClient.storage
              .from(PDI_STORAGE_BUCKET)
              .remove([String(leasedRecord.storage_path)]);
          } catch (err) {
            storageRawError = err;
          }
          storageOutcome = classifyStorageRemoveOutcome(removeRes, storageRawError);
          if (!rawErrExists(storageRawError) && removeRes?.error) {
            storageRawError = removeRes.error;
          }
        }

        // 7. Finalisation conditionnée au jeton propriétaire (`deletion_lease_token`)
        if (
          storageOutcome === "deleted" ||
          storageOutcome === "already_absent" ||
          storageOutcome === "no_storage_object"
        ) {
          const completion = await completeDeletionLease();

          if (!completion.ok) {
            // Si le bail a expiré pendant l'appel Storage et qu'un second worker a déjà finalisé la suppression,
            // on vérifie l'état en base : si `deleted`, le résultat global est un succès idempotent !
            if (completion.outcome === "lease_conflict") {
              const { data: checkAfterConflict } = await adminClient
                .from("project_files")
                .select("*")
                .eq("id", fileId)
                .maybeSingle();
              if (!checkAfterConflict || checkAfterConflict.deletion_state === "deleted") {
                return {
                  found: true,
                  deleted: true,
                  state: "deleted",
                  alreadyDeleted: true,
                  storageOutcome: "already_absent",
                  attempts: Number(checkAfterConflict?.deletion_attempts ?? nextAttempts),
                };
              }
              throw new StorageDeletionPendingError(
                fileId,
                `Deletion lease conflict during finalization (${completion.errorMsg ?? "DELETION_LEASE_CONFLICT"}); record remains in deletion_pending under another lease.`,
                "storage/deletion-lease-conflict",
                409
              );
            }

            await failDeletionLease(
              nextAttempts,
              `[finalize_failed:${storageOutcome}] ${completion.errorMsg ?? "unknown error"}`
            ).catch(() => {});

            throw new StorageDeletionPendingError(
              fileId,
              `Storage object removed (${storageOutcome}) but metadata finalization failed; record kept in deletion_pending for idempotent retry/reconciliation: ${
                completion.errorMsg ?? "unknown error"
              }`,
              "storage/deletion-reconciliation-error"
            );
          }

          if (completion.outcome === "already_deleted") {
            return {
              found: true,
              deleted: true,
              state: "deleted",
              alreadyDeleted: true,
              storageOutcome:
                storageOutcome === "no_storage_object"
                  ? "no_storage_object"
                  : "already_absent",
              attempts: nextAttempts,
            };
          }

          return {
            found: true,
            deleted: true,
            state: "deleted",
            alreadyDeleted: false,
            storageOutcome,
            attempts: nextAttempts,
          };
        }

        // 8. Erreur ambiguë ou certaine Storage : mise à jour conditionnée au jeton propriétaire (`fail_project_file_deletion_lease`).
        //    Si un autre worker a repris le bail expiré et finalisé en `deleted` entre-temps, `failDeletionLease` refuse de régresser `deleted` !
        const sanitizedErr = sanitizeSupabaseAdminError(storageRawError).slice(0, 460);
        const formattedErr = `[${storageOutcome}] ${sanitizedErr}`.slice(0, 500);
        const failUpdate = await failDeletionLease(nextAttempts, formattedErr);

        if (failUpdate.outcome === "already_deleted") {
          return {
            found: true,
            deleted: true,
            state: "deleted",
            alreadyDeleted: true,
            storageOutcome: "already_absent",
            attempts: failUpdate.attempts ?? nextAttempts,
          };
        }

        if (failUpdate.outcome === "lease_conflict") {
          throw new StorageDeletionPendingError(
            fileId,
            `Deletion lease conflict while recording Storage failure (${storageOutcome}); record remains in deletion_pending under another lease.`,
            "storage/deletion-lease-conflict",
            409
          );
        }

        if (failUpdate.outcome === "db_error") {
          throw new StorageDeletionPendingError(
            fileId,
            `Storage deletion failed (${storageOutcome}) and reconciliation metadata update also failed: ${
              failUpdate.errorMsg ?? "unknown error"
            }`,
            "storage/deletion-reconciliation-error"
          );
        }

        throw new StorageDeletionPendingError(
          fileId,
          `Storage deletion did not complete (${storageOutcome}); file kept in deletion_pending for safe idempotent retry or reconciliation: ${sanitizedErr}`,
          "storage/deletion-pending-reconciliation"
        );
      };

      const promise = runStateMachine();
      inFlightDeletions.set(fileId, promise);
      try {
        return await promise;
      } finally {
        if (inFlightDeletions.get(fileId) === promise) {
          inFlightDeletions.delete(fileId);
        }
      }
    },

    async reconcilePendingDeletions(options?: {
      batchSize?: number;
      minPendingAgeMs?: number;
      leaseDurationMs?: number;
      workerId?: string;
      now?: Date;
    }): Promise<PendingStorageReconciliationReport> {
      return reconcilePendingStorageDeletions(adminClient, options);
    },
  };
}

function rawErrExists(err: unknown): boolean {
  return err !== null && err !== undefined;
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

      // SA-01 Section 3 : Interdiction absolue de créer un deuxième Super Admin
      if (
        targetUid !== PROTECTED_PRIMARY_SUPER_ADMIN_UUID &&
        input.role === "super_admin"
      ) {
        return {
          ok: false as const,
          statusCode: 403,
          code: "auth/multiple-super-admins-forbidden",
          error:
            "La création ou la promotion d'un second Super Administrateur est strictement interdite.",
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

      const auditRes = await adminClient.from("audit_logs").insert({
        actor_user_id: input.actorUserId,
        target_user_id: targetUid,
        event_type: "admin_role_updated",
        resource_type: "profiles",
        resource_id: targetUid,
        severity: input.role === "super_admin" ? "critical" : "warning",
        metadata: {
          outcome: "success",
          capability: "admin.accounts.manage",
          newRole: input.role,
        },
      });

      if (
        auditRes === null ||
        auditRes === undefined ||
        typeof auditRes !== "object" ||
        Array.isArray(auditRes) ||
        !("error" in auditRes) ||
        (auditRes.error !== null && auditRes.error !== undefined)
      ) {
        throw new ServerDatabaseUnavailableError(
          "admin/audit-write-failed",
          "L'écriture obligatoire dans le journal d'audit administratif (public.audit_logs) a échoué."
        );
      }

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
      if (
        cleanCode.length < 6 ||
        cleanCode.length > 64 ||
        isRawLicenseHashInput(cleanCode)
      ) {
        return {
          ok: false,
          statusCode: 400,
          code: "license/invalid-code",
          error: "Code de licence invalide (format brut compris entre 6 et 64 caractères requis).",
        };
      }

      // Sécurité anti-pass-the-hash : transmettre uniquement le code utilisateur normalisé au moteur SQL
      // afin que le hash SHA-256 soit calculé côté PostgreSQL (aucune pré-substitution hash côté JS).
      const normalizedCode = normalizeLicenseCodeForHash(cleanCode);

      const { data, error } = await adminClient.rpc("activate_license_key_atomic", {
        p_user_id: input.userId,
        p_user_email: input.userEmail,
        p_license_code: normalizedCode,
      });

      if (error || !data) {
        throw new Error(
          `Supabase RPC activate_license_key_atomic failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }

      const result = data as {
        ok: boolean;
        statusCode: number;
        code?: string;
        error?: string;
        profile?: Record<string, unknown>;
        licenseKey?: Record<string, unknown>;
      };

      if (result.ok && result.licenseKey && typeof result.licenseKey === "object") {
        const sanitizedLicenseKey: Record<string, unknown> = { ...result.licenseKey };
        const rawReturnedCode = String(sanitizedLicenseKey.code ?? "");
        const codeMasked =
          typeof sanitizedLicenseKey.code_masked === "string" &&
          sanitizedLicenseKey.code_masked.trim()
            ? sanitizedLicenseKey.code_masked.trim()
            : maskStoredLicenseCodeForDisplay(
                rawReturnedCode,
                String(sanitizedLicenseKey.plan ?? ""),
                String(sanitizedLicenseKey.id ?? "")
              );
        delete sanitizedLicenseKey.code;
        delete sanitizedLicenseKey.code_hash;
        sanitizedLicenseKey.codeMasked = codeMasked;
        result.licenseKey = sanitizedLicenseKey;
      }

      if (result.ok && result.profile && typeof result.profile === "object") {
        const sanitizedProfile: Record<string, unknown> = { ...result.profile };
        delete sanitizedProfile.license_key;
        result.profile = sanitizedProfile;
      }

      return result;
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
      if (
        input.countryCode !== undefined &&
        input.countryCode !== null &&
        (typeof input.countryCode !== "string" ||
          !/^[A-Za-z]{2}$/.test(input.countryCode.trim()))
      ) {
        return {
          ok: false as const,
          statusCode: 400,
          code: "auth/invalid-country-code",
          error: "Code pays ISO alpha-2 valide requis (2 lettres, ex: DZ, FR).",
        };
      }

      const countryCode =
        typeof input.countryCode === "string" && /^[A-Za-z]{2}$/.test(input.countryCode.trim())
          ? input.countryCode.trim().toUpperCase()
          : "FR";

      // SA-04 LOT 02 : Enforcement serveur autoritatif des restrictions géographiques
      // avant toute vérification de licence ou création de compte dans Supabase Auth.
      const countryEligibility = await evaluateCountryEligibility(adminClient, countryCode);
      if (isCountryEligibilityFailure(countryEligibility)) {
        return {
          ok: false as const,
          statusCode: countryEligibility.statusCode,
          code:
            countryEligibility.statusCode === 403
              ? "auth/country-not-allowed"
              : countryEligibility.code,
          error: countryEligibility.error,
        };
      }
      const resolvedCountry = countryEligibility.country;
      const resolvedRouting = countryEligibility.routing;

      const rawActivationKey =
        typeof input.activationKey === "string" ? input.activationKey.trim() : "";

      // Validation préliminaire stricte si une clé d'activation est fournie lors de l'inscription :
      // CORRECTION A-02 : La clé est vérifiée en LECTURE SEULE avant toute création de compte Auth,
      // et n'est JAMAIS consommée ni activée tant que l'adresse email n'a pas été confirmée (`email_confirmed_at IS NOT NULL`).
      if (rawActivationKey.length > 0) {
        if (
          rawActivationKey.length < 6 ||
          rawActivationKey.length > 64 ||
          isRawLicenseHashInput(rawActivationKey)
        ) {
          return {
            ok: false as const,
            statusCode: 400,
            code: "license/invalid-code",
            error: "La clé de licence fournie est invalide (format brut 6 à 64 caractères requis).",
          };
        }

        const normalizedKey = normalizeLicenseCodeForHash(rawActivationKey);
        const canonicalHash = hashLicenseCodeSha256(rawActivationKey);
        const hashedUpper = toHashedLicenseStorageCode(rawActivationKey);
        const hashedLower = `sha256:${canonicalHash}`;
        const licenseTable = adminClient.from("license_keys") as unknown as {
          select?: (cols: string) => {
            eq?: (col: string, val: string) => {
              maybeSingle?: () => Promise<{
                data: {
                  id?: string;
                  code?: string;
                  code_hash?: string;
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
          type LicensePrecheckRow = {
            id?: string;
            code?: string;
            code_hash?: string;
            plan?: string;
            status?: string;
            assigned_to_email?: string | null;
            expires_at?: string | null;
          };
          let keyRow: LicensePrecheckRow | null = null;
          let keyErr: unknown = null;
          let precheckExecuted = false;

          const LICENSE_PRECHECK_CANONICAL_PROJECTION =
            "id, code_hash, plan, status, assigned_to_email, expires_at";
          const LICENSE_PRECHECK_LEGACY_PROJECTION =
            "id, code, plan, status, assigned_to_email, expires_at";

          // 1. Lookup canonique par code_hash (tolère 42703/PGRST204 avant migration SQL)
          const hashSelect = licenseTable.select(
            LICENSE_PRECHECK_CANONICAL_PROJECTION
          );
          const hashEq = hashSelect?.eq?.("code_hash", canonicalHash);
          if (typeof hashEq?.maybeSingle === "function") {
            precheckExecuted = true;
            const hashRes = await hashEq.maybeSingle();
            if (hashRes.error) {
              const pgCode = String((hashRes.error as Record<string, unknown>)?.code ?? "");
              if (pgCode !== "42703" && pgCode !== "PGRST204") {
                keyErr = hashRes.error;
              }
            } else if (hashRes.data) {
              keyRow = hashRes.data;
            }
          }

          // 2. Fallback explicite de compatibilité (SHA256:<HEX>, sha256:<hex>, legacy plaintext)
          if (!keyRow && !keyErr) {
            for (const candidate of [hashedUpper, hashedLower, normalizedKey]) {
              const selectBuilder = licenseTable.select(
                LICENSE_PRECHECK_LEGACY_PROJECTION
              );
              const eqBuilder = selectBuilder?.eq?.("code", candidate);
              if (typeof eqBuilder?.maybeSingle === "function") {
                precheckExecuted = true;
                const res = await eqBuilder.maybeSingle();
                if (res.error) {
                  keyErr = res.error;
                  break;
                }
                if (res.data) {
                  keyRow = res.data;
                  break;
                }
              }
            }
          }

          if (precheckExecuted) {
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
            country: input.country?.trim() || resolvedCountry.name,
            country_code: resolvedCountry.code,
            city: input.city?.trim() || null,
            payment_gateway: resolvedRouting.provider,
            currency: resolvedRouting.profileCurrency,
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
      const parsedRating = Number(input.rating ?? 5);
      const rating = Math.min(
        5,
        Math.max(1, Math.round(Number.isFinite(parsedRating) ? parsedRating : 5))
      );
      const rawUserName = typeof input.userName === "string" ? input.userName.trim() : "";
      const safeUserName = (
        rawUserName.length > 0 ? rawUserName : "Utilisateur PD&I"
      ).slice(0, 100);
      const safeTitle = String(input.title ?? "").trim().slice(0, 200);
      const safeMessage = String(input.message ?? "").trim().slice(0, 4000);

      if (!safeTitle || !safeMessage) {
        throw new Error("Titre et message requis pour enregistrer un retour.");
      }

      const { data, error } = await adminClient
        .from("feedback")
        .insert({
          user_id: input.userId,
          user_email: input.userEmail,
          user_name: safeUserName,
          category,
          rating,
          title: safeTitle,
          message: safeMessage,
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

    async getPublicCountryRestrictions(): Promise<{
      countries: readonly PdiCountryConfig[];
      sourceStatus: "database" | "default_fallback";
    }> {
      const state = await getCanonicalCountryRestrictionsState(adminClient);
      if (state.status === "source_unavailable") {
        throw new SupabaseAdminSa04Error(
          "settings/country-restrictions-unavailable",
          503,
          `Regional country restrictions configuration is temporarily unavailable: ${state.errorMessage}`
        );
      }
      if (state.status === "invalid_config") {
        throw new SupabaseAdminSa04Error(
          "settings/country-restrictions-invalid",
          503,
          `Stored country restrictions configuration is invalid: ${state.errorMessage}`
        );
      }
      return {
        countries: state.value.countries,
        sourceStatus: state.status,
      };
    },
  };
}
