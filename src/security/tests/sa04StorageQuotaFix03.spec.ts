/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 05 FIX-03 (WORKFLOW 4.3.2)
 * SUITE DE TESTS COMPLÈTE : COHÉRENCE DES QUOTAS & COMPTABILISATION STORAGE
 * ============================================================================
 *
 * Couvre explicitement :
 *  1. Unités & précision (`sa04StorageAccounting.ts` — convention binaire KiB ceil)
 *  2. Comptabilisation sur toutes les opérations (upload, échec, compensation,
 *     suppression, idempotence, pending, conflit lease, réconciliation)
 *  3. Concurrence applicative & cohérence des limites par fichier sur les 2 voies d'upload
 *  4. Diagnostic READ-ONLY de parité Super Admin (FIX-03.4, pagination > 1000 profils,
 *     fail-closed sur troncature / dérive / source indisponible / physique NOT_VERIFIABLE)
 *  5. Zéro mutation distante, zéro écriture non atomique `profiles.storage_used_kb`,
 *     zéro fuite de PII / secrets dans `quotaParityAudit`.
 *
 * NOTE D'HONNÊTETÉ : Ces tests unitaires et d'intégration mockés ne remplacent pas
 * les suites PostgreSQL 17 natives (triggers/RPC transactionnels non présents dans
 * la baseline actuelle).
 */

import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  bytesToStorageUsedKb,
  classifyProjectFileForAccounting,
  evaluateStorageQuotaParityReadOnly,
  parseStrictNonNegativeIntegerBytes,
  parseStrictNonNegativeStorageUsedKb,
  SA04_STORAGE_ACCOUNTING_RULES,
  SA04_STORAGE_BYTES_PER_KB,
  SA04_STORAGE_MAX_PG_INTEGER,
  SA04_STORAGE_UNIT_CONVENTION,
  storageUsedKbToBytes,
  type Sa04StorageAccountingRowInput,
  type Sa04StorageProfilesReadSnapshot,
} from "../../pdi/superadmin/sa04StorageAccounting";
import {
  validateSa04StorageReadOnlyPayload,
  type Sa04StoragePhysicalBucketAuditReport,
} from "../../pdi/superadmin/sa04StorageFoundation";
import {
  createSupabaseSuperAdminSa04Service,
  readProfilesStorageUsedKbExhaustivelyReadOnly,
} from "../../server/supabaseSuperAdminSa04Service";
import {
  createSupabaseStorageService,
  createUploadConcurrencyLimiter,
  PDI_DEVELOPMENT_MAX_UPLOAD_BYTES,
  PDI_MAX_UPLOAD_BYTES,
  PDI_STORAGE_BUCKET,
  PDI_VERCEL_MVP_MAX_UPLOAD_BYTES,
  reconcilePendingStorageDeletions,
  resolveServerUploadRuntimeConfig,
  StorageDeletionPendingError,
  StorageUploadMetadataInsertError,
  type StorageUploadCompensationEvent,
} from "../../server/supabaseRepositories";

const ROOT = process.cwd();

const OWNER_A_UUID = "11111111-1111-4111-8111-111111111111";
const OWNER_B_UUID = "22222222-2222-4222-8222-222222222222";
const PROJECT_A_UUID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B_UUID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FILE_1_UUID = "f1111111-1111-4111-8111-111111111111";
const FILE_2_UUID = "f2222222-2222-4222-8222-222222222222";
const FILE_3_UUID = "f3333333-3333-4333-8333-333333333333";
const FILE_4_UUID = "f4444444-4444-4444-8444-444444444444";

const MINIMAL_PDF_BYTES = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n",
  "utf8"
);

function makePhysicalAuditReport(
  overrides: Partial<Sa04StoragePhysicalBucketAuditReport> = {}
): Sa04StoragePhysicalBucketAuditReport {
  return {
    verdict: "PASS",
    bucketName: PDI_STORAGE_BUCKET,
    physicalObjectsInspected: 0,
    physicalBucketBytes: 0,
    metadataRecordsInspected: 0,
    confirmedOrphanObjectsCount: 0,
    missingPhysicalObjectsCount: 0,
    pendingDeletionWithPhysicalObjectCount: 0,
    nonCanonicalOrInconsistentPathsCount: 0,
    unverifiableCasesCount: 0,
    truncated: false,
    truncationReason: null,
    limits: {
      pageSize: 100,
      maxObjects: 5000,
      maxDepth: 5,
      maxFolders: 1000,
      maxListCalls: 250,
    },
    anomaliesSample: [],
    ...overrides,
  };
}

// ============================================================================
// 1. UNITÉS ET PRÉCISION (FIX-03.1)
// ============================================================================

describe("FIX-03.1 — Unités, arrondis et classification déterministe", () => {
  it("applique la convention officielle binary_kib_ceil (1 KB = 1024 octets) sur tous les cas limites", () => {
    expect(SA04_STORAGE_BYTES_PER_KB).toBe(1024);
    expect(SA04_STORAGE_UNIT_CONVENTION).toBe("binary_kib_ceil");
    expect(SA04_STORAGE_ACCOUNTING_RULES).toHaveLength(10);

    // 1. 0 octet -> 0 KB
    expect(bytesToStorageUsedKb(0)).toBe(0);
    expect(bytesToStorageUsedKb("0")).toBe(0);

    // 2. 1 octet -> 1 KB (jamais 0 KB pour un fichier non vide)
    expect(bytesToStorageUsedKb(1)).toBe(1);

    // 3. < 1 KB (512 octets) -> 1 KB
    expect(bytesToStorageUsedKb(512)).toBe(1);
    expect(bytesToStorageUsedKb(1023)).toBe(1);

    // 4. Exactement 1 KB (1024 octets) -> 1 KB
    expect(bytesToStorageUsedKb(1024)).toBe(1);

    // 5. Taille non multiple de 1024 (1025 octets) -> 2 KB
    expect(bytesToStorageUsedKb(1025)).toBe(2);
    expect(bytesToStorageUsedKb(2048)).toBe(2);
    expect(bytesToStorageUsedKb(2049)).toBe(3);

    // 6. Grandes tailles (50 MiB & 10 GiB)
    expect(bytesToStorageUsedKb(50 * 1024 * 1024)).toBe(51_200);
    expect(bytesToStorageUsedKb(10 * 1024 * 1024 * 1024)).toBe(10_485_760);

    // 7. Valeur null / undefined -> null (jamais assimilé silencieusement à 0)
    expect(bytesToStorageUsedKb(null)).toBeNull();
    expect(bytesToStorageUsedKb(undefined)).toBeNull();
    expect(parseStrictNonNegativeIntegerBytes(null)).toBeNull();
    expect(parseStrictNonNegativeIntegerBytes(undefined)).toBeNull();

    // 8. Tailles invalides -> null
    for (const invalid of [
      -1,
      -1024,
      12.5,
      0.1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      "",
      "   ",
      "-5",
      "12.5",
      "abc",
      {},
      [],
      true,
      // Dépassement de la borne PostgreSQL integer (2_147_483_647 KB)
      (SA04_STORAGE_MAX_PG_INTEGER + 1) * 1024,
    ]) {
      expect(bytesToStorageUsedKb(invalid)).toBeNull();
    }

    // 9. Cohérence aller-retour `storageUsedKbToBytes` <-> `bytesToStorageUsedKb`
    expect(storageUsedKbToBytes(0)).toBe(0);
    expect(storageUsedKbToBytes(1)).toBe(1024);
    expect(storageUsedKbToBytes(51_200)).toBe(52_428_800);
    expect(bytesToStorageUsedKb(storageUsedKbToBytes(1536))).toBe(1536);
    expect(storageUsedKbToBytes(-1)).toBeNull();
    expect(storageUsedKbToBytes(1.5)).toBeNull();
    expect(storageUsedKbToBytes(SA04_STORAGE_MAX_PG_INTEGER + 1)).toBeNull();
    expect(parseStrictNonNegativeStorageUsedKb(SA04_STORAGE_MAX_PG_INTEGER)).toBe(
      SA04_STORAGE_MAX_PG_INTEGER
    );
  });

  it("agrège les octets par propriétaire avant conversion pour éviter toute dérive d'arrondi par fichier", () => {
    // 10 fichiers actifs de 512 octets chacun = 5 120 octets = exactement 5 KB (et NON 10 * 1 KB = 10 KB)
    const metadataRows: Sa04StorageAccountingRowInput[] = Array.from(
      { length: 10 },
      (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        ownerId: OWNER_A_UUID,
        fileKind: "storage_file",
        storagePath: `${OWNER_A_UUID}/${PROJECT_A_UUID}/file-${i}.pdf`,
        sizeBytes: 512,
        deletionState: "active",
      })
    );

    const report = evaluateStorageQuotaParityReadOnly({
      metadataRows,
      profilesSnapshot: {
        complete: true,
        failureReason: null,
        pagesFetched: 1,
        profiles: [{ id: OWNER_A_UUID, rawStorageUsedKb: 5 }],
      },
      physicalBucketAudit: makePhysicalAuditReport({
        verdict: "PASS",
        physicalObjectsInspected: 10,
        physicalBucketBytes: 5120,
        metadataRecordsInspected: 10,
      }),
    });

    expect(report.totalMetadataActiveBytes).toBe(5120);
    expect(report.totalMetadataExpectedKb).toBe(5);
    expect(report.totalProfilesDeclaredKb).toBe(5);
    expect(report.totalDeltaKb).toBe(0);
    expect(report.metadataVsProfileVerdict).toBe("PASS");
    expect(report.physicalParityVerdict).toBe("PASS");
    expect(report.verdict).toBe("PASS");
  });

  it("classifie explicitement les fichiers Storage, non-Storage, deleted, sans propriétaire, taille invalide et état inconnu", () => {
    expect(
      classifyProjectFileForAccounting({
        id: FILE_1_UUID,
        ownerId: OWNER_A_UUID,
        fileKind: "storage_file",
        storagePath: `${OWNER_A_UUID}/${PROJECT_A_UUID}/a.pdf`,
        sizeBytes: 2048,
        deletionState: "active",
      })
    ).toEqual({
      includedInQuota: true,
      category: "active_storage_file",
      ownerId: OWNER_A_UUID,
      sizeBytes: 2048,
    });

    expect(
      classifyProjectFileForAccounting({
        id: FILE_2_UUID,
        ownerId: OWNER_A_UUID,
        fileKind: "storage_file",
        storagePath: `${OWNER_A_UUID}/${PROJECT_A_UUID}/b.pdf`,
        sizeBytes: 4096,
        deletionState: "deletion_pending",
      })
    ).toEqual({
      includedInQuota: true,
      category: "deletion_pending_storage_file",
      ownerId: OWNER_A_UUID,
      sizeBytes: 4096,
    });

    expect(
      classifyProjectFileForAccounting({
        id: FILE_3_UUID,
        ownerId: OWNER_A_UUID,
        fileKind: "storage_file",
        storagePath: `${OWNER_A_UUID}/${PROJECT_A_UUID}/c.pdf`,
        sizeBytes: 4096,
        deletionState: "deleted",
      }).category
    ).toBe("deleted_excluded");

    expect(
      classifyProjectFileForAccounting({
        id: FILE_4_UUID,
        ownerId: OWNER_A_UUID,
        fileKind: "drive_file",
        storagePath: null,
        sizeBytes: 9999,
        deletionState: "active",
      }).category
    ).toBe("non_storage_file");

    expect(
      classifyProjectFileForAccounting({
        id: FILE_4_UUID,
        ownerId: null,
        fileKind: "storage_file",
        storagePath: `${OWNER_A_UUID}/${PROJECT_A_UUID}/d.pdf`,
        sizeBytes: 1024,
        deletionState: "active",
      }).category
    ).toBe("missing_owner");

    expect(
      classifyProjectFileForAccounting({
        id: FILE_4_UUID,
        ownerId: OWNER_A_UUID,
        fileKind: "storage_file",
        storagePath: `${OWNER_A_UUID}/${PROJECT_A_UUID}/e.pdf`,
        sizeBytes: null,
        deletionState: "active",
      }).category
    ).toBe("invalid_size_bytes");

    expect(
      classifyProjectFileForAccounting({
        id: FILE_4_UUID,
        ownerId: OWNER_A_UUID,
        fileKind: "storage_file",
        storagePath: `${OWNER_A_UUID}/${PROJECT_A_UUID}/f.pdf`,
        sizeBytes: 1024,
        deletionState: "corrupted_unknown_state",
      }).category
    ).toBe("unverifiable_state");
  });
});

// ============================================================================
// 2. COMPTABILISATION SUR LES OPÉRATIONS STORAGE (FIX-03.2 & FIX-03.3)
// ============================================================================

describe("FIX-03.2 & FIX-03.3 — Opérations Storage, limites par fichier & absence d'écriture non atomique profiles", () => {
  function buildStatefulStorageHarness(options?: {
    insertShouldFail?: boolean;
    compensationRemoveOutcome?: "ok" | "error" | "exception";
    deleteRemoveOutcome?: "ok" | "error";
    deleteLeaseBehavior?:
      | "acquired"
      | "already_deleted"
      | "lease_conflict"
      | "rpc_error";
    env?: Record<string, string | undefined>;
  }) {
    const projectFiles = new Map<string, Record<string, unknown>>();
    const bucketObjects = new Map<string, number>();
    const profileWriteSpy = vi.fn();
    const storageRemoveSpy = vi.fn();
    const compensationEvents: StorageUploadCompensationEvent[] = [];
    let fileCounter = 0;

    const mockClient = {
      from(table: string) {
        if (table === "profiles") {
          return {
            update: (...args: unknown[]) => {
              profileWriteSpy("update", ...args);
              throw new Error(
                "FORBIDDEN_NON_ATOMIC_PROFILE_STORAGE_USED_KB_WRITE"
              );
            },
            upsert: (...args: unknown[]) => {
              profileWriteSpy("upsert", ...args);
              throw new Error(
                "FORBIDDEN_NON_ATOMIC_PROFILE_STORAGE_USED_KB_WRITE"
              );
            },
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: OWNER_A_UUID, storage_used_kb: 0 },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "projects") {
          return {
            select: () => ({
              eq: (_col: string, projectId: string) => ({
                maybeSingle: async () => ({
                  data:
                    projectId === PROJECT_B_UUID
                      ? { id: PROJECT_B_UUID, owner_id: OWNER_B_UUID }
                      : { id: PROJECT_A_UUID, owner_id: OWNER_A_UUID },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "project_files") {
          return {
            insert: (payload: Record<string, unknown>) => ({
              select: () => ({
                single: async () => {
                  if (options?.insertShouldFail) {
                    return {
                      data: null,
                      error: { code: "23505", message: "simulated insert error" },
                    };
                  }
                  fileCounter += 1;
                  const id = `f0000000-0000-4000-8000-${String(fileCounter).padStart(12, "0")}`;
                  const row = {
                    id,
                    ...payload,
                    deletion_state: "active",
                    deletion_attempts: 0,
                  };
                  projectFiles.set(id, row);
                  return { data: row, error: null };
                },
              }),
            }),
            select: () => ({
              eq: (_col: string, id: string) => ({
                maybeSingle: async () => ({
                  data: projectFiles.get(id) ?? null,
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
        };
      },
      rpc: async (fnName: string, params: Record<string, unknown>) => {
        if (fnName === "register_project_file_storage_upload") {
          if (options?.insertShouldFail) {
            return {
              data: null,
              error: { code: "23505", message: "simulated insert error" },
            };
          }
          fileCounter += 1;
          const id = `f0000000-0000-4000-8000-${String(fileCounter).padStart(12, "0")}`;
          const row = {
            id,
            project_id: params.p_project_id,
            owner_id: params.p_owner_id,
            file_kind: "storage_file",
            name: params.p_name,
            mime_type: params.p_mime_type,
            size_bytes: params.p_size_bytes,
            storage_bucket: params.p_storage_bucket,
            storage_path: params.p_storage_path,
            checksum_sha256: params.p_checksum_sha256,
            status: params.p_status ?? "draft",
            deletion_state: "active",
            deletion_attempts: 0,
          };
          projectFiles.set(id, row);
          const ownerTotalBytes = accountedBytesForOwner(String(params.p_owner_id ?? ""));
          return {
            data: {
              ok: true,
              record: row,
              storage_used_kb: bytesToStorageUsedKb(ownerTotalBytes) ?? 0,
              total_storage_bytes: ownerTotalBytes,
            },
            error: null,
          };
        }

        const fileId = String(params.p_file_id ?? "");
        const row = projectFiles.get(fileId);

        if (fnName === "acquire_project_file_deletion_lease") {
          if (options?.deleteLeaseBehavior === "rpc_error") {
            return { data: null, error: { message: "simulated rpc down" } };
          }
          if (options?.deleteLeaseBehavior === "lease_conflict") {
            return {
              data: {
                ok: false,
                outcome: "in_progress",
                attempts: Number(row?.deletion_attempts ?? 1),
                record: row ?? null,
              },
              error: null,
            };
          }
          if (
            options?.deleteLeaseBehavior === "already_deleted" ||
            row?.deletion_state === "deleted"
          ) {
            return {
              data: {
                ok: true,
                outcome: "already_deleted",
                attempts: Number(row?.deletion_attempts ?? 1),
                record: row ?? null,
              },
              error: null,
            };
          }
          if (!row) {
            return { data: { ok: false, outcome: "not_found" }, error: null };
          }
          row.deletion_state = "deletion_pending";
          row.deletion_attempts = Number(row.deletion_attempts ?? 0) + 1;
          row.deletion_lease_token = params.p_lease_token;
          return {
            data: {
              ok: true,
              outcome: "acquired",
              attempts: row.deletion_attempts,
              record: { ...row },
            },
            error: null,
          };
        }

        if (fnName === "complete_project_file_deletion_lease") {
          if (row) {
            row.deletion_state = "deleted";
            row.deletion_lease_token = null;
          }
          return {
            data: {
              ok: true,
              outcome: "completed",
              attempts: Number(row?.deletion_attempts ?? 1),
            },
            error: null,
          };
        }

        if (fnName === "fail_project_file_deletion_lease") {
          if (row) {
            row.deletion_state = "deletion_pending";
            row.deletion_last_error = params.p_error_message;
            row.deletion_lease_token = null;
          }
          return {
            data: {
              ok: true,
              outcome: "recorded_pending",
              attempts: Number(row?.deletion_attempts ?? 1),
            },
            error: null,
          };
        }

        if (fnName === "claim_pending_project_file_deletion_batch") {
          const pending = Array.from(projectFiles.values())
            .filter((r) => r.deletion_state === "deletion_pending")
            .map((r) => ({
              id: r.id,
              owner_id: r.owner_id,
              project_id: r.project_id,
              file_kind: r.file_kind,
              storage_bucket: r.storage_bucket,
              storage_path: r.storage_path,
              deletion_lease_token: `${String(params.p_worker_token_prefix ?? "recon")}_${String(r.id)}`,
              deletion_attempts: Number(r.deletion_attempts ?? 1) + 1,
            }));
          return { data: pending, error: null };
        }

        return { data: null, error: { message: `unexpected rpc ${fnName}` } };
      },
      storage: {
        from: () => ({
          upload: async (storagePath: string, body: unknown) => {
            let size = 0;
            if (Buffer.isBuffer(body)) {
              size = body.length;
            } else if (body && typeof (body as Readable).on === "function") {
              size = await new Promise<number>((resolve, reject) => {
                let total = 0;
                (body as Readable).on("data", (chunk: Buffer) => {
                  total += chunk.length;
                });
                (body as Readable).on("end", () => resolve(total));
                (body as Readable).on("error", reject);
              });
            }
            bucketObjects.set(storagePath, size);
            return { data: { path: storagePath }, error: null };
          },
          remove: async (paths: string[]) => {
            storageRemoveSpy(paths);
            const outcome = options?.insertShouldFail
              ? options?.compensationRemoveOutcome ?? "ok"
              : options?.deleteRemoveOutcome ?? "ok";
            if (outcome === "error") {
              return { data: null, error: { message: "simulated storage remove failure" } };
            }
            if (outcome === "exception") {
              throw new Error("simulated network reset on remove");
            }
            for (const p of paths) {
              bucketObjects.delete(p);
            }
            return { data: paths.map((name) => ({ name })), error: null };
          },
        }),
      },
    } as any;

    const service = createSupabaseStorageService(
      mockClient,
      {
        NODE_ENV: "development",
        PDI_UPLOAD_TARGET: "hostinger_kvm2",
        ...options?.env,
      },
      {
        onUploadCompensationFailure: (evt) => {
          compensationEvents.push(evt);
        },
      }
    );

    const accountedBytesForOwner = (ownerId: string): number => {
      let total = 0;
      for (const row of projectFiles.values()) {
        const c = classifyProjectFileForAccounting({
          id: String(row.id ?? ""),
          ownerId: typeof row.owner_id === "string" ? row.owner_id : null,
          fileKind: typeof row.file_kind === "string" ? row.file_kind : null,
          storagePath: typeof row.storage_path === "string" ? row.storage_path : null,
          sizeBytes: row.size_bytes,
          deletionState:
            typeof row.deletion_state === "string" ? row.deletion_state : null,
        });
        if (c.includedInQuota && c.ownerId === ownerId) {
          total += c.sizeBytes;
        }
      }
      return total;
    };

    return {
      mockClient,
      service,
      projectFiles,
      bucketObjects,
      profileWriteSpy,
      storageRemoveSpy,
      compensationEvents,
      accountedBytesForOwner,
    };
  }

  it("enregistre exact `size_bytes` sur les 2 voies d'upload sans jamais muter `profiles.storage_used_kb` hors transaction", async () => {
    const h = buildStatefulStorageHarness();

    const r1 = await h.service.uploadProjectFile({
      userId: OWNER_A_UUID,
      projectId: PROJECT_A_UUID,
      fileName: "via-buffer.pdf",
      mimeType: "application/pdf",
      contentBase64: MINIMAL_PDF_BYTES.toString("base64"),
    });
    const r2 = await h.service.uploadProjectFile({
      userId: OWNER_A_UUID,
      projectId: PROJECT_A_UUID,
      fileName: "via-stream.pdf",
      mimeType: "application/pdf",
      contentStream: Readable.from([MINIMAL_PDF_BYTES]),
    });

    expect((r1 as any).size_bytes).toBe(MINIMAL_PDF_BYTES.length);
    expect((r2 as any).size_bytes).toBe(MINIMAL_PDF_BYTES.length);
    expect(h.accountedBytesForOwner(OWNER_A_UUID)).toBe(MINIMAL_PDF_BYTES.length * 2);
    expect(h.bucketObjects.size).toBe(2);
    expect(h.profileWriteSpy).not.toHaveBeenCalled();
  });

  it("n'augmente jamais la consommation sur upload échoué (MIME interdit ou dépassement de taille)", async () => {
    const h = buildStatefulStorageHarness({
      env: { PDI_UPLOAD_TARGET: "vercel_mvp" },
    });

    await expect(
      h.service.uploadProjectFile({
        userId: OWNER_A_UUID,
        projectId: PROJECT_A_UUID,
        fileName: "script.exe",
        mimeType: "application/x-msdownload",
        contentBase64: Buffer.from("MZfake").toString("base64"),
      })
    ).rejects.toThrow();

    expect(h.projectFiles.size).toBe(0);
    expect(h.bucketObjects.size).toBe(0);
    expect(h.accountedBytesForOwner(OWNER_A_UUID)).toBe(0);
    expect(h.profileWriteSpy).not.toHaveBeenCalled();
  });

  it("gère compensation réussie (0 octet résiduel) et compensation échouée (tracé + objet orphelin détectable)", async () => {
    const okComp = buildStatefulStorageHarness({
      insertShouldFail: true,
      compensationRemoveOutcome: "ok",
    });
    await expect(
      okComp.service.uploadProjectFile({
        userId: OWNER_A_UUID,
        projectId: PROJECT_A_UUID,
        fileName: "comp-ok.pdf",
        mimeType: "application/pdf",
        contentBase64: MINIMAL_PDF_BYTES.toString("base64"),
      })
    ).rejects.toThrow(StorageUploadMetadataInsertError);
    expect(okComp.projectFiles.size).toBe(0);
    expect(okComp.bucketObjects.size).toBe(0);
    expect(okComp.accountedBytesForOwner(OWNER_A_UUID)).toBe(0);
    expect(okComp.compensationEvents).toHaveLength(0);

    const failComp = buildStatefulStorageHarness({
      insertShouldFail: true,
      compensationRemoveOutcome: "error",
    });
    await expect(
      failComp.service.uploadProjectFile({
        userId: OWNER_A_UUID,
        projectId: PROJECT_A_UUID,
        fileName: "comp-fail.pdf",
        mimeType: "application/pdf",
        contentStream: Readable.from([MINIMAL_PDF_BYTES]),
      })
    ).rejects.toThrow(StorageUploadMetadataInsertError);
    expect(failComp.projectFiles.size).toBe(0);
    // Objet résiduel présent physiquement et tracé comme anomalie FIX-02.2
    expect(failComp.bucketObjects.size).toBe(1);
    expect(failComp.compensationEvents).toHaveLength(1);
    expect(failComp.compensationEvents[0]?.outcome).toBe("remove_error");
    expect(failComp.profileWriteSpy).not.toHaveBeenCalled();
  });

  it("couvre suppression réussie, suppression déjà effectuée (idempotente), suppression en attente, conflit de lease et échec", async () => {
    // A. Suppression réussie + suppression idempotente répétée
    const hOk = buildStatefulStorageHarness({ deleteRemoveOutcome: "ok" });
    const uploaded = await hOk.service.uploadProjectFile({
      userId: OWNER_A_UUID,
      projectId: PROJECT_A_UUID,
      fileName: "del-ok.pdf",
      mimeType: "application/pdf",
      contentBase64: MINIMAL_PDF_BYTES.toString("base64"),
    });
    expect(hOk.accountedBytesForOwner(OWNER_A_UUID)).toBe(MINIMAL_PDF_BYTES.length);

    const del1 = await hOk.service.deleteProjectFile(OWNER_A_UUID, uploaded.id, false);
    expect(del1.state).toBe("deleted");
    expect(del1.alreadyDeleted).toBe(false);
    expect(hOk.accountedBytesForOwner(OWNER_A_UUID)).toBe(0);
    expect(hOk.storageRemoveSpy).toHaveBeenCalledTimes(1);

    // Seconde suppression : idempotente, aucun nouvel appel storage.remove, 0 double décrémentation
    const del2 = await hOk.service.deleteProjectFile(OWNER_A_UUID, uploaded.id, false);
    expect(del2.state).toBe("deleted");
    expect(del2.alreadyDeleted).toBe(true);
    expect(hOk.storageRemoveSpy).toHaveBeenCalledTimes(1);
    expect(hOk.accountedBytesForOwner(OWNER_A_UUID)).toBe(0);

    // B. Suppression en attente (erreur Storage remove -> 503 deletion_pending) : conserve la consommation
    const hPending = buildStatefulStorageHarness({ deleteRemoveOutcome: "error" });
    const uPending = await hPending.service.uploadProjectFile({
      userId: OWNER_A_UUID,
      projectId: PROJECT_A_UUID,
      fileName: "del-pending.pdf",
      mimeType: "application/pdf",
      contentBase64: MINIMAL_PDF_BYTES.toString("base64"),
    });
    await expect(
      hPending.service.deleteProjectFile(OWNER_A_UUID, uPending.id, false)
    ).rejects.toThrow(StorageDeletionPendingError);
    expect(hPending.accountedBytesForOwner(OWNER_A_UUID)).toBe(
      MINIMAL_PDF_BYTES.length
    );
    expect(hPending.bucketObjects.size).toBe(1);

    // C. Conflit de lease concurrent (`in_progress` -> 503 `storage/deletion-pending-reconciliation`) : conserve la consommation
    const hConflict = buildStatefulStorageHarness({
      deleteLeaseBehavior: "lease_conflict",
    });
    const uConflict = await hConflict.service.uploadProjectFile({
      userId: OWNER_A_UUID,
      projectId: PROJECT_A_UUID,
      fileName: "del-conflict.pdf",
      mimeType: "application/pdf",
      contentBase64: MINIMAL_PDF_BYTES.toString("base64"),
    });
    let conflictErr: unknown = null;
    try {
      await hConflict.service.deleteProjectFile(OWNER_A_UUID, uConflict.id, false);
    } catch (e) {
      conflictErr = e;
    }
    expect(conflictErr).toBeInstanceOf(StorageDeletionPendingError);
    expect((conflictErr as StorageDeletionPendingError).code).toBe(
      "storage/deletion-pending-reconciliation"
    );
    expect((conflictErr as StorageDeletionPendingError).statusCode).toBe(503);
    expect(hConflict.accountedBytesForOwner(OWNER_A_UUID)).toBe(
      MINIMAL_PDF_BYTES.length
    );

    // D. Échec backend RPC : conserve la consommation
    const hRpcErr = buildStatefulStorageHarness({
      deleteLeaseBehavior: "rpc_error",
    });
    const uRpcErr = await hRpcErr.service.uploadProjectFile({
      userId: OWNER_A_UUID,
      projectId: PROJECT_A_UUID,
      fileName: "del-rpc-err.pdf",
      mimeType: "application/pdf",
      contentBase64: MINIMAL_PDF_BYTES.toString("base64"),
    });
    await expect(
      hRpcErr.service.deleteProjectFile(OWNER_A_UUID, uRpcErr.id, false)
    ).rejects.toThrow();
    expect(hRpcErr.accountedBytesForOwner(OWNER_A_UUID)).toBe(
      MINIMAL_PDF_BYTES.length
    );
    expect(hRpcErr.profileWriteSpy).not.toHaveBeenCalled();
  });

  it("applique strictement les mêmes règles en réconciliation réussie (deleted -> 0 B) et échouée (deletion_pending conservé)", async () => {
    // 1. Réconciliation échouée -> conserve la consommation
    const hFail = buildStatefulStorageHarness({ deleteRemoveOutcome: "error" });
    const f1 = await hFail.service.uploadProjectFile({
      userId: OWNER_A_UUID,
      projectId: PROJECT_A_UUID,
      fileName: "recon-fail.pdf",
      mimeType: "application/pdf",
      contentBase64: MINIMAL_PDF_BYTES.toString("base64"),
    });
    await expect(
      hFail.service.deleteProjectFile(OWNER_A_UUID, f1.id, false)
    ).rejects.toThrow(StorageDeletionPendingError);

    const failReport = await reconcilePendingStorageDeletions(hFail.mockClient, {
      batchSize: 10,
    });
    expect(failReport.stillPending).toBe(1);
    expect(failReport.finalized).toBe(0);
    expect(hFail.accountedBytesForOwner(OWNER_A_UUID)).toBe(
      MINIMAL_PDF_BYTES.length
    );

    // 2. Réconciliation réussie -> finalise en `deleted`, consommation comptabilisée passe à 0
    const hOk = buildStatefulStorageHarness({ deleteRemoveOutcome: "ok" });
    const f2 = await hOk.service.uploadProjectFile({
      userId: OWNER_A_UUID,
      projectId: PROJECT_A_UUID,
      fileName: "recon-ok.pdf",
      mimeType: "application/pdf",
      contentBase64: MINIMAL_PDF_BYTES.toString("base64"),
    });
    // Place le fichier en deletion_pending pour simuler une réconciliation asynchrone
    const rawRow = hOk.projectFiles.get(f2.id)!;
    rawRow.deletion_state = "deletion_pending";
    expect(hOk.accountedBytesForOwner(OWNER_A_UUID)).toBe(MINIMAL_PDF_BYTES.length);

    const okReport = await reconcilePendingStorageDeletions(hOk.mockClient, {
      batchSize: 10,
    });
    expect(okReport.finalized).toBe(1);
    expect(okReport.stillPending).toBe(0);
    expect(hOk.accountedBytesForOwner(OWNER_A_UUID)).toBe(0);
    expect(hOk.bucketObjects.size).toBe(0);
    expect(hOk.profileWriteSpy).not.toHaveBeenCalled();
  });

  it("applique des limites par fichier strictement cohérentes entre les 3 profils runtime et les 2 voies d'upload", async () => {
    const vercelCfg = resolveServerUploadRuntimeConfig({
      NODE_ENV: "production",
      PDI_UPLOAD_TARGET: "vercel_mvp",
    });
    expect(vercelCfg.maxUploadBytes).toBe(PDI_VERCEL_MVP_MAX_UPLOAD_BYTES);

    const devCfg = resolveServerUploadRuntimeConfig({
      NODE_ENV: "development",
    });
    expect(devCfg.maxUploadBytes).toBe(PDI_DEVELOPMENT_MAX_UPLOAD_BYTES);

    const hostingerCfg = resolveServerUploadRuntimeConfig({
      NODE_ENV: "production",
      PDI_UPLOAD_TARGET: "hostinger_kvm2",
    });
    expect(hostingerCfg.maxUploadBytes).toBe(PDI_MAX_UPLOAD_BYTES);

    // Vérification symétrique sur les 2 voies (`buffer_or_base64` et `disk_spool_stream`) avec plafond strict
    const oversizedPdf = Buffer.concat([
      Buffer.from("%PDF-1.4\n", "utf8"),
      Buffer.alloc(PDI_VERCEL_MVP_MAX_UPLOAD_BYTES + 128, 0x41),
    ]);
    const h = buildStatefulStorageHarness({
      env: { NODE_ENV: "production", PDI_UPLOAD_TARGET: "vercel_mvp" },
    });

    await expect(
      h.service.uploadProjectFile({
        userId: OWNER_A_UUID,
        projectId: PROJECT_A_UUID,
        fileName: "too-big-buffer.pdf",
        mimeType: "application/pdf",
        contentBase64: oversizedPdf.toString("base64"),
      })
    ).rejects.toThrow();

    await expect(
      h.service.uploadProjectFile({
        userId: OWNER_A_UUID,
        projectId: PROJECT_A_UUID,
        fileName: "too-big-stream.pdf",
        mimeType: "application/pdf",
        contentStream: Readable.from([oversizedPdf]),
      })
    ).rejects.toThrow();

    expect(h.projectFiles.size).toBe(0);
    expect(h.bucketObjects.size).toBe(0);
  });
});

// ============================================================================
// 3. CONCURRENCE APPLICATIVE (FIX-03.2)
// ============================================================================

describe("FIX-03.2 — Scénarios de concurrence applicative (sans falsifier la concurrence PG17)", () => {
  function buildConcurrentHarness(options?: {
    maxConcurrent?: number;
    uploadDelayMs?: number;
    removeDelayMs?: number;
    failFirstRemove?: boolean;
  }) {
    const projectFiles = new Map<string, Record<string, unknown>>();
    const bucketObjects = new Map<string, number>();
    const storageRemoveSpy = vi.fn();
    let fileCounter = 0;
    let activeUploads = 0;
    let maxObservedUploads = 0;
    let removeAttempts = 0;

    const delay = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms));

    const mockClient = {
      from(table: string) {
        if (table === "projects") {
          return {
            select: () => ({
              eq: (_col: string, projectId: string) => ({
                maybeSingle: async () => ({
                  data:
                    projectId === PROJECT_B_UUID
                      ? { id: PROJECT_B_UUID, owner_id: OWNER_B_UUID }
                      : { id: PROJECT_A_UUID, owner_id: OWNER_A_UUID },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "project_files") {
          return {
            insert: (payload: Record<string, unknown>) => ({
              select: () => ({
                single: async () => {
                  fileCounter += 1;
                  const id = `c0000000-0000-4000-8000-${String(fileCounter).padStart(12, "0")}`;
                  const row = {
                    id,
                    ...payload,
                    deletion_state: "active",
                    deletion_attempts: 0,
                  };
                  projectFiles.set(id, row);
                  return { data: row, error: null };
                },
              }),
            }),
            select: () => ({
              eq: (_col: string, id: string) => ({
                maybeSingle: async () => ({
                  data: projectFiles.get(id) ?? null,
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
        };
      },
      rpc: async (fnName: string, params: Record<string, unknown>) => {
        if (fnName === "register_project_file_storage_upload") {
          fileCounter += 1;
          const id = `c0000000-0000-4000-8000-${String(fileCounter).padStart(12, "0")}`;
          const row = {
            id,
            project_id: params.p_project_id,
            owner_id: params.p_owner_id,
            file_kind: "storage_file",
            name: params.p_name,
            mime_type: params.p_mime_type,
            size_bytes: params.p_size_bytes,
            storage_bucket: params.p_storage_bucket,
            storage_path: params.p_storage_path,
            checksum_sha256: params.p_checksum_sha256,
            status: params.p_status ?? "draft",
            deletion_state: "active",
            deletion_attempts: 0,
          };
          projectFiles.set(id, row);
          const sizeBytes = Number(params.p_size_bytes ?? 0);
          return {
            data: {
              ok: true,
              record: row,
              storage_used_kb: sizeBytes > 0 ? Math.ceil(sizeBytes / 1024) : 0,
              total_storage_bytes: sizeBytes,
            },
            error: null,
          };
        }
        const fileId = String(params.p_file_id ?? "");
        const row = projectFiles.get(fileId);
        if (fnName === "acquire_project_file_deletion_lease") {
          if (!row) return { data: { ok: false, outcome: "not_found" }, error: null };
          if (row.deletion_state === "deleted") {
            return {
              data: {
                ok: true,
                outcome: "already_deleted",
                attempts: Number(row.deletion_attempts ?? 1),
                record: { ...row },
              },
              error: null,
            };
          }
          row.deletion_state = "deletion_pending";
          row.deletion_attempts = Number(row.deletion_attempts ?? 0) + 1;
          row.deletion_lease_token = params.p_lease_token;
          return {
            data: {
              ok: true,
              outcome: "acquired",
              attempts: row.deletion_attempts,
              record: { ...row },
            },
            error: null,
          };
        }
        if (fnName === "complete_project_file_deletion_lease") {
          if (row) row.deletion_state = "deleted";
          return {
            data: {
              ok: true,
              outcome: "completed",
              attempts: Number(row?.deletion_attempts ?? 1),
            },
            error: null,
          };
        }
        if (fnName === "fail_project_file_deletion_lease") {
          if (row) row.deletion_state = "deletion_pending";
          return {
            data: {
              ok: true,
              outcome: "recorded_pending",
              attempts: Number(row?.deletion_attempts ?? 1),
            },
            error: null,
          };
        }
        return { data: null, error: { message: `unexpected rpc ${fnName}` } };
      },
      storage: {
        from: () => ({
          upload: async (storagePath: string, body: unknown) => {
            activeUploads += 1;
            maxObservedUploads = Math.max(maxObservedUploads, activeUploads);
            try {
              if (options?.uploadDelayMs) await delay(options.uploadDelayMs);
              const size = Buffer.isBuffer(body) ? body.length : MINIMAL_PDF_BYTES.length;
              bucketObjects.set(storagePath, size);
              return { data: { path: storagePath }, error: null };
            } finally {
              activeUploads -= 1;
            }
          },
          remove: async (paths: string[]) => {
            storageRemoveSpy(paths);
            removeAttempts += 1;
            if (options?.removeDelayMs) await delay(options.removeDelayMs);
            if (options?.failFirstRemove && removeAttempts === 1) {
              return { data: null, error: { message: "transient remove timeout" } };
            }
            for (const p of paths) bucketObjects.delete(p);
            return { data: paths.map((name) => ({ name })), error: null };
          },
        }),
      },
    } as any;

    const service = createSupabaseStorageService(
      mockClient,
      { NODE_ENV: "development", PDI_UPLOAD_TARGET: "hostinger_kvm2" },
      {
        concurrencyLimiter: createUploadConcurrencyLimiter(
          options?.maxConcurrent ?? 2
        ),
      }
    );

    return {
      service,
      projectFiles,
      bucketObjects,
      storageRemoveSpy,
      getMaxObservedUploads: () => maxObservedUploads,
    };
  }

  it("gère 2 uploads simultanés pour le même utilisateur et 2 uploads simultanés pour 2 utilisateurs distincts", async () => {
    const h = buildConcurrentHarness({ maxConcurrent: 3, uploadDelayMs: 15 });
    const pdfA = Buffer.concat([MINIMAL_PDF_BYTES, Buffer.from("\n%A1")]);
    const pdfB = Buffer.concat([MINIMAL_PDF_BYTES, Buffer.from("\n%A22")]);
    const pdfOther = Buffer.concat([MINIMAL_PDF_BYTES, Buffer.from("\n%B333")]);

    const [rA1, rA2, rB1] = await Promise.all([
      h.service.uploadProjectFile({
        userId: OWNER_A_UUID,
        projectId: PROJECT_A_UUID,
        fileName: "same-user-1.pdf",
        mimeType: "application/pdf",
        contentBase64: pdfA.toString("base64"),
      }),
      h.service.uploadProjectFile({
        userId: OWNER_A_UUID,
        projectId: PROJECT_A_UUID,
        fileName: "same-user-2.pdf",
        mimeType: "application/pdf",
        contentBase64: pdfB.toString("base64"),
      }),
      h.service.uploadProjectFile({
        userId: OWNER_B_UUID,
        projectId: PROJECT_B_UUID,
        fileName: "other-user-1.pdf",
        mimeType: "application/pdf",
        contentBase64: pdfOther.toString("base64"),
      }),
    ]);

    expect(h.getMaxObservedUploads()).toBeLessThanOrEqual(3);
    expect((rA1 as any).size_bytes).toBe(pdfA.length);
    expect((rA2 as any).size_bytes).toBe(pdfB.length);
    expect((rB1 as any).size_bytes).toBe(pdfOther.length);

    // Isolation stricte par propriétaire lors de l'agrégation comptable
    const rows: Sa04StorageAccountingRowInput[] = Array.from(
      h.projectFiles.values()
    ).map((r) => ({
      id: String(r.id),
      ownerId: String(r.owner_id),
      fileKind: String(r.file_kind),
      storagePath: String(r.storage_path),
      sizeBytes: r.size_bytes,
      deletionState: String(r.deletion_state),
    }));

    const parity = evaluateStorageQuotaParityReadOnly({
      metadataRows: rows,
      profilesSnapshot: {
        complete: true,
        failureReason: null,
        pagesFetched: 1,
        profiles: [
          {
            id: OWNER_A_UUID,
            rawStorageUsedKb: bytesToStorageUsedKb(pdfA.length + pdfB.length),
          },
          {
            id: OWNER_B_UUID,
            rawStorageUsedKb: bytesToStorageUsedKb(pdfOther.length),
          },
        ],
      },
      physicalBucketAudit: makePhysicalAuditReport({
        verdict: "PASS",
        physicalObjectsInspected: 3,
        physicalBucketBytes: pdfA.length + pdfB.length + pdfOther.length,
        metadataRecordsInspected: 3,
      }),
    });
    expect(parity.verdict).toBe("PASS");
    expect(parity.totalMetadataAccountedBytes).toBe(
      pdfA.length + pdfB.length + pdfOther.length
    );
  });

  it("gère upload + suppression simultanés, double suppression simultanée (coalescence), retry après erreur et idempotence", async () => {
    // 1. Upload simultané + suppression d'un fichier existant
    const h = buildConcurrentHarness({ uploadDelayMs: 10, removeDelayMs: 15 });
    const initial = await h.service.uploadProjectFile({
      userId: OWNER_A_UUID,
      projectId: PROJECT_A_UUID,
      fileName: "initial.pdf",
      mimeType: "application/pdf",
      contentBase64: MINIMAL_PDF_BYTES.toString("base64"),
    });

    const [newFile, delResA, delResB] = await Promise.all([
      h.service.uploadProjectFile({
        userId: OWNER_A_UUID,
        projectId: PROJECT_A_UUID,
        fileName: "concurrent-new.pdf",
        mimeType: "application/pdf",
        contentBase64: MINIMAL_PDF_BYTES.toString("base64"),
      }),
      // Deux demandes de suppression simultanées pour le même fichier
      h.service.deleteProjectFile(OWNER_A_UUID, initial.id, false),
      h.service.deleteProjectFile(OWNER_A_UUID, initial.id, false),
    ]);

    expect(newFile.id).toBeTruthy();
    expect(delResA.state).toBe("deleted");
    expect(delResB.state).toBe("deleted");
    // Coalescence `inFlightDeletions` : un seul remove physique exécuté
    expect(h.storageRemoveSpy).toHaveBeenCalledTimes(1);

    // 2. Opération idempotente répétée après suppression terminée
    const delRepeat = await h.service.deleteProjectFile(OWNER_A_UUID, initial.id, false);
    expect(delRepeat.alreadyDeleted).toBe(true);
    expect(h.storageRemoveSpy).toHaveBeenCalledTimes(1);

    // 3. Retry après erreur transitoire de suppression
    const hRetry = buildConcurrentHarness({ failFirstRemove: true });
    const fRetry = await hRetry.service.uploadProjectFile({
      userId: OWNER_A_UUID,
      projectId: PROJECT_A_UUID,
      fileName: "retry.pdf",
      mimeType: "application/pdf",
      contentBase64: MINIMAL_PDF_BYTES.toString("base64"),
    });
    await expect(
      hRetry.service.deleteProjectFile(OWNER_A_UUID, fRetry.id, false)
    ).rejects.toThrow(StorageDeletionPendingError);

    const retryOk = await hRetry.service.deleteProjectFile(
      OWNER_A_UUID,
      fRetry.id,
      false
    );
    expect(retryOk.state).toBe("deleted");
    expect(retryOk.alreadyDeleted).toBe(false);
    expect(hRetry.bucketObjects.size).toBe(0);
  });
});

// ============================================================================
// 4. DIAGNOSTIC DE PARITÉ FIX-03.4 (EXHAUSTIVITÉ, PAGINATION & FAIL-CLOSED)
// ============================================================================

describe("FIX-03.4 — Diagnostic READ-ONLY de parité quota (métadonnées vs profiles vs bucket physique)", () => {
  it("retourne PASS global uniquement si parité métadonnées/profils ET parité physique sont toutes deux PASS", () => {
    const metadataRows: Sa04StorageAccountingRowInput[] = [
      {
        id: FILE_1_UUID,
        ownerId: OWNER_A_UUID,
        fileKind: "storage_file",
        storagePath: `${OWNER_A_UUID}/${PROJECT_A_UUID}/a.pdf`,
        sizeBytes: 1_048_576, // 1024 KB
        deletionState: "active",
      },
      {
        id: FILE_2_UUID,
        ownerId: OWNER_A_UUID,
        fileKind: "storage_file",
        storagePath: `${OWNER_A_UUID}/${PROJECT_A_UUID}/b.pdf`,
        sizeBytes: 1025, // +1025 B => total 1_049_601 B => ceil(1025.00097) = 1026 KB
        deletionState: "deletion_pending",
      },
      {
        id: FILE_3_UUID,
        ownerId: OWNER_A_UUID,
        fileKind: "storage_file",
        storagePath: `${OWNER_A_UUID}/${PROJECT_A_UUID}/deleted.pdf`,
        sizeBytes: 999_999,
        deletionState: "deleted",
      },
      {
        id: FILE_4_UUID,
        ownerId: OWNER_A_UUID,
        fileKind: "drive_file",
        storagePath: null,
        sizeBytes: 888_888,
        deletionState: "active",
      },
    ];

    const report = evaluateStorageQuotaParityReadOnly({
      metadataRows,
      profilesSnapshot: {
        complete: true,
        failureReason: null,
        pagesFetched: 1,
        profiles: [
          { id: OWNER_A_UUID, rawStorageUsedKb: 1026 },
          { id: OWNER_B_UUID, rawStorageUsedKb: 0 },
        ],
      },
      physicalBucketAudit: makePhysicalAuditReport({
        verdict: "PASS",
        physicalObjectsInspected: 2,
        physicalBucketBytes: 1_049_601,
        metadataRecordsInspected: 3,
        pendingDeletionWithPhysicalObjectCount: 1,
      }),
    });

    expect(report.verdict).toBe("PASS");
    expect(report.metadataVsProfileVerdict).toBe("PASS");
    expect(report.physicalParityVerdict).toBe("PASS");
    expect(report.profilesComparedCount).toBe(2);
    expect(report.inconsistentProfilesCount).toBe(0);
    expect(report.nonStorageRowsExcludedCount).toBe(1);
    expect(report.deletedRowsExcludedCount).toBe(1);
    expect(report.totalMetadataActiveBytes).toBe(1_048_576);
    expect(report.totalMetadataPendingBytes).toBe(1025);
    expect(report.totalMetadataAccountedBytes).toBe(1_049_601);
    expect(report.totalMetadataExpectedKb).toBe(1026);
    expect(report.totalProfilesDeclaredKb).toBe(1026);
    expect(report.totalDeltaKb).toBe(0);
    expect(report.physicalVsAccountedBytesDelta).toBe(0);
    expect(report.anomaliesSample).toHaveLength(0);
  });

  it("détecte compteur supérieur (`profile_counter_higher`), compteur inférieur (`profile_counter_lower`), profil absent (`profile_missing_for_owner`) et propriétaire absent (`missing_metadata_owner`)", () => {
    const metadataRows: Sa04StorageAccountingRowInput[] = [
      {
        id: FILE_1_UUID,
        ownerId: OWNER_A_UUID,
        fileKind: "storage_file",
        storagePath: `${OWNER_A_UUID}/${PROJECT_A_UUID}/a.pdf`,
        sizeBytes: 2048, // 2 KB attendu
        deletionState: "active",
      },
      {
        id: FILE_2_UUID,
        ownerId: OWNER_B_UUID,
        fileKind: "storage_file",
        storagePath: `${OWNER_B_UUID}/${PROJECT_B_UUID}/b.pdf`,
        sizeBytes: 10_240, // 10 KB attendu
        deletionState: "active",
      },
      {
        id: FILE_3_UUID,
        ownerId: "33333333-3333-4333-8333-333333333333", // profil absent
        fileKind: "storage_file",
        storagePath: `33333333-3333-4333-8333-333333333333/${PROJECT_A_UUID}/c.pdf`,
        sizeBytes: 4096, // 4 KB attendu
        deletionState: "active",
      },
      {
        id: FILE_4_UUID,
        ownerId: null, // propriétaire absent
        fileKind: "storage_file",
        storagePath: `missing/${PROJECT_A_UUID}/d.pdf`,
        sizeBytes: 1024,
        deletionState: "active",
      },
    ];

    const report = evaluateStorageQuotaParityReadOnly({
      metadataRows,
      profilesSnapshot: {
        complete: true,
        failureReason: null,
        pagesFetched: 1,
        profiles: [
          { id: OWNER_A_UUID, rawStorageUsedKb: 50 }, // +48 KB (higher)
          { id: OWNER_B_UUID, rawStorageUsedKb: 3 }, // -7 KB (lower)
        ],
      },
      physicalBucketAudit: makePhysicalAuditReport({
        verdict: "NOT_VERIFIABLE",
        physicalBucketBytes: null,
      }),
    });

    expect(report.metadataVsProfileVerdict).toBe("FAIL");
    expect(report.physicalParityVerdict).toBe("NOT_VERIFIABLE");
    // Une incohérence confirmée produit toujours verdict global FAIL (jamais masquée)
    expect(report.verdict).toBe("FAIL");
    expect(report.inconsistentProfilesCount).toBe(3); // higher + lower + missing profile
    expect(report.missingProfilesForOwnersCount).toBe(1);
    expect(report.missingOwnerMetadataRowsCount).toBe(1);

    const kinds = new Set(report.anomaliesSample.map((a) => a.kind));
    expect(kinds.has("profile_counter_higher")).toBe(true);
    expect(kinds.has("profile_counter_lower")).toBe(true);
    expect(kinds.has("profile_missing_for_owner")).toBe(true);
    expect(kinds.has("missing_metadata_owner")).toBe(true);
  });

  it("marque NOT_VERIFIABLE (jamais PASS) si une ligne Storage active/pending a une taille nulle ou invalide", () => {
    const report = evaluateStorageQuotaParityReadOnly({
      metadataRows: [
        {
          id: FILE_1_UUID,
          ownerId: OWNER_A_UUID,
          fileKind: "storage_file",
          storagePath: `${OWNER_A_UUID}/${PROJECT_A_UUID}/null-size.pdf`,
          sizeBytes: null,
          deletionState: "active",
        },
      ],
      profilesSnapshot: {
        complete: true,
        failureReason: null,
        pagesFetched: 1,
        profiles: [{ id: OWNER_A_UUID, rawStorageUsedKb: 0 }],
      },
      physicalBucketAudit: makePhysicalAuditReport({
        verdict: "PASS",
        physicalObjectsInspected: 1,
        physicalBucketBytes: 0,
        metadataRecordsInspected: 1,
      }),
    });

    expect(report.invalidSizeBytesRowsCount).toBe(1);
    expect(report.unverifiableProfilesCount).toBe(1);
    expect(report.metadataVsProfileVerdict).toBe("NOT_VERIFIABLE");
    expect(report.physicalParityVerdict).toBe("NOT_VERIFIABLE");
    expect(report.verdict).toBe("NOT_VERIFIABLE");
    expect(report.anomaliesSample.some((a) => a.kind === "invalid_metadata_size")).toBe(
      true
    );
  });

  it("évalue séparément `metadataVsProfileVerdict = PASS` quand le diagnostic physique FIX-02 est `NOT_VERIFIABLE`, sans jamais retourner un `verdict` global `PASS`", () => {
    const report = evaluateStorageQuotaParityReadOnly({
      metadataRows: [
        {
          id: FILE_1_UUID,
          ownerId: OWNER_A_UUID,
          fileKind: "storage_file",
          storagePath: `${OWNER_A_UUID}/${PROJECT_A_UUID}/a.pdf`,
          sizeBytes: 2048,
          deletionState: "active",
        },
      ],
      profilesSnapshot: {
        complete: true,
        failureReason: null,
        pagesFetched: 1,
        profiles: [{ id: OWNER_A_UUID, rawStorageUsedKb: 2 }],
      },
      physicalBucketAudit: makePhysicalAuditReport({
        verdict: "NOT_VERIFIABLE",
        truncated: true,
        truncationReason: "max_objects_reached",
        physicalBucketBytes: null,
      }),
    });

    expect(report.metadataVsProfileVerdict).toBe("PASS");
    expect(report.physicalParityVerdict).toBe("NOT_VERIFIABLE");
    expect(report.verdict).toBe("NOT_VERIFIABLE");
  });

  it("pagine exhaustivement > 1 000 profils et refuse fail-closed toute troncature, erreur DB, dérive de count ou doublon d'ID", async () => {
    const totalProfiles = 1250;
    const allProfiles = Array.from({ length: totalProfiles }, (_, i) => ({
      id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      storage_used_kb: i % 5,
    }));

    function makeProfilesMockClient(mode: {
      maxPerResponse?: number;
      failOnPage?: number;
      driftCountOnPage?: number;
      duplicateOnPage?: number;
      dropCount?: boolean;
    }) {
      let pageCall = 0;
      const mutatorSpy = vi.fn();
      const client = {
        from(table: string) {
          if (table !== "profiles") throw new Error(`Unexpected table ${table}`);
          return {
            insert: () => {
              mutatorSpy("insert");
              throw new Error("FORBIDDEN_MUTATION");
            },
            update: () => {
              mutatorSpy("update");
              throw new Error("FORBIDDEN_MUTATION");
            },
            delete: () => {
              mutatorSpy("delete");
              throw new Error("FORBIDDEN_MUTATION");
            },
            select: (_cols: string, opts?: { count?: string }) => ({
              order: () => ({
                range: async (from: number, to: number) => {
                  pageCall += 1;
                  if (mode.failOnPage === pageCall) {
                    return {
                      data: null,
                      error: { message: "simulated postgres timeout" },
                      count: null,
                    };
                  }
                  const cap = mode.maxPerResponse ?? 500;
                  const windowSize = Math.min(to - from + 1, cap);
                  const slice = allProfiles.slice(from, from + windowSize);
                  const data =
                    mode.duplicateOnPage === pageCall && slice.length > 0
                      ? [allProfiles[0], ...slice.slice(1)]
                      : slice;
                  const count = mode.dropCount
                    ? null
                    : opts?.count === "exact"
                      ? mode.driftCountOnPage === pageCall
                        ? totalProfiles + 1
                        : totalProfiles
                      : null;
                  return { data, error: null, count };
                },
              }),
            }),
          };
        },
      } as any;
      return { client, mutatorSpy };
    }

    // 1. Pagination exhaustive complète sur 1 250 profils (plafond PostgREST simulé à 500 -> 3 pages)
    const full = makeProfilesMockClient({ maxPerResponse: 500 });
    const fullSnap = await readProfilesStorageUsedKbExhaustivelyReadOnly(full.client, {
      pageSize: 1000,
      maxPages: 10,
      maxRows: 5000,
    });
    expect(fullSnap.complete).toBe(true);
    expect(fullSnap.pagesFetched).toBe(3);
    expect(fullSnap.profiles).toHaveLength(1250);
    expect(full.mutatorSpy).not.toHaveBeenCalled();

    // 2. Pagination tronquée (`maxPages` dépassé) -> fail-closed `complete: false` -> NOT_VERIFIABLE
    const maxPagesHit = makeProfilesMockClient({ maxPerResponse: 500 });
    const truncatedSnap = await readProfilesStorageUsedKbExhaustivelyReadOnly(
      maxPagesHit.client,
      { pageSize: 500, maxPages: 2, maxRows: 5000 }
    );
    expect(truncatedSnap.complete).toBe(false);
    expect(truncatedSnap.failureReason).toBe("profiles_max_pages_exceeded");

    // 3. `maxRows` dépassé -> fail-closed `complete: false`
    const maxRowsHit = makeProfilesMockClient({ maxPerResponse: 500 });
    const overRowsSnap = await readProfilesStorageUsedKbExhaustivelyReadOnly(
      maxRowsHit.client,
      { pageSize: 500, maxPages: 10, maxRows: 1000 }
    );
    expect(overRowsSnap.complete).toBe(false);
    expect(overRowsSnap.failureReason).toBe("profiles_exceeds_max_rows");

    // 4. Erreur DB sur la page 2 -> fail-closed `complete: false`
    const errPage2 = makeProfilesMockClient({ maxPerResponse: 500, failOnPage: 2 });
    const errSnap = await readProfilesStorageUsedKbExhaustivelyReadOnly(
      errPage2.client,
      { pageSize: 500, maxPages: 10, maxRows: 5000 }
    );
    expect(errSnap.complete).toBe(false);
    expect(errSnap.failureReason).toBe("profiles_read_error");

    // 5. Dérive concurrente du `count` entre page 1 et page 2 -> fail-closed
    const drift = makeProfilesMockClient({ maxPerResponse: 500, driftCountOnPage: 2 });
    const driftSnap = await readProfilesStorageUsedKbExhaustivelyReadOnly(
      drift.client,
      { pageSize: 500, maxPages: 10, maxRows: 5000 }
    );
    expect(driftSnap.complete).toBe(false);
    expect(driftSnap.failureReason).toBe("profiles_count_drift_detected");

    // 6. Doublon d'ID entre pages -> fail-closed
    const dup = makeProfilesMockClient({ maxPerResponse: 500, duplicateOnPage: 2 });
    const dupSnap = await readProfilesStorageUsedKbExhaustivelyReadOnly(
      dup.client,
      { pageSize: 500, maxPages: 10, maxRows: 5000 }
    );
    expect(dupSnap.complete).toBe(false);
    expect(dupSnap.failureReason).toBe("profiles_duplicate_id_detected");

    // 7. Count exact manquant -> fail-closed
    const noCount = makeProfilesMockClient({ maxPerResponse: 500, dropCount: true });
    const noCountSnap = await readProfilesStorageUsedKbExhaustivelyReadOnly(
      noCount.client,
      { pageSize: 500, maxPages: 10, maxRows: 5000 }
    );
    expect(noCountSnap.complete).toBe(false);
    expect(noCountSnap.failureReason).toBe("profiles_missing_exact_count");

    // Vérification qu'un snapshot incomplet produit toujours `NOT_VERIFIABLE` (jamais PASS)
    for (const badSnap of [
      truncatedSnap,
      overRowsSnap,
      errSnap,
      driftSnap,
      dupSnap,
      noCountSnap,
    ] satisfies Sa04StorageProfilesReadSnapshot[]) {
      const parity = evaluateStorageQuotaParityReadOnly({
        metadataRows: [],
        profilesSnapshot: badSnap,
        physicalBucketAudit: makePhysicalAuditReport({ verdict: "PASS" }),
      });
      expect(parity.metadataVsProfileVerdict).toBe("NOT_VERIFIABLE");
      expect(parity.verdict).toBe("NOT_VERIFIABLE");
      expect(parity.profilesSourceComplete).toBe(false);
    }
  });

  it("intègre `quotaParityAudit` dans `listStorageReadOnly`, sans fuite de PII/secrets et avec validation fail-closed du payload", async () => {
    const forbiddenMutators = {
      insert: () => {
        throw new Error("FORBIDDEN_MUTATION_IN_READ_ONLY_SERVICE");
      },
      update: () => {
        throw new Error("FORBIDDEN_MUTATION_IN_READ_ONLY_SERVICE");
      },
      delete: () => {
        throw new Error("FORBIDDEN_MUTATION_IN_READ_ONLY_SERVICE");
      },
      upsert: () => {
        throw new Error("FORBIDDEN_MUTATION_IN_READ_ONLY_SERVICE");
      },
    };

    const canonicalPath = `${OWNER_A_UUID}/${PROJECT_A_UUID}/${FILE_1_UUID}-iso.pdf`;
    const rows = [
      {
        id: FILE_1_UUID,
        project_id: PROJECT_A_UUID,
        owner_id: OWNER_A_UUID,
        name: "iso.pdf",
        file_kind: "storage_file",
        mime_type: "application/pdf",
        size_bytes: 4096, // 4 KB
        storage_bucket: PDI_STORAGE_BUCKET,
        storage_path: canonicalPath,
        checksum_sha256: "a".repeat(64),
        status: "ready",
        deletion_state: "active",
        deletion_requested_at: null,
        deletion_completed_at: null,
        deletion_attempts: 0,
        deletion_last_error: null,
        deletion_requested_by: null,
        deletion_lease_token: null,
        deletion_lease_expires_at: null,
        created_at: "2026-12-20T00:00:00.000Z",
        updated_at: "2026-12-20T00:00:00.000Z",
      },
    ];
    const profiles = [
      {
        id: OWNER_A_UUID,
        email: "private-engineer@orthogonal.dz",
        name: "Private Engineer Name",
        storage_used_kb: 10, // +6 KB drift volontaire
      },
    ];

    const adminClient = {
      rpc: () => {
        throw new Error("FORBIDDEN_RPC_IN_READ_ONLY_SERVICE");
      },
      storage: {
        from: () => ({
          list: async (prefix = "") => {
            if (prefix === "") {
              return { data: [{ name: OWNER_A_UUID, id: null, metadata: null }], error: null };
            }
            if (prefix === OWNER_A_UUID) {
              return { data: [{ name: PROJECT_A_UUID, id: null, metadata: null }], error: null };
            }
            if (prefix === `${OWNER_A_UUID}/${PROJECT_A_UUID}`) {
              return {
                data: [
                  {
                    name: `${FILE_1_UUID}-iso.pdf`,
                    id: "obj-1",
                    metadata: { size: 4096, mimetype: "application/pdf" },
                  },
                ],
                error: null,
              };
            }
            return { data: [], error: null };
          },
          remove: () => {
            throw new Error("FORBIDDEN_STORAGE_MUTATION");
          },
        }),
      },
      from: (table: string) => {
        if (table === "project_files") {
          const builder: any = {
            ...forbiddenMutators,
            select: () => builder,
            order: () => builder,
            range: async () => ({ data: rows, error: null, count: rows.length }),
          };
          return builder;
        }
        if (table === "projects") {
          return {
            ...forbiddenMutators,
            select: () => ({
              in: async () => ({
                data: [{ id: PROJECT_A_UUID, name: "Flowline A" }],
                error: null,
              }),
            }),
          };
        }
        if (table === "profiles") {
          return {
            ...forbiddenMutators,
            select: (cols: string) => {
              if (cols.includes("storage_used_kb")) {
                return {
                  order: () => ({
                    range: async () => ({
                      data: profiles.map((p) => ({
                        id: p.id,
                        storage_used_kb: p.storage_used_kb,
                      })),
                      error: null,
                      count: profiles.length,
                    }),
                  }),
                };
              }
              return {
                in: async () => ({ data: profiles, error: null }),
              };
            },
          };
        }
        return { ...forbiddenMutators, select: async () => ({ data: [], error: null }) };
      },
    } as any;

    const svc = createSupabaseSuperAdminSa04Service(adminClient);
    const payload = await svc.listStorageReadOnly({ page: 1, pageSize: 20 });

    expect(validateSa04StorageReadOnlyPayload(payload)).not.toBeNull();
    expect(payload.quotaParityAudit).toBeDefined();
    expect(payload.quotaParityAudit?.metadataVsProfileVerdict).toBe("FAIL");
    expect(payload.quotaParityAudit?.physicalParityVerdict).toBe("PASS");
    expect(payload.quotaParityAudit?.verdict).toBe("FAIL");
    expect(payload.quotaParityAudit?.totalProfilesDeclaredKb).toBe(10);
    expect(payload.quotaParityAudit?.totalMetadataExpectedKb).toBe(4);
    expect(payload.quotaParityAudit?.totalDeltaKb).toBe(6);

    const quotaCheck = payload.diagnostics.find(
      (d) => d.id === "profiles_storage_quota_sync"
    );
    expect(quotaCheck?.verdict).toBe("FAIL");

    // Zéro PII (email, nom) dans `quotaParityAudit`
    const serializedParity = JSON.stringify(payload.quotaParityAudit);
    expect(serializedParity).not.toContain("private-engineer@orthogonal.dz");
    expect(serializedParity).not.toContain("Private Engineer Name");

    // Validation fail-closed : rejette un payload falsifié prétendant PASS sur source incomplète ou physique NOT_VERIFIABLE
    expect(
      validateSa04StorageReadOnlyPayload({
        ...payload,
        quotaParityAudit: {
          ...payload.quotaParityAudit!,
          profilesSourceComplete: false,
          metadataVsProfileVerdict: "PASS",
          physicalParityVerdict: "PASS",
          verdict: "PASS",
        },
      })
    ).toBeNull();

    expect(
      validateSa04StorageReadOnlyPayload({
        ...payload,
        quotaParityAudit: {
          ...payload.quotaParityAudit!,
          profilesSourceComplete: true,
          metadataVsProfileVerdict: "PASS",
          physicalParityVerdict: "NOT_VERIFIABLE",
          verdict: "PASS",
        },
      })
    ).toBeNull();
  });
});

// ============================================================================
// 5. GARANTIES STATIQUES DE SÉCURITÉ & ZÉRO MUTATION (FIX-03)
// ============================================================================

describe("FIX-03 — Contrôles statiques (pureté, zéro mutation distante, zéro bricolage non atomique)", () => {
  it("vérifie que `sa04StorageAccounting.ts` est 100 % pur (zéro mutation, zéro process.env, zéro import serveur)", () => {
    const accountingSource = fs.readFileSync(
      path.join(ROOT, "src/pdi/superadmin/sa04StorageAccounting.ts"),
      "utf8"
    );
    const codeOnly = accountingSource
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(codeOnly).not.toContain("process.env");
    expect(codeOnly).not.toContain("@supabase/supabase-js");
    expect(codeOnly).not.toMatch(/\.(insert|update|delete|upsert|rpc)\s*\(/);
  });

  it("vérifie que `supabaseRepositories.ts` ne contient aucune écriture applicative non atomique sur `storage_used_kb`", () => {
    const repoSource = fs.readFileSync(
      path.join(ROOT, "src/server/supabaseRepositories.ts"),
      "utf8"
    );
    expect(repoSource).not.toContain("storage_used_kb");
  });

  it("vérifie que `Sa04StorageSection.tsx` ne comporte aucun bouton de recalcul ou de réparation distante", () => {
    const uiSource = fs.readFileSync(
      path.join(ROOT, "src/pdi/superadmin/Sa04StorageSection.tsx"),
      "utf8"
    );
    expect(uiSource).not.toMatch(/recalc|repair.*quota|fix.*quota/i);
  });
});
