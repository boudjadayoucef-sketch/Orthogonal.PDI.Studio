/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 05 FIX-03 (WORKFLOW 4.3.2)
 * SÉMANTIQUE DE COMPTABILISATION STORAGE, CONVERSION D'UNITÉS & PARITÉ QUOTA
 * ============================================================================
 *
 * Module 100 % pur et portable (zéro import serveur, zéro `process.env`,
 * zéro secret, zéro mutation distante).
 *
 * Convention officielle du projet (cohérente avec `PDI_MAX_UPLOAD_BYTES = 50 * 1024 * 1024`,
 * `formatBytesLabel` et `public.profiles.storage_used_kb integer CHECK (>= 0)`) :
 * - 1 KB comptabilisé = 1 024 octets (kibioctet binaire, KiB).
 * - Conversion déterministe d'un total d'octets par propriétaire vers `storage_used_kb` :
 *   - 0 octet -> 0 KB
 *   - > 0 octet -> `Math.ceil(totalBytes / 1024)` (un fichier de 1..1024 octets consomme 1 KB,
 *     jamais 0 KB, et l'agrégation en octets par propriétaire évite la dérive d'arrondi par fichier).
 * - Règles FIX-03.1 :
 *   - Seuls les fichiers Storage (`file_kind === "storage_file"` ou `storage_path` non vide)
 *     en état `active` OU `deletion_pending` entrent dans la consommation attendue.
 *   - Un fichier `deletion_pending` conserve sa consommation tant que la suppression physique
 *     n'est pas confirmée (`deleted`).
 *   - Un fichier `deleted` n'est plus comptabilisé.
 *   - Les fichiers non Storage et les lignes sans taille ou sans propriétaire valide sont
 *     classés explicitement (jamais silencieusement assimilés à 0).
 */

import type {
  Sa04StorageDiagnosticVerdict,
  Sa04StoragePhysicalBucketAuditReport,
} from "./sa04StorageFoundation.js";

export const SA04_STORAGE_BYTES_PER_KB = 1024 as const;
export const SA04_STORAGE_MAX_PG_INTEGER = 2_147_483_647 as const;
export const SA04_STORAGE_UNIT_CONVENTION = "binary_kib_ceil" as const;
export const SA04_STORAGE_QUOTA_PARITY_DEFAULT_TOLERANCE_KB = 0 as const;
export const SA04_STORAGE_QUOTA_PARITY_MAX_ANOMALIES_SAMPLE = 50 as const;

export const SA04_STORAGE_ACCOUNTING_RULES = Object.freeze([
  "1. Un upload n'est comptabilisé qu'après confirmation conjointe de l'objet Storage et de la métadonnée public.project_files.",
  "2. Un upload échoué n'augmente jamais la consommation.",
  "3. Un upload dont la compensation Storage échoue est tracé comme anomalie potentiellement résiduelle sans faux succès.",
  "4. Une suppression demandée (deletion_pending) ne diminue pas le compteur avant confirmation de la suppression physique.",
  "5. Une suppression finalisée (deleted) ne doit diminuer le compteur qu'une seule fois.",
  "6. Une suppression déjà terminée (idempotente) ne provoque jamais une seconde décrémentation.",
  "7. Une suppression en attente (deletion_pending) conserve la consommation cohérente avec l'objet physique encore présent.",
  "8. Une erreur de suppression ou un conflit de lease ne diminue jamais le compteur.",
  "9. La réconciliation périodique applique strictement les mêmes règles de transition deletion_pending -> deleted.",
  "10. Les fichiers non Storage, les tailles nulles/invalides et les propriétaires invalides sont traités explicitement.",
] as const);

const STRICT_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STRICT_NON_NEGATIVE_INT_STRING_REGEX = /^\d+$/;

/**
 * Valide strictement une taille en octets (`bigint >= 0` en base, entier sûr non négatif).
 * Retourne `null` pour toute valeur nulle, absente, négative, flottante, NaN, Infinity ou non entière.
 */
export function parseStrictNonNegativeIntegerBytes(raw: unknown): number | null {
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      return null;
    }
    return raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || !STRICT_NON_NEGATIVE_INT_STRING_REGEX.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      return null;
    }
    return parsed;
  }
  return null;
}

/**
 * Valide strictement une valeur de `public.profiles.storage_used_kb`
 * (`integer NOT NULL DEFAULT 0 CHECK (storage_used_kb >= 0)`).
 */
export function parseStrictNonNegativeStorageUsedKb(raw: unknown): number | null {
  const parsed = parseStrictNonNegativeIntegerBytes(raw);
  if (parsed === null || parsed > SA04_STORAGE_MAX_PG_INTEGER) {
    return null;
  }
  return parsed;
}

/**
 * Convertit une taille en octets (entier non négatif strict) en unité entière `storage_used_kb`
 * selon la convention officielle `binary_kib_ceil` (1 KB = 1 024 octets, arrondi supérieur).
 *
 * - 0 octet -> 0 KB
 * - 1..1024 octets -> 1 KB
 * - 1025..2048 octets -> 2 KB
 * - entrée invalide / nulle / négative / flottante / dépassement PG integer -> `null`
 */
export function bytesToStorageUsedKb(rawBytes: unknown): number | null {
  const bytes = parseStrictNonNegativeIntegerBytes(rawBytes);
  if (bytes === null) {
    return null;
  }
  if (bytes === 0) {
    return 0;
  }
  const kb = Math.ceil(bytes / SA04_STORAGE_BYTES_PER_KB);
  if (!Number.isSafeInteger(kb) || kb < 0 || kb > SA04_STORAGE_MAX_PG_INTEGER) {
    return null;
  }
  return kb;
}

/**
 * Convertit une valeur `storage_used_kb` entière non négative en octets (kb * 1024).
 */
export function storageUsedKbToBytes(rawKb: unknown): number | null {
  const kb = parseStrictNonNegativeStorageUsedKb(rawKb);
  if (kb === null) {
    return null;
  }
  const bytes = kb * SA04_STORAGE_BYTES_PER_KB;
  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    return null;
  }
  return bytes;
}

export type Sa04StorageAccountingRowCategory =
  | "active_storage_file"
  | "deletion_pending_storage_file"
  | "deleted_excluded"
  | "non_storage_file"
  | "missing_owner"
  | "invalid_size_bytes"
  | "unverifiable_state";

export interface Sa04StorageAccountingRowInput {
  readonly id: string;
  readonly ownerId: string | null;
  readonly fileKind: string | null;
  readonly storagePath: string | null;
  readonly sizeBytes: unknown;
  readonly deletionState: string | null;
}

export type Sa04StorageAccountingRowClassification =
  | {
      readonly includedInQuota: true;
      readonly category: "active_storage_file" | "deletion_pending_storage_file";
      readonly ownerId: string;
      readonly sizeBytes: number;
    }
  | {
      readonly includedInQuota: false;
      readonly category:
        | "deleted_excluded"
        | "non_storage_file"
        | "missing_owner"
        | "invalid_size_bytes"
        | "unverifiable_state";
      readonly ownerId: string | null;
      readonly reason: string;
    };

/**
 * Classifie de manière déterministe une ligne `public.project_files` pour la comptabilisation Storage.
 */
export function classifyProjectFileForAccounting(
  row: Sa04StorageAccountingRowInput
): Sa04StorageAccountingRowClassification {
  const hasStoragePath =
    typeof row.storagePath === "string" && row.storagePath.trim().length > 0;
  const isStorageFile = row.fileKind === "storage_file" || hasStoragePath;

  if (!isStorageFile) {
    return {
      includedInQuota: false,
      category: "non_storage_file",
      ownerId:
        typeof row.ownerId === "string" && STRICT_UUID_REGEX.test(row.ownerId.trim())
          ? row.ownerId.trim()
          : null,
      reason: "Non-storage project file excluded from Supabase Storage consumption.",
    };
  }

  const rawState =
    typeof row.deletionState === "string" && row.deletionState.trim().length > 0
      ? row.deletionState.trim()
      : "active";

  if (rawState === "deleted") {
    return {
      includedInQuota: false,
      category: "deleted_excluded",
      ownerId:
        typeof row.ownerId === "string" && STRICT_UUID_REGEX.test(row.ownerId.trim())
          ? row.ownerId.trim()
          : null,
      reason: "Terminal deleted file excluded from active/pending consumption.",
    };
  }

  if (rawState !== "active" && rawState !== "deletion_pending") {
    return {
      includedInQuota: false,
      category: "unverifiable_state",
      ownerId:
        typeof row.ownerId === "string" && STRICT_UUID_REGEX.test(row.ownerId.trim())
          ? row.ownerId.trim()
          : null,
      reason: `Unsupported deletion_state '${rawState}' cannot be accounted safely.`,
    };
  }

  const cleanOwnerId =
    typeof row.ownerId === "string" && STRICT_UUID_REGEX.test(row.ownerId.trim())
      ? row.ownerId.trim()
      : null;
  if (!cleanOwnerId) {
    return {
      includedInQuota: false,
      category: "missing_owner",
      ownerId: null,
      reason: "Active/pending storage metadata row is missing a valid UUID owner_id.",
    };
  }

  const parsedBytes = parseStrictNonNegativeIntegerBytes(row.sizeBytes);
  if (parsedBytes === null) {
    return {
      includedInQuota: false,
      category: "invalid_size_bytes",
      ownerId: cleanOwnerId,
      reason: "Active/pending storage metadata row has null or invalid size_bytes.",
    };
  }

  return {
    includedInQuota: true,
    category:
      rawState === "deletion_pending"
        ? "deletion_pending_storage_file"
        : "active_storage_file",
    ownerId: cleanOwnerId,
    sizeBytes: parsedBytes,
  };
}

export type Sa04StorageQuotaParityAnomalyKind =
  | "profile_counter_higher"
  | "profile_counter_lower"
  | "profile_missing_for_owner"
  | "invalid_profile_counter"
  | "invalid_metadata_size"
  | "missing_metadata_owner"
  | "unverifiable_metadata_state"
  | "physical_bytes_mismatch"
  | "source_unverifiable";

export interface Sa04StorageQuotaParityAnomalySample {
  readonly kind: Sa04StorageQuotaParityAnomalyKind;
  readonly ownerId: string | null;
  readonly fileId: string | null;
  readonly declaredKb: number | null;
  readonly expectedKb: number | null;
  readonly deltaKb: number | null;
  readonly activeBytes: number | null;
  readonly pendingBytes: number | null;
  readonly reason: string;
}

export interface Sa04StorageQuotaParityReport {
  readonly verdict: Sa04StorageDiagnosticVerdict;
  readonly metadataVsProfileVerdict: Sa04StorageDiagnosticVerdict;
  readonly physicalParityVerdict: Sa04StorageDiagnosticVerdict;
  readonly unitConvention: typeof SA04_STORAGE_UNIT_CONVENTION;
  readonly bytesPerKb: typeof SA04_STORAGE_BYTES_PER_KB;
  readonly toleranceKb: number;
  readonly profilesSourceComplete: boolean;
  readonly profilesSourceFailureReason: string | null;
  readonly profilesComparedCount: number;
  readonly unverifiableProfilesCount: number;
  readonly invalidSizeBytesRowsCount: number;
  readonly missingOwnerMetadataRowsCount: number;
  readonly nonStorageRowsExcludedCount: number;
  readonly deletedRowsExcludedCount: number;
  readonly inconsistentProfilesCount: number;
  readonly missingProfilesForOwnersCount: number;
  readonly totalProfilesDeclaredKb: number | null;
  readonly totalMetadataActiveBytes: number;
  readonly totalMetadataPendingBytes: number;
  readonly totalMetadataAccountedBytes: number;
  readonly totalMetadataExpectedKb: number;
  readonly totalDeltaKb: number | null;
  readonly physicalBucketBytes: number | null;
  readonly physicalVsAccountedBytesDelta: number | null;
  readonly anomaliesSample: readonly Sa04StorageQuotaParityAnomalySample[];
  readonly detail: string;
}

export interface Sa04StorageProfilesReadSnapshot {
  readonly complete: boolean;
  readonly failureReason: string | null;
  readonly pagesFetched: number;
  readonly profiles: ReadonlyArray<{
    readonly id: string;
    readonly rawStorageUsedKb: unknown;
  }>;
}

export interface EvaluateStorageQuotaParityInput {
  readonly metadataRows: readonly Sa04StorageAccountingRowInput[];
  readonly profilesSnapshot: Sa04StorageProfilesReadSnapshot;
  readonly physicalBucketAudit: Sa04StoragePhysicalBucketAuditReport;
  readonly toleranceKb?: number;
}

/**
 * Évalue en lecture seule et de manière strictement déterministe la parité entre :
 * - A. `public.project_files.size_bytes` (actifs + deletion_pending Storage, groupés par `owner_id`)
 * - B. `public.profiles.storage_used_kb` (lu exhaustivement et paginé)
 * - C. Les objets physiques inspectés par FIX-02 (`physicalBucketAudit`)
 *
 * Garanties fail-closed :
 * - Aucune correction automatique, aucune mutation.
 * - Zéro PII (ni email, ni nom) dans les échantillons d'anomalies.
 * - Jamais `PASS` si une source est incomplète, tronquée, en dérive ou si la parité physique
 *   est `NOT_VERIFIABLE` (la parité métadonnées-vs-profil reste néanmoins évaluée séparément
 *   dans `metadataVsProfileVerdict`).
 */
export function evaluateStorageQuotaParityReadOnly(
  input: EvaluateStorageQuotaParityInput
): Sa04StorageQuotaParityReport {
  const toleranceKb =
    typeof input.toleranceKb === "number" &&
    Number.isInteger(input.toleranceKb) &&
    input.toleranceKb >= 0
      ? input.toleranceKb
      : SA04_STORAGE_QUOTA_PARITY_DEFAULT_TOLERANCE_KB;

  const anomaliesSample: Sa04StorageQuotaParityAnomalySample[] = [];
  const pushAnomaly = (sample: Sa04StorageQuotaParityAnomalySample) => {
    if (anomaliesSample.length < SA04_STORAGE_QUOTA_PARITY_MAX_ANOMALIES_SAMPLE) {
      anomaliesSample.push(sample);
    }
  };

  // 1. Agrégation des métadonnées `public.project_files` par propriétaire
  const ownerTotals = new Map<
    string,
    { activeBytes: number; pendingBytes: number; hasInvalidSize: boolean }
  >();
  const ensureOwner = (ownerId: string) => {
    let bucket = ownerTotals.get(ownerId);
    if (!bucket) {
      bucket = { activeBytes: 0, pendingBytes: 0, hasInvalidSize: false };
      ownerTotals.set(ownerId, bucket);
    }
    return bucket;
  };

  let totalMetadataActiveBytes = 0;
  let totalMetadataPendingBytes = 0;
  let invalidSizeBytesRowsCount = 0;
  let missingOwnerMetadataRowsCount = 0;
  let unverifiableStateRowsCount = 0;
  let nonStorageRowsExcludedCount = 0;
  let deletedRowsExcludedCount = 0;

  for (const row of input.metadataRows) {
    const classified = classifyProjectFileForAccounting(row);
    if (classified.includedInQuota) {
      const bucket = ensureOwner(classified.ownerId);
      if (classified.category === "active_storage_file") {
        bucket.activeBytes += classified.sizeBytes;
        totalMetadataActiveBytes += classified.sizeBytes;
      } else {
        bucket.pendingBytes += classified.sizeBytes;
        totalMetadataPendingBytes += classified.sizeBytes;
      }
      continue;
    }

    switch (classified.category) {
      case "non_storage_file":
        nonStorageRowsExcludedCount += 1;
        break;
      case "deleted_excluded":
        deletedRowsExcludedCount += 1;
        break;
      case "missing_owner":
        missingOwnerMetadataRowsCount += 1;
        pushAnomaly({
          kind: "missing_metadata_owner",
          ownerId: null,
          fileId: row.id || null,
          declaredKb: null,
          expectedKb: null,
          deltaKb: null,
          activeBytes: null,
          pendingBytes: null,
          reason: classified.reason,
        });
        break;
      case "invalid_size_bytes":
        invalidSizeBytesRowsCount += 1;
        if (classified.ownerId) {
          ensureOwner(classified.ownerId).hasInvalidSize = true;
        }
        pushAnomaly({
          kind: "invalid_metadata_size",
          ownerId: classified.ownerId,
          fileId: row.id || null,
          declaredKb: null,
          expectedKb: null,
          deltaKb: null,
          activeBytes: null,
          pendingBytes: null,
          reason: classified.reason,
        });
        break;
      case "unverifiable_state":
        unverifiableStateRowsCount += 1;
        if (classified.ownerId) {
          ensureOwner(classified.ownerId).hasInvalidSize = true;
        }
        pushAnomaly({
          kind: "unverifiable_metadata_state",
          ownerId: classified.ownerId,
          fileId: row.id || null,
          declaredKb: null,
          expectedKb: null,
          deltaKb: null,
          activeBytes: null,
          pendingBytes: null,
          reason: classified.reason,
        });
        break;
    }
  }

  const totalMetadataAccountedBytes =
    totalMetadataActiveBytes + totalMetadataPendingBytes;

  let totalMetadataExpectedKb = 0;
  let expectedKbOverflow = false;
  for (const [, totals] of ownerTotals) {
    const ownerKb = bytesToStorageUsedKb(totals.activeBytes + totals.pendingBytes);
    if (ownerKb === null) {
      expectedKbOverflow = true;
    } else {
      totalMetadataExpectedKb += ownerKb;
    }
  }

  // 2. Évaluation de la source `public.profiles.storage_used_kb`
  let profilesComparedCount = 0;
  let unverifiableProfilesCount = 0;
  let inconsistentProfilesCount = 0;
  let missingProfilesForOwnersCount = 0;
  let totalProfilesDeclaredKb: number | null = null;
  let totalDeltaKb: number | null = null;
  let metadataVsProfileVerdict: Sa04StorageDiagnosticVerdict;

  if (!input.profilesSnapshot.complete) {
    metadataVsProfileVerdict = "NOT_VERIFIABLE";
    pushAnomaly({
      kind: "source_unverifiable",
      ownerId: null,
      fileId: null,
      declaredKb: null,
      expectedKb: null,
      deltaKb: null,
      activeBytes: totalMetadataActiveBytes,
      pendingBytes: totalMetadataPendingBytes,
      reason:
        input.profilesSnapshot.failureReason ??
        "Unable to read public.profiles exhaustively; quota parity is NOT_VERIFIABLE.",
    });
  } else {
    let declaredSum = 0;
    const seenProfileIds = new Set<string>();

    for (const profile of input.profilesSnapshot.profiles) {
      const profileId = profile.id.trim();
      seenProfileIds.add(profileId);
      const ownerMeta = ownerTotals.get(profileId) ?? {
        activeBytes: 0,
        pendingBytes: 0,
        hasInvalidSize: false,
      };
      const declaredKb = parseStrictNonNegativeStorageUsedKb(
        profile.rawStorageUsedKb
      );

      if (declaredKb === null) {
        unverifiableProfilesCount += 1;
        inconsistentProfilesCount += 1;
        pushAnomaly({
          kind: "invalid_profile_counter",
          ownerId: profileId,
          fileId: null,
          declaredKb: null,
          expectedKb: ownerMeta.hasInvalidSize
            ? null
            : bytesToStorageUsedKb(ownerMeta.activeBytes + ownerMeta.pendingBytes),
          deltaKb: null,
          activeBytes: ownerMeta.activeBytes,
          pendingBytes: ownerMeta.pendingBytes,
          reason:
            "Profile storage_used_kb is null, negative, non-integer, or out of range.",
        });
        continue;
      }

      declaredSum += declaredKb;

      if (ownerMeta.hasInvalidSize) {
        unverifiableProfilesCount += 1;
        continue;
      }

      const expectedKb = bytesToStorageUsedKb(
        ownerMeta.activeBytes + ownerMeta.pendingBytes
      );
      if (expectedKb === null) {
        unverifiableProfilesCount += 1;
        continue;
      }

      profilesComparedCount += 1;
      const deltaKb = declaredKb - expectedKb;
      if (Math.abs(deltaKb) > toleranceKb) {
        inconsistentProfilesCount += 1;
        pushAnomaly({
          kind: deltaKb > 0 ? "profile_counter_higher" : "profile_counter_lower",
          ownerId: profileId,
          fileId: null,
          declaredKb,
          expectedKb,
          deltaKb,
          activeBytes: ownerMeta.activeBytes,
          pendingBytes: ownerMeta.pendingBytes,
          reason:
            deltaKb > 0
              ? `Profile storage_used_kb (${declaredKb} KB) exceeds metadata expected consumption (${expectedKb} KB) by +${deltaKb} KB.`
              : `Profile storage_used_kb (${declaredKb} KB) is below metadata expected consumption (${expectedKb} KB) by ${deltaKb} KB.`,
        });
      }
    }

    // Détection des propriétaires présents dans `project_files` mais absents de `profiles`
    for (const [ownerId, ownerMeta] of ownerTotals) {
      if (seenProfileIds.has(ownerId)) continue;
      missingProfilesForOwnersCount += 1;
      inconsistentProfilesCount += 1;
      const expectedKb = ownerMeta.hasInvalidSize
        ? null
        : bytesToStorageUsedKb(ownerMeta.activeBytes + ownerMeta.pendingBytes);
      pushAnomaly({
        kind: "profile_missing_for_owner",
        ownerId,
        fileId: null,
        declaredKb: null,
        expectedKb,
        deltaKb: expectedKb !== null ? -expectedKb : null,
        activeBytes: ownerMeta.activeBytes,
        pendingBytes: ownerMeta.pendingBytes,
        reason:
          "Storage metadata rows exist for this owner_id, but no matching row was found in public.profiles.",
      });
    }

    totalProfilesDeclaredKb = declaredSum;
    totalDeltaKb = declaredSum - totalMetadataExpectedKb;

    if (
      inconsistentProfilesCount > 0 ||
      missingOwnerMetadataRowsCount > 0 ||
      missingProfilesForOwnersCount > 0
    ) {
      metadataVsProfileVerdict = "FAIL";
    } else if (
      unverifiableProfilesCount > 0 ||
      invalidSizeBytesRowsCount > 0 ||
      unverifiableStateRowsCount > 0 ||
      expectedKbOverflow
    ) {
      metadataVsProfileVerdict = "NOT_VERIFIABLE";
    } else {
      metadataVsProfileVerdict = "PASS";
    }
  }

  // 3. Évaluation séparée de la parité physique (dépend directement de FIX-02 physicalBucketAudit)
  const physicalBucketBytes = input.physicalBucketAudit.physicalBucketBytes;
  let physicalVsAccountedBytesDelta: number | null = null;
  let physicalParityVerdict: Sa04StorageDiagnosticVerdict;

  if (
    input.physicalBucketAudit.verdict === "NOT_VERIFIABLE" ||
    input.physicalBucketAudit.truncated
  ) {
    physicalParityVerdict = "NOT_VERIFIABLE";
  } else if (input.physicalBucketAudit.verdict === "FAIL") {
    physicalParityVerdict = "FAIL";
    if (physicalBucketBytes !== null) {
      physicalVsAccountedBytesDelta =
        physicalBucketBytes - totalMetadataAccountedBytes;
    }
  } else if (
    physicalBucketBytes === null ||
    invalidSizeBytesRowsCount > 0 ||
    missingOwnerMetadataRowsCount > 0 ||
    unverifiableStateRowsCount > 0
  ) {
    physicalParityVerdict = "NOT_VERIFIABLE";
  } else {
    physicalVsAccountedBytesDelta =
      physicalBucketBytes - totalMetadataAccountedBytes;
    if (physicalVsAccountedBytesDelta === 0) {
      physicalParityVerdict = "PASS";
    } else {
      physicalParityVerdict = "FAIL";
      pushAnomaly({
        kind: "physical_bytes_mismatch",
        ownerId: null,
        fileId: null,
        declaredKb: totalProfilesDeclaredKb,
        expectedKb: totalMetadataExpectedKb,
        deltaKb: null,
        activeBytes: totalMetadataActiveBytes,
        pendingBytes: totalMetadataPendingBytes,
        reason: `Physical bucket bytes (${physicalBucketBytes}) differ from accounted storage metadata bytes (${totalMetadataAccountedBytes}) by ${physicalVsAccountedBytesDelta} byte(s).`,
      });
    }
  }

  // 4. Verdict global fail-closed :
  //    - FAIL dès qu'une incohérence est confirmée (métadonnées/profil OU physique)
  //    - NOT_VERIFIABLE si l'une des dimensions est non vérifiable (jamais PASS partiel)
  //    - PASS uniquement si les deux dimensions sont exhaustivement vérifiées et cohérentes
  let verdict: Sa04StorageDiagnosticVerdict;
  if (
    metadataVsProfileVerdict === "FAIL" ||
    physicalParityVerdict === "FAIL"
  ) {
    verdict = "FAIL";
  } else if (
    metadataVsProfileVerdict === "NOT_VERIFIABLE" ||
    physicalParityVerdict === "NOT_VERIFIABLE"
  ) {
    verdict = "NOT_VERIFIABLE";
  } else {
    verdict = "PASS";
  }

  const detail =
    !input.profilesSnapshot.complete
      ? `Quota parity is NOT_VERIFIABLE: exhaustive read of public.profiles failed (${input.profilesSnapshot.failureReason ?? "source_unavailable"}). Active+pending metadata total ${totalMetadataAccountedBytes} bytes (${totalMetadataExpectedKb} KB expected under binary KiB ceil); physical parity=${physicalParityVerdict}.`
      : `Metadata-vs-profile parity=${metadataVsProfileVerdict}, physical parity=${physicalParityVerdict} (unit=1024 B/KB ceil, tolerance=${toleranceKb} KB): compared ${profilesComparedCount} profile(s), declared=${totalProfilesDeclaredKb} KB vs expected=${totalMetadataExpectedKb} KB (delta=${totalDeltaKb} KB; active=${totalMetadataActiveBytes} B, pending=${totalMetadataPendingBytes} B), inconsistent=${inconsistentProfilesCount}, missingProfiles=${missingProfilesForOwnersCount}, unverifiableProfiles=${unverifiableProfilesCount}, invalidSizeRows=${invalidSizeBytesRowsCount}, missingOwnerRows=${missingOwnerMetadataRowsCount}.`;

  return {
    verdict,
    metadataVsProfileVerdict,
    physicalParityVerdict,
    unitConvention: SA04_STORAGE_UNIT_CONVENTION,
    bytesPerKb: SA04_STORAGE_BYTES_PER_KB,
    toleranceKb,
    profilesSourceComplete: input.profilesSnapshot.complete,
    profilesSourceFailureReason: input.profilesSnapshot.failureReason,
    profilesComparedCount,
    unverifiableProfilesCount,
    invalidSizeBytesRowsCount,
    missingOwnerMetadataRowsCount,
    nonStorageRowsExcludedCount,
    deletedRowsExcludedCount,
    inconsistentProfilesCount,
    missingProfilesForOwnersCount,
    totalProfilesDeclaredKb,
    totalMetadataActiveBytes,
    totalMetadataPendingBytes,
    totalMetadataAccountedBytes,
    totalMetadataExpectedKb,
    totalDeltaKb,
    physicalBucketBytes,
    physicalVsAccountedBytesDelta,
    anomaliesSample,
    detail,
  };
}
