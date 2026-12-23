/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 05 FIX-01 (WORKFLOW 4.3.2)
 * SUITE DE TESTS OBLIGATOIRE : STORAGE ADMIN STRICTEMENT READ-ONLY
 * ============================================================================
 *
 * Couvre explicitement les 12 scénarios exigés par la Section 8 :
 *  1. Accès anonyme refusé (HTTP 401)
 *  2. Accès non-Super Admin (`client`, `admin`, métadonnées falsifiées) refusé (HTTP 403)
 *  3. Capacité manquante (`admin.storage.read` absente ou contournement client) refusée (HTTP 403)
 *  4. Super Admin autorisé avec `admin.storage.read` -> HTTP 200 & métadonnées réelles
 *  5. Payload/requête invalide refusé (HTTP 400 + validation stricte payload client 502)
 *  6. Inventaire vide -> réponse vide explicite + rendu UI vide explicite
 *  7. Pagination serveur -> page, pageSize, total, totalPages, hasNextPage, hasPrevPage, .range()
 *  8. Backend indisponible -> fail-closed HTTP 503 + état d'erreur UI
 *  9. Données non vérifiables -> `NOT_VERIFIABLE` explicite (bucket physique, RLS/GRANT, quota)
 * 10. Zéro mutation Storage (aucun insert/update/delete/upsert/storage API, zéro bouton mutation UI)
 * 11. Zéro appel de réconciliation (aucun RPC ni appel reconcile-deletions)
 * 12. Zéro exposition de secret (`deletion_lease_token`, `SUPABASE_SECRET_KEY`, `service_role`, JWT)
 */

import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import {
  ALL_SUPABASE_ADMIN_CAPABILITIES,
  getSupabaseSuperAdminSection,
  hasSupabaseAdminCapability,
  SA01_PROTECTED_SUPER_ADMIN_EMAIL,
  SA01_PROTECTED_SUPER_ADMIN_UUID,
} from "../../pdi/superadmin/supabaseSuperAdminFoundation";
import {
  validateSa04StorageReadOnlyPayload,
  type Sa04StorageReadOnlyPayload,
} from "../../pdi/superadmin/sa04StorageFoundation";
import {
  requireSupabaseAdminCapability,
  requireSupabaseSuperAdmin,
  type SupabaseAuthRequest,
  type SupabaseServerAuthGateway,
} from "../../server/supabaseAuth";
import { createSupabaseSuperAdminSa04Service } from "../../server/supabaseSuperAdminSa04Service";
import { fetchSa04StorageOverview } from "../../lib/supabaseSuperAdminSa04Api";
import { Sa04StorageSection } from "../../pdi/superadmin/Sa04StorageSection";
import { PdiSupabaseSuperAdminPanelView } from "../../pdi/superadmin/PdiSupabaseSuperAdminPanel";
import { startServer } from "../../../server";

const ROOT = process.cwd();
const TEST_SUPABASE_URL = "https://ffskadagffdiwsdaszxu.supabase.co";

const SUPER_ADMIN_UUID = SA01_PROTECTED_SUPER_ADMIN_UUID;
const SUPER_ADMIN_EMAIL = SA01_PROTECTED_SUPER_ADMIN_EMAIL;
const CLIENT_UUID = "11111111-1111-4111-8111-111111111111";
const ADMIN_STAFF_UUID = "22222222-2222-4222-8222-222222222222";
const PROJECT_A_UUID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B_UUID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FILE_1_UUID = "f1111111-1111-4111-8111-111111111111";
const FILE_2_UUID = "f2222222-2222-4222-8222-222222222222";
const FILE_3_UUID = "f3333333-3333-4333-8333-333333333333";

const SYNTHETIC_LEASE_TOKEN = ["lease", "_secret_token_never_expose_9911"].join("");
const SYNTHETIC_SECRET_KEY = ["sb", "_secret", "_never_leak_storage_8822"].join("");
const SYNTHETIC_JWT = [
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
  "eyJzdWIiOiJzdG9yYWdlLXRlc3QifQ",
  "sig_storage_never_expose",
].join(".");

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
  return `${header}.${payload}.sa04_storage_sig`;
}

interface MockProjectFileRow {
  id: string;
  project_id: string | null;
  owner_id: string | null;
  name: string;
  file_kind: string;
  mime_type: string;
  size_bytes: number | null;
  storage_bucket: string | null;
  storage_path: string | null;
  checksum_sha256: string | null;
  status: string;
  deletion_state: string;
  deletion_requested_at: string | null;
  deletion_completed_at: string | null;
  deletion_attempts: number;
  deletion_last_error: string | null;
  deletion_requested_by: string | null;
  deletion_lease_token: string | null;
  deletion_lease_expires_at: string | null;
  created_at: string;
  updated_at: string;
}

function createSampleRows(): MockProjectFileRow[] {
  const futureIso = new Date(Date.now() + 10 * 60_000).toISOString();
  const pastIso = new Date(Date.now() - 10 * 60_000).toISOString();
  return [
    {
      id: FILE_1_UUID,
      project_id: PROJECT_A_UUID,
      owner_id: CLIENT_UUID,
      name: "pipeline-iso-01.pdf",
      file_kind: "storage_file",
      mime_type: "application/pdf",
      size_bytes: 1_048_576,
      storage_bucket: "pdi-project-files",
      storage_path: `${CLIENT_UUID}/${PROJECT_A_UUID}/${FILE_1_UUID}-pipeline-iso-01.pdf`,
      checksum_sha256:
        "a3f1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcde",
      status: "ready",
      deletion_state: "active",
      deletion_requested_at: null,
      deletion_completed_at: null,
      deletion_attempts: 0,
      deletion_last_error: null,
      deletion_requested_by: null,
      deletion_lease_token: null,
      deletion_lease_expires_at: null,
      created_at: "2026-12-10T09:00:00.000Z",
      updated_at: "2026-12-20T12:00:00.000Z",
    },
    {
      id: FILE_2_UUID,
      project_id: PROJECT_B_UUID,
      owner_id: CLIENT_UUID,
      name: "manifold-export.dxf",
      file_kind: "storage_file",
      mime_type: "application/dxf",
      size_bytes: 524_288,
      storage_bucket: "pdi-project-files",
      storage_path: `${CLIENT_UUID}/${PROJECT_B_UUID}/${FILE_2_UUID}-manifold-export.dxf`,
      checksum_sha256:
        "b4e2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef1",
      status: "ready",
      deletion_state: "deletion_pending",
      deletion_requested_at: "2026-12-21T08:00:00.000Z",
      deletion_completed_at: null,
      deletion_attempts: 2,
      deletion_last_error: `Bucket timeout using ${SYNTHETIC_SECRET_KEY} and Bearer ${SYNTHETIC_JWT}`,
      deletion_requested_by: CLIENT_UUID,
      deletion_lease_token: SYNTHETIC_LEASE_TOKEN,
      deletion_lease_expires_at: futureIso,
      created_at: "2026-12-11T09:00:00.000Z",
      updated_at: "2026-12-21T08:05:00.000Z",
    },
    {
      id: FILE_3_UUID,
      project_id: PROJECT_A_UUID,
      owner_id: SUPER_ADMIN_UUID,
      name: "archived-drawing.zip",
      file_kind: "cad_export",
      mime_type: "application/zip",
      size_bytes: 204_800,
      storage_bucket: "pdi-project-files",
      storage_path: `${SUPER_ADMIN_UUID}/${PROJECT_A_UUID}/${FILE_3_UUID}-archived-drawing.zip`,
      checksum_sha256: null,
      status: "deleted",
      deletion_state: "deleted",
      deletion_requested_at: "2026-12-15T10:00:00.000Z",
      deletion_completed_at: "2026-12-15T10:02:00.000Z",
      deletion_attempts: 1,
      deletion_last_error: null,
      deletion_requested_by: SUPER_ADMIN_UUID,
      deletion_lease_token: "expired_lease_secret_never_expose",
      deletion_lease_expires_at: pastIso,
      created_at: "2026-12-01T09:00:00.000Z",
      updated_at: "2026-12-15T10:02:00.000Z",
    },
  ];
}

function createReadOnlyInstrumentedSupabaseMock(initialState: {
  rows: MockProjectFileRow[];
  failProjectFiles?: boolean;
  postgrestMaxRows?: number;
}) {
  const state = {
    rows: initialState.rows,
    failProjectFiles: Boolean(initialState.failProjectFiles),
    postgrestMaxRows: initialState.postgrestMaxRows ?? 1000,
    failOnSummaryPage: null as number | null,
    dropExactCountOnSummaryPage: null as number | null,
    returnEmptyOnSummaryPage: null as number | null,
    overrideCountOnSummaryPage: null as { page: number; count: number } | null,
    duplicateRowOnSummaryPage: null as number | null,
  };

  let summaryPageCounter = 0;

  const spies = {
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    upsert: vi.fn(),
    rpc: vi.fn(),
    storageFrom: vi.fn(),
    storageList: vi.fn(),
    storageMutator: vi.fn(),
    auditInserts: [] as Array<Record<string, unknown>>,
    lastRange: null as [number, number] | null,
    lastOrFilter: null as string | null,
    lastOrder: null as { col: string; ascending: boolean } | null,
    summaryRanges: [] as Array<[number, number]>,
    summaryOrders: [] as Array<{ col: string; ascending: boolean }>,
    resetSummaryCounter: () => {
      summaryPageCounter = 0;
    },
  };

  const projectsData = [
    { id: PROJECT_A_UUID, name: "Hassi Messaoud Flowline" },
    { id: PROJECT_B_UUID, name: "Arzew Gas Manifold" },
  ];
  const profilesData = [
    {
      id: CLIENT_UUID,
      email: "client@orthogonal.dz",
      name: "Client Engineer",
      storage_used_kb: 1536,
    },
    {
      id: SUPER_ADMIN_UUID,
      email: SUPER_ADMIN_EMAIL,
      name: "Orthogonal Super Admin",
      storage_used_kb: 200,
    },
  ];

  const client = {
    rpc: (...args: unknown[]) => {
      spies.rpc(...args);
      throw new Error("FORBIDDEN_MUTATION_OR_RPC_IN_READ_ONLY_STORAGE");
    },
    storage: {
      from: (bucket: string) => {
        spies.storageFrom(bucket);
        return {
          list: async (...args: unknown[]) => {
            spies.storageList(bucket, ...args);
            return {
              data: null,
              error: {
                message: "Bucket listing unavailable in metadata-only test harness",
              },
            };
          },
          remove: (...args: unknown[]) => {
            spies.storageMutator("remove", bucket, ...args);
            throw new Error("FORBIDDEN_STORAGE_MUTATION_IN_READ_ONLY_VIEW");
          },
          upload: (...args: unknown[]) => {
            spies.storageMutator("upload", bucket, ...args);
            throw new Error("FORBIDDEN_STORAGE_MUTATION_IN_READ_ONLY_VIEW");
          },
          move: (...args: unknown[]) => {
            spies.storageMutator("move", bucket, ...args);
            throw new Error("FORBIDDEN_STORAGE_MUTATION_IN_READ_ONLY_VIEW");
          },
          copy: (...args: unknown[]) => {
            spies.storageMutator("copy", bucket, ...args);
            throw new Error("FORBIDDEN_STORAGE_MUTATION_IN_READ_ONLY_VIEW");
          },
          update: (...args: unknown[]) => {
            spies.storageMutator("update", bucket, ...args);
            throw new Error("FORBIDDEN_STORAGE_MUTATION_IN_READ_ONLY_VIEW");
          },
          createSignedUrl: (...args: unknown[]) => {
            spies.storageMutator("createSignedUrl", bucket, ...args);
            throw new Error("FORBIDDEN_STORAGE_MUTATION_IN_READ_ONLY_VIEW");
          },
          download: (...args: unknown[]) => {
            spies.storageMutator("download", bucket, ...args);
            throw new Error("FORBIDDEN_STORAGE_MUTATION_IN_READ_ONLY_VIEW");
          },
        };
      },
    },
    from: (table: string) => {
      const forbiddenMutators = {
        insert: (...args: unknown[]) => {
          spies.insert(table, ...args);
          throw new Error(`FORBIDDEN_INSERT_${table}`);
        },
        update: (...args: unknown[]) => {
          spies.update(table, ...args);
          throw new Error(`FORBIDDEN_UPDATE_${table}`);
        },
        delete: (...args: unknown[]) => {
          spies.delete(table, ...args);
          throw new Error(`FORBIDDEN_DELETE_${table}`);
        },
        upsert: (...args: unknown[]) => {
          spies.upsert(table, ...args);
          throw new Error(`FORBIDDEN_UPSERT_${table}`);
        },
      };

      if (table === "audit_logs") {
        return {
          ...forbiddenMutators,
          insert: async (payload: Record<string, unknown>) => {
            spies.auditInserts.push(payload);
            return {
              data: { id: `audit-${spies.auditInserts.length}`, created_at: new Date().toISOString() },
              error: null,
            };
          },
        };
      }

      if (table === "project_files") {
        return {
          ...forbiddenMutators,
          select: (cols: string, opts?: { count?: string }) => {
            const isInventoryQuery = cols.includes("mime_type");
            let working = [...state.rows];
            let orderedBy: { col: string; ascending: boolean } | null = null;

            const builder: any = {
              eq: (col: string, val: unknown) => {
                working = working.filter((r: any) => r[col] === val);
                return builder;
              },
              not: (col: string, op: string, val: unknown) => {
                if (op === "is" && val === null) {
                  working = working.filter((r: any) => r[col] !== null);
                }
                return builder;
              },
              is: (col: string, val: unknown) => {
                if (val === null) {
                  working = working.filter((r: any) => r[col] === null);
                }
                return builder;
              },
              or: (expr: string) => {
                spies.lastOrFilter = expr;
                const match = /ilike\.%([^%]+)%/.exec(expr);
                const needle = (match?.[1] ?? "").toLowerCase();
                if (needle) {
                  working = working.filter(
                    (r) =>
                      r.name.toLowerCase().includes(needle) ||
                      (r.storage_path ?? "").toLowerCase().includes(needle) ||
                      r.mime_type.toLowerCase().includes(needle)
                  );
                }
                return builder;
              },
              order: (col: string, o?: { ascending?: boolean }) => {
                const ascending = o?.ascending !== false;
                orderedBy = { col, ascending };
                if (isInventoryQuery) {
                  spies.lastOrder = orderedBy;
                } else {
                  spies.summaryOrders.push(orderedBy);
                }
                working.sort((a: any, b: any) => {
                  const av = a[col] ?? "";
                  const bv = b[col] ?? "";
                  if (av < bv) return ascending ? -1 : 1;
                  if (av > bv) return ascending ? 1 : -1;
                  return 0;
                });
                return builder;
              },
              range: (from: number, to: number) => {
                if (isInventoryQuery) {
                  spies.lastRange = [from, to];
                } else {
                  summaryPageCounter += 1;
                  spies.summaryRanges.push([from, to]);
                }

                if (state.failProjectFiles) {
                  return Promise.resolve({
                    data: null,
                    error: {
                      message: `PostgreSQL unavailable (${SYNTHETIC_SECRET_KEY})`,
                    },
                    count: null,
                  });
                }

                if (!isInventoryQuery) {
                  if (state.failOnSummaryPage === summaryPageCounter) {
                    return Promise.resolve({
                      data: null,
                      error: {
                        message: `Intermediate page ${summaryPageCounter} read timeout (${SYNTHETIC_SECRET_KEY})`,
                      },
                      count: null,
                    });
                  }
                  if (state.returnEmptyOnSummaryPage === summaryPageCounter) {
                    return Promise.resolve({
                      data: [],
                      error: null,
                      count: working.length,
                    });
                  }
                }

                const total = working.length;
                const requestedWindow = Math.max(0, to - from + 1);
                const effectiveWindow = Math.min(
                  requestedWindow,
                  state.postgrestMaxRows
                );
                let sliced = working.slice(from, from + effectiveWindow);

                if (
                  !isInventoryQuery &&
                  state.duplicateRowOnSummaryPage === summaryPageCounter &&
                  working.length > 0 &&
                  sliced.length > 0
                ) {
                  sliced = [working[0], ...sliced.slice(1)];
                }

                let reportedCount: number | null =
                  opts?.count === "exact" ? total : null;

                if (!isInventoryQuery) {
                  if (state.dropExactCountOnSummaryPage === summaryPageCounter) {
                    reportedCount = null;
                  } else if (
                    state.overrideCountOnSummaryPage &&
                    state.overrideCountOnSummaryPage.page === summaryPageCounter
                  ) {
                    reportedCount = state.overrideCountOnSummaryPage.count;
                  }
                }

                return Promise.resolve({
                  data: sliced,
                  error: null,
                  count: reportedCount,
                });
              },
            };
            return builder;
          },
        };
      }

      if (table === "projects") {
        return {
          ...forbiddenMutators,
          select: () => ({
            in: async (_col: string, ids: string[]) => ({
              data: projectsData.filter((p) => ids.includes(p.id)),
              error: null,
            }),
          }),
        };
      }

      if (table === "profiles") {
        return {
          ...forbiddenMutators,
          select: (cols: string, opts?: { count?: string }) => {
            if (cols.includes("storage_used_kb")) {
              const sorted = [...profilesData].sort((a, b) =>
                a.id < b.id ? -1 : a.id > b.id ? 1 : 0
              );
              return {
                order: () => ({
                  range: async (from: number, to: number) => {
                    const effectiveWindow = Math.min(
                      Math.max(0, to - from + 1),
                      state.postgrestMaxRows
                    );
                    return {
                      data: sorted
                        .slice(from, from + effectiveWindow)
                        .map((p) => ({
                          id: p.id,
                          storage_used_kb: p.storage_used_kb,
                        })),
                      error: null,
                      count: opts?.count === "exact" ? sorted.length : null,
                    };
                  },
                }),
              };
            }
            return {
              in: async (_col: string, ids: string[]) => ({
                data: profilesData.filter((p) => ids.includes(p.id)),
                error: null,
              }),
            };
          },
        };
      }

      return {
        ...forbiddenMutators,
        select: async () => ({ data: [], error: null }),
      };
    },
  } as any;

  return { client, state, spies };
}

// ============================================================================
// TESTS D'INTÉGRATION HTTP + SERVICE + CLIENT API + RENDU UI (12 SCÉNARIOS)
// ============================================================================

describe("SA-04 LOT 05 FIX-01 — Storage Admin strictement READ-ONLY (12 scénarios obligatoires)", () => {
  const superAdminJwt = makeSupabaseJwt(SUPER_ADMIN_UUID, SUPER_ADMIN_EMAIL);
  const clientJwt = makeSupabaseJwt(CLIENT_UUID, "client@orthogonal.dz");
  const adminStaffJwt = makeSupabaseJwt(ADMIN_STAFF_UUID, "admin.staff@orthogonal.dz");
  const spoofedClientJwt = makeSupabaseJwt(CLIENT_UUID, "client@orthogonal.dz", {
    user_metadata: { role: "super_admin", capabilities: ["admin.storage.read"] },
    app_metadata: { role: "super_admin", capabilities: ["admin.storage.read"] },
  });

  const gateway: SupabaseServerAuthGateway = {
    verifyAccessTokenAndGetUser: async (token: string) => {
      if (token === superAdminJwt) {
        return {
          id: SUPER_ADMIN_UUID,
          email: SUPER_ADMIN_EMAIL,
          email_confirmed_at: "2026-11-20T08:00:00.000Z",
        };
      }
      if (token === clientJwt || token === spoofedClientJwt) {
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
      const base = {
        name: "Test User",
        display_name: "Test User",
        account_type: "enterprise" as const,
        subscription_plan: "yearly" as const,
        company: "Orthogonal",
        country: "Algérie",
        country_code: "DZ",
        city: "Alger",
        created_at: "2026-11-20T08:00:00.000Z",
        updated_at: "2026-11-20T08:00:00.000Z",
      };
      if (userId === SUPER_ADMIN_UUID) {
        return {
          ...base,
          id: SUPER_ADMIN_UUID,
          email: SUPER_ADMIN_EMAIL,
          role: "super_admin",
          status: "active",
        };
      }
      if (userId === ADMIN_STAFF_UUID) {
        return {
          ...base,
          id: ADMIN_STAFF_UUID,
          email: "admin.staff@orthogonal.dz",
          role: "admin",
          status: "active",
        };
      }
      if (userId === CLIENT_UUID) {
        return {
          ...base,
          id: CLIENT_UUID,
          email: "client@orthogonal.dz",
          role: "client",
          status: "active",
        };
      }
      return null;
    },
  };

  const mockDb = createReadOnlyInstrumentedSupabaseMock({
    rows: createSampleRows(),
  });

  let started: Awaited<ReturnType<typeof startServer>>;
  let baseUrl = "";

  beforeAll(async () => {
    started = await startServer({
      host: "127.0.0.1",
      port: 0,
      attachFrontend: false,
      env: {
        NODE_ENV: "test",
        PDI_ENV: "test",
        VITE_PDI_ENV: "test",
        SUPABASE_URL: TEST_SUPABASE_URL,
        PDI_UPLOAD_TARGET: "vercel_mvp",
      },
      dependencies: {
        supabaseAuthGateway: gateway,
        supabaseAdminClient: mockDb.client,
      },
    });
    baseUrl = `http://127.0.0.1:${started.port}`;
  });

  afterAll(async () => {
    if (started) {
      await started.close();
    }
  });

  beforeEach(() => {
    mockDb.state.rows = createSampleRows();
    mockDb.state.failProjectFiles = false;
    mockDb.state.postgrestMaxRows = 1000;
    mockDb.state.failOnSummaryPage = null;
    mockDb.state.dropExactCountOnSummaryPage = null;
    mockDb.state.returnEmptyOnSummaryPage = null;
    mockDb.state.overrideCountOnSummaryPage = null;
    mockDb.state.duplicateRowOnSummaryPage = null;
    mockDb.spies.resetSummaryCounter();
    mockDb.spies.insert.mockClear();
    mockDb.spies.update.mockClear();
    mockDb.spies.delete.mockClear();
    mockDb.spies.upsert.mockClear();
    mockDb.spies.rpc.mockClear();
    mockDb.spies.storageFrom.mockClear();
    mockDb.spies.lastRange = null;
    mockDb.spies.lastOrFilter = null;
    mockDb.spies.lastOrder = null;
    mockDb.spies.summaryRanges = [];
    mockDb.spies.summaryOrders = [];
  });

  it("1. refuse l'accès anonyme (HTTP 401)", async () => {
    const res = await fetch(`${baseUrl}/api/admin/supabase/storage`);
    expect(res.status).toBe(401);
  });

  it("2. refuse les utilisateurs non-Super Admin (`client`, `admin`, métadonnées falsifiées) (HTTP 403)", async () => {
    for (const token of [clientJwt, adminStaffJwt, spoofedClientJwt]) {
      const res = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(403);
      const body = (await res.json()) as any;
      expect(body.code).toBe("auth/forbidden-super-admin");
    }
  });

  it("3. refuse une session sans la capacité `admin.storage.read` et toute tentative de contournement client (HTTP 403 + UI forbidden)", async () => {
    // A. En-tête client de contournement de capacité -> 403 admin/forbidden-permission-bypass
    const spoofHeaderRes = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
      headers: {
        Authorization: `Bearer ${superAdminJwt}`,
        "x-pdi-capabilities": "admin.storage.read",
      },
    });
    expect(spoofHeaderRes.status).toBe(403);
    const spoofBody = (await spoofHeaderRes.json()) as any;
    expect(spoofBody.code).toBe("admin/forbidden-permission-bypass");

    // B. Session Super Admin dont les capacités serveur explicites omettent `admin.storage.read` -> 403 admin/capability-denied
    const restrictedSubject = {
      role: "super_admin",
      status: "active",
      emailConfirmedAt: "2026-11-20T08:00:00.000Z",
      isSuperAdmin: true,
      grantedCapabilities: ["admin.dashboard.read"] as const,
    };
    expect(
      hasSupabaseAdminCapability(restrictedSubject, "admin.storage.read")
    ).toBe(false);

    const miniApp = express();
    miniApp.get(
      "/test-storage-cap",
      (req, _res, next) => {
        (req as SupabaseAuthRequest).supabaseSession = {
          provider: "supabase",
          userId: SUPER_ADMIN_UUID,
          email: SUPER_ADMIN_EMAIL,
          emailConfirmed: true,
          emailConfirmedAt: "2026-11-20T08:00:00.000Z",
          role: "super_admin",
          status: "active",
          isSuperAdmin: true,
          grantedCapabilities: ["admin.dashboard.read"],
          tokenExp: null,
          tokenIat: null,
          profile: {} as any,
        };
        next();
      },
      requireSupabaseSuperAdmin,
      requireSupabaseAdminCapability("admin.storage.read"),
      (_req, res) => res.json({ ok: true })
    );

    const server = await new Promise<import("node:http").Server>((resolve) => {
      const s = miniApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const addr = server.address() as import("node:net").AddressInfo;
      const capRes = await fetch(`http://127.0.0.1:${addr.port}/test-storage-cap`);
      expect(capRes.status).toBe(403);
      const capJson = (await capRes.json()) as any;
      expect(capJson.code).toBe("admin/capability-denied");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // C. Rendu UI fail-closed lorsque `canReadStorage={false}`
    const forbiddenHtml = renderToStaticMarkup(
      React.createElement(Sa04StorageSection, {
        locale: "en",
        canReadStorage: false,
      })
    );
    expect(forbiddenHtml).toContain('data-testid="sa04-storage-forbidden"');
    expect(forbiddenHtml).not.toContain('data-testid="sa04-storage-table"');
  });

  it("4. autorise le Super Admin avec `admin.storage.read` (HTTP 200, Cache-Control: no-store, données réelles + client API)", async () => {
    expect(getSupabaseSuperAdminSection("storage").requiredCapability).toBe(
      "admin.storage.read"
    );

    const res = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.readOnly).toBe(true);
    expect(validateSa04StorageReadOnlyPayload(body)).not.toBeNull();

    // Métadonnées & agrégats réels
    expect(body.runtime.bucketName).toBe("pdi-project-files");
    expect(body.runtime.deploymentTarget).toBe("vercel_mvp");
    expect(body.runtime.runtimeConfigStatus).toBe("PASS");
    expect(body.summary.totalMetadataRecords).toBe(3);
    expect(body.summary.activeFilesCount).toBe(1);
    expect(body.summary.deletionPendingCount).toBe(1);
    expect(body.summary.deletedFilesCount).toBe(1);
    expect(body.summary.recordedActiveBytes).toBe(1_048_576);
    expect(body.summary.recordedPendingBytes).toBe(524_288);
    expect(body.summary.recordsWithDeletionErrorsCount).toBe(1);
    expect(body.summary.activeLeaseCount).toBe(1);
    expect(body.summary.expiredLeaseCount).toBe(1);
    expect(body.summary.profilesReportedStorageUsedKb).toBe(1736);

    // Enrichissement projets & propriétaires
    expect(body.items).toHaveLength(3);
    const pendingItem = body.items.find((i: any) => i.id === FILE_2_UUID);
    expect(pendingItem.projectName).toBe("Arzew Gas Manifold");
    expect(pendingItem.ownerEmail).toBe("client@orthogonal.dz");
    expect(pendingItem.hasActiveLease).toBe(true);

    // Client API `fetchSa04StorageOverview`
    const mockAuthClient = {
      auth: {
        getSession: async () => ({
          data: { session: { access_token: superAdminJwt } },
          error: null,
        }),
      },
    } as any;

    const clientPayload = await fetchSa04StorageOverview(
      { page: 1, pageSize: 20 },
      {
        isConfigured: () => true,
        getClient: () => mockAuthClient,
        fetchImpl: (input, init) =>
          fetch(`${baseUrl}${String(input)}`, init),
      }
    );
    expect(clientPayload.readOnly).toBe(true);
    expect(clientPayload.items).toHaveLength(3);
  });

  it("5. rejette tout paramètre de requête invalide (HTTP 400 storage/invalid-query) et tout payload serveur malformé côté client", async () => {
    const invalidQueries = [
      "?page=0",
      "?page=abc",
      "?pageSize=0",
      "?pageSize=999",
      "?deletionState=purged",
      "?fileKind=executable",
      "?hasError=maybe",
      "?projectId=not-a-uuid",
      "?ownerId=12345",
      "?sortBy=drop_table",
      "?sortDir=sideways",
      "?unknownParam=1",
      "?page=1&page=2",
      `?search=${"a".repeat(121)}`,
    ];

    for (const qs of invalidQueries) {
      const res = await fetch(`${baseUrl}/api/admin/supabase/storage${qs}`, {
        headers: { Authorization: `Bearer ${superAdminJwt}` },
      });
      expect(res.status, `Expected 400 for query ${qs}`).toBe(400);
      const body = (await res.json()) as any;
      expect(body.code).toBe("storage/invalid-query");
    }

    // Rejet strict côté client si le serveur renvoie un payload corrompu
    const mockAuthClient = {
      auth: {
        getSession: async () => ({
          data: { session: { access_token: superAdminJwt } },
          error: null,
        }),
      },
    } as any;

    await expect(
      fetchSa04StorageOverview(
        {},
        {
          isConfigured: () => true,
          getClient: () => mockAuthClient,
          fetchImpl: async () =>
            new Response(JSON.stringify({ ok: true, readOnly: false }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
        }
      )
    ).rejects.toMatchObject({
      code: "storage/invalid-payload",
      status: 502,
    });
  });

  it("6. gère explicitement un inventaire vide côté API et UI", async () => {
    mockDb.state.rows = [];

    const res = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Sa04StorageReadOnlyPayload & { ok: true };
    expect(body.summary.totalMetadataRecords).toBe(0);
    expect(body.items).toEqual([]);
    expect(body.pagination).toEqual({
      page: 1,
      pageSize: 20,
      total: 0,
      totalPages: 0,
      hasNextPage: false,
      hasPrevPage: false,
    });

    const checksumDiag = body.diagnostics.find((d) => d.id === "checksum_coverage");
    expect(checksumDiag?.verdict).toBe("NOT_VERIFIABLE");

    const emptyHtml = renderToStaticMarkup(
      React.createElement(Sa04StorageSection, {
        locale: "fr",
        canReadStorage: true,
        initialData: body,
      })
    );
    expect(emptyHtml).toContain('data-testid="sa04-storage-empty"');
    expect(emptyHtml).not.toContain('data-testid="sa04-storage-table"');
  });

  it("7. applique la pagination serveur (.range) et les filtres avec assainissement PostgREST", async () => {
    // Page 1 (pageSize=2 sur 3 lignes)
    const p1Res = await fetch(
      `${baseUrl}/api/admin/supabase/storage?page=1&pageSize=2&sortBy=name&sortDir=asc`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    expect(p1Res.status).toBe(200);
    const p1 = (await p1Res.json()) as any;
    expect(mockDb.spies.lastRange).toEqual([0, 1]);
    expect(mockDb.spies.lastOrder).toEqual({ col: "name", ascending: true });
    expect(p1.items).toHaveLength(2);
    expect(p1.pagination).toEqual({
      page: 1,
      pageSize: 2,
      total: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPrevPage: false,
    });

    // Page 2
    const p2Res = await fetch(
      `${baseUrl}/api/admin/supabase/storage?page=2&pageSize=2&sortBy=name&sortDir=asc`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    expect(p2Res.status).toBe(200);
    const p2 = (await p2Res.json()) as any;
    expect(mockDb.spies.lastRange).toEqual([2, 3]);
    expect(p2.items).toHaveLength(1);
    expect(p2.pagination).toEqual({
      page: 2,
      pageSize: 2,
      total: 3,
      totalPages: 2,
      hasNextPage: false,
      hasPrevPage: true,
    });

    // Filtre deletionState + hasError + assainissement search PostgREST
    const filteredRes = await fetch(
      `${baseUrl}/api/admin/supabase/storage?deletionState=deletion_pending&hasError=true&search=${encodeURIComponent("manifold,name.eq.hack()")}`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    expect(filteredRes.status).toBe(200);
    expect(mockDb.spies.lastOrFilter).not.toContain("(");
    expect(mockDb.spies.lastOrFilter).not.toContain(")");
    expect(mockDb.spies.lastOrFilter?.split(",")).toHaveLength(3);
  });

  it("8. passe en fail-closed (HTTP 503 + état d'erreur UI) si le backend ou Supabase est indisponible", async () => {
    // A. Erreur PostgreSQL sur public.project_files -> 503 storage/read-failed
    mockDb.state.failProjectFiles = true;
    const dbErrRes = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(dbErrRes.status).toBe(503);
    const dbErrBody = (await dbErrRes.json()) as any;
    expect(dbErrBody.code).toBe("storage/read-failed");
    expect(JSON.stringify(dbErrBody)).not.toContain(SYNTHETIC_SECRET_KEY);

    // B. Supabase non configuré -> 503 server/supabase-auth-unconfigured
    const unconf = await startServer({
      host: "127.0.0.1",
      port: 0,
      attachFrontend: false,
      env: {
        NODE_ENV: "test",
        PDI_ENV: "test",
        VITE_PDI_ENV: "test",
        SUPABASE_URL: "",
        VITE_SUPABASE_URL: "",
      },
    });
    try {
      const res = await fetch(
        `http://127.0.0.1:${unconf.port}/api/admin/supabase/storage`,
        { headers: { Authorization: `Bearer ${superAdminJwt}` } }
      );
      expect(res.status).toBe(503);
      const body = (await res.json()) as any;
      expect(body.code).toBe("server/supabase-auth-unconfigured");
    } finally {
      await unconf.close();
    }

    // C. État d'erreur explicite dans l'UI
    const errorHtml = renderToStaticMarkup(
      React.createElement(Sa04StorageSection, {
        locale: "en",
        canReadStorage: true,
        initialError: "PostgreSQL unavailable (storage/read-failed)",
      })
    );
    expect(errorHtml).toContain('data-testid="sa04-storage-error"');
    expect(errorHtml).toContain('data-testid="sa04-storage-retry"');
  });

  it("9. marque explicitement `NOT_VERIFIABLE` pour le bucket physique et les RLS live, et évalue la parité quota FIX-03.4 (API + UI)", async () => {
    const res = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Sa04StorageReadOnlyPayload & { ok: true };

    expect(body.dataSources.physicalBucket).toBe("NOT_VERIFIABLE");
    expect(body.summary.physicalBucketBytes).toBeNull();
    expect(body.summary.physicalBucketObjectCount).toBeNull();
    expect(body.summary.physicalBucketVerificationStatus).toBe("NOT_VERIFIABLE");

    const byId = new Map(body.diagnostics.map((d) => [d.id, d]));
    expect(byId.get("physical_bucket_objects_audit")?.verdict).toBe("NOT_VERIFIABLE");
    expect(byId.get("storage_rls_and_privileges_live")?.verdict).toBe("NOT_VERIFIABLE");
    // FIX-03.4 : SUPER_ADMIN_UUID déclare 200 KB alors que son unique fichier est `deleted` (0 KB attendu) -> FAIL confirmé,
    // tout en conservant `physicalParityVerdict === "NOT_VERIFIABLE"` car le bucket physique n'est pas listable dans ce harnais.
    expect(byId.get("profiles_storage_quota_sync")?.verdict).toBe("FAIL");
    expect(body.quotaParityAudit?.metadataVsProfileVerdict).toBe("FAIL");
    expect(body.quotaParityAudit?.physicalParityVerdict).toBe("NOT_VERIFIABLE");
    expect(body.quotaParityAudit?.inconsistentProfilesCount).toBe(1);

    const html = renderToStaticMarkup(
      React.createElement(Sa04StorageSection, {
        locale: "en",
        canReadStorage: true,
        initialData: body,
      })
    );
    expect(html).toContain('data-testid="sa04-storage-physical-bucket-card"');
    expect(html).toContain('data-verdict="NOT_VERIFIABLE"');
    expect(html).toContain(
      'data-testid="sa04-storage-diagnostic-physical_bucket_objects_audit" data-diagnostic-verdict="NOT_VERIFIABLE"'
    );
    expect(html).toContain(
      'data-testid="sa04-storage-diagnostic-storage_rls_and_privileges_live" data-diagnostic-verdict="NOT_VERIFIABLE"'
    );
    expect(html).toContain(
      'data-testid="sa04-storage-diagnostic-profiles_storage_quota_sync" data-diagnostic-verdict="FAIL"'
    );
  });

  it("10. garantit zéro mutation Storage (DB, bucket, routes HTTP, et UI strictement lecture seule)", async () => {
    const res = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Sa04StorageReadOnlyPayload & { ok: true };

    // Aucun appel d'écriture ou de mutation Storage bucket
    expect(mockDb.spies.insert).not.toHaveBeenCalled();
    expect(mockDb.spies.update).not.toHaveBeenCalled();
    expect(mockDb.spies.delete).not.toHaveBeenCalled();
    expect(mockDb.spies.upsert).not.toHaveBeenCalled();
    expect(mockDb.spies.storageMutator).not.toHaveBeenCalled();

    // Aucun verbe de mutation monté sur /api/admin/supabase/storage
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const mutRes = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
        method,
        headers: {
          Authorization: `Bearer ${superAdminJwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(mutRes.status, `Expected 404 for ${method} /api/admin/supabase/storage`).toBe(404);
    }

    // L'UI affiche la bannière READ-ONLY et n'expose aucun bouton de mutation
    const html = renderToStaticMarkup(
      React.createElement(Sa04StorageSection, {
        locale: "en",
        canReadStorage: true,
        initialData: body,
      })
    );
    expect(html).toContain('data-testid="sa04-storage-readonly-badge"');
    expect(html).toContain('data-testid="sa04-storage-readonly-banner"');
    expect(html).not.toContain('type="file"');
    expect(html).not.toMatch(/>(Delete|Upload|Restore|Replace|Reconcile|Update Quota)</i);

    // Intégration dans PdiSupabaseSuperAdminPanelView sur section `storage`
    const panelHtml = renderToStaticMarkup(
      React.createElement(PdiSupabaseSuperAdminPanelView, {
        state: {
          loading: false,
          error: null,
          overview: {
            generatedAt: "2026-12-22T00:00:00.000Z",
            verifiedSuperAdmin: {
              userId: SUPER_ADMIN_UUID,
              email: SUPER_ADMIN_EMAIL,
              emailConfirmedAt: "2026-11-20T08:00:00.000Z",
            },
            capabilities: [...ALL_SUPABASE_ADMIN_CAPABILITIES],
            counts: {
              profiles: 2,
              activeProfiles: 2,
              superAdmins: 1,
              projects: 2,
              licenseKeys: 0,
              auditLogs: 0,
            },
            profiles: [],
            recentAuditLogs: [],
          },
        },
        activeSection: "storage",
        locale: "en",
        onRefresh: vi.fn(),
        onSelectSection: vi.fn(),
      })
    );
    expect(panelHtml).toContain('data-testid="supabase-admin-nav-storage"');
    expect(panelHtml).toContain('data-testid="sa04-storage-loading"');
  });

  it("11. garantit zéro appel de réconciliation (zéro RPC, zéro référence reconcile-deletions dans l'UI/client)", async () => {
    const svc = createSupabaseSuperAdminSa04Service(mockDb.client);
    const payload = await svc.listStorageReadOnly({
      deletionState: "deletion_pending",
    });
    expect(payload.readOnly).toBe(true);
    expect(mockDb.spies.rpc).not.toHaveBeenCalled();

    const uiSource = fs.readFileSync(
      path.join(ROOT, "src/pdi/superadmin/Sa04StorageSection.tsx"),
      "utf8"
    );
    const clientApiSource = fs.readFileSync(
      path.join(ROOT, "src/lib/supabaseSuperAdminSa04Api.ts"),
      "utf8"
    );
    expect(uiSource).not.toContain("reconcile-deletions");
    expect(clientApiSource).not.toContain("reconcile-deletions");
    expect(uiSource).not.toContain("/api/files");
    expect(clientApiSource).not.toContain("/api/files");
  });

  it("12. garantit zéro exposition de secret (`deletion_lease_token`, `SUPABASE_SECRET_KEY`, `service_role`, JWT) dans HTTP et UI", async () => {
    const res = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(res.status).toBe(200);
    const rawJson = await res.text();
    const parsed = JSON.parse(rawJson) as Sa04StorageReadOnlyPayload & { ok: true };

    expect(rawJson).not.toContain(SYNTHETIC_LEASE_TOKEN);
    expect(rawJson).not.toContain("expired_lease_secret_never_expose");
    expect(rawJson).not.toContain("deletion_lease_token");
    expect(rawJson).not.toContain(SYNTHETIC_SECRET_KEY);
    expect(rawJson).not.toContain(SYNTHETIC_JWT);
    expect(rawJson).not.toContain("SUPABASE_SECRET_KEY");
    expect(rawJson).not.toContain("service_role");
    expect(rawJson).not.toContain(superAdminJwt);

    const html = renderToStaticMarkup(
      React.createElement(Sa04StorageSection, {
        locale: "en",
        canReadStorage: true,
        initialData: parsed,
      })
    );
    expect(html).not.toContain(SYNTHETIC_LEASE_TOKEN);
    expect(html).not.toContain(SYNTHETIC_SECRET_KEY);
    expect(html).not.toContain(SYNTHETIC_JWT);
    expect(html).not.toContain("SUPABASE_SECRET_KEY");
    expect(html).not.toContain("service_role");

    // Contrôle statique des fichiers front Storage (aucun import serveur, aucun secret, aucun localStorage)
    for (const rel of [
      "src/pdi/superadmin/sa04StorageFoundation.ts",
      "src/pdi/superadmin/Sa04StorageSection.tsx",
    ]) {
      const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
      expect(content).not.toContain("src/server/");
      expect(content).not.toContain("../server/");
      expect(content).not.toContain("SUPABASE_SECRET_KEY");
      expect(content).not.toContain("service_role");
      expect(content).not.toContain("localStorage");
    }
  });

  // ==========================================================================
  // SA-04 LOT 05 FIX-01 R1 — AGRÉGATION EXHAUSTIVE PAGINÉE & BORNÉE (TESTS OBLIGATOIRES)
  // ==========================================================================

  function generateLargeDeterministicDataset(totalRows: number): {
    rows: MockProjectFileRow[];
    expected: {
      totalMetadataRecords: number;
      storageFilesCount: number;
      activeFilesCount: number;
      deletionPendingCount: number;
      deletedFilesCount: number;
      recordsWithDeletionErrorsCount: number;
      activeLeaseCount: number;
      expiredLeaseCount: number;
      recordedActiveBytes: number;
      recordedPendingBytes: number;
      recordedTotalBytes: number;
      recordsMissingSizeBytesCount: number;
      recordsWithChecksumCount: number;
    };
  } {
    const futureIso = new Date(Date.now() + 15 * 60_000).toISOString();
    const pastIso = new Date(Date.now() - 15 * 60_000).toISOString();
    const rows: MockProjectFileRow[] = [];

    let storageFilesCount = 0;
    let activeFilesCount = 0;
    let deletionPendingCount = 0;
    let deletedFilesCount = 0;
    let recordsWithDeletionErrorsCount = 0;
    let activeLeaseCount = 0;
    let expiredLeaseCount = 0;
    let recordedActiveBytes = 0;
    let recordedPendingBytes = 0;
    let recordedTotalBytes = 0;
    let recordsMissingSizeBytesCount = 0;
    let recordsWithChecksumCount = 0;

    for (let i = 0; i < totalRows; i += 1) {
      const hex = i.toString(16).padStart(12, "0");
      const id = `00000000-0000-4000-8000-${hex}`;
      const mod = i % 10;

      // Distribution déterministe couvrant tous les états au-delà de la page 1 (lignes > 1000 incluses)
      let deletionState: "active" | "deletion_pending" | "deleted" = "active";
      if (mod === 7 || mod === 8) deletionState = "deletion_pending";
      else if (mod === 9) deletionState = "deleted";

      const isStorageFile = mod !== 6; // mod 6 = attachment sans storage_path
      const fileKind = isStorageFile ? "storage_file" : "attachment";
      const storagePath = isStorageFile
        ? `${CLIENT_UUID}/${PROJECT_A_UUID}/${id}-file-${i}.pdf`
        : null;

      // 1 fichier actif sur 25 sans size_bytes pour vérifier recordsMissingSizeBytesCount
      const sizeBytes =
        isStorageFile && deletionState === "active" && i % 25 === 0
          ? null
          : 1024 + (i % 50) * 512;

      // Checksum absent sur i % 30 === 0 pour tester checksum_coverage sur toutes les pages
      const checksumSha256 =
        i % 30 === 0
          ? null
          : `${hex}${"a".repeat(52)}`;

      // Erreur de suppression sur deletion_pending pairs (incl. lignes > 1000)
      const deletionLastError =
        deletionState === "deletion_pending" && i % 2 === 0
          ? `Timeout on item ${i} (${SYNTHETIC_SECRET_KEY})`
          : null;

      // Baux actifs (mod === 7) et expirés (mod === 8) avec jeton secret à ne jamais exposer
      const deletionLeaseToken =
        deletionState === "deletion_pending"
          ? `${SYNTHETIC_LEASE_TOKEN}_${i}`
          : null;
      const deletionLeaseExpiresAt =
        mod === 7 ? futureIso : mod === 8 ? pastIso : null;

      if (isStorageFile) storageFilesCount += 1;
      if (sizeBytes !== null) {
        recordedTotalBytes += sizeBytes;
      } else if (isStorageFile && deletionState !== "deleted") {
        recordsMissingSizeBytesCount += 1;
      }
      if (checksumSha256 !== null) recordsWithChecksumCount += 1;

      if (deletionState === "deletion_pending") {
        deletionPendingCount += 1;
        if (sizeBytes !== null) recordedPendingBytes += sizeBytes;
      } else if (deletionState === "deleted") {
        deletedFilesCount += 1;
      } else {
        activeFilesCount += 1;
        if (sizeBytes !== null) recordedActiveBytes += sizeBytes;
      }

      if (deletionLastError !== null) recordsWithDeletionErrorsCount += 1;
      if (mod === 7) activeLeaseCount += 1;
      if (mod === 8) expiredLeaseCount += 1;

      rows.push({
        id,
        project_id: i % 2 === 0 ? PROJECT_A_UUID : PROJECT_B_UUID,
        owner_id: i % 3 === 0 ? SUPER_ADMIN_UUID : CLIENT_UUID,
        name: `iso-doc-${String(i).padStart(4, "0")}.pdf`,
        file_kind: fileKind,
        mime_type: "application/pdf",
        size_bytes: sizeBytes,
        storage_bucket: isStorageFile ? "pdi-project-files" : null,
        storage_path: storagePath,
        checksum_sha256: checksumSha256,
        status: deletionState === "deleted" ? "deleted" : "ready",
        deletion_state: deletionState,
        deletion_requested_at:
          deletionState !== "active" ? "2026-12-21T08:00:00.000Z" : null,
        deletion_completed_at:
          deletionState === "deleted" ? "2026-12-21T09:00:00.000Z" : null,
        deletion_attempts: deletionState === "active" ? 0 : 2,
        deletion_last_error: deletionLastError,
        deletion_requested_by: deletionState !== "active" ? CLIENT_UUID : null,
        deletion_lease_token: deletionLeaseToken,
        deletion_lease_expires_at: deletionLeaseExpiresAt,
        created_at: "2026-12-10T09:00:00.000Z",
        updated_at: "2026-12-21T10:00:00.000Z",
      });
    }

    return {
      rows,
      expected: {
        totalMetadataRecords: totalRows,
        storageFilesCount,
        activeFilesCount,
        deletionPendingCount,
        deletedFilesCount,
        recordsWithDeletionErrorsCount,
        activeLeaseCount,
        expiredLeaseCount,
        recordedActiveBytes,
        recordedPendingBytes,
        recordedTotalBytes,
        recordsMissingSizeBytesCount,
        recordsWithChecksumCount,
      },
    };
  }

  it("13. R1 — agrège exhaustivement un dataset inférieur à la limite PostgREST (42 lignes sur 1 page) avec conservation des filtres/tris utilisateur", async () => {
    const dataset = generateLargeDeterministicDataset(42);
    mockDb.state.rows = dataset.rows;

    const res = await fetch(
      `${baseUrl}/api/admin/supabase/storage?page=2&pageSize=10&deletionState=active&sortBy=name&sortDir=asc`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Sa04StorageReadOnlyPayload & { ok: true };

    // 1 seule page de résumé ordonnée par `id ASC`
    expect(mockDb.spies.summaryRanges).toEqual([[0, 999]]);
    expect(mockDb.spies.summaryOrders).toEqual([{ col: "id", ascending: true }]);

    // Compteurs et sommes globaux exacts
    expect(body.summary.totalMetadataRecords).toBe(42);
    expect(body.summary.storageFilesCount).toBe(dataset.expected.storageFilesCount);
    expect(body.summary.activeFilesCount).toBe(dataset.expected.activeFilesCount);
    expect(body.summary.deletionPendingCount).toBe(dataset.expected.deletionPendingCount);
    expect(body.summary.deletedFilesCount).toBe(dataset.expected.deletedFilesCount);
    expect(body.summary.recordsWithDeletionErrorsCount).toBe(
      dataset.expected.recordsWithDeletionErrorsCount
    );
    expect(body.summary.activeLeaseCount).toBe(dataset.expected.activeLeaseCount);
    expect(body.summary.expiredLeaseCount).toBe(dataset.expected.expiredLeaseCount);
    expect(body.summary.recordedActiveBytes).toBe(dataset.expected.recordedActiveBytes);
    expect(body.summary.recordedPendingBytes).toBe(dataset.expected.recordedPendingBytes);
    expect(body.summary.recordedTotalBytes).toBe(dataset.expected.recordedTotalBytes);
    expect(body.summary.recordsMissingSizeBytesCount).toBe(
      dataset.expected.recordsMissingSizeBytesCount
    );
    expect(body.summary.recordsWithChecksumCount).toBe(
      dataset.expected.recordsWithChecksumCount
    );

    // Inventaire utilisateur filtré & paginé préservé indépendamment de l'agrégation globale
    expect(body.pagination.page).toBe(2);
    expect(body.pagination.pageSize).toBe(10);
    expect(body.pagination.total).toBe(dataset.expected.activeFilesCount);
    expect(body.items).toHaveLength(10);
    expect(body.items.every((item) => item.deletionState === "active")).toBe(true);
    expect(mockDb.spies.lastRange).toEqual([10, 19]);
    expect(mockDb.spies.lastOrder).toEqual({ col: "name", ascending: true });

    // Zéro mutation ni réconciliation
    expect(mockDb.spies.insert).not.toHaveBeenCalled();
    expect(mockDb.spies.update).not.toHaveBeenCalled();
    expect(mockDb.spies.delete).not.toHaveBeenCalled();
    expect(mockDb.spies.upsert).not.toHaveBeenCalled();
    expect(mockDb.spies.rpc).not.toHaveBeenCalled();
    expect(mockDb.spies.storageMutator).not.toHaveBeenCalled();
  });

  it("14. R1 — agrège exhaustivement un dataset supérieur à 1 000 lignes (2 350 lignes sur 3 pages PostgREST 1000 et 5 pages PostgREST 500) avec compteurs, sommes, baux et checksums exacts", async () => {
    const dataset = generateLargeDeterministicDataset(2350);
    mockDb.state.rows = dataset.rows;
    mockDb.state.postgrestMaxRows = 1000;

    // A. Limite PostgREST standard = 1000 -> 3 pages exactes [0..999], [1000..1999], [2000..2999]
    const res1000 = await fetch(
      `${baseUrl}/api/admin/supabase/storage?page=1&pageSize=25&deletionState=deletion_pending&hasError=true&sortBy=size_bytes&sortDir=desc`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    expect(res1000.status).toBe(200);
    const rawText = await res1000.text();
    const body = JSON.parse(rawText) as Sa04StorageReadOnlyPayload & { ok: true };

    expect(mockDb.spies.summaryRanges).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);

    expect(body.summary.totalMetadataRecords).toBe(2350);
    expect(body.summary.storageFilesCount).toBe(dataset.expected.storageFilesCount);
    expect(body.summary.activeFilesCount).toBe(dataset.expected.activeFilesCount);
    expect(body.summary.deletionPendingCount).toBe(dataset.expected.deletionPendingCount);
    expect(body.summary.deletedFilesCount).toBe(dataset.expected.deletedFilesCount);
    expect(body.summary.recordsWithDeletionErrorsCount).toBe(
      dataset.expected.recordsWithDeletionErrorsCount
    );
    expect(body.summary.activeLeaseCount).toBe(dataset.expected.activeLeaseCount);
    expect(body.summary.expiredLeaseCount).toBe(dataset.expected.expiredLeaseCount);
    expect(body.summary.recordedActiveBytes).toBe(dataset.expected.recordedActiveBytes);
    expect(body.summary.recordedPendingBytes).toBe(dataset.expected.recordedPendingBytes);
    expect(body.summary.recordedTotalBytes).toBe(dataset.expected.recordedTotalBytes);
    expect(body.summary.recordsMissingSizeBytesCount).toBe(
      dataset.expected.recordsMissingSizeBytesCount
    );
    expect(body.summary.recordsWithChecksumCount).toBe(
      dataset.expected.recordsWithChecksumCount
    );

    // Vérification explicite des diagnostics calculés sur la totalité des 2 350 lignes
    const diagById = new Map(body.diagnostics.map((d) => [d.id, d]));
    expect(diagById.get("project_files_metadata_read")?.verdict).toBe("PASS");
    expect(diagById.get("project_files_metadata_read")?.detail).toContain("2350");
    expect(diagById.get("project_files_metadata_read")?.detail).toContain("3 page(s)");
    expect(diagById.get("pending_deletions_health")?.verdict).toBe("FAIL");
    expect(diagById.get("checksum_coverage")?.verdict).toBe("FAIL");
    expect(diagById.get("physical_bucket_objects_audit")?.verdict).toBe("NOT_VERIFIABLE");

    // Préservation des filtres/tri/pagination de l'inventaire utilisateur
    expect(body.pagination.total).toBe(dataset.expected.recordsWithDeletionErrorsCount);
    expect(body.items).toHaveLength(25);
    expect(
      body.items.every(
        (item) =>
          item.deletionState === "deletion_pending" &&
          item.deletionLastError !== null
      )
    ).toBe(true);

    // Zéro secret / zéro deletion_lease_token même sur 2 350 lignes
    expect(rawText).not.toContain(SYNTHETIC_LEASE_TOKEN);
    expect(rawText).not.toContain("deletion_lease_token");
    expect(rawText).not.toContain(SYNTHETIC_SECRET_KEY);

    // B. Limite PostgREST plus stricte (max-rows = 500) -> 5 pages adaptatives sans perte de ligne
    mockDb.spies.resetSummaryCounter();
    mockDb.spies.summaryRanges = [];
    mockDb.state.postgrestMaxRows = 500;

    const res500 = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(res500.status).toBe(200);
    const body500 = (await res500.json()) as Sa04StorageReadOnlyPayload & { ok: true };
    expect(mockDb.spies.summaryRanges).toEqual([
      [0, 999],
      [500, 1499],
      [1000, 1999],
      [1500, 2499],
      [2000, 2999],
    ]);
    expect(body500.summary.totalMetadataRecords).toBe(2350);
    expect(body500.summary.recordedTotalBytes).toBe(dataset.expected.recordedTotalBytes);
    expect(body500.summary.activeLeaseCount).toBe(dataset.expected.activeLeaseCount);
    expect(body500.summary.expiredLeaseCount).toBe(dataset.expected.expiredLeaseCount);

    // Zéro mutation ni réconciliation sur l'ensemble des pages
    expect(mockDb.spies.insert).not.toHaveBeenCalled();
    expect(mockDb.spies.update).not.toHaveBeenCalled();
    expect(mockDb.spies.delete).not.toHaveBeenCalled();
    expect(mockDb.spies.upsert).not.toHaveBeenCalled();
    expect(mockDb.spies.rpc).not.toHaveBeenCalled();
    expect(mockDb.spies.storageMutator).not.toHaveBeenCalled();
  });

  it("15. R1 — échoue explicitement (HTTP 503 fail-closed) si une page intermédiaire échoue, sans agrégation partielle ni diagnostic PASS", async () => {
    const dataset = generateLargeDeterministicDataset(2350);
    mockDb.state.rows = dataset.rows;
    mockDb.state.postgrestMaxRows = 1000;
    mockDb.state.failOnSummaryPage = 2; // Page 1 réussit (1000 lignes), page 2 échoue

    const res = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(res.status).toBe(503);
    const raw = await res.text();
    const body = JSON.parse(raw) as any;

    expect(body.code).toBe("storage/read-failed");
    expect(body.ok).not.toBe(true);
    expect(body.summary).toBeUndefined();
    expect(body.diagnostics).toBeUndefined();
    expect(raw).not.toContain('"PASS"');
    expect(raw).not.toContain(SYNTHETIC_SECRET_KEY);
    expect(raw).not.toContain(SYNTHETIC_LEASE_TOKEN);
    expect(mockDb.spies.summaryRanges).toEqual([
      [0, 999],
      [1000, 1999],
    ]);

    expect(mockDb.spies.insert).not.toHaveBeenCalled();
    expect(mockDb.spies.update).not.toHaveBeenCalled();
    expect(mockDb.spies.delete).not.toHaveBeenCalled();
    expect(mockDb.spies.rpc).not.toHaveBeenCalled();
    expect(mockDb.spies.storageMutator).not.toHaveBeenCalled();
  });

  it("16. R1 — refuse fail-closed toute agrégation incomplète (count absent, page vide prématurée, dérive de count, doublon d'ID ou dépassement de borne maxPages)", async () => {
    const dataset = generateLargeDeterministicDataset(2350);
    mockDb.state.rows = dataset.rows;
    mockDb.state.postgrestMaxRows = 1000;

    // A. `count: "exact"` absent sur la page 1 -> refus 503 (aucune troncature silencieuse)
    mockDb.state.dropExactCountOnSummaryPage = 1;
    const missingCountRes = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(missingCountRes.status).toBe(503);
    expect(((await missingCountRes.json()) as any).code).toBe("storage/read-failed");

    // B. Page 2 vide prématurément alors que total = 2350 -> refus 503
    mockDb.state.dropExactCountOnSummaryPage = null;
    mockDb.spies.resetSummaryCounter();
    mockDb.state.returnEmptyOnSummaryPage = 2;
    const prematureEmptyRes = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(prematureEmptyRes.status).toBe(503);
    expect(((await prematureEmptyRes.json()) as any).code).toBe("storage/read-failed");

    // C. Dérive concurrente du count entre page 1 (2350) et page 2 (2351) -> refus 503
    mockDb.state.returnEmptyOnSummaryPage = null;
    mockDb.spies.resetSummaryCounter();
    mockDb.state.overrideCountOnSummaryPage = { page: 2, count: 2351 };
    const driftRes = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(driftRes.status).toBe(503);
    expect(((await driftRes.json()) as any).code).toBe("storage/read-failed");

    // D. Doublon d'ID détecté entre page 1 et page 2 -> refus 503
    mockDb.state.overrideCountOnSummaryPage = null;
    mockDb.spies.resetSummaryCounter();
    mockDb.state.duplicateRowOnSummaryPage = 2;
    const dupRes = await fetch(`${baseUrl}/api/admin/supabase/storage`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(dupRes.status).toBe(503);
    expect(((await dupRes.json()) as any).code).toBe("storage/read-failed");

    // E. Dépassement de la borne de pagination sécurisée (`storageSummaryMaxPages: 2` sur 2350 lignes) -> refus 503
    mockDb.state.duplicateRowOnSummaryPage = null;
    mockDb.spies.resetSummaryCounter();
    const boundedSvc = createSupabaseSuperAdminSa04Service(mockDb.client, {
      storageSummaryPageSize: 1000,
      storageSummaryMaxPages: 2, // max 2000 lignes < 2350
    });
    await expect(boundedSvc.listStorageReadOnly()).rejects.toMatchObject({
      code: "storage/read-failed",
      statusCode: 503,
    });

    // Zéro mutation ni réconciliation sur tous les cas d'échec
    expect(mockDb.spies.insert).not.toHaveBeenCalled();
    expect(mockDb.spies.update).not.toHaveBeenCalled();
    expect(mockDb.spies.delete).not.toHaveBeenCalled();
    expect(mockDb.spies.upsert).not.toHaveBeenCalled();
    expect(mockDb.spies.rpc).not.toHaveBeenCalled();
    expect(mockDb.spies.storageMutator).not.toHaveBeenCalled();
  });
});
