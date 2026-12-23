/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 05 FIX-02 (WORKFLOW 4.3.2)
 * SUITE DE TESTS COMPLÈTE : STORAGE RELIABILITY
 * ============================================================================
 *
 * Couvre explicitement les 4 objectifs exclusifs de FIX-02 :
 *  - FIX-02.1 : Contrat TypeScript & sémantique HTTP/Client de suppression DELETE
 *  - FIX-02.2 : Traçabilité des échecs de compensation après upload (2 voies : spool disque & Buffer/Base64)
 *  - FIX-02.3 : Détection physique READ-ONLY bornée des objets Storage orphelins (`pdi-project-files`)
 *  - FIX-02.4 : Journalisation d'audit fiable et fail-closed des opérations administrateur Storage
 */

import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  createSupabaseStorageService,
  PDI_STORAGE_BUCKET,
  StorageDeletionPendingError,
  StorageUploadMetadataInsertError,
  type StorageUploadCompensationEvent,
} from "../../server/supabaseRepositories";
import {
  createSupabaseSuperAdminSa04Service,
  inspectPhysicalStorageOrphansReadOnly,
  SA04_STORAGE_PHYSICAL_LIST_PAGE_SIZE,
} from "../../server/supabaseSuperAdminSa04Service";
import {
  SA01_PROTECTED_SUPER_ADMIN_EMAIL,
  SA01_PROTECTED_SUPER_ADMIN_UUID,
} from "../../pdi/superadmin/supabaseSuperAdminFoundation";
import {
  validateSa04StorageReadOnlyPayload,
  type Sa04StorageReadOnlyPayload,
} from "../../pdi/superadmin/sa04StorageFoundation";
import {
  assertValidDeleteProjectFileHttpResponse,
  supabaseStorageFilesApi,
} from "../../lib/supabaseData";
import { ApiError } from "../../lib/pdiApiClient";
import type { SupabaseServerAuthGateway } from "../../server/supabaseAuth";
import { startServer } from "../../../server";

const ROOT = process.cwd();
const TEST_SUPABASE_URL = "https://ffskadagffdiwsdaszxu.supabase.co";

const SUPER_ADMIN_UUID = SA01_PROTECTED_SUPER_ADMIN_UUID;
const SUPER_ADMIN_EMAIL = SA01_PROTECTED_SUPER_ADMIN_EMAIL;
const CLIENT_UUID = "11111111-1111-4111-8111-111111111111";
const ADMIN_STAFF_UUID = "22222222-2222-4222-8222-222222222222";
const FORGED_ACTOR_UUID = "99999999-9999-4999-8999-999999999999";
const PROJECT_A_UUID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B_UUID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FILE_1_UUID = "f1111111-1111-4111-8111-111111111111";
const FILE_2_UUID = "f2222222-2222-4222-8222-222222222222";
const FILE_3_UUID = "f3333333-3333-4333-8333-333333333333";

const SYNTHETIC_SECRET_KEY = ["sb", "_secret", "_fix02_never_leak_7741"].join("");
const SYNTHETIC_LEASE_TOKEN = ["lease", "_secret_fix02_token_6652"].join("");
const SYNTHETIC_SIGNED_TOKEN = "signed_url_secret_tok_5543";
const SYNTHETIC_JWT = [
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
  "eyJzdWIiOiJmaXgwMi1zdG9yYWdlIn0",
  "sig_fix02_never_expose",
].join(".");

const MINIMAL_PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n", "utf8");
const SENSITIVE_FILE_CONTENT = Buffer.from(
  "%PDF-1.4\nTOP_SECRET_ENGINEERING_FORMULA_NEVER_LOG_IN_DIAGNOSTICS\n%%EOF\n",
  "utf8"
);

function b64url(input: string): string {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function makeSupabaseJwt(
  userId: string,
  email: string,
  extraClaims: Record<string, unknown> = {}
): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      iss: `${TEST_SUPABASE_URL}/auth/v1`,
      sub: userId,
      email,
      aud: "authenticated",
      role: "authenticated",
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...extraClaims,
    })
  );
  return `${header}.${payload}.sa04_fix02_sig`;
}

// ============================================================================
// 1. FIX-02.1 — CONTRAT TYPESCRIPT & SÉMANTIQUE DE SUPPRESSION DELETE
// ============================================================================

describe("FIX-02.1 — Contrat TypeScript & sémantique DELETE (/api/files/:id, deleteProjectFile, client)", () => {
  const superAdminJwt = makeSupabaseJwt(SUPER_ADMIN_UUID, SUPER_ADMIN_EMAIL);
  const clientJwt = makeSupabaseJwt(CLIENT_UUID, "client@orthogonal.dz");

  function buildAuthGateway(): SupabaseServerAuthGateway {
    return {
      verifyAccessTokenAndGetUser: async (token: string) => {
        if (token === superAdminJwt) {
          return {
            id: SUPER_ADMIN_UUID,
            email: SUPER_ADMIN_EMAIL,
            email_confirmed_at: "2026-11-20T08:00:00.000Z",
          };
        }
        if (token === clientJwt) {
          return {
            id: CLIENT_UUID,
            email: "client@orthogonal.dz",
            email_confirmed_at: "2026-11-20T08:00:00.000Z",
          };
        }
        return null;
      },
      findProfileByUserId: async (userId: string) => {
        if (userId === SUPER_ADMIN_UUID) {
          return {
            id: SUPER_ADMIN_UUID,
            email: SUPER_ADMIN_EMAIL,
            name: "Orthogonal Super Admin",
            role: "super_admin",
            status: "active",
          };
        }
        if (userId === CLIENT_UUID) {
          return {
            id: CLIENT_UUID,
            email: "client@orthogonal.dz",
            name: "Client Engineer",
            role: "client",
            status: "active",
          };
        }
        return null;
      },
    };
  }

  it("distingue proprement suppression réussie, déjà supprimé, introuvable, pending, conflit de bail (409) et erreur backend (503/500)", async () => {
    const canonicalPath = `${CLIENT_UUID}/${PROJECT_A_UUID}/${FILE_1_UUID}-pipe.pdf`;
    type Scenario =
      | "delete_ok"
      | "already_deleted"
      | "not_found"
      | "pending_storage_error"
      | "complete_lease_conflict"
      | "fail_lease_conflict"
      | "backend_rpc_error";

    let scenario: Scenario = "delete_ok";

    const mockClient = {
      async rpc(fnName: string, _params?: Record<string, unknown>) {
        if (fnName === "acquire_project_file_deletion_lease") {
          if (scenario === "backend_rpc_error") {
            return {
              data: null,
              error: { code: "08006", message: `PG connection failure (${SYNTHETIC_SECRET_KEY})` },
            };
          }
          if (scenario === "not_found") {
            return { data: { outcome: "not_found", attempts: 0 }, error: null };
          }
          if (scenario === "already_deleted") {
            return {
              data: {
                outcome: "already_deleted",
                attempts: 2,
              },
              error: null,
            };
          }
          return {
            data: {
              outcome: "acquired",
              attempts: 1,
              record: {
                id: FILE_1_UUID,
                storage_bucket: PDI_STORAGE_BUCKET,
                storage_path: canonicalPath,
                deletion_state: "deletion_pending",
                deletion_attempts: 1,
              },
            },
            error: null,
          };
        }
        if (fnName === "complete_project_file_deletion_lease") {
          if (scenario === "complete_lease_conflict") {
            return {
              data: { ok: false, outcome: "lease_conflict", attempts: 1 },
              error: null,
            };
          }
          return {
            data: { ok: true, outcome: "completed", attempts: 1 },
            error: null,
          };
        }
        if (fnName === "fail_project_file_deletion_lease") {
          if (scenario === "fail_lease_conflict") {
            return {
              data: { ok: false, outcome: "lease_conflict", attempts: 1 },
              error: null,
            };
          }
          return {
            data: { ok: true, outcome: "recorded_pending", attempts: 1 },
            error: null,
          };
        }
        return { data: null, error: null };
      },
      from(table: string) {
        if (table === "projects") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: PROJECT_A_UUID, owner_id: CLIENT_UUID },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "project_files") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => {
                  if (scenario === "not_found") {
                    return { data: null, error: null };
                  }
                  return {
                    data: {
                      id: FILE_1_UUID,
                      owner_id: CLIENT_UUID,
                      project_id: PROJECT_A_UUID,
                      file_kind: "storage_file",
                      storage_bucket: PDI_STORAGE_BUCKET,
                      storage_path: canonicalPath,
                      deletion_state:
                        scenario === "already_deleted" ? "deleted" : "active",
                      deletion_attempts: scenario === "already_deleted" ? 2 : 0,
                    },
                    error: null,
                  };
                },
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        };
      },
      storage: {
        from() {
          return {
            remove: async (paths: string[]) => {
              if (scenario === "pending_storage_error" || scenario === "fail_lease_conflict") {
                return {
                  data: null,
                  error: { message: `Bucket timeout (${SYNTHETIC_SECRET_KEY})` },
                };
              }
              return { data: paths.map((name) => ({ name })), error: null };
            },
          };
        },
      },
    } as any;

    const started = await startServer({
      host: "127.0.0.1",
      port: 0,
      attachFrontend: false,
      env: {
        NODE_ENV: "test",
        PDI_ENV: "test",
        VITE_PDI_ENV: "test",
        SUPABASE_URL: TEST_SUPABASE_URL,
        SUPABASE_SECRET_KEY: SYNTHETIC_SECRET_KEY,
      },
      dependencies: {
        supabaseAuthGateway: buildAuthGateway(),
        supabaseAdminClient: mockClient,
      },
    });

    try {
      const base = `http://127.0.0.1:${started.port}`;

      // 1. Suppression réussie -> 200 OK avec physicalDeletionPerformed: true, storageOutcome: "deleted"
      scenario = "delete_ok";
      const okRes = await fetch(`${base}/api/files/${FILE_1_UUID}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${clientJwt}` },
      });
      expect(okRes.status).toBe(200);
      const okJson = await okRes.json();
      expect(okJson).toEqual({
        ok: true,
        found: true,
        deleted: true,
        state: "deleted",
        alreadyDeleted: false,
        physicalDeletionPerformed: true,
        storageOutcome: "deleted",
        attempts: 1,
      });
      expect(assertValidDeleteProjectFileHttpResponse(okJson)).toEqual(okJson);

      // 2. Déjà supprimé -> 200 OK avec alreadyDeleted: true, physicalDeletionPerformed: false, storageOutcome !== "deleted"
      scenario = "already_deleted";
      const alreadyRes = await fetch(`${base}/api/files/${FILE_1_UUID}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${clientJwt}` },
      });
      expect(alreadyRes.status).toBe(200);
      const alreadyJson = await alreadyRes.json();
      expect(alreadyJson).toEqual({
        ok: true,
        found: true,
        deleted: true,
        state: "deleted",
        alreadyDeleted: true,
        physicalDeletionPerformed: false,
        storageOutcome: "already_absent",
        attempts: 2,
      });
      expect(assertValidDeleteProjectFileHttpResponse(alreadyJson)).toEqual(alreadyJson);

      // 3. Fichier absent -> 404 storage/not-found
      scenario = "not_found";
      const notFoundRes = await fetch(`${base}/api/files/${FILE_1_UUID}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${clientJwt}` },
      });
      expect(notFoundRes.status).toBe(404);
      const notFoundJson = await notFoundRes.json();
      expect(notFoundJson).toMatchObject({
        ok: false,
        found: false,
        deleted: false,
        state: "not_found",
        alreadyDeleted: false,
        code: "storage/not-found",
      });

      // 4. Suppression en attente (échec Storage) -> 503 deletion_pending retryable: true
      scenario = "pending_storage_error";
      const pendingRes = await fetch(`${base}/api/files/${FILE_1_UUID}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${clientJwt}` },
      });
      expect(pendingRes.status).toBe(503);
      const pendingText = await pendingRes.text();
      expect(pendingText).not.toContain(SYNTHETIC_SECRET_KEY);
      expect(pendingText).not.toContain(SYNTHETIC_LEASE_TOKEN);
      expect(JSON.parse(pendingText)).toMatchObject({
        ok: false,
        deleted: false,
        state: "deletion_pending",
        deletionState: "deletion_pending",
        retryable: true,
        fileId: FILE_1_UUID,
        code: "storage/deletion-pending-reconciliation",
      });

      // 5A. Conflit de bail lors de la finalisation (`complete_project_file_deletion`) -> 409 storage/deletion-lease-conflict
      scenario = "complete_lease_conflict";
      const conflictCompleteRes = await fetch(`${base}/api/files/${FILE_1_UUID}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${clientJwt}` },
      });
      expect(conflictCompleteRes.status).toBe(409);
      expect(await conflictCompleteRes.json()).toMatchObject({
        ok: false,
        deleted: false,
        state: "deletion_pending",
        deletionState: "deletion_pending",
        retryable: true,
        fileId: FILE_1_UUID,
        code: "storage/deletion-lease-conflict",
      });

      // 5B. Conflit de bail lors de l'enregistrement d'échec (`fail_project_file_deletion`) -> 409 storage/deletion-lease-conflict
      scenario = "fail_lease_conflict";
      const conflictFailRes = await fetch(`${base}/api/files/${FILE_1_UUID}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${clientJwt}` },
      });
      expect(conflictFailRes.status).toBe(409);
      expect(await conflictFailRes.json()).toMatchObject({
        ok: false,
        deleted: false,
        state: "deletion_pending",
        deletionState: "deletion_pending",
        retryable: true,
        fileId: FILE_1_UUID,
        code: "storage/deletion-lease-conflict",
      });

      // 6. Erreur backend RPC -> 503/500 sans exposition de secret
      scenario = "backend_rpc_error";
      const backendErrRes = await fetch(`${base}/api/files/${FILE_1_UUID}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${clientJwt}` },
      });
      expect(backendErrRes.status).toBeGreaterThanOrEqual(500);
      const backendErrText = await backendErrRes.text();
      expect(backendErrText).not.toContain(SYNTHETIC_SECRET_KEY);
    } finally {
      await started.close();
    }
  });

  it("valide le contrat client `assertValidDeleteProjectFileHttpResponse` et rejette tout payload DELETE incohérent ou `deletion_pending` déguisé en 200", () => {
    expect(() =>
      assertValidDeleteProjectFileHttpResponse({
        ok: true,
        deleted: true,
        state: "deletion_pending",
        alreadyDeleted: false,
        attempts: 1,
      })
    ).toThrow(ApiError);

    expect(() =>
      assertValidDeleteProjectFileHttpResponse({
        ok: true,
        deleted: true,
        state: "deleted",
        alreadyDeleted: true,
        storageOutcome: "deleted",
        attempts: 1,
      })
    ).toThrow(ApiError);

    expect(() => assertValidDeleteProjectFileHttpResponse({ success: true })).toThrow(ApiError);

    const parsed = assertValidDeleteProjectFileHttpResponse({
      ok: true,
      found: true,
      deleted: true,
      state: "deleted",
      alreadyDeleted: false,
      physicalDeletionPerformed: true,
      storageOutcome: "deleted",
      attempts: 1,
    });
    expect(parsed.physicalDeletionPerformed).toBe(true);
    expect(typeof supabaseStorageFilesApi.remove).toBe("function");
  });

  it("vérifie que StorageDeletionPendingError expose les codes et statuts HTTP cohérents (409 vs 503)", () => {
    const conflictErr = new StorageDeletionPendingError(
      FILE_1_UUID,
      "Lease conflict",
      "storage/deletion-lease-conflict",
      409
    );
    expect(conflictErr.statusCode).toBe(409);
    expect(conflictErr.code).toBe("storage/deletion-lease-conflict");
    expect(conflictErr.deletionState).toBe("deletion_pending");
    expect(conflictErr.retryable).toBe(true);
  });
});

// ============================================================================
// 2. FIX-02.2 — TRAÇABILITÉ DES ÉCHECS DE COMPENSATION APRÈS UPLOAD
// ============================================================================

describe("FIX-02.2 — Traçabilité des échecs de compensation après upload (Voie 1 spool disque & Voie 2 Buffer/Base64)", () => {
  type InsertMode = "ok" | "fail";
  type RemoveMode = "ok" | "return_error" | "throw_exception" | "invalid_response";

  function buildUploadHarness(options: {
    insertMode: InsertMode;
    removeMode: RemoveMode;
    env?: Record<string, string | undefined>;
  }) {
    const compensationEvents: StorageUploadCompensationEvent[] = [];
    const removeSpy = vi.fn();

    const mockClient = {
      from(table: string) {
        if (table === "projects") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: PROJECT_A_UUID, owner_id: CLIENT_UUID },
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
                  if (options.insertMode === "fail") {
                    return {
                      data: null,
                      error: {
                        code: "23505",
                        message: `project_files insert constraint failure (${SYNTHETIC_SECRET_KEY})`,
                      },
                    };
                  }
                  return {
                    data: { id: FILE_1_UUID, ...payload },
                    error: null,
                  };
                },
              }),
            }),
          };
        }
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
        };
      },
      rpc: async (fnName: string, params: Record<string, unknown>) => {
        if (fnName === "register_project_file_storage_upload") {
          if (options.insertMode === "fail") {
            return {
              data: null,
              error: {
                code: "23505",
                message: `project_files insert constraint failure (${SYNTHETIC_SECRET_KEY})`,
              },
            };
          }
          const sizeBytes = Number(params.p_size_bytes ?? 0);
          return {
            data: {
              ok: true,
              record: {
                id: FILE_1_UUID,
                project_id: params.p_project_id,
                owner_id: params.p_owner_id,
                file_kind: "storage_file",
                name: params.p_name,
                mime_type: params.p_mime_type,
                size_bytes: sizeBytes,
                storage_bucket: params.p_storage_bucket,
                storage_path: params.p_storage_path,
                checksum_sha256: params.p_checksum_sha256,
                deletion_state: "active",
                status: params.p_status ?? "draft",
              },
              storage_used_kb: sizeBytes > 0 ? Math.ceil(sizeBytes / 1024) : 0,
              total_storage_bytes: sizeBytes,
            },
            error: null,
          };
        }
        return { data: null, error: { message: `unexpected rpc ${fnName}` } };
      },
      storage: {
        from() {
          return {
            upload: async (storagePath: string, body: unknown) => {
              // Consomme entièrement un éventuel ReadStream pour éviter les fuites de descripteurs
              if (body && typeof (body as Readable).on === "function") {
                await new Promise<void>((resolve, reject) => {
                  (body as Readable).on("data", () => {});
                  (body as Readable).on("end", () => resolve());
                  (body as Readable).on("error", reject);
                });
              }
              return { data: { path: storagePath }, error: null };
            },
            remove: async (paths: string[]) => {
              removeSpy(paths);
              if (options.removeMode === "return_error") {
                return {
                  data: null,
                  error: {
                    message: `Storage remove denied with Bearer ${SYNTHETIC_JWT} and ?token=${SYNTHETIC_SIGNED_TOKEN} and ${SYNTHETIC_SECRET_KEY}`,
                  },
                };
              }
              if (options.removeMode === "throw_exception") {
                throw new Error(
                  `Network ECONNRESET during storage.remove (${SYNTHETIC_SECRET_KEY}, Bearer ${SYNTHETIC_JWT})`
                );
              }
              if (options.removeMode === "invalid_response") {
                return null as any;
              }
              return { data: paths.map((name) => ({ name })), error: null };
            },
          };
        },
      },
    } as any;

    const service = createSupabaseStorageService(
      mockClient,
      {
        NODE_ENV: "development",
        PDI_UPLOAD_TARGET: "hostinger_kvm2",
        ...options.env,
      },
      {
        onUploadCompensationFailure: (evt) => {
          compensationEvents.push(evt);
        },
      }
    );

    return { service, compensationEvents, removeSpy };
  }

  for (const uploadTransport of ["buffer_or_base64", "disk_spool_stream"] as const) {
    describe(`Voie d'upload : ${uploadTransport}`, () => {
      function makeUploadInput(content: Buffer = MINIMAL_PDF_BYTES) {
        if (uploadTransport === "disk_spool_stream") {
          return {
            userId: CLIENT_UUID,
            projectId: PROJECT_A_UUID,
            fileName: "spool-drawing.pdf",
            mimeType: "application/pdf",
            contentStream: Readable.from([content]),
          };
        }
        return {
          userId: CLIENT_UUID,
          projectId: PROJECT_A_UUID,
          fileName: "buffer-drawing.pdf",
          mimeType: "application/pdf",
          contentBase64: content.toString("base64"),
        };
      }

      it("succès d'insert : aucune compensation invoquée", async () => {
        const { service, compensationEvents, removeSpy } = buildUploadHarness({
          insertMode: "ok",
          removeMode: "ok",
        });

        const record = await service.uploadProjectFile(makeUploadInput());
        expect(record).toBeTruthy();
        expect(removeSpy).not.toHaveBeenCalled();
        expect(compensationEvents).toHaveLength(0);
      });

      it("échec d'insert + compensation réussie : erreur initiale préservée et compensation confirmée", async () => {
        const { service, compensationEvents, removeSpy } = buildUploadHarness({
          insertMode: "fail",
          removeMode: "ok",
        });

        let caught: unknown = null;
        try {
          await service.uploadProjectFile(makeUploadInput());
        } catch (err) {
          caught = err;
        }

        expect(caught).toBeInstanceOf(StorageUploadMetadataInsertError);
        const typedErr = caught as StorageUploadMetadataInsertError;
        expect(typedErr.message).toContain("Supabase project_files.insert failed");
        expect(typedErr.message).not.toContain(SYNTHETIC_SECRET_KEY);
        expect(typedErr.compensationOutcome).toBe("removed");
        expect(typedErr.compensationConfirmed).toBe(true);
        expect(removeSpy).toHaveBeenCalledTimes(1);
        expect(compensationEvents).toHaveLength(0);
      });

      it("échec d'insert + remove() retourne { error } : événement diagnostique tracé, erreur initiale non masquée, zéro secret/contenu", async () => {
        const errorLogSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
          const { service, compensationEvents, removeSpy } = buildUploadHarness({
            insertMode: "fail",
            removeMode: "return_error",
          });

          let caught: unknown = null;
          try {
            await service.uploadProjectFile(makeUploadInput(SENSITIVE_FILE_CONTENT));
          } catch (err) {
            caught = err;
          }

          expect(caught).toBeInstanceOf(StorageUploadMetadataInsertError);
          const typedErr = caught as StorageUploadMetadataInsertError;
          // L'erreur initiale d'insert n'est jamais masquée par l'échec de compensation
          expect(typedErr.message).toContain("Supabase project_files.insert failed");
          expect(typedErr.compensationOutcome).toBe("remove_error");
          expect(typedErr.compensationConfirmed).toBe(false);
          expect(typedErr.correlationId).toBeTruthy();
          expect(removeSpy).toHaveBeenCalledTimes(1);

          expect(compensationEvents).toHaveLength(1);
          const evt = compensationEvents[0];
          expect(evt.correlationId).toBe(typedErr.correlationId);
          expect(evt.operation).toBe("upload_metadata_insert_compensation");
          expect(evt.uploadTransport).toBe(uploadTransport);
          expect(evt.errorCategory).toBe("storage_api_error");
          expect(evt.outcome).toBe("remove_error");
          expect(evt.compensationConfirmed).toBe(false);
          expect(evt.bucket).toBe(PDI_STORAGE_BUCKET);
          expect(evt.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);

          // Zéro fuite de secret, token, URL signée ou contenu de fichier dans l'événement, l'erreur et console.error
          const serializedAll = JSON.stringify({
            evt,
            errMsg: typedErr.message,
            consoleCalls: errorLogSpy.mock.calls,
          });
          expect(serializedAll).not.toContain(SYNTHETIC_SECRET_KEY);
          expect(serializedAll).not.toContain(SYNTHETIC_JWT);
          expect(serializedAll).not.toContain(SYNTHETIC_SIGNED_TOKEN);
          expect(serializedAll).not.toContain("TOP_SECRET_ENGINEERING_FORMULA");
        } finally {
          errorLogSpy.mockRestore();
        }
      });

      it("échec d'insert + remove() lève une exception : événement diagnostique tracé, erreur initiale non masquée, zéro secret", async () => {
        const errorLogSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
          const { service, compensationEvents, removeSpy } = buildUploadHarness({
            insertMode: "fail",
            removeMode: "throw_exception",
          });

          let caught: unknown = null;
          try {
            await service.uploadProjectFile(makeUploadInput(SENSITIVE_FILE_CONTENT));
          } catch (err) {
            caught = err;
          }

          expect(caught).toBeInstanceOf(StorageUploadMetadataInsertError);
          const typedErr = caught as StorageUploadMetadataInsertError;
          expect(typedErr.message).toContain("Supabase project_files.insert failed");
          expect(typedErr.compensationOutcome).toBe("remove_exception");
          expect(typedErr.compensationConfirmed).toBe(false);
          expect(removeSpy).toHaveBeenCalledTimes(1);

          expect(compensationEvents).toHaveLength(1);
          expect(compensationEvents[0].errorCategory).toBe("storage_exception");
          expect(compensationEvents[0].outcome).toBe("remove_exception");
          expect(compensationEvents[0].uploadTransport).toBe(uploadTransport);

          const serialized = JSON.stringify({
            evt: compensationEvents[0],
            errMsg: typedErr.message,
            consoleCalls: errorLogSpy.mock.calls,
          });
          expect(serialized).not.toContain(SYNTHETIC_SECRET_KEY);
          expect(serialized).not.toContain(SYNTHETIC_JWT);
          expect(serialized).not.toContain("TOP_SECRET_ENGINEERING_FORMULA");
        } finally {
          errorLogSpy.mockRestore();
        }
      });
    });
  }
});

// ============================================================================
// 3. FIX-02.3 — DÉTECTION READ-ONLY DES OBJETS STORAGE ORPHELINS
// ============================================================================

describe("FIX-02.3 — Détection physique READ-ONLY bornée des objets Storage orphelins", () => {
  interface VirtualStorageEntry {
    path: string;
    sizeBytes: number;
  }

  function createVirtualBucketClient(options: {
    objects?: VirtualStorageEntry[];
    listError?: { message: string } | null;
    forcePaginationLoopPrefix?: string;
    customList?: (prefix: string, opts: { limit: number; offset: number }) => Promise<{ data: any; error: any }>;
  }) {
    const objects = options.objects ?? [];
    const mutatorSpy = vi.fn();
    const listSpy = vi.fn();

    // Construit l'arborescence virtuelle par préfixe pour simuler storage.from(bucket).list(prefix, { limit, offset })
    function entriesAtPrefix(prefix: string): Array<{ name: string; id: string | null; metadata: { size: number } | null }> {
      const cleanPrefix = prefix.replace(/^\/+|\/+$/g, "");
      const folders = new Set<string>();
      const files: Array<{ name: string; id: string; metadata: { size: number } }> = [];

      for (const obj of objects) {
        const cleanPath = obj.path.replace(/^\/+|\/+$/g, "");
        if (cleanPrefix && !cleanPath.startsWith(`${cleanPrefix}/`)) {
          continue;
        }
        const remainder = cleanPrefix ? cleanPath.slice(cleanPrefix.length + 1) : cleanPath;
        if (!remainder) continue;
        const slashIdx = remainder.indexOf("/");
        if (slashIdx === -1) {
          files.push({
            name: remainder,
            id: `obj-${cleanPath}`,
            metadata: { size: obj.sizeBytes },
          });
        } else {
          folders.add(remainder.slice(0, slashIdx));
        }
      }

      const folderItems = Array.from(folders)
        .sort()
        .map((name) => ({ name, id: null, metadata: null }));
      const fileItems = files.sort((a, b) => a.name.localeCompare(b.name));
      return [...folderItems, ...fileItems];
    }

    const client = {
      rpc: (...args: unknown[]) => {
        mutatorSpy("rpc", ...args);
        throw new Error("FORBIDDEN_RPC_IN_ORPHAN_AUDIT");
      },
      from: (table: string) => ({
        insert: (...args: unknown[]) => {
          mutatorSpy(`insert:${table}`, ...args);
          throw new Error("FORBIDDEN_INSERT_IN_ORPHAN_AUDIT");
        },
        update: (...args: unknown[]) => {
          mutatorSpy(`update:${table}`, ...args);
          throw new Error("FORBIDDEN_UPDATE_IN_ORPHAN_AUDIT");
        },
        delete: (...args: unknown[]) => {
          mutatorSpy(`delete:${table}`, ...args);
          throw new Error("FORBIDDEN_DELETE_IN_ORPHAN_AUDIT");
        },
        upsert: (...args: unknown[]) => {
          mutatorSpy(`upsert:${table}`, ...args);
          throw new Error("FORBIDDEN_UPSERT_IN_ORPHAN_AUDIT");
        },
      }),
      storage: {
        from: (bucket: string) => {
          if (bucket !== PDI_STORAGE_BUCKET) {
            throw new Error(`Unexpected bucket ${bucket}`);
          }
          return {
            list: async (prefix = "", opts?: { limit?: number; offset?: number }) => {
              const limit = opts?.limit ?? SA04_STORAGE_PHYSICAL_LIST_PAGE_SIZE;
              const offset = opts?.offset ?? 0;
              listSpy(prefix, { limit, offset });

              if (options.customList) {
                return options.customList(prefix, { limit, offset });
              }
              if (options.listError) {
                return { data: null, error: options.listError };
              }
              if (options.forcePaginationLoopPrefix !== undefined && prefix === options.forcePaginationLoopPrefix) {
                // Simule une boucle de pagination infinie retournant toujours les mêmes objets
                const repeated = Array.from({ length: limit }, (_, idx) => ({
                  name: `loop-file-${idx}.pdf`,
                  id: `loop-id-${idx}`,
                  metadata: { size: 100 },
                }));
                return { data: repeated, error: null };
              }
              const all = entriesAtPrefix(prefix);
              return {
                data: all.slice(offset, offset + limit),
                error: null,
              };
            },
            remove: (...args: unknown[]) => {
              mutatorSpy("storage.remove", ...args);
              throw new Error("FORBIDDEN_STORAGE_REMOVE");
            },
            upload: (...args: unknown[]) => {
              mutatorSpy("storage.upload", ...args);
              throw new Error("FORBIDDEN_STORAGE_UPLOAD");
            },
            move: (...args: unknown[]) => {
              mutatorSpy("storage.move", ...args);
              throw new Error("FORBIDDEN_STORAGE_MOVE");
            },
            copy: (...args: unknown[]) => {
              mutatorSpy("storage.copy", ...args);
              throw new Error("FORBIDDEN_STORAGE_COPY");
            },
            update: (...args: unknown[]) => {
              mutatorSpy("storage.update", ...args);
              throw new Error("FORBIDDEN_STORAGE_UPDATE");
            },
            createSignedUrl: (...args: unknown[]) => {
              mutatorSpy("storage.createSignedUrl", ...args);
              throw new Error("FORBIDDEN_STORAGE_SIGNED_URL");
            },
            download: (...args: unknown[]) => {
              mutatorSpy("storage.download", ...args);
              throw new Error("FORBIDDEN_STORAGE_DOWNLOAD");
            },
          };
        },
      },
    } as any;

    return { client, mutatorSpy, listSpy };
  }

  it("bucket vide + métadonnées vides -> PASS avec 0 objet et 0 orphelin", async () => {
    const { client, mutatorSpy } = createVirtualBucketClient({ objects: [] });
    const report = await inspectPhysicalStorageOrphansReadOnly(client, []);

    expect(report.verdict).toBe("PASS");
    expect(report.truncated).toBe(false);
    expect(report.physicalObjectsInspected).toBe(0);
    expect(report.physicalBucketBytes).toBe(0);
    expect(report.confirmedOrphanObjectsCount).toBe(0);
    expect(report.missingPhysicalObjectsCount).toBe(0);
    expect(report.pendingDeletionWithPhysicalObjectCount).toBe(0);
    expect(report.nonCanonicalOrInconsistentPathsCount).toBe(0);
    expect(report.anomaliesSample).toEqual([]);
    expect(mutatorSpy).not.toHaveBeenCalled();
  });

  it("inventaire cohérent (actifs correspondants + deletion_pending avec objet encore présent) -> PASS et deletion_pending JAMAIS classé orphelin", async () => {
    const activePath = `${CLIENT_UUID}/${PROJECT_A_UUID}/${FILE_1_UUID}-iso.pdf`;
    const pendingPath = `${CLIENT_UUID}/${PROJECT_B_UUID}/${FILE_2_UUID}-pending.dxf`;

    const { client, mutatorSpy } = createVirtualBucketClient({
      objects: [
        { path: activePath, sizeBytes: 4096 },
        { path: pendingPath, sizeBytes: 2048 },
      ],
    });

    const report = await inspectPhysicalStorageOrphansReadOnly(client, [
      {
        id: FILE_1_UUID,
        ownerId: CLIENT_UUID,
        projectId: PROJECT_A_UUID,
        fileKind: "storage_file",
        storageBucket: PDI_STORAGE_BUCKET,
        storagePath: activePath,
        deletionState: "active",
      },
      {
        id: FILE_2_UUID,
        ownerId: CLIENT_UUID,
        projectId: PROJECT_B_UUID,
        fileKind: "storage_file",
        storageBucket: PDI_STORAGE_BUCKET,
        storagePath: pendingPath,
        deletionState: "deletion_pending",
      },
    ]);

    expect(report.verdict).toBe("PASS");
    expect(report.truncated).toBe(false);
    expect(report.physicalObjectsInspected).toBe(2);
    expect(report.physicalBucketBytes).toBe(6144);
    expect(report.confirmedOrphanObjectsCount).toBe(0);
    expect(report.missingPhysicalObjectsCount).toBe(0);
    // Catégorie dédiée : objet présent pour deletion_pending != orphelin
    expect(report.pendingDeletionWithPhysicalObjectCount).toBe(1);
    expect(report.nonCanonicalOrInconsistentPathsCount).toBe(0);
    expect(report.anomaliesSample.some((a) => a.kind === "pending_deletion_object_present")).toBe(true);
    expect(report.anomaliesSample.some((a) => a.kind === "orphan_physical_object")).toBe(false);
    expect(mutatorSpy).not.toHaveBeenCalled();
  });

  it("détecte séparément : objet physique sans métadonnée (orphelin), métadonnée active sans objet physique, et chemin non canonique/incohérent -> FAIL", async () => {
    const validActivePath = `${CLIENT_UUID}/${PROJECT_A_UUID}/${FILE_1_UUID}-ok.pdf`;
    const orphanPath = `${CLIENT_UUID}/${PROJECT_A_UUID}/orphan-untracked.pdf`;
    const missingPath = `${CLIENT_UUID}/${PROJECT_B_UUID}/${FILE_2_UUID}-missing.pdf`;
    const nonCanonicalPhysicalPath = `rogue-root-file.pdf`;
    const inconsistentMetaPath = `${ADMIN_STAFF_UUID}/${PROJECT_A_UUID}/${FILE_3_UUID}-wrong-owner.pdf`;

    const { client, mutatorSpy } = createVirtualBucketClient({
      objects: [
        { path: validActivePath, sizeBytes: 1000 },
        { path: orphanPath, sizeBytes: 2500 },
        { path: nonCanonicalPhysicalPath, sizeBytes: 500 },
      ],
    });

    const report = await inspectPhysicalStorageOrphansReadOnly(client, [
      {
        id: FILE_1_UUID,
        ownerId: CLIENT_UUID,
        projectId: PROJECT_A_UUID,
        fileKind: "storage_file",
        storageBucket: PDI_STORAGE_BUCKET,
        storagePath: validActivePath,
        deletionState: "active",
      },
      {
        id: FILE_2_UUID,
        ownerId: CLIENT_UUID,
        projectId: PROJECT_B_UUID,
        fileKind: "storage_file",
        storageBucket: PDI_STORAGE_BUCKET,
        storagePath: missingPath,
        deletionState: "active",
      },
      {
        id: FILE_3_UUID,
        ownerId: CLIENT_UUID,
        projectId: PROJECT_A_UUID,
        fileKind: "storage_file",
        storageBucket: PDI_STORAGE_BUCKET,
        storagePath: inconsistentMetaPath,
        deletionState: "active",
      },
    ]);

    expect(report.verdict).toBe("FAIL");
    expect(report.truncated).toBe(false);
    expect(report.physicalObjectsInspected).toBe(3);
    expect(report.confirmedOrphanObjectsCount).toBe(1);
    expect(report.missingPhysicalObjectsCount).toBe(1);
    expect(report.nonCanonicalOrInconsistentPathsCount).toBe(2);

    const kinds = new Set(report.anomaliesSample.map((a) => a.kind));
    expect(kinds.has("orphan_physical_object")).toBe(true);
    expect(kinds.has("missing_physical_object")).toBe(true);
    expect(kinds.has("non_canonical_path")).toBe(true);
    expect(mutatorSpy).not.toHaveBeenCalled();
  });

  it("pagine correctement .list() sur plusieurs pages et respecte les bornes strictes (maxObjects, maxDepth, maxListCalls, boucle pagination) -> NOT_VERIFIABLE, JAMAIS PASS", async () => {
    // A. Pagination multi-pages réussie (12 objets avec pageSize = 5 -> 3 pages dans le dossier projet)
    const multiObjects: VirtualStorageEntry[] = Array.from({ length: 12 }, (_, i) => ({
      path: `${CLIENT_UUID}/${PROJECT_A_UUID}/doc-${String(i).padStart(2, "0")}.pdf`,
      sizeBytes: 100,
    }));
    const multiMeta = multiObjects.map((o, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      ownerId: CLIENT_UUID,
      projectId: PROJECT_A_UUID,
      fileKind: "storage_file",
      storageBucket: PDI_STORAGE_BUCKET,
      storagePath: o.path,
      deletionState: "active" as const,
    }));

    const paginated = createVirtualBucketClient({ objects: multiObjects });
    const paginatedReport = await inspectPhysicalStorageOrphansReadOnly(paginated.client, multiMeta, {
      pageSize: 5,
      maxObjects: 100,
      maxDepth: 4,
      maxFolders: 50,
      maxListCalls: 50,
    });
    expect(paginatedReport.verdict).toBe("PASS");
    expect(paginatedReport.truncated).toBe(false);
    expect(paginatedReport.physicalObjectsInspected).toBe(12);
    expect(paginatedReport.physicalBucketBytes).toBe(1200);
    // Vérifie que offset 0, 5 et 10 ont bien été appelés pour le dossier projet
    const projectCalls = paginated.listSpy.mock.calls.filter(
      ([prefix]) => prefix === `${CLIENT_UUID}/${PROJECT_A_UUID}`
    );
    expect(projectCalls.map(([, opts]) => opts.offset)).toEqual([0, 5, 10]);

    // B. Plafond maxObjects atteint -> truncated: true + NOT_VERIFIABLE (JAMAIS PASS)
    const cappedObjectsReport = await inspectPhysicalStorageOrphansReadOnly(
      paginated.client,
      multiMeta,
      {
        pageSize: 5,
        maxObjects: 7,
        maxDepth: 4,
        maxFolders: 50,
        maxListCalls: 50,
      }
    );
    expect(cappedObjectsReport.truncated).toBe(true);
    expect(cappedObjectsReport.verdict).toBe("NOT_VERIFIABLE");
    expect(cappedObjectsReport.verdict).not.toBe("PASS");
    expect(cappedObjectsReport.truncationReason).toBe("max_objects_reached");

    // C. Plafond maxDepth atteint -> truncated: true + NOT_VERIFIABLE
    const deepBucket = createVirtualBucketClient({
      objects: [{ path: `${CLIENT_UUID}/${PROJECT_A_UUID}/sub1/sub2/deep.pdf`, sizeBytes: 128 }],
    });
    const deepReport = await inspectPhysicalStorageOrphansReadOnly(deepBucket.client, [], {
      pageSize: 10,
      maxObjects: 100,
      maxDepth: 2,
      maxFolders: 50,
      maxListCalls: 50,
    });
    expect(deepReport.truncated).toBe(true);
    expect(deepReport.verdict).toBe("NOT_VERIFIABLE");
    expect(deepReport.truncationReason).toBe("max_depth_reached");

    // D. Plafond maxListCalls atteint -> truncated: true + NOT_VERIFIABLE
    const callCappedReport = await inspectPhysicalStorageOrphansReadOnly(
      paginated.client,
      multiMeta,
      {
        pageSize: 5,
        maxObjects: 100,
        maxDepth: 4,
        maxFolders: 50,
        maxListCalls: 2,
      }
    );
    expect(callCappedReport.truncated).toBe(true);
    expect(callCappedReport.verdict).toBe("NOT_VERIFIABLE");
    expect(callCappedReport.truncationReason).toBe("max_list_calls_reached");

    // E. Boucle de pagination détectée -> truncated: true + NOT_VERIFIABLE
    const loopBucket = createVirtualBucketClient({ forcePaginationLoopPrefix: "" });
    const loopReport = await inspectPhysicalStorageOrphansReadOnly(loopBucket.client, [], {
      pageSize: 5,
      maxObjects: 100,
      maxDepth: 4,
      maxFolders: 50,
      maxListCalls: 20,
    });
    expect(loopReport.truncated).toBe(true);
    expect(loopReport.verdict).toBe("NOT_VERIFIABLE");
    expect(loopReport.truncationReason).toBe("pagination_loop_detected");

    // F. Erreur Storage .list() -> NOT_VERIFIABLE avec rédaction de secret
    const errBucket = createVirtualBucketClient({
      listError: { message: `Storage API 500 with ${SYNTHETIC_SECRET_KEY} and Bearer ${SYNTHETIC_JWT}` },
    });
    const errReport = await inspectPhysicalStorageOrphansReadOnly(errBucket.client, []);
    expect(errReport.verdict).toBe("NOT_VERIFIABLE");
    expect(errReport.verdict).not.toBe("PASS");
    expect(JSON.stringify(errReport)).not.toContain(SYNTHETIC_SECRET_KEY);
    expect(JSON.stringify(errReport)).not.toContain(SYNTHETIC_JWT);
  });

  it("rejette côté validation de contrat tout payload prétendant `PASS` alors que `physicalBucketAudit.truncated === true` et vérifie statiquement zéro mutation dans `inspectPhysicalStorageOrphansReadOnly`", () => {
    const spoofedPayload: Sa04StorageReadOnlyPayload = {
      generatedAt: "2026-12-22T00:00:00.000Z",
      readOnly: true,
      dataSources: {
        metadataTable: "public.project_files",
        projectsTable: "public.projects",
        profilesTable: "public.profiles",
        physicalBucket: "pdi-project-files",
      },
      runtime: {
        bucketName: PDI_STORAGE_BUCKET,
        deploymentTarget: "hostinger_kvm2",
        maxUploadBytes: 52_428_800,
        maxUploadLabel: "50 MB",
        preferredTransport: "binary_stream",
        allowedMimeTypesCount: 10,
        allowedExtensionsCount: 10,
        runtimeConfigStatus: "PASS",
        runtimeConfigError: null,
      },
      summary: {
        totalMetadataRecords: 1,
        storageFilesCount: 1,
        activeFilesCount: 1,
        deletionPendingCount: 0,
        deletedFilesCount: 0,
        recordsWithDeletionErrorsCount: 0,
        activeLeaseCount: 0,
        expiredLeaseCount: 0,
        recordedActiveBytes: 100,
        recordedPendingBytes: 0,
        recordedTotalBytes: 100,
        recordsMissingSizeBytesCount: 0,
        recordsWithChecksumCount: 1,
        profilesReportedStorageUsedKb: null,
        physicalBucketBytes: 100,
        physicalBucketObjectCount: 1,
        physicalBucketVerificationStatus: "PASS",
      },
      physicalBucketAudit: {
        verdict: "PASS", // INVALIDE car truncated: true
        bucketName: PDI_STORAGE_BUCKET,
        physicalObjectsInspected: 5000,
        physicalBucketBytes: 500000,
        metadataRecordsInspected: 1,
        confirmedOrphanObjectsCount: 0,
        missingPhysicalObjectsCount: 0,
        pendingDeletionWithPhysicalObjectCount: 0,
        nonCanonicalOrInconsistentPathsCount: 0,
        unverifiableCasesCount: 1,
        truncated: true,
        truncationReason: "max_objects_reached",
        limits: {
          pageSize: 100,
          maxObjects: 5000,
          maxDepth: 4,
          maxFolders: 1000,
          maxListCalls: 500,
        },
        anomaliesSample: [],
      },
      diagnostics: [],
      appliedFilters: {
        search: null,
        deletionState: null,
        fileKind: null,
        hasError: null,
        projectId: null,
        ownerId: null,
        sortBy: "created_at",
        sortDir: "desc",
      },
      pagination: {
        page: 1,
        pageSize: 25,
        total: 1,
        totalPages: 1,
        hasNextPage: false,
        hasPrevPage: false,
      },
      items: [],
    };

    expect(validateSa04StorageReadOnlyPayload(spoofedPayload)).toBeNull();

    // Contrôle statique : la fonction inspectPhysicalStorageOrphansReadOnly ne contient aucune méthode mutatrice
    const svcSource = fs.readFileSync(
      path.join(ROOT, "src/server/supabaseSuperAdminSa04Service.ts"),
      "utf8"
    );
    const fnStart = svcSource.indexOf("export async function inspectPhysicalStorageOrphansReadOnly");
    const fnEnd = svcSource.indexOf("function aggregateProjectFilesExhaustivelyReadOnly", fnStart);
    expect(fnStart).toBeGreaterThan(0);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = svcSource.slice(fnStart, fnEnd);
    expect(fnBody).not.toMatch(/\.(remove|upload|move|copy|update|insert|delete|upsert|rpc)\s*\(/);
    expect(fnBody).toContain(".list(");
  });
});

// ============================================================================
// 4. FIX-02.4 — AUDIT ADMINISTRATEUR STORAGE FIABLE ET FAIL-CLOSED
// ============================================================================

describe("FIX-02.4 — Journalisation fiable et fail-closed des opérations administrateur Storage", () => {
  const superAdminJwt = makeSupabaseJwt(SUPER_ADMIN_UUID, SUPER_ADMIN_EMAIL);
  const clientJwt = makeSupabaseJwt(CLIENT_UUID, "client@orthogonal.dz");
  const adminStaffJwt = makeSupabaseJwt(ADMIN_STAFF_UUID, "admin.staff@orthogonal.dz");

  function createAuditedStorageTestHarness() {
    const auditLogs: Array<Record<string, unknown>> = [];
    const state = {
      auditMode: "ok" as "ok" | "return_error" | "throw_exception" | "invalid_response",
      failProjectFilesRead: false,
      failReconciliationRpc: false,
      reconcileRpcCalls: 0,
    };

    const canonicalPath = `${CLIENT_UUID}/${PROJECT_A_UUID}/${FILE_1_UUID}-audited.pdf`;
    const rows = [
      {
        id: FILE_1_UUID,
        project_id: PROJECT_A_UUID,
        owner_id: CLIENT_UUID,
        name: "audited.pdf",
        file_kind: "storage_file",
        mime_type: "application/pdf",
        size_bytes: 2048,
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
        deletion_lease_token: SYNTHETIC_LEASE_TOKEN,
        deletion_lease_expires_at: null,
        created_at: "2026-12-10T09:00:00.000Z",
        updated_at: "2026-12-20T12:00:00.000Z",
      },
    ];

    const adminClient = {
      async rpc(fnName: string) {
        if (fnName === "claim_pending_project_file_deletion_batch") {
          state.reconcileRpcCalls += 1;
          if (state.failReconciliationRpc) {
            return {
              data: null,
              error: {
                code: "08006",
                message: `PG reconciliation failure (${SYNTHETIC_SECRET_KEY})`,
              },
            };
          }
          return { data: [], error: null };
        }
        return { data: [], error: null };
      },
      storage: {
        from() {
          return {
            list: async (prefix = "") => {
              if (!prefix) {
                return { data: [{ name: CLIENT_UUID, id: null, metadata: null }], error: null };
              }
              if (prefix === CLIENT_UUID) {
                return { data: [{ name: PROJECT_A_UUID, id: null, metadata: null }], error: null };
              }
              if (prefix === `${CLIENT_UUID}/${PROJECT_A_UUID}`) {
                return {
                  data: [
                    {
                      name: `${FILE_1_UUID}-audited.pdf`,
                      id: "obj-1",
                      metadata: { size: 2048 },
                    },
                  ],
                  error: null,
                };
              }
              return { data: [], error: null };
            },
            remove: async (paths: string[]) => ({ data: paths, error: null }),
          };
        },
      },
      from(table: string) {
        if (table === "audit_logs") {
          return {
            insert: async (payload: Record<string, unknown>) => {
              if (state.auditMode === "return_error") {
                return {
                  data: null,
                  error: {
                    code: "42P01",
                    message: `audit_logs write failed (${SYNTHETIC_SECRET_KEY})`,
                  },
                };
              }
              if (state.auditMode === "throw_exception") {
                throw new Error(`audit_logs socket closed (${SYNTHETIC_SECRET_KEY})`);
              }
              if (state.auditMode === "invalid_response") {
                return null as any;
              }
              auditLogs.push(payload);
              return {
                data: { id: `audit-${auditLogs.length}`, created_at: new Date().toISOString() },
                error: null,
              };
            },
          };
        }
        if (table === "project_files") {
          return {
            select: (_cols: string, opts?: { count?: string }) => {
              const builder: any = {
                eq: () => builder,
                not: () => builder,
                is: () => builder,
                or: () => builder,
                order: () => builder,
                range: async () => {
                  if (state.failProjectFilesRead) {
                    return {
                      data: null,
                      error: {
                        message: `project_files read failed (${SYNTHETIC_SECRET_KEY})`,
                      },
                      count: null,
                    };
                  }
                  return {
                    data: rows,
                    error: null,
                    count: opts?.count === "exact" ? rows.length : null,
                  };
                },
              };
              return builder;
            },
          };
        }
        if (table === "projects") {
          return {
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
            select: (cols: string, opts?: { count?: string }) => {
              if (cols.includes("storage_used_kb")) {
                return {
                  order: () => ({
                    range: async () => ({
                      data: [{ id: CLIENT_UUID, storage_used_kb: 2 }],
                      error: null,
                      count: opts?.count === "exact" ? 1 : null,
                    }),
                  }),
                };
              }
              return {
                in: async () => ({
                  data: [{ id: CLIENT_UUID, email: "client@orthogonal.dz", name: "Client" }],
                  error: null,
                }),
              };
            },
          };
        }
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
        };
      },
    } as any;

    const gateway: SupabaseServerAuthGateway = {
      verifyAccessTokenAndGetUser: async (token: string) => {
        if (token === superAdminJwt) {
          return {
            id: SUPER_ADMIN_UUID,
            email: SUPER_ADMIN_EMAIL,
            email_confirmed_at: "2026-11-20T08:00:00.000Z",
          };
        }
        if (token === clientJwt) {
          return {
            id: CLIENT_UUID,
            email: "client@orthogonal.dz",
            email_confirmed_at: "2026-11-20T08:00:00.000Z",
          };
        }
        if (token === adminStaffJwt) {
          return {
            id: ADMIN_STAFF_UUID,
            email: "admin.staff@orthogonal.dz",
            email_confirmed_at: "2026-11-20T08:00:00.000Z",
          };
        }
        return null;
      },
      findProfileByUserId: async (userId: string) => {
        if (userId === SUPER_ADMIN_UUID) {
          return {
            id: SUPER_ADMIN_UUID,
            email: SUPER_ADMIN_EMAIL,
            name: "Orthogonal Super Admin",
            role: "super_admin",
            status: "active",
          };
        }
        if (userId === CLIENT_UUID) {
          return {
            id: CLIENT_UUID,
            email: "client@orthogonal.dz",
            name: "Client Engineer",
            role: "client",
            status: "active",
          };
        }
        if (userId === ADMIN_STAFF_UUID) {
          return {
            id: ADMIN_STAFF_UUID,
            email: "admin.staff@orthogonal.dz",
            name: "Staff Admin",
            role: "admin",
            status: "active",
          };
        }
        return null;
      },
    };

    return { adminClient, gateway, auditLogs, state };
  }

  it("enregistre success/denied/failure avec identité serveur vérifiée, rejette toute falsification d'acteur (403), échoue fail-closed (503) si audit indisponible, ne masque jamais une erreur métier et n'expose aucun secret", async () => {
    const harness = createAuditedStorageTestHarness();
    const started = await startServer({
      host: "127.0.0.1",
      port: 0,
      attachFrontend: false,
      env: {
        NODE_ENV: "test",
        PDI_ENV: "test",
        VITE_PDI_ENV: "test",
        SUPABASE_URL: TEST_SUPABASE_URL,
        SUPABASE_SECRET_KEY: SYNTHETIC_SECRET_KEY,
      },
      dependencies: {
        supabaseAuthGateway: harness.gateway,
        supabaseAdminClient: harness.adminClient,
        supabaseAdminSa04Service: createSupabaseSuperAdminSa04Service(harness.adminClient),
      },
    });

    try {
      const base = `http://127.0.0.1:${started.port}`;

      // 1. Super Admin légitime -> GET /api/admin/supabase/storage 200 OK + audit `success` + physicalBucketAudit PASS
      const getOk = await fetch(`${base}/api/admin/supabase/storage`, {
        headers: { Authorization: `Bearer ${superAdminJwt}` },
      });
      expect(getOk.status).toBe(200);
      const getOkJson = (await getOk.json()) as Sa04StorageReadOnlyPayload & {
        ok: true;
        auditRecorded: true;
      };
      expect(getOkJson.ok).toBe(true);
      expect(getOkJson.auditRecorded).toBe(true);
      expect(getOkJson.physicalBucketAudit?.verdict).toBe("PASS");
      expect(harness.auditLogs).toHaveLength(1);
      expect(harness.auditLogs[0]).toMatchObject({
        actor_user_id: SUPER_ADMIN_UUID,
        event_type: "storage_readonly_overview_inspected",
        resource_type: "project_files",
        resource_id: PDI_STORAGE_BUCKET,
      });
      expect((harness.auditLogs[0].metadata as any).outcome).toBe("success");
      expect((harness.auditLogs[0].metadata as any).physicalBucketVerdict).toBe("PASS");

      // 2. Super Admin légitime -> POST /api/admin/storage/reconcile-deletions 200 OK + audit `success`
      const reconOk = await fetch(`${base}/api/admin/storage/reconcile-deletions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminJwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ batchSize: 10 }),
      });
      expect(reconOk.status).toBe(200);
      expect((await reconOk.json()).auditRecorded).toBe(true);
      expect(harness.auditLogs).toHaveLength(2);
      expect(harness.auditLogs[1]).toMatchObject({
        actor_user_id: SUPER_ADMIN_UUID,
        event_type: "storage_deletions_reconciled",
      });
      expect((harness.auditLogs[1].metadata as any).outcome).toBe("success");

      // 3. Utilisateur non autorisé (client + admin staff) -> 403 + audit `denied` avec vrai `session.userId`
      const clientDenied = await fetch(`${base}/api/admin/supabase/storage`, {
        headers: { Authorization: `Bearer ${clientJwt}` },
      });
      expect(clientDenied.status).toBe(403);
      expect(harness.auditLogs).toHaveLength(3);
      expect(harness.auditLogs[2].actor_user_id).toBe(CLIENT_UUID);
      expect((harness.auditLogs[2].metadata as any).outcome).toBe("denied");

      const staffDenied = await fetch(`${base}/api/admin/storage/reconcile-deletions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminStaffJwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ batchSize: 10 }),
      });
      expect(staffDenied.status).toBe(403);
      expect(harness.auditLogs).toHaveLength(4);
      expect(harness.auditLogs[3].actor_user_id).toBe(ADMIN_STAFF_UUID);
      expect((harness.auditLogs[3].metadata as any).outcome).toBe("denied");

      // 4. Tentative d'acteur forgé (`actor_user_id` body + `x-actor-user-id` header) -> 403 + audit `denied` avec vrai `SUPER_ADMIN_UUID` (JAMAIS `FORGED_ACTOR_UUID`) + zéro RPC exécuté
      const reconCallsBeforeForge = harness.state.reconcileRpcCalls;
      const forgedBodyRes = await fetch(`${base}/api/admin/storage/reconcile-deletions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminJwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ batchSize: 10, actor_user_id: FORGED_ACTOR_UUID }),
      });
      expect(forgedBodyRes.status).toBe(403);
      expect((await forgedBodyRes.json()).code).toBe("admin/forbidden-permission-bypass");
      expect(harness.state.reconcileRpcCalls).toBe(reconCallsBeforeForge);
      expect(harness.auditLogs).toHaveLength(5);
      expect(harness.auditLogs[4].actor_user_id).toBe(SUPER_ADMIN_UUID);
      expect(harness.auditLogs[4].actor_user_id).not.toBe(FORGED_ACTOR_UUID);
      expect((harness.auditLogs[4].metadata as any).outcome).toBe("denied");

      const forgedHeaderRes = await fetch(`${base}/api/admin/supabase/storage`, {
        headers: {
          Authorization: `Bearer ${superAdminJwt}`,
          "x-actor-user-id": FORGED_ACTOR_UUID,
        },
      });
      expect(forgedHeaderRes.status).toBe(403);
      expect(harness.auditLogs).toHaveLength(6);
      expect(harness.auditLogs[5].actor_user_id).toBe(SUPER_ADMIN_UUID);
      expect((harness.auditLogs[5].metadata as any).outcome).toBe("denied");

      // 5. Audit indisponible -> fail-closed 503 (JAMAIS 200 OK) sur GET storage et POST reconcile-deletions
      for (const auditMode of ["return_error", "throw_exception", "invalid_response"] as const) {
        harness.state.auditMode = auditMode;

        const getAuditFail = await fetch(`${base}/api/admin/supabase/storage`, {
          headers: { Authorization: `Bearer ${superAdminJwt}` },
        });
        expect(getAuditFail.status).toBe(503);
        const getAuditFailBody = await getAuditFail.json();
        expect(getAuditFailBody.ok).toBe(false);
        expect(getAuditFailBody.auditRecorded).toBe(false);
        expect(getAuditFailBody.code).toBe("admin/audit-write-failed");

        const reconAuditFail = await fetch(`${base}/api/admin/storage/reconcile-deletions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${superAdminJwt}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ batchSize: 10 }),
        });
        expect(reconAuditFail.status).toBe(503);
        const reconAuditFailBody = await reconAuditFail.json();
        expect(reconAuditFailBody.ok).toBe(false);
        expect(reconAuditFailBody.auditRecorded).toBe(false);
        expect(reconAuditFailBody.code).toBe("storage/reconciliation-audit-failed");
      }

      // 6. Erreur métier + audit opérationnel -> audit `failure` enregistré et erreur métier retournée
      harness.state.auditMode = "ok";
      harness.state.failProjectFilesRead = true;
      const readBusinessErr = await fetch(`${base}/api/admin/supabase/storage`, {
        headers: { Authorization: `Bearer ${superAdminJwt}` },
      });
      expect(readBusinessErr.status).toBe(503);
      expect((await readBusinessErr.json()).code).toBe("storage/read-failed");
      expect(harness.auditLogs).toHaveLength(7);
      expect((harness.auditLogs[6].metadata as any).outcome).toBe("failure");

      // 7. Erreur métier + audit AUSSI indisponible -> l'erreur métier originale n'est JAMAIS masquée par l'échec d'audit
      harness.state.auditMode = "throw_exception";
      const readBusinessErrAuditDown = await fetch(`${base}/api/admin/supabase/storage`, {
        headers: { Authorization: `Bearer ${superAdminJwt}` },
      });
      expect(readBusinessErrAuditDown.status).toBe(503);
      expect((await readBusinessErrAuditDown.json()).code).toBe("storage/read-failed");

      harness.state.failProjectFilesRead = false;
      harness.state.failReconciliationRpc = true;
      const reconBusinessErrAuditDown = await fetch(`${base}/api/admin/storage/reconcile-deletions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminJwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ batchSize: 10 }),
      });
      expect(reconBusinessErrAuditDown.status).toBe(503);
      const reconBizJson = await reconBusinessErrAuditDown.json();
      expect(reconBizJson.code).not.toBe("storage/reconciliation-audit-failed");
      expect(reconBizJson.code).not.toBe("admin/audit-write-failed");

      // 8. Zéro secret dans l'ensemble des entrées d'audit enregistrées
      const serializedAudit = JSON.stringify(harness.auditLogs);
      expect(serializedAudit).not.toContain(SYNTHETIC_SECRET_KEY);
      expect(serializedAudit).not.toContain(SYNTHETIC_LEASE_TOKEN);
      expect(serializedAudit).not.toContain(SYNTHETIC_JWT);
      expect(serializedAudit).not.toContain(superAdminJwt);
      expect(serializedAudit).not.toContain(FORGED_ACTOR_UUID);
    } finally {
      await started.close();
    }
  });
});
