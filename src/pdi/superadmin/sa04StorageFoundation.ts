/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 05 FIX-01 (WORKFLOW 4.3.2)
 * Contrats typés partagés (sans secret ni dépendance serveur) pour la
 * consultation READ-ONLY du Storage Supabase en console Super Admin :
 * - États de suppression (`active`, `deletion_pending`, `deleted`)
 * - Verdicts de diagnostic explicites (`PASS`, `FAIL`, `NOT_VERIFIABLE`)
 * - Validation stricte des filtres, du tri et du payload serveur
 * ============================================================================
 */

import type {
  Sa04StorageQuotaParityAnomalyKind,
  Sa04StorageQuotaParityAnomalySample,
  Sa04StorageQuotaParityReport,
} from "./sa04StorageAccounting.js";

export type {
  Sa04StorageQuotaParityAnomalyKind,
  Sa04StorageQuotaParityAnomalySample,
  Sa04StorageQuotaParityReport,
};

export const SA04_STORAGE_DELETION_STATES = [
  "active",
  "deletion_pending",
  "deleted",
] as const;

export type Sa04StorageDeletionState =
  (typeof SA04_STORAGE_DELETION_STATES)[number];

export const SA04_STORAGE_FILE_KINDS = [
  "storage_file",
  "drive_file",
  "isometric",
  "cad_export",
  "attachment",
] as const;

export type Sa04StorageFileKind = (typeof SA04_STORAGE_FILE_KINDS)[number];

export const SA04_STORAGE_DIAGNOSTIC_VERDICTS = [
  "PASS",
  "FAIL",
  "NOT_VERIFIABLE",
] as const;

export type Sa04StorageDiagnosticVerdict =
  (typeof SA04_STORAGE_DIAGNOSTIC_VERDICTS)[number];

export const SA04_STORAGE_ALLOWED_SORT_BY = [
  "updated_at",
  "created_at",
  "size_bytes",
  "name",
  "deletion_state",
  "deletion_attempts",
] as const;

export type Sa04StorageSortBy = (typeof SA04_STORAGE_ALLOWED_SORT_BY)[number];

export const SA04_STORAGE_ALLOWED_SORT_DIR = ["asc", "desc"] as const;

export type Sa04StorageSortDir = (typeof SA04_STORAGE_ALLOWED_SORT_DIR)[number];

export const SA04_STORAGE_DEFAULT_PAGE_SIZE = 20;
export const SA04_STORAGE_MAX_PAGE_SIZE = 100;
export const SA04_STORAGE_MAX_SEARCH_LENGTH = 120;

export const SA04_STORAGE_ALLOWED_QUERY_KEYS: ReadonlySet<string> = new Set([
  "page",
  "pageSize",
  "search",
  "deletionState",
  "fileKind",
  "hasError",
  "projectId",
  "ownerId",
  "sortBy",
  "sortDir",
]);

export interface Sa04StorageDiagnosticCheck {
  readonly id: string;
  readonly labelEn: string;
  readonly labelFr: string;
  readonly verdict: Sa04StorageDiagnosticVerdict;
  readonly source: string;
  readonly detail: string;
}

export interface Sa04StorageRuntimeSummary {
  readonly bucketName: string;
  readonly deploymentTarget: string | null;
  readonly maxUploadBytes: number | null;
  readonly maxUploadLabel: string | null;
  readonly preferredTransport: string | null;
  readonly allowedMimeTypesCount: number;
  readonly allowedExtensionsCount: number;
  readonly runtimeConfigStatus: "PASS" | "FAIL";
  readonly runtimeConfigError: string | null;
}

export interface Sa04StoragePhysicalAuditLimits {
  readonly pageSize: number;
  readonly maxObjects: number;
  readonly maxDepth: number;
  readonly maxFolders: number;
  readonly maxListCalls: number;
}

export type Sa04StoragePhysicalAuditAnomalyKind =
  | "orphan_physical_object"
  | "missing_physical_object"
  | "pending_deletion_object_present"
  | "non_canonical_path"
  | "unverifiable_entry";

export interface Sa04StoragePhysicalAuditAnomalySample {
  readonly kind: Sa04StoragePhysicalAuditAnomalyKind;
  readonly path: string | null;
  readonly fileId: string | null;
  readonly deletionState: string | null;
  readonly reason: string;
}

export interface Sa04StoragePhysicalBucketAuditReport {
  readonly verdict: Sa04StorageDiagnosticVerdict;
  readonly bucketName: string;
  readonly physicalObjectsInspected: number;
  readonly physicalBucketBytes: number | null;
  readonly metadataRecordsInspected: number;
  readonly confirmedOrphanObjectsCount: number;
  readonly missingPhysicalObjectsCount: number;
  readonly pendingDeletionWithPhysicalObjectCount: number;
  readonly nonCanonicalOrInconsistentPathsCount: number;
  readonly unverifiableCasesCount: number;
  readonly truncated: boolean;
  readonly truncationReason: string | null;
  readonly limits: Sa04StoragePhysicalAuditLimits;
  readonly anomaliesSample: readonly Sa04StoragePhysicalAuditAnomalySample[];
}

export interface Sa04StorageConsumptionSummary {
  readonly totalMetadataRecords: number;
  readonly storageFilesCount: number;
  readonly activeFilesCount: number;
  readonly deletionPendingCount: number;
  readonly deletedFilesCount: number;
  readonly recordsWithDeletionErrorsCount: number;
  readonly activeLeaseCount: number;
  readonly expiredLeaseCount: number;
  readonly recordedActiveBytes: number;
  readonly recordedPendingBytes: number;
  readonly recordedTotalBytes: number;
  readonly recordsMissingSizeBytesCount: number;
  readonly recordsWithChecksumCount: number;
  readonly profilesReportedStorageUsedKb: number | null;
  readonly physicalBucketBytes: number | null;
  readonly physicalBucketObjectCount: number | null;
  readonly physicalBucketVerificationStatus: Sa04StorageDiagnosticVerdict;
}

export interface Sa04StorageFileRecordItem {
  readonly id: string;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly ownerId: string | null;
  readonly ownerEmail: string | null;
  readonly ownerName: string | null;
  readonly name: string;
  readonly fileKind: string;
  readonly mimeType: string;
  readonly sizeBytes: number | null;
  readonly storageBucket: string | null;
  readonly storagePath: string | null;
  readonly checksumSha256: string | null;
  readonly hasChecksum: boolean;
  readonly status: string;
  readonly deletionState: string;
  readonly deletionRequestedAt: string | null;
  readonly deletionCompletedAt: string | null;
  readonly deletionAttempts: number;
  readonly deletionLastError: string | null;
  readonly deletionRequestedBy: string | null;
  readonly hasActiveLease: boolean;
  readonly deletionLeaseExpiresAt: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

export interface Sa04StoragePagination {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly totalPages: number;
  readonly hasNextPage: boolean;
  readonly hasPrevPage: boolean;
}

export interface Sa04StorageAppliedFilters {
  readonly search: string | null;
  readonly deletionState: Sa04StorageDeletionState | null;
  readonly fileKind: Sa04StorageFileKind | null;
  readonly hasError: boolean | null;
  readonly projectId: string | null;
  readonly ownerId: string | null;
  readonly sortBy: Sa04StorageSortBy;
  readonly sortDir: Sa04StorageSortDir;
}

export interface Sa04StorageReadOnlyPayload {
  readonly readOnly: true;
  readonly generatedAt: string;
  readonly dataSources: {
    readonly metadataTable: "public.project_files";
    readonly projectsTable: "public.projects";
    readonly profilesTable: "public.profiles";
    readonly physicalBucket: "pdi-project-files" | "NOT_VERIFIABLE";
  };
  readonly runtime: Sa04StorageRuntimeSummary;
  readonly summary: Sa04StorageConsumptionSummary;
  readonly physicalBucketAudit?: Sa04StoragePhysicalBucketAuditReport;
  readonly quotaParityAudit?: Sa04StorageQuotaParityReport;
  readonly diagnostics: readonly Sa04StorageDiagnosticCheck[];
  readonly items: readonly Sa04StorageFileRecordItem[];
  readonly pagination: Sa04StoragePagination;
  readonly appliedFilters: Sa04StorageAppliedFilters;
}

export function isValidSa04StorageDeletionState(
  value: unknown
): value is Sa04StorageDeletionState {
  return (
    typeof value === "string" &&
    (SA04_STORAGE_DELETION_STATES as readonly string[]).includes(value)
  );
}

export function isValidSa04StorageFileKind(
  value: unknown
): value is Sa04StorageFileKind {
  return (
    typeof value === "string" &&
    (SA04_STORAGE_FILE_KINDS as readonly string[]).includes(value)
  );
}

export function isValidSa04StorageDiagnosticVerdict(
  value: unknown
): value is Sa04StorageDiagnosticVerdict {
  return (
    typeof value === "string" &&
    (SA04_STORAGE_DIAGNOSTIC_VERDICTS as readonly string[]).includes(value)
  );
}

export function isValidSa04StorageSortBy(
  value: unknown
): value is Sa04StorageSortBy {
  return (
    typeof value === "string" &&
    (SA04_STORAGE_ALLOWED_SORT_BY as readonly string[]).includes(value)
  );
}

export function isValidSa04StorageSortDir(
  value: unknown
): value is Sa04StorageSortDir {
  return (
    typeof value === "string" &&
    (SA04_STORAGE_ALLOWED_SORT_DIR as readonly string[]).includes(value)
  );
}

export function validateSa04StorageReadOnlyPayload(
  candidate: unknown
): Sa04StorageReadOnlyPayload | null {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return null;
  }
  const obj = candidate as Record<string, unknown>;
  if (obj.readOnly !== true || typeof obj.generatedAt !== "string") {
    return null;
  }
  const summary = obj.summary as Record<string, unknown> | undefined;
  const runtime = obj.runtime as Record<string, unknown> | undefined;
  const pagination = obj.pagination as Record<string, unknown> | undefined;
  const dataSources = obj.dataSources as Record<string, unknown> | undefined;
  if (
    !summary ||
    typeof summary !== "object" ||
    typeof summary.totalMetadataRecords !== "number" ||
    typeof summary.activeFilesCount !== "number" ||
    typeof summary.deletionPendingCount !== "number" ||
    typeof summary.deletedFilesCount !== "number" ||
    typeof summary.recordedActiveBytes !== "number" ||
    !isValidSa04StorageDiagnosticVerdict(summary.physicalBucketVerificationStatus)
  ) {
    return null;
  }
  if (
    !runtime ||
    typeof runtime !== "object" ||
    typeof runtime.bucketName !== "string" ||
    (runtime.runtimeConfigStatus !== "PASS" && runtime.runtimeConfigStatus !== "FAIL")
  ) {
    return null;
  }
  if (
    !pagination ||
    typeof pagination !== "object" ||
    typeof pagination.page !== "number" ||
    typeof pagination.pageSize !== "number" ||
    typeof pagination.total !== "number" ||
    typeof pagination.totalPages !== "number"
  ) {
    return null;
  }
  if (
    !dataSources ||
    typeof dataSources !== "object" ||
    dataSources.metadataTable !== "public.project_files" ||
    (dataSources.physicalBucket !== "NOT_VERIFIABLE" &&
      dataSources.physicalBucket !== "pdi-project-files")
  ) {
    return null;
  }
  if (obj.physicalBucketAudit !== undefined) {
    const audit = obj.physicalBucketAudit as Record<string, unknown> | null;
    if (
      !audit ||
      typeof audit !== "object" ||
      Array.isArray(audit) ||
      !isValidSa04StorageDiagnosticVerdict(audit.verdict) ||
      typeof audit.physicalObjectsInspected !== "number" ||
      typeof audit.metadataRecordsInspected !== "number" ||
      typeof audit.confirmedOrphanObjectsCount !== "number" ||
      typeof audit.missingPhysicalObjectsCount !== "number" ||
      typeof audit.pendingDeletionWithPhysicalObjectCount !== "number" ||
      typeof audit.nonCanonicalOrInconsistentPathsCount !== "number" ||
      typeof audit.unverifiableCasesCount !== "number" ||
      typeof audit.truncated !== "boolean" ||
      (audit.truncated === true && audit.verdict === "PASS")
    ) {
      return null;
    }
  }
  if (obj.quotaParityAudit !== undefined) {
    const parity = obj.quotaParityAudit as Record<string, unknown> | null;
    if (
      !parity ||
      typeof parity !== "object" ||
      Array.isArray(parity) ||
      !isValidSa04StorageDiagnosticVerdict(parity.verdict) ||
      !isValidSa04StorageDiagnosticVerdict(parity.metadataVsProfileVerdict) ||
      !isValidSa04StorageDiagnosticVerdict(parity.physicalParityVerdict) ||
      parity.bytesPerKb !== 1024 ||
      typeof parity.profilesSourceComplete !== "boolean" ||
      typeof parity.profilesComparedCount !== "number" ||
      typeof parity.inconsistentProfilesCount !== "number" ||
      typeof parity.missingProfilesForOwnersCount !== "number" ||
      typeof parity.totalMetadataActiveBytes !== "number" ||
      typeof parity.totalMetadataPendingBytes !== "number" ||
      typeof parity.totalMetadataAccountedBytes !== "number" ||
      typeof parity.totalMetadataExpectedKb !== "number" ||
      !Array.isArray(parity.anomaliesSample) ||
      (parity.profilesSourceComplete === false &&
        parity.metadataVsProfileVerdict === "PASS") ||
      (parity.metadataVsProfileVerdict !== "PASS" && parity.verdict === "PASS") ||
      (parity.physicalParityVerdict !== "PASS" && parity.verdict === "PASS") ||
      ((parity.metadataVsProfileVerdict === "FAIL" ||
        parity.physicalParityVerdict === "FAIL") &&
        parity.verdict !== "FAIL")
    ) {
      return null;
    }
  }
  if (!Array.isArray(obj.items) || !Array.isArray(obj.diagnostics)) {
    return null;
  }
  for (const diag of obj.diagnostics) {
    if (
      !diag ||
      typeof diag !== "object" ||
      typeof (diag as Record<string, unknown>).id !== "string" ||
      !isValidSa04StorageDiagnosticVerdict((diag as Record<string, unknown>).verdict)
    ) {
      return null;
    }
  }
  return candidate as Sa04StorageReadOnlyPayload;
}
