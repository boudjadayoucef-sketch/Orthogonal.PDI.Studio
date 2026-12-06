/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-03 (WORKFLOW 4.3)
 * SUITE DE TESTS COMPLÈTE — GESTION COMMERCIALE SUPABASE :
 *   A. Contrats métier, génération CSPRNG, UI React SSR (4 sections), i18n EN/FR & isolation navigateur
 *   B. Intégration HTTP Express réelle sur les 9 endpoints SA-03 + webhooks/activation
 *   C. Simulation SQL PostgreSQL locale PGlite (RLS MIG-02/MIG-06 + SQL optionnel proposé)
 * ============================================================================
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  isAllowedLicenseKeyStatusTransition,
  isAllowedSubscriptionStatusTransition,
  SA01_PROTECTED_SUPER_ADMIN_EMAIL,
  SA01_PROTECTED_SUPER_ADMIN_UUID,
  SA03_OPERATIONAL_SECTION_IDS,
  SA03_PENDING_DEVELOPMENT_SECTION_IDS,
} from "../../pdi/superadmin/supabaseSuperAdminFoundation";
import {
  SUPER_ADMIN_TRANSLATIONS_EN,
  SUPER_ADMIN_TRANSLATIONS_FR,
  tAdmin,
} from "../../pdi/superadmin/i18n";
import { PdiSupabaseSuperAdminPanelView } from "../../pdi/superadmin/PdiSupabaseSuperAdminPanel";
import { Sa03PaymentsSection } from "../../pdi/superadmin/Sa03PaymentsSection";
import { Sa03SubscriptionsSection } from "../../pdi/superadmin/Sa03SubscriptionsSection";
import { Sa03LicenseKeysSection } from "../../pdi/superadmin/Sa03LicenseKeysSection";
import { Sa03CommercialVisitsSection } from "../../pdi/superadmin/Sa03CommercialVisitsSection";
import {
  computeNextRenewalPeriodEnd,
  computeSubscriptionIdempotencyRequestHash,
  createSupabaseSuperAdminSa03Service,
  generateCryptographicLicenseCode,
  hashLicenseCodeSha256,
  isCanonicalLicenseCodeHash,
  isHashedLicenseStorageCode,
  isRawLicenseHashInput,
  LICENSE_KEYS_ADMIN_SAFE_PROJECTION,
  LICENSE_KEYS_CREATE_VERIFY_PROJECTION,
  LICENSE_KEYS_LEGACY_VALIDATION_PROJECTION,
  LICENSE_KEYS_MUTATION_VERIFY_PROJECTION,
  LICENSE_KEYS_ROLLBACK_VERIFY_PROJECTION,
  LICENSE_KEYS_VALIDATION_INTERNAL_PROJECTION,
  maskLicenseCodeForDisplay,
  maskStoredLicenseCodeForDisplay,
  toHashedLicenseStorageCode,
} from "../../server/supabaseSuperAdminSa03Service";
import { createSupabaseBusinessActionsService } from "../../server/supabaseRepositories";
import type { SupabaseServerAuthGateway } from "../../server/supabaseAuth";
import { MIG06_MIGRATION_FILES } from "../../db/supabaseSchema";
import { startServer } from "../../../server";

const ROOT = process.cwd();
const TEST_SUPABASE_URL = "https://ffskadagffdiwsdaszxu.supabase.co";

const SUPER_ADMIN_UUID = SA01_PROTECTED_SUPER_ADMIN_UUID;
const SUPER_ADMIN_EMAIL = SA01_PROTECTED_SUPER_ADMIN_EMAIL;
const CLIENT_UUID = "11111111-1111-4111-8111-111111111111";
const CLIENT_TWO_UUID = "22222222-2222-4222-8222-222222222222";
const ADMIN_STAFF_UUID = "33333333-3333-4333-8333-333333333333";
const UNCONFIRMED_SA_UUID = "44444444-4444-4444-8444-444444444444";

const PAY_COMPLETED_UUID = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1";
const PAY_PENDING_UUID = "aaaaaaaa-2222-4222-8222-aaaaaaaaaaa2";
const PAY_FAILED_UUID = "aaaaaaaa-3333-4333-8333-aaaaaaaaaaa3";

const SUB_ACTIVE_UUID = "bbbbbbbb-1111-4111-8111-bbbbbbbbbbb1";
const SUB_PENDING_FREE_UUID = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbb2";
const SUB_PAST_PERIOD_UUID = "bbbbbbbb-3333-4333-8333-bbbbbbbbbbb3";
const SUB_REVOKED_UUID = "bbbbbbbb-4444-4444-8444-bbbbbbbbbbb4";

const LIC_GENERATED_UUID = "cccccccc-1111-4111-8111-ccccccccccc1";
const LIC_ACTIVE_UUID = "cccccccc-2222-4222-8222-ccccccccccc2";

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
  return `${header}.${payload}.sa03_test_sig`;
}

function createInMemorySupabaseSa03Client(seed: {
  profiles: Array<Record<string, any>>;
  payments: Array<Record<string, any>>;
  payment_webhook_events: Array<Record<string, any>>;
  subscriptions: Array<Record<string, any>>;
  license_keys: Array<Record<string, any>>;
  commercial_visits: Array<Record<string, any>>;
  audit_logs?: Array<Record<string, any>>;
  admin_idempotency_keys?: Array<Record<string, any>>;
  failAuditInsert?: boolean;
}) {
  const db: Record<string, Array<Record<string, any>>> = {
    profiles: seed.profiles.map((r) => ({ ...r })),
    payments: seed.payments.map((r) => ({ ...r })),
    payment_webhook_events: seed.payment_webhook_events.map((r) => ({ ...r })),
    subscriptions: seed.subscriptions.map((r) => ({ ...r })),
    license_keys: seed.license_keys.map((r) => ({ ...r })),
    commercial_visits: seed.commercial_visits.map((r) => ({ ...r })),
    audit_logs: (seed.audit_logs ?? []).map((r) => ({ ...r })),
    admin_idempotency_keys: (seed.admin_idempotency_keys ?? []).map((r) => ({ ...r })),
  };

  let failAuditFlag = Boolean(seed.failAuditInsert);
  let failRollbackAfterAuditFailure = false;
  let failNextRollbackWrite = false;
  let forceDuplicateLicenseInsertOnce = false;
  let forceMissingCanonicalColumnsOnInsertOnce = false;
  let atomicRpcEnabled = true;
  const licenseKeySelectCalls: string[] = [];

  function makeQueryBuilder(table: string) {
    let filters: Array<(row: Record<string, any>) => boolean> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let rangeFrom: number | null = null;
    let rangeTo: number | null = null;
    let limitCount: number | null = null;
    let wantCount = false;
    let pendingUpdate: Record<string, any> | null = null;
    let pendingDelete = false;
    let wantSingle = false;
    let selectedCols: string | null = null;

    const projectRow = (row: Record<string, any>) => {
      if (!selectedCols || selectedCols === "*") return { ...row };
      const cols = selectedCols
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      const out: Record<string, any> = {};
      for (const col of cols) {
        if (col in row) out[col] = row[col];
      }
      return out;
    };

    const execute = async () => {
      const rows = db[table] ?? [];

      if (pendingDelete) {
        if (failNextRollbackWrite && table === "license_keys") {
          failNextRollbackWrite = false;
          return { data: null, error: { message: "simulated rollback delete failure" }, count: 0 };
        }
        const remaining: Array<Record<string, any>> = [];
        const deleted: Array<Record<string, any>> = [];
        for (const r of rows) {
          if (filters.every((fn) => fn(r))) deleted.push({ ...r });
          else remaining.push(r);
        }
        db[table] = remaining;
        return { data: deleted, error: null, count: deleted.length };
      }

      if (pendingUpdate) {
        if (
          failNextRollbackWrite &&
          (table === "subscriptions" || table === "license_keys")
        ) {
          failNextRollbackWrite = false;
          return {
            data: null,
            error: { message: "simulated rollback update failure" },
            count: 0,
          };
        }
        const matched = rows.filter((r) => filters.every((fn) => fn(r)));
        for (const m of matched) {
          Object.assign(m, pendingUpdate);
        }
        const cloned = matched.map(projectRow);
        if (wantSingle) return { data: cloned[0] ?? null, error: null };
        return { data: cloned, error: null, count: cloned.length };
      }

      let result = rows.filter((r) => filters.every((fn) => fn(r)));
      const totalCount = result.length;

      if (orderCol) {
        const col = orderCol;
        result = [...result].sort((a, b) => {
          const av = a[col] ?? "";
          const bv = b[col] ?? "";
          if (av < bv) return orderAsc ? -1 : 1;
          if (av > bv) return orderAsc ? 1 : -1;
          return 0;
        });
      }

      if (rangeFrom !== null && rangeTo !== null) {
        result = result.slice(rangeFrom, rangeTo + 1);
      } else if (limitCount !== null) {
        result = result.slice(0, limitCount);
      }

      const cloned = result.map(projectRow);
      if (wantSingle) return { data: cloned[0] ?? null, error: null };
      return {
        data: cloned,
        error: null,
        ...(wantCount ? { count: totalCount } : {}),
      };
    };

    const builder: any = {
      select(cols?: string, opts?: { count?: string }) {
        if (typeof cols === "string") {
          selectedCols = cols;
          if (table === "license_keys") {
            licenseKeySelectCalls.push(cols);
          }
        }
        if (opts?.count === "exact") wantCount = true;
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push((row) => row[col] === val);
        return builder;
      },
      in(col: string, vals: readonly unknown[]) {
        const set = new Set(vals);
        filters.push((row) => set.has(row[col]));
        return builder;
      },
      gte(col: string, val: string) {
        filters.push((row) => String(row[col] ?? "") >= val);
        return builder;
      },
      lte(col: string, val: string) {
        filters.push((row) => String(row[col] ?? "") <= val);
        return builder;
      },
      or(expr: string) {
        const parts = expr.split(",");
        filters.push((row) =>
          parts.some((p) => {
            const ilikeMatch = /^([a-zA-Z0-9_]+)\.ilike\.%(.*)%$/.exec(p.trim());
            if (ilikeMatch) {
              const [, col, needle] = ilikeMatch;
              return String(row[col] ?? "")
                .toLowerCase()
                .includes(needle.toLowerCase());
            }
            const eqMatch = /^([a-zA-Z0-9_]+)\.eq\.(.+)$/.exec(p.trim());
            if (eqMatch) {
              const [, col, val] = eqMatch;
              return String(row[col] ?? "") === val;
            }
            return false;
          })
        );
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      range(from: number, to: number) {
        rangeFrom = from;
        rangeTo = to;
        return builder;
      },
      limit(count: number) {
        limitCount = count;
        return builder;
      },
      update(patch: Record<string, any>) {
        pendingUpdate = { ...patch };
        return builder;
      },
      delete() {
        pendingDelete = true;
        return builder;
      },
      insert(row: Record<string, any>) {
        if (table === "license_keys" && forceDuplicateLicenseInsertOnce) {
          forceDuplicateLicenseInsertOnce = false;
          return {
            select: () => ({
              single: async () => ({
                data: null,
                error: { code: "23505", message: "duplicate key value violates unique constraint" },
              }),
            }),
          };
        }
        if (table === "audit_logs" && failAuditFlag) {
          if (failRollbackAfterAuditFailure) {
            failNextRollbackWrite = true;
            failRollbackAfterAuditFailure = false;
          }
          return {
            select: () => ({
              single: async () => ({
                data: null,
                error: { message: "simulated audit_logs failure" },
              }),
            }),
            then: (onFulfilled: any, onRejected: any) =>
              Promise.resolve({
                data: null,
                error: { message: "simulated audit_logs failure" },
              }).then(onFulfilled, onRejected),
          };
        }
        const record: Record<string, any> = {
          id: row.id ?? crypto.randomUUID(),
          created_at: row.created_at ?? new Date().toISOString(),
          ...row,
        };
        if (table === "license_keys" && forceMissingCanonicalColumnsOnInsertOnce) {
          forceMissingCanonicalColumnsOnInsertOnce = false;
          delete record.code_hash;
          delete record.code_masked;
        }
        db[table].push(record);
        return {
          select: (cols?: string) => {
            selectedCols = cols ?? null;
            if (table === "license_keys" && typeof cols === "string") {
              licenseKeySelectCalls.push(cols);
            }
            return {
              single: async () => ({ data: projectRow(record), error: null }),
            };
          },
          then: (onFulfilled: any, onRejected: any) =>
            Promise.resolve({ data: projectRow(record), error: null }).then(
              onFulfilled,
              onRejected
            ),
        };
      },
      upsert(row: Record<string, any>, opts?: { onConflict?: string }) {
        const conflictCol = opts?.onConflict ?? "id";
        const idx = db[table].findIndex((r) => r[conflictCol] === row[conflictCol]);
        const record: Record<string, any> =
          idx >= 0
            ? { ...db[table][idx], ...row }
            : {
                id: row.id ?? crypto.randomUUID(),
                created_at: row.created_at ?? new Date().toISOString(),
                ...row,
              };
        if (idx >= 0) db[table][idx] = record;
        else db[table].push(record);
        return {
          select: (cols?: string) => {
            selectedCols = cols ?? null;
            if (table === "license_keys" && typeof cols === "string") {
              licenseKeySelectCalls.push(cols);
            }
            return {
              single: async () => ({ data: projectRow(record), error: null }),
            };
          },
          then: (onFulfilled: any, onRejected: any) =>
            Promise.resolve({ data: projectRow(record), error: null }).then(
              onFulfilled,
              onRejected
            ),
        };
      },
      maybeSingle() {
        wantSingle = true;
        return execute();
      },
      single() {
        wantSingle = true;
        return execute();
      },
      then(onFulfilled: any, onRejected: any) {
        return execute().then(onFulfilled, onRejected);
      },
    };
    return builder;
  }

  return {
    db,
    setFailAuditInsert(flag: boolean) {
      failAuditFlag = flag;
      if (!flag) {
        failRollbackAfterAuditFailure = false;
        failNextRollbackWrite = false;
      }
    },
    armFailNextRollbackAfterAuditError(flag: boolean) {
      failRollbackAfterAuditFailure = flag;
    },
    armDuplicateLicenseInsertOnce() {
      forceDuplicateLicenseInsertOnce = true;
    },
    armMissingCanonicalColumnsOnLicenseInsertOnce() {
      forceMissingCanonicalColumnsOnInsertOnce = true;
    },
    setAtomicRpcEnabled(flag: boolean) {
      atomicRpcEnabled = flag;
    },
    getLicenseKeySelectCalls() {
      return [...licenseKeySelectCalls];
    },
    clearLicenseKeySelectCalls() {
      licenseKeySelectCalls.length = 0;
    },
    from(table: string) {
      return makeQueryBuilder(table);
    },
    async rpc(fnName: string, args: Record<string, unknown>) {
      if (fnName !== "sa03_mutate_subscription_atomic" || !atomicRpcEnabled) {
        return {
          data: null,
          error: {
            code: "42883",
            message: `function public.${fnName} does not exist`,
          },
        };
      }

      const actorId = String(args.p_actor_user_id ?? "");
      const subId = String(args.p_subscription_id ?? "");
      const action = String(args.p_action ?? "").trim();
      const planArg =
        typeof args.p_plan === "string" && args.p_plan.trim()
          ? args.p_plan.trim()
          : null;
      const reasonArg =
        typeof args.p_reason === "string" && args.p_reason.trim()
          ? args.p_reason.trim()
          : null;
      const idempKey =
        typeof args.p_idempotency_key === "string"
          ? args.p_idempotency_key.trim()
          : "";

      const actor = db.profiles.find((p) => p.id === actorId);
      if (!actor || actor.role !== "super_admin" || actor.status !== "active") {
        return {
          data: {
            ok: false,
            statusCode: 403,
            code: "admin/unverified-actor-session",
            error: "Forbidden: Verified active super_admin session required.",
          },
          error: null,
        };
      }

      const scope = `subscription_${action}`;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const requestHash = computeSubscriptionIdempotencyRequestHash({
        actorUserId: actorId,
        scope,
        resourceId: subId,
        action,
        plan: planArg,
        reason: reasonArg,
      });

      if (idempKey) {
        db.admin_idempotency_keys = db.admin_idempotency_keys.filter(
          (k) =>
            !(
              k.actor_user_id === actorId &&
              k.scope === scope &&
              k.resource_id === subId &&
              k.idempotency_key === idempKey &&
              Date.parse(String(k.expires_at ?? "")) <= nowMs
            )
        );
        const existingIdemp = db.admin_idempotency_keys.find(
          (k) =>
            k.actor_user_id === actorId &&
            k.scope === scope &&
            k.resource_id === subId &&
            k.idempotency_key === idempKey
        );
        if (existingIdemp) {
          if (existingIdemp.request_hash !== requestHash) {
            return {
              data: {
                ok: false,
                statusCode: 409,
                code: "commercial/idempotency-key-payload-mismatch",
                error:
                  "Conflit d'idempotence : cette clé a déjà été utilisée pour cette action et cette ressource avec des paramètres différents.",
              },
              error: null,
            };
          }
          return {
            data: {
              ok: true,
              statusCode: 200,
              idempotentReplay: true,
              subscription: { ...(existingIdemp.result_snapshot?.subscription ?? {}) },
            },
            error: null,
          };
        }
      }

      const subIdx = db.subscriptions.findIndex((s) => s.id === subId);
      if (subIdx === -1) {
        return {
          data: {
            ok: false,
            statusCode: 404,
            code: "commercial/subscription-not-found",
            error: "Abonnement introuvable.",
          },
          error: null,
        };
      }

      const sub = db.subscriptions[subIdx];
      const prevStatus = String(sub.status ?? "");
      const prevPlan = String(sub.plan ?? "");
      const prevCycle = String(sub.billing_cycle ?? "");
      const prevEnd = String(sub.current_period_end ?? "");

      if (prevStatus === "revoked") {
        return {
          data: {
            ok: false,
            statusCode: 409,
            code: "commercial/subscription-revoked-terminal",
            error: "Un abonnement révoqué est terminal.",
          },
          error: null,
        };
      }

      const hasEntitlement = (requiredPlan: string) => {
        const pay = db.payments.some(
          (p) =>
            p.user_id === sub.user_id &&
            p.status === "completed" &&
            (!p.subscription_id || p.subscription_id === sub.id) &&
            p.plan === requiredPlan
        );
        const lic =
          sub.license_key_id &&
          db.license_keys.some(
            (lk) =>
              lk.id === sub.license_key_id &&
              lk.status === "active" &&
              Date.parse(String(lk.expires_at ?? "")) > nowMs &&
              lk.plan === requiredPlan
          );
        return Boolean(pay || lic);
      };

      const nextSub: Record<string, unknown> = { ...sub, updated_at: nowIso };
      let eventType = "";
      let severity = "warning";

      if (action === "suspend") {
        if (!isAllowedSubscriptionStatusTransition(prevStatus, "suspended")) {
          return {
            data: {
              ok: false,
              statusCode: 409,
              code: "commercial/invalid-subscription-transition",
              error: "Transition suspend interdite.",
            },
            error: null,
          };
        }
        nextSub.status = "suspended";
        eventType = "commercial_subscription_suspended";
      } else if (action === "cancel") {
        if (!isAllowedSubscriptionStatusTransition(prevStatus, "canceled")) {
          return {
            data: {
              ok: false,
              statusCode: 409,
              code: "commercial/invalid-subscription-transition",
              error: "Transition cancel interdite.",
            },
            error: null,
          };
        }
        nextSub.status = "canceled";
        nextSub.canceled_at = nowIso;
        eventType = "commercial_subscription_canceled";
      } else if (action === "expire") {
        if (!isAllowedSubscriptionStatusTransition(prevStatus, "expired")) {
          return {
            data: {
              ok: false,
              statusCode: 409,
              code: "commercial/invalid-subscription-transition",
              error: "Transition expire interdite.",
            },
            error: null,
          };
        }
        if (prevCycle === "lifetime" || (prevEnd && Date.parse(prevEnd) > nowMs)) {
          return {
            data: {
              ok: false,
              statusCode: 409,
              code: "commercial/subscription-period-still-valid",
              error: "Échéance non atteinte.",
            },
            error: null,
          };
        }
        nextSub.status = "expired";
        eventType = "commercial_subscription_expired";
      } else if (action === "reactivate") {
        if (!isAllowedSubscriptionStatusTransition(prevStatus, "active")) {
          return {
            data: {
              ok: false,
              statusCode: 409,
              code: "commercial/invalid-subscription-transition",
              error: "Transition reactivate interdite.",
            },
            error: null,
          };
        }
        if (prevCycle !== "lifetime" && prevEnd && Date.parse(prevEnd) <= nowMs) {
          return {
            data: {
              ok: false,
              statusCode: 409,
              code: "commercial/invalid-subscription-transition",
              error: "Période déjà échue.",
            },
            error: null,
          };
        }
        if (!hasEntitlement(prevPlan)) {
          return {
            data: {
              ok: false,
              statusCode: 409,
              code: "commercial/confirmed-payment-required",
              error: "Paiement confirmé ou licence active requis.",
            },
            error: null,
          };
        }
        nextSub.status = "active";
        nextSub.canceled_at = null;
        eventType = "commercial_subscription_reactivated";
        severity = "info";
      } else if (action === "renew") {
        if (prevCycle === "lifetime" || !["active", "past_due", "expired"].includes(prevStatus)) {
          return {
            data: {
              ok: false,
              statusCode: 409,
              code: "commercial/invalid-subscription-transition",
              error: "Renouvellement interdit.",
            },
            error: null,
          };
        }
        if (!hasEntitlement(prevPlan)) {
          return {
            data: {
              ok: false,
              statusCode: 409,
              code: "commercial/confirmed-payment-required",
              error: "Paiement confirmé ou licence active requis.",
            },
            error: null,
          };
        }
        const baseStart = prevEnd && Date.parse(prevEnd) > nowMs ? prevEnd : nowIso;
        nextSub.status = "active";
        nextSub.current_period_start = baseStart;
        nextSub.current_period_end = computeNextRenewalPeriodEnd(baseStart, prevCycle);
        nextSub.canceled_at = null;
        eventType = "commercial_subscription_renewed";
        severity = "info";
      } else if (action === "change_plan") {
        const nextPlan = planArg ?? "";
        const ranks: Record<string, number> = { basic: 1, pro: 2, team: 3, enterprise: 4 };
        if (!ranks[nextPlan]) {
          return {
            data: { ok: false, statusCode: 400, code: "commercial/invalid-plan", error: "Plan invalide." },
            error: null,
          };
        }
        if (nextPlan === prevPlan) {
          return {
            data: { ok: false, statusCode: 400, code: "commercial/plan-unchanged", error: "Plan inchangé." },
            error: null,
          };
        }
        if (prevStatus === "expired") {
          return {
            data: { ok: false, statusCode: 409, code: "commercial/invalid-subscription-transition", error: "Abonnement expiré." },
            error: null,
          };
        }
        if (ranks[nextPlan] > (ranks[prevPlan] ?? 0) && !hasEntitlement(nextPlan)) {
          return {
            data: {
              ok: false,
              statusCode: 409,
              code: "commercial/confirmed-payment-required",
              error: "Montée en gamme refusée sans paiement confirmé.",
            },
            error: null,
          };
        }
        nextSub.plan = nextPlan;
        eventType = "commercial_subscription_plan_changed";
      }

      if (failAuditFlag) {
        return {
          data: null,
          error: { message: "simulated audit_logs failure inside sa03_mutate_subscription_atomic" },
        };
      }

      db.subscriptions[subIdx] = nextSub;
      if (idempKey) {
        db.admin_idempotency_keys.push({
          id: crypto.randomUUID(),
          scope,
          resource_id: subId,
          idempotency_key: idempKey,
          actor_user_id: actorId,
          request_hash: requestHash,
          outcome: "completed",
          result_snapshot: {
            subscription: { ...nextSub },
            status: nextSub.status,
            plan: nextSub.plan,
            currentPeriodEnd: nextSub.current_period_end,
          },
          created_at: nowIso,
          expires_at: new Date(nowMs + 30 * 86_400_000).toISOString(),
        });
      }
      db.audit_logs.push({
        id: crypto.randomUUID(),
        actor_user_id: actorId,
        target_user_id: sub.user_id,
        event_type: eventType,
        resource_type: "subscriptions",
        resource_id: subId,
        severity,
        metadata: {
          action,
          previousStatus: prevStatus,
          newStatus: nextSub.status,
          previousPlan: prevPlan,
          newPlan: nextSub.plan,
          previousPeriodEnd: prevEnd,
          newPeriodEnd: nextSub.current_period_end,
          ...(idempKey ? { idempotencyKey: idempKey, requestHash } : {}),
          ...(reasonArg ? { reason: reasonArg } : {}),
        },
        created_at: nowIso,
      });

      return {
        data: {
          ok: true,
          statusCode: 200,
          idempotentReplay: false,
          subscription: { ...nextSub },
        },
        error: null,
      };
    },
  };
}

// ============================================================================
// SECTION A — TESTS UNITAIRES, UI REACT SSR, I18N EN/FR & ISOLATION NAVIGATEUR
// ============================================================================

describe("SA-03 — A. Contrats commerciaux, CSPRNG, UI React SSR (4 sections) & i18n EN/FR", () => {
  it("A1. valide les 9 sections opérationnelles (dont 4 SA-03), les transitions métier et la génération CSPRNG de clés", () => {
    expect(SA03_OPERATIONAL_SECTION_IDS).toEqual([
      "overview",
      "users_accounts",
      "login_journal",
      "payments",
      "subscriptions",
      "license_keys",
      "commercial_visits",
      "subscriber_usage",
      "audit_logs",
    ]);
    expect(SA03_PENDING_DEVELOPMENT_SECTION_IDS).toEqual([
      "country_restrictions",
      "feedback",
      "sanity_cms",
      "clarity",
      "settings",
    ]);

    // Machine à états abonnements
    expect(isAllowedSubscriptionStatusTransition("pending_activation", "active")).toBe(true);
    expect(isAllowedSubscriptionStatusTransition("active", "suspended")).toBe(true);
    expect(isAllowedSubscriptionStatusTransition("suspended", "active")).toBe(true);
    expect(isAllowedSubscriptionStatusTransition("expired", "active")).toBe(false);
    expect(isAllowedSubscriptionStatusTransition("revoked", "active")).toBe(false);
    expect(isAllowedSubscriptionStatusTransition("revoked", "suspended")).toBe(false);

    // Machine à états clés de licence
    expect(isAllowedLicenseKeyStatusTransition("generated", "revoked")).toBe(true);
    expect(isAllowedLicenseKeyStatusTransition("active", "expired")).toBe(true);
    expect(isAllowedLicenseKeyStatusTransition("revoked", "active")).toBe(false);
    expect(isAllowedLicenseKeyStatusTransition("expired", "active")).toBe(false);

    // CSPRNG (128 bits) + hash + masquage sans exposition hash
    const generated = new Set<string>();
    for (let i = 0; i < 30; i++) {
      const code = generateCryptographicLicenseCode("pro");
      expect(code).toMatch(/^PDI-PRO-[0-9A-F]{4}(?:-[0-9A-F]{4}){7}$/);
      generated.add(code);
      const masked = maskLicenseCodeForDisplay(code);
      expect(masked).toContain("****");
      expect(masked).not.toBe(code);
      const storedHash = toHashedLicenseStorageCode(code);
      expect(isHashedLicenseStorageCode(storedHash)).toBe(true);
      expect(maskStoredLicenseCodeForDisplay(storedHash, "pro", "12345678-1234-4123-8123-12345678abcd")).toBe(
        "PDI-PRO-****-****-ABCD"
      );
      expect(hashLicenseCodeSha256(code)).toHaveLength(64);
    }
    expect(generated.size).toBe(30);
  });

  it("A2. vérifie la parité EN/FR de toutes les clés SA-03 et le rendu UI SSR des états vide, chargement, erreur et données réelles", () => {
    const enKeys = Object.keys(SUPER_ADMIN_TRANSLATIONS_EN) as Array<
      keyof typeof SUPER_ADMIN_TRANSLATIONS_EN
    >;
    for (const k of enKeys) {
      expect(typeof SUPER_ADMIN_TRANSLATIONS_FR[k]).toBe("string");
      expect(SUPER_ADMIN_TRANSLATIONS_FR[k].trim().length).toBeGreaterThan(0);
    }

    expect(tAdmin("en", "section.sa03Badge")).toBe("SA-03");
    expect(tAdmin("fr", "payments.title")).toContain("Transactions");

    // États vides explicites sans faux KPIs
    const emptyPaymentsHtml = renderToStaticMarkup(
      React.createElement(Sa03PaymentsSection, {
        locale: "en",
        initialData: {
          hasData: false,
          items: [],
          total: 0,
          page: 1,
          pageSize: 20,
          totalPages: 1,
          aggregations: null,
          capabilities: {
            refundSupported: false,
            manualConfirmSupported: false,
            slickPayWebhookActive: false,
          },
        },
      })
    );
    expect(emptyPaymentsHtml).toContain('data-testid="sa03-payments-empty"');
    expect(emptyPaymentsHtml).toContain('data-testid="sa03-payments-unavailable-notice"');
    expect(emptyPaymentsHtml).not.toContain('data-testid="sa03-payments-kpis"');

    const emptySubsHtml = renderToStaticMarkup(
      React.createElement(Sa03SubscriptionsSection, {
        locale: "fr",
        initialData: {
          hasData: false,
          items: [],
          total: 0,
          page: 1,
          pageSize: 20,
          totalPages: 1,
        },
      })
    );
    expect(emptySubsHtml).toContain('data-testid="sa03-subscriptions-empty"');

    const emptyLicensesHtml = renderToStaticMarkup(
      React.createElement(Sa03LicenseKeysSection, {
        locale: "en",
        initialData: {
          hasData: false,
          items: [],
          total: 0,
          page: 1,
          pageSize: 20,
          totalPages: 1,
        },
      })
    );
    expect(emptyLicensesHtml).toContain('data-testid="sa03-licenses-empty"');

    const emptyVisitsHtml = renderToStaticMarkup(
      React.createElement(Sa03CommercialVisitsSection, {
        locale: "en",
        initialData: {
          hasData: false,
          items: [],
          total: 0,
          page: 1,
          pageSize: 20,
          totalPages: 1,
          aggregations: null,
        },
      })
    );
    expect(emptyVisitsHtml).toContain('data-testid="sa03-visits-empty"');
    expect(emptyVisitsHtml).not.toContain('data-testid="sa03-visits-kpis"');

    // États loading et erreur explicite
    const loadingVisitsHtml = renderToStaticMarkup(
      React.createElement(Sa03CommercialVisitsSection, {
        locale: "en",
        initialLoading: true,
      })
    );
    expect(loadingVisitsHtml).toContain('data-testid="sa03-visits-loading"');

    const errorPaymentsHtml = renderToStaticMarkup(
      React.createElement(Sa03PaymentsSection, {
        locale: "fr",
        initialError: "Forbidden (403)",
      })
    );
    expect(errorPaymentsHtml).toContain('data-testid="sa03-payments-error"');
    expect(errorPaymentsHtml).toContain("Forbidden (403)");

    // Navigation panel affiche le badge operational_sa03 sur les 4 modules commerciaux
    const panelHtml = renderToStaticMarkup(
      React.createElement(PdiSupabaseSuperAdminPanelView, {
        state: {
          loading: false,
          overview: {
            generatedAt: "2026-12-04T10:00:00.000Z",
            verifiedSuperAdmin: {
              userId: SUPER_ADMIN_UUID,
              email: SUPER_ADMIN_EMAIL,
              emailConfirmedAt: "2026-11-20T08:00:00.000Z",
            },
            capabilities: ["admin.dashboard.read", "admin.commercial.manage"],
            counts: {
              profiles: 1,
              activeProfiles: 1,
              superAdmins: 1,
              projects: 0,
              licenseKeys: 0,
              auditLogs: 0,
            },
            profiles: [],
            recentAuditLogs: [],
          },
          error: null,
        },
        activeSection: "overview",
        locale: "en",
        onRefresh: () => {},
      })
    );
    expect(panelHtml).toContain('data-section-availability="operational_sa03"');
    expect(panelHtml).toContain("SA-03");
  });

  it("A3. garantit l'isolation stricte navigateur des modules SA-03 (zéro supabaseAdmin, zéro import serveur, zéro localStorage)", () => {
    const frontendFiles = [
      path.join(ROOT, "src/lib/supabaseSuperAdminSa03Api.ts"),
      path.join(ROOT, "src/pdi/superadmin/Sa03PaymentsSection.tsx"),
      path.join(ROOT, "src/pdi/superadmin/Sa03SubscriptionsSection.tsx"),
      path.join(ROOT, "src/pdi/superadmin/Sa03LicenseKeysSection.tsx"),
      path.join(ROOT, "src/pdi/superadmin/Sa03CommercialVisitsSection.tsx"),
    ];

    const secretPrefix = ["sb", "_secret_"].join("");
    const adminTokenRef = ["supabase", "Admin"].join("");

    for (const filePath of frontendFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      expect(content).not.toContain(adminTokenRef);
      expect(content).not.toContain("src/server");
      expect(content).not.toContain("localStorage");
      expect(content).not.toContain("SUPABASE_SECRET_KEY");
      expect(content).not.toContain("service_role");
      expect(content).not.toContain(secretPrefix);
    }
  });
});

// ============================================================================
// SECTION B — TESTS D'INTÉGRATION HTTP EXPRESS RÉELS (9 ENDPOINTS SA-03)
// ============================================================================

describe("SA-03 — B. Intégration HTTP Express : Autorisation, Paiements, Abonnements, Licences & Visites", () => {
  let baseUrl = "";
  let closeServer: (() => Promise<void>) | null = null;
  let mockClient: ReturnType<typeof createInMemorySupabaseSa03Client>;

  const superAdminToken = makeSupabaseJwt(SUPER_ADMIN_UUID, SUPER_ADMIN_EMAIL);
  const clientToken = makeSupabaseJwt(CLIENT_UUID, "client1@orthogonal.dz", {
    user_metadata: { role: "super_admin" },
    app_metadata: { role: "super_admin" },
  });
  const adminStaffToken = makeSupabaseJwt(ADMIN_STAFF_UUID, "staff@orthogonal.dz");
  const unconfirmedSaToken = makeSupabaseJwt(
    UNCONFIRMED_SA_UUID,
    "unconfirmed-sa@orthogonal.dz"
  );

  const syntheticLeakToken = [
    "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
    "eyJzdWIiOiJ0ZXN0In0",
    "secretSig",
  ].join(".");

  beforeAll(async () => {
    const now = Date.now();
    const pastIso = new Date(now - 5 * 86_400_000).toISOString();
    const futureIso = new Date(now + 20 * 86_400_000).toISOString();
    const veryFutureIso = new Date(now + 365 * 86_400_000).toISOString();

    mockClient = createInMemorySupabaseSa03Client({
      profiles: [
        {
          id: SUPER_ADMIN_UUID,
          email: SUPER_ADMIN_EMAIL,
          name: "Primary Super Admin",
          role: "super_admin",
          status: "active",
          account_type: "enterprise",
          subscription_plan: "lifetime",
          created_at: pastIso,
        },
        {
          id: CLIENT_UUID,
          email: "client1@orthogonal.dz",
          name: "Client One",
          company: "Sonatrach Piping",
          role: "client",
          status: "active",
          account_type: "pro",
          subscription_plan: "yearly",
          created_at: pastIso,
        },
        {
          id: CLIENT_TWO_UUID,
          email: "client2@orthogonal.dz",
          name: "Client Two",
          company: "EPC Engineering",
          role: "client",
          status: "active",
          account_type: "basic",
          subscription_plan: "monthly",
          created_at: pastIso,
        },
        {
          id: ADMIN_STAFF_UUID,
          email: "staff@orthogonal.dz",
          name: "Staff Admin",
          role: "admin",
          status: "active",
          account_type: "team",
          subscription_plan: "monthly",
          created_at: pastIso,
        },
      ],
      payments: [
        {
          id: PAY_COMPLETED_UUID,
          order_id: "ORD_PADDLE_1001",
          user_id: CLIENT_UUID,
          subscription_id: SUB_ACTIVE_UUID,
          legacy_firebase_uid: "fb_legacy_secret_uid_001",
          user_email: "client1@orthogonal.dz",
          user_name: "Client One",
          company: "Sonatrach Piping",
          country: "Algeria",
          country_code: "DZ",
          city: "Algiers",
          plan: "pro",
          billing_cycle: "yearly",
          amount: "499.00",
          currency: "EUR",
          provider: "paddle",
          status: "completed",
          association_status: "associated",
          provider_transaction_id: "txn_paddle_001",
          last_event_id: "evt_paddle_001",
          last_event_type: "transaction.completed",
          associated_at: pastIso,
          provider_metadata: {
            checkoutId: "chk_123",
            clientToken: "must_be_redacted_secret",
          },
          created_at: pastIso,
          updated_at: pastIso,
        },
        {
          id: PAY_PENDING_UUID,
          order_id: "ORD_SLICKPAY_2001",
          user_id: CLIENT_TWO_UUID,
          subscription_id: SUB_PENDING_FREE_UUID,
          user_email: "client2@orthogonal.dz",
          user_name: "Client Two",
          plan: "basic",
          billing_cycle: "monthly",
          amount: "9500.00",
          currency: "DZD",
          provider: "slickpay_baridimob",
          status: "pending",
          association_status: "unassociated",
          created_at: pastIso,
          updated_at: pastIso,
        },
        {
          id: PAY_FAILED_UUID,
          order_id: "ORD_PADDLE_1002",
          user_id: CLIENT_TWO_UUID,
          subscription_id: SUB_PAST_PERIOD_UUID,
          user_email: "client2@orthogonal.dz",
          user_name: "Client Two",
          plan: "basic",
          billing_cycle: "monthly",
          amount: "49.00",
          currency: "USD",
          provider: "paddle",
          status: "failed",
          association_status: "associated",
          created_at: pastIso,
          updated_at: pastIso,
        },
      ],
      payment_webhook_events: [
        {
          document_id: "paddle__evt_paddle_001",
          provider: "paddle",
          event_id: "evt_paddle_001",
          event_type: "transaction.completed",
          status: "completed",
          attempt_count: 1,
          lease_token: "TOP_SECRET_LEASE_TOKEN_DO_NOT_EXPOSE",
          lease_expires_at: futureIso,
          completed_at: pastIso,
          last_error_code: null,
          created_at: pastIso,
          updated_at: pastIso,
        },
      ],
      subscriptions: [
        {
          id: SUB_ACTIVE_UUID,
          user_id: CLIENT_UUID,
          plan: "pro",
          billing_cycle: "yearly",
          status: "active",
          provider: "paddle",
          provider_subscription_id: "sub_paddle_001",
          license_key_id: null,
          current_period_start: pastIso,
          current_period_end: futureIso,
          canceled_at: null,
          created_at: pastIso,
          updated_at: pastIso,
        },
        {
          id: SUB_PENDING_FREE_UUID,
          user_id: CLIENT_TWO_UUID,
          plan: "basic",
          billing_cycle: "monthly",
          status: "pending_activation",
          provider: "slickpay_baridimob",
          provider_subscription_id: null,
          license_key_id: null,
          current_period_start: pastIso,
          current_period_end: futureIso,
          canceled_at: null,
          created_at: pastIso,
          updated_at: pastIso,
        },
        {
          id: SUB_PAST_PERIOD_UUID,
          user_id: CLIENT_TWO_UUID,
          plan: "basic",
          billing_cycle: "monthly",
          status: "past_due",
          provider: "paddle",
          provider_subscription_id: "sub_paddle_002",
          license_key_id: null,
          current_period_start: new Date(now - 35 * 86_400_000).toISOString(),
          current_period_end: pastIso,
          canceled_at: null,
          created_at: pastIso,
          updated_at: pastIso,
        },
        {
          id: SUB_REVOKED_UUID,
          user_id: CLIENT_TWO_UUID,
          plan: "basic",
          billing_cycle: "monthly",
          status: "revoked",
          provider: "manual_admin",
          provider_subscription_id: null,
          license_key_id: null,
          current_period_start: pastIso,
          current_period_end: futureIso,
          canceled_at: pastIso,
          created_at: pastIso,
          updated_at: pastIso,
        },
      ],
      license_keys: [
        {
          id: LIC_GENERATED_UUID,
          code: "PDI-PRO-AABB-CCDD-EEFF-1122",
          type: "PRO_YEAR",
          plan: "pro",
          status: "generated",
          assigned_to_email: null,
          assigned_user_id: null,
          activated_by_email: null,
          activated_by_user_id: null,
          activated_at: null,
          expires_at: veryFutureIso,
          max_users: 1,
          created_at: pastIso,
          updated_at: pastIso,
        },
        {
          id: LIC_ACTIVE_UUID,
          code: "PDI-TEAM-9988-7766-5544-3322",
          type: "TEAM_YEAR",
          plan: "team",
          status: "active",
          assigned_to_email: "client1@orthogonal.dz",
          assigned_user_id: CLIENT_UUID,
          activated_by_email: "client1@orthogonal.dz",
          activated_by_user_id: CLIENT_UUID,
          activated_at: pastIso,
          expires_at: veryFutureIso,
          max_users: 5,
          created_at: pastIso,
          updated_at: pastIso,
        },
      ],
      commercial_visits: [
        {
          id: "dddddddd-1111-4111-8111-ddddddddddd1",
          visitor_user_id: CLIENT_UUID,
          visitor_email: "client1@orthogonal.dz",
          country: "Algeria",
          country_code: "DZ",
          city: "Oran",
          source: "linkedin",
          page_path: "/pricing",
          user_agent: `Mozilla/5.0 ${syntheticLeakToken}`,
          created_at: pastIso,
        },
        {
          id: "dddddddd-2222-4222-8222-ddddddddddd2",
          visitor_user_id: null,
          visitor_email: "prospect@epc.eu",
          country: "France",
          country_code: "FR",
          city: "Lyon",
          source: "direct",
          page_path: "/enterprise",
          user_agent: "Chrome/130.0",
          created_at: new Date(now - 2 * 86_400_000).toISOString(),
        },
      ],
    });

    const gateway: SupabaseServerAuthGateway = {
      async verifyAccessTokenAndGetUser(token: string) {
        if (token === superAdminToken) {
          return {
            id: SUPER_ADMIN_UUID,
            email: SUPER_ADMIN_EMAIL,
            email_confirmed_at: "2026-11-20T08:00:00.000Z",
          };
        }
        if (token === clientToken) {
          return {
            id: CLIENT_UUID,
            email: "client1@orthogonal.dz",
            email_confirmed_at: "2026-11-20T08:00:00.000Z",
          };
        }
        if (token === adminStaffToken) {
          return {
            id: ADMIN_STAFF_UUID,
            email: "staff@orthogonal.dz",
            email_confirmed_at: "2026-11-20T08:00:00.000Z",
          };
        }
        if (token === unconfirmedSaToken) {
          return {
            id: UNCONFIRMED_SA_UUID,
            email: "unconfirmed-sa@orthogonal.dz",
            email_confirmed_at: null,
          };
        }
        return null;
      },
      async findProfileByUserId(userId: string) {
        const found = mockClient.db.profiles.find((p) => p.id === userId);
        if (found) return found as any;
        if (userId === UNCONFIRMED_SA_UUID) {
          return {
            id: UNCONFIRMED_SA_UUID,
            email: "unconfirmed-sa@orthogonal.dz",
            name: "Unconfirmed SA",
            role: "super_admin",
            status: "active",
            account_type: "enterprise",
            subscription_plan: "monthly",
          };
        }
        return null;
      },
    };

    const sa03Service = createSupabaseSuperAdminSa03Service(mockClient as any);
    const started = await startServer({
      host: "127.0.0.1",
      port: 0,
      attachFrontend: false,
      env: {
        NODE_ENV: "test",
        SUPABASE_URL: TEST_SUPABASE_URL,
      },
      dependencies: {
        supabaseAuthGateway: gateway,
        supabaseAdminClient: mockClient as any,
        supabaseAdminSa03Service: sa03Service,
      },
    });

    baseUrl = `http://127.0.0.1:${started.port}`;
    closeServer = started.close;
  });

  afterAll(async () => {
    if (closeServer) {
      await closeServer();
    }
  });

  it("B1. refuse 401/403 sur les 9 endpoints SA-03 pour anonyme, client usurpant les metadata, admin non super_admin et super_admin non confirmé", async () => {
    const routes: Array<{ method: "GET" | "POST"; path: string; body?: unknown }> = [
      { method: "GET", path: "/api/admin/supabase/commercial/payments" },
      {
        method: "GET",
        path: `/api/admin/supabase/commercial/payments/${PAY_COMPLETED_UUID}`,
      },
      { method: "GET", path: "/api/admin/supabase/commercial/subscriptions" },
      {
        method: "GET",
        path: `/api/admin/supabase/commercial/subscriptions/${SUB_ACTIVE_UUID}`,
      },
      {
        method: "POST",
        path: `/api/admin/supabase/commercial/subscriptions/${SUB_ACTIVE_UUID}/action`,
        body: { action: "suspend" },
      },
      { method: "GET", path: "/api/admin/supabase/commercial/license-keys" },
      {
        method: "POST",
        path: "/api/admin/supabase/commercial/license-keys",
        body: {
          plan: "pro",
          type: "PRO_YEAR",
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
      },
      {
        method: "POST",
        path: `/api/admin/supabase/commercial/license-keys/${LIC_GENERATED_UUID}/action`,
        body: { action: "revoke" },
      },
      { method: "GET", path: "/api/admin/supabase/commercial/visits" },
    ];

    for (const r of routes) {
      const anonRes = await fetch(`${baseUrl}${r.path}`, {
        method: r.method,
        headers: r.body ? { "Content-Type": "application/json" } : undefined,
        body: r.body ? JSON.stringify(r.body) : undefined,
      });
      expect(anonRes.status).toBe(401);

      for (const badToken of [clientToken, adminStaffToken, unconfirmedSaToken]) {
        const res = await fetch(`${baseUrl}${r.path}`, {
          method: r.method,
          headers: {
            Authorization: `Bearer ${badToken}`,
            ...(r.body ? { "Content-Type": "application/json" } : {}),
          },
          body: r.body ? JSON.stringify(r.body) : undefined,
        });
        expect(res.status).toBe(403);
      }
    }

    // Rejet d'usurpation acteur côté client (tous alias body/header sur les 3 routes SA-03 de mutation)
    const spoofAttempts: Array<{
      path: string;
      headers?: Record<string, string>;
      body: Record<string, unknown>;
    }> = [
      {
        path: `/api/admin/supabase/commercial/subscriptions/${SUB_ACTIVE_UUID}/action`,
        body: { action: "suspend", actorUserId: CLIENT_UUID },
      },
      {
        path: `/api/admin/supabase/commercial/subscriptions/${SUB_ACTIVE_UUID}/action`,
        body: { action: "suspend", actorId: 12345 },
      },
      {
        path: `/api/admin/supabase/commercial/subscriptions/${SUB_ACTIVE_UUID}/action`,
        headers: { "x-actor-id": CLIENT_UUID },
        body: { action: "suspend" },
      },
      {
        path: "/api/admin/supabase/commercial/license-keys",
        body: {
          plan: "pro",
          type: "SPOOF_CHK",
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          actor_id: CLIENT_UUID,
        },
      },
      {
        path: `/api/admin/supabase/commercial/license-keys/${LIC_GENERATED_UUID}/action`,
        headers: { "x-pdi-actor-id": CLIENT_UUID },
        body: { action: "revoke" },
      },
    ];

    for (const attempt of spoofAttempts) {
      const overrideRes = await fetch(`${baseUrl}${attempt.path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
          ...(attempt.headers ?? {}),
        },
        body: JSON.stringify(attempt.body),
      });
      expect(overrideRes.status).toBe(403);
      const overrideJson = await overrideRes.json();
      expect([
        "admin/forbidden-permission-bypass",
        "admin/forbidden-client-actor-override",
      ]).toContain(overrideJson.code);
    }
  });

  it("B2. supervise les paiements et webhooks sans exposer lease_token, legacy_firebase_uid ni remboursement/confirmation fictifs", async () => {
    const listRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/payments?provider=paddle`,
      {
        headers: { Authorization: `Bearer ${superAdminToken}` },
      }
    );
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("cache-control")).toBe("no-store");
    const listJson = await listRes.json();
    expect(listJson.ok).toBe(true);
    expect(listJson.hasData).toBe(true);
    expect(listJson.total).toBe(2);
    expect(listJson.capabilities).toEqual({
      refundSupported: false,
      manualConfirmSupported: false,
      slickPayWebhookActive: false,
    });
    expect(JSON.stringify(listJson)).not.toContain("fb_legacy_secret_uid_001");
    expect(JSON.stringify(listJson)).not.toContain("must_be_redacted_secret");

    const detailRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/payments/${PAY_COMPLETED_UUID}`,
      {
        headers: { Authorization: `Bearer ${superAdminToken}` },
      }
    );
    expect(detailRes.status).toBe(200);
    const detailJson = await detailRes.json();
    expect(detailJson.payment.orderId).toBe("ORD_PADDLE_1001");
    expect(detailJson.subscription.id).toBe(SUB_ACTIVE_UUID);
    expect(detailJson.webhookEvents).toHaveLength(1);
    expect(detailJson.webhookEvents[0].eventId).toBe("evt_paddle_001");
    expect(JSON.stringify(detailJson)).not.toContain(
      "TOP_SECRET_LEASE_TOKEN_DO_NOT_EXPOSE"
    );
    expect(detailJson.webhookEvents[0].leaseToken).toBeUndefined();
  });

  it("B3. applique les garde-fous d'abonnements : blocage activation sans paiement confirmé, renouvellement idempotent, expiration réelle, rollback audit, rôle intact", async () => {
    // 1. Activation gratuite interdite (pending_activation avec paiement pending uniquement)
    const freeActivateRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/subscriptions/${SUB_PENDING_FREE_UUID}/action`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "reactivate" }),
      }
    );
    expect(freeActivateRes.status).toBe(409);
    const freeJson = await freeActivateRes.json();
    expect(freeJson.code).toBe("commercial/confirmed-payment-required");

    // 2. Montée en gamme (basic -> enterprise) bloquée sans paiement confirmé enterprise
    const freeUpgradeRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/subscriptions/${SUB_PENDING_FREE_UUID}/action`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "change_plan", plan: "enterprise" }),
      }
    );
    expect(freeUpgradeRes.status).toBe(409);
    expect((await freeUpgradeRes.json()).code).toBe(
      "commercial/confirmed-payment-required"
    );

    // 3. Expiration bloquée si la date d'échéance est dans le futur
    const prematureExpireRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/subscriptions/${SUB_ACTIVE_UUID}/action`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "expire" }),
      }
    );
    expect(prematureExpireRes.status).toBe(409);
    expect((await prematureExpireRes.json()).code).toBe(
      "commercial/subscription-period-still-valid"
    );

    // 4. Expiration autorisée si current_period_end <= now
    const realExpireRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/subscriptions/${SUB_PAST_PERIOD_UUID}/action`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "expire", reason: "Period elapsed" }),
      }
    );
    expect(realExpireRes.status).toBe(200);
    expect((await realExpireRes.json()).subscription.status).toBe("expired");

    // 5. Abonnement révoqué reste terminal
    const revokedRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/subscriptions/${SUB_REVOKED_UUID}/action`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "suspend" }),
      }
    );
    expect(revokedRes.status).toBe(409);
    expect((await revokedRes.json()).code).toBe(
      "commercial/subscription-revoked-terminal"
    );

    // 6. Renouvellement idempotent sur SUB_ACTIVE_UUID (paiement completed vérifié)
    const beforePeriodEnd = mockClient.db.subscriptions.find(
      (s) => s.id === SUB_ACTIVE_UUID
    )?.current_period_end;
    const idempKey = "renew_sa03_test_key_001";

    const renew1 = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/subscriptions/${SUB_ACTIVE_UUID}/action`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "renew", idempotencyKey: idempKey }),
      }
    );
    expect(renew1.status).toBe(200);
    const renew1Json = await renew1.json();
    expect(renew1Json.idempotentReplay).toBe(false);
    const afterFirstPeriodEnd = renew1Json.subscription.currentPeriodEnd;
    expect(Date.parse(afterFirstPeriodEnd)).toBeGreaterThan(
      Date.parse(beforePeriodEnd)
    );

    const renew2 = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/subscriptions/${SUB_ACTIVE_UUID}/action`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "renew", idempotencyKey: idempKey }),
      }
    );
    expect(renew2.status).toBe(200);
    const renew2Json = await renew2.json();
    expect(renew2Json.idempotentReplay).toBe(true);
    expect(renew2Json.subscription.currentPeriodEnd).toBe(afterFirstPeriodEnd);

    // 7. Rollback compensatoire si public.audit_logs échoue
    mockClient.setFailAuditInsert(true);
    const auditFailRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/subscriptions/${SUB_ACTIVE_UUID}/action`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "suspend" }),
      }
    );
    expect(auditFailRes.status).toBe(503);
    expect((await auditFailRes.json()).code).toBe("admin/audit-write-failed");
    mockClient.setFailAuditInsert(false);
    // Vérifie rollback effectif -> toujours active
    expect(
      mockClient.db.subscriptions.find((s) => s.id === SUB_ACTIVE_UUID)?.status
    ).toBe("active");

    // 8. Identité & rôle profils strictement intacts
    expect(
      mockClient.db.profiles.find((p) => p.id === SUPER_ADMIN_UUID)?.role
    ).toBe("super_admin");
    expect(
      mockClient.db.profiles.find((p) => p.id === CLIENT_UUID)?.role
    ).toBe("client");
    expect(
      mockClient.db.profiles.find((p) => p.id === CLIENT_TWO_UUID)?.role
    ).toBe("client");
  });

  it("B4. gère les clés de licence (stockage hashé uniquement, émission unique, zéro exposition hash/plaintext, attribution, révocation, rollback)", async () => {
    const futureExpiry = new Date(Date.now() + 90 * 86_400_000).toISOString();
    const createRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/license-keys`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          plan: "pro",
          type: "PRO_YEAR",
          expiresAt: futureExpiry,
          maxUsers: 2,
          assignedToEmail: "client1@orthogonal.dz",
        }),
      }
    );
    expect(createRes.status).toBe(201);
    const createJson = await createRes.json();
    expect(createJson.issuedCode).toMatch(/^PDI-PRO-[0-9A-F]{4}(?:-[0-9A-F]{4}){7}$/);
    expect(createJson.licenseKey.codeMasked).toContain("****");
    expect((createJson.licenseKey as Record<string, unknown>).codeHashPrefix).toBeUndefined();
    expect(createJson.licenseKey.assignedUserId).toBe(CLIENT_UUID);

    // La base stocke les 3 champs canoniques : code (SHA256:<HEX>), code_hash (64 hex minuscules) et code_masked
    const persistedRow = mockClient.db.license_keys.find(
      (k) => k.id === createJson.licenseKey.id
    );
    expect(persistedRow).toBeDefined();
    expect(persistedRow?.code).toBe(toHashedLicenseStorageCode(createJson.issuedCode));
    expect(persistedRow?.code_hash).toBe(hashLicenseCodeSha256(createJson.issuedCode));
    expect(persistedRow?.code_masked).toBe(createJson.licenseKey.codeMasked);
    expect(persistedRow?.code).not.toContain(createJson.issuedCode);

    // L'audit ne contient JAMAIS ni la clé en clair ni son empreinte brute
    const latestAudit =
      mockClient.db.audit_logs[mockClient.db.audit_logs.length - 1];
    expect(latestAudit.event_type).toBe("commercial_license_key_generated");
    expect(JSON.stringify(latestAudit)).not.toContain(createJson.issuedCode);
    expect(JSON.stringify(latestAudit)).not.toContain(
      hashLicenseCodeSha256(createJson.issuedCode)
    );
    expect(latestAudit.metadata.keyStoredHashed).toBe(true);
    expect(latestAudit.metadata.canonicalHashStored).toBe(true);
    expect(latestAudit.metadata.hashAlgorithm).toBe("sha256");

    // La liste masque les codes complets et n'expose aucun hash ; la projection SQL exclut code et code_hash
    mockClient.clearLicenseKeySelectCalls();
    const listRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/license-keys`,
      {
        headers: { Authorization: `Bearer ${superAdminToken}` },
      }
    );
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(mockClient.getLicenseKeySelectCalls()).toEqual([
      LICENSE_KEYS_ADMIN_SAFE_PROJECTION,
    ]);
    expect(JSON.stringify(listJson)).not.toContain(createJson.issuedCode);
    expect(JSON.stringify(listJson)).not.toContain(
      hashLicenseCodeSha256(createJson.issuedCode)
    );
    expect(JSON.stringify(listJson)).not.toContain("codeHashPrefix");

    // Recherche exacte par le code complet via comparaison d'empreinte serveur (code_hash)
    const searchByCodeRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/license-keys?search=${encodeURIComponent(createJson.issuedCode)}`,
      {
        headers: { Authorization: `Bearer ${superAdminToken}` },
      }
    );
    expect(searchByCodeRes.status).toBe(200);
    const searchByCodeJson = await searchByCodeRes.json();
    expect(searchByCodeJson.items.some((k: any) => k.id === createJson.licenseKey.id)).toBe(true);
    expect(JSON.stringify(searchByCodeJson)).not.toContain(createJson.issuedCode);

    // Anti-hash-oracle : rechercher une empreinte SHA-256 brute ne retourne pas la clé
    const searchByHashRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/license-keys?search=${encodeURIComponent(hashLicenseCodeSha256(createJson.issuedCode))}`,
      {
        headers: { Authorization: `Bearer ${superAdminToken}` },
      }
    );
    expect(searchByHashRes.status).toBe(200);
    expect((await searchByHashRes.json()).items).toHaveLength(0);

    // Attribution + Révocation sur LIC_GENERATED_UUID
    const assignRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/license-keys/${LIC_GENERATED_UUID}/action`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "assign",
          assignedToEmail: "client2@orthogonal.dz",
        }),
      }
    );
    expect(assignRes.status).toBe(200);
    expect((await assignRes.json()).licenseKey.assignedUserId).toBe(
      CLIENT_TWO_UUID
    );

    const revokeRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/license-keys/${LIC_GENERATED_UUID}/action`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "revoke", reason: "Compromised" }),
      }
    );
    expect(revokeRes.status).toBe(200);
    expect((await revokeRes.json()).licenseKey.status).toBe("revoked");

    // Tentative de réattribution d'une clé révoquée -> 409
    const reuseRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/license-keys/${LIC_GENERATED_UUID}/action`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "assign",
          assignedToEmail: "client1@orthogonal.dz",
        }),
      }
    );
    expect(reuseRes.status).toBe(409);
    expect((await reuseRes.json()).code).toBe("commercial/license-terminal-state");

    // Rollback création si audit échoue
    const countBefore = mockClient.db.license_keys.length;
    mockClient.setFailAuditInsert(true);
    const failCreate = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/license-keys`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          plan: "basic",
          type: "TRIAL_7",
          expiresAt: futureExpiry,
        }),
      }
    );
    expect(failCreate.status).toBe(503);
    expect(mockClient.db.license_keys.length).toBe(countBefore);
    mockClient.setFailAuditInsert(false);
  });

  it("B5. consulte les visites commerciales avec filtres, assainissement user_agent et zéro fausse conversion ou KPI vide", async () => {
    const res = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/visits`,
      {
        headers: { Authorization: `Bearer ${superAdminToken}` },
      }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.hasData).toBe(true);
    expect(json.total).toBe(2);
    expect(json.aggregations.totalVisits).toBe(2);
    expect(json.aggregations.linkedProfileVisitsCount).toBe(1);
    expect(json.aggregations.distinctCountries).toBe(2);
    expect(JSON.stringify(json)).not.toContain("secretSig");

    // Filtre vide -> hasData: false, aggregations: null
    const emptyRes = await fetch(
      `${baseUrl}/api/admin/supabase/commercial/visits?countryCode=JP`,
      {
        headers: { Authorization: `Bearer ${superAdminToken}` },
      }
    );
    expect(emptyRes.status).toBe(200);
    const emptyJson = await emptyRes.json();
    expect(emptyJson.hasData).toBe(false);
    expect(emptyJson.items).toEqual([]);
    expect(emptyJson.aggregations).toBeNull();
  });
});

// ============================================================================
// SECTION C — SIMULATION SQL POSTGRESQL LOCALE PGLITE (RLS + SQL PROPOSÉ)
// ============================================================================

describe("SA-03 — C. Simulation SQL PostgreSQL locale PGlite (RLS MIG-02/MIG-06 & SQL optionnel)", () => {
  let db: PGlite;

  async function setSession(
    role: "anon" | "authenticated" | "service_role",
    uid: string | null
  ) {
    await db.query("SELECT set_config('request.jwt.claim.role', $1, false)", [role]);
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [
      uid ?? "",
    ]);
    if (role === "service_role") {
      await db.exec("RESET ROLE;");
    } else if (role === "authenticated") {
      await db.exec("SET ROLE authenticated;");
    } else {
      await db.exec("SET ROLE anon;");
    }
  }

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN BYPASSRLS;

      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (
        id uuid PRIMARY KEY,
        email text UNIQUE,
        email_confirmed_at timestamptz
      );
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'anon');
      $$;

      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE storage.buckets (
        id text PRIMARY KEY,
        name text NOT NULL,
        public boolean NOT NULL DEFAULT false,
        file_size_limit bigint,
        allowed_mime_types text[]
      );
      CREATE TABLE storage.objects (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        bucket_id text NOT NULL REFERENCES storage.buckets(id),
        name text NOT NULL,
        owner uuid,
        created_at timestamptz DEFAULT now()
      );
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
        SELECT string_to_array(name, '/');
      $$;

      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA storage TO authenticated, service_role;

      CREATE OR REPLACE FUNCTION public.rls_auto_enable()
      RETURNS event_trigger
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = pg_catalog
      AS $rls$
      DECLARE
        cmd record;
      BEGIN
        FOR cmd IN
          SELECT *
          FROM pg_event_trigger_ddl_commands()
          WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
            AND object_type IN ('table', 'partitioned table')
        LOOP
          IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') THEN
            BEGIN
              EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
            EXCEPTION
              WHEN OTHERS THEN NULL;
            END;
          END IF;
        END LOOP;
      END;
      $rls$;
      GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO PUBLIC, anon, authenticated;
      CREATE EVENT TRIGGER ensure_rls ON ddl_command_end EXECUTE FUNCTION public.rls_auto_enable();
    `);

    for (const rel of MIG06_MIGRATION_FILES) {
      const sql = fs.readFileSync(path.join(ROOT, rel), "utf8");
      await db.exec(sql);
    }

    await setSession("service_role", null);
    await db.exec(`
      INSERT INTO auth.users (id, email, email_confirmed_at)
      VALUES
        ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', now()),
        ('${CLIENT_UUID}', 'c1@pdi.dz', now()),
        ('${CLIENT_TWO_UUID}', 'c2@pdi.dz', now());

      INSERT INTO public.profiles (id, email, name, role, status, account_type, subscription_plan)
      VALUES
        ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', 'Super Admin', 'super_admin', 'active', 'enterprise', 'lifetime'),
        ('${CLIENT_UUID}', 'c1@pdi.dz', 'Client One', 'client', 'active', 'pro', 'yearly'),
        ('${CLIENT_TWO_UUID}', 'c2@pdi.dz', 'Client Two', 'client', 'active', 'basic', 'monthly');

      INSERT INTO public.license_keys (id, code, type, plan, status, assigned_user_id, assigned_to_email, expires_at)
      VALUES
        ('${LIC_GENERATED_UUID}', 'PDI-PRO-AAA1-BBB2-CCC3-DDD4', 'YEARLY', 'pro', 'active', '${CLIENT_UUID}', 'c1@pdi.dz', now() + interval '180 days'),
        ('${LIC_ACTIVE_UUID}', 'PDI-BAS-EEE5-FFF6-GGG7-HHH8', 'MONTHLY', 'basic', 'generated', '${CLIENT_TWO_UUID}', 'c2@pdi.dz', now() + interval '30 days');

      INSERT INTO public.subscriptions (id, user_id, plan, billing_cycle, status, provider, current_period_start, current_period_end)
      VALUES
        ('${SUB_ACTIVE_UUID}', '${CLIENT_UUID}', 'pro', 'yearly', 'active', 'paddle', now() - interval '1 day', now() + interval '300 days'),
        ('${SUB_PENDING_FREE_UUID}', '${CLIENT_TWO_UUID}', 'basic', 'monthly', 'pending_activation', 'slickpay_baridimob', now() - interval '1 day', now() + interval '29 days');

      INSERT INTO public.payments (id, order_id, user_id, subscription_id, user_email, plan, billing_cycle, amount, currency, provider, status)
      VALUES
        ('${PAY_COMPLETED_UUID}', 'ORD_PADDLE_RLS_1', '${CLIENT_UUID}', '${SUB_ACTIVE_UUID}', 'c1@pdi.dz', 'pro', 'yearly', 499.00, 'EUR', 'paddle', 'completed'),
        ('${PAY_PENDING_UUID}', 'ORD_SLICKPAY_RLS_2', '${CLIENT_TWO_UUID}', '${SUB_PENDING_FREE_UUID}', 'c2@pdi.dz', 'basic', 'monthly', 9500.00, 'DZD', 'slickpay_baridimob', 'pending');

      INSERT INTO public.payment_webhook_events (document_id, provider, event_id, event_type, status, lease_token)
      VALUES ('paddle__evt_rls_1', 'paddle', 'evt_rls_1', 'transaction.completed', 'completed', 'secret_lease_val');

      INSERT INTO public.commercial_visits (visitor_user_id, visitor_email, country, country_code, source, page_path)
      VALUES
        ('${CLIENT_UUID}', 'c1@pdi.dz', 'Algeria', 'DZ', 'linkedin', '/pricing'),
        (NULL, 'prospect@epc.eu', 'France', 'FR', 'direct', '/');
    `);
  }, 30_000);

  afterAll(async () => {
    await db?.close();
  });

  it("C1. isole strictement payments, payment_webhook_events, subscriptions, license_keys et commercial_visits entre client, anon et super_admin", async () => {
    await setSession("anon", null);
    await expect(db.query("SELECT id FROM public.payments")).rejects.toThrow(/permission denied/i);
    await expect(db.query("SELECT id FROM public.subscriptions")).rejects.toThrow(/permission denied/i);
    await expect(db.query("SELECT document_id FROM public.payment_webhook_events")).rejects.toThrow(/permission denied/i);
    await expect(db.query("SELECT id FROM public.commercial_visits")).rejects.toThrow(/permission denied/i);

    // Client 1 ne voit que ses propres paiements, abonnements et licences ; zéro accès aux webhooks ni aux visites commerciales
    await setSession("authenticated", CLIENT_UUID);
    const c1Payments = await db.query<{ id: string }>(
      "SELECT id FROM public.payments"
    );
    expect(c1Payments.rows.map((r) => r.id)).toEqual([PAY_COMPLETED_UUID]);

    const c1Subs = await db.query<{ id: string }>(
      "SELECT id FROM public.subscriptions"
    );
    expect(c1Subs.rows.map((r) => r.id)).toEqual([SUB_ACTIVE_UUID]);

    const c1Licenses = await db.query<{ id: string }>(
      "SELECT id FROM public.license_keys"
    );
    expect(c1Licenses.rows.map((r) => r.id)).toEqual([LIC_GENERATED_UUID]);

    const c1Webhooks = await db.query(
      "SELECT document_id FROM public.payment_webhook_events"
    );
    expect(c1Webhooks.rows).toHaveLength(0);

    const c1Visits = await db.query("SELECT id FROM public.commercial_visits");
    expect(c1Visits.rows).toHaveLength(0);

    // Super Admin lit toutes les tables commerciales
    await setSession("authenticated", SUPER_ADMIN_UUID);
    const saPayments = await db.query("SELECT id FROM public.payments");
    expect(saPayments.rows).toHaveLength(2);
    const saWebhooks = await db.query("SELECT document_id FROM public.payment_webhook_events");
    expect(saWebhooks.rows).toHaveLength(1);
    const saVisits = await db.query("SELECT id FROM public.commercial_visits");
    expect(saVisits.rows).toHaveLength(2);
    await setSession("service_role", null);
  });

  it("C2. vérifie que la proposition SQL optionnelle SA-03 (hors supabase/migrations/) s'exécute sans erreur sur PGlite", async () => {
    await setSession("service_role", null);
    const proposedSql = fs.readFileSync(
      path.join(ROOT, "docs/migrations/SA-03_PROPOSED_OPTIONAL_COMMERCIAL.sql"),
      "utf8"
    );
    await expect(db.exec(proposedSql)).resolves.not.toThrow();
  });

  it("C3. vérifie SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql (R2) sur PGlite : idempotence de réexécution, contraintes strictes, anti-pass-the-hash, request_hash mismatch, snapshot replay et privilèges", async () => {
    await setSession("service_role", null);
    const fix01Sql = fs.readFileSync(
      path.join(ROOT, "docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql"),
      "utf8"
    );
    await expect(db.exec(fix01Sql)).resolves.not.toThrow();
    // Réexécution idempotente complète
    await expect(db.exec(fix01Sql)).resolves.not.toThrow();

    // 1. Backfill : aucune clé en clair restante, hash SHA-256 unique, NOT NULL, CHECK inter-colonnes et code_masked renseigné
    const keyRows = await db.query<{
      id: string;
      code: string;
      code_hash: string;
      code_masked: string;
    }>("SELECT id, code, code_hash, code_masked FROM public.license_keys");
    expect(keyRows.rows.length).toBeGreaterThanOrEqual(2);
    for (const row of keyRows.rows) {
      expect(row.code).toMatch(/^SHA256:[0-9A-F]{64}$/);
      expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.code).toBe(`SHA256:${row.code_hash.toUpperCase()}`);
      expect(row.code_masked).toContain("****");
    }

    // Contraintes SQL NOT NULL + UNIQUE + CHECK actives sur license_keys
    await expect(
      db.query(
        `INSERT INTO public.license_keys (code, code_hash, code_masked, type, plan, expires_at)
         VALUES ($1, $2, 'PDI-PRO-****-****-DUP1', 'YEARLY', 'pro', now() + interval '10 days')`,
        [keyRows.rows[0].code, keyRows.rows[0].code_hash]
      )
    ).rejects.toThrow(/unique constraint|duplicate key/i);

    await expect(
      db.query(
        `INSERT INTO public.license_keys (code, code_hash, code_masked, type, plan, expires_at)
         VALUES ('SHA256:${"A".repeat(64)}', '${"b".repeat(64)}', 'PDI-PRO-****-****-BAD1', 'YEARLY', 'pro', now() + interval '10 days')`
      )
    ).rejects.toThrow(/chk_license_keys_code_matches_hash|check constraint/i);

    // 2. Durcissement colonne : authenticated ne peut PAS lire code ni code_hash, mais lit id/code_masked/status selon RLS
    await setSession("authenticated", CLIENT_UUID);
    await expect(db.query("SELECT code FROM public.license_keys")).rejects.toThrow(/permission denied/i);
    await expect(db.query("SELECT code_hash FROM public.license_keys")).rejects.toThrow(/permission denied/i);
    const c1SafeLic = await db.query<{ id: string; code_masked: string }>(
      "SELECT id, code_masked FROM public.license_keys"
    );
    expect(c1SafeLic.rows).toHaveLength(1);
    expect(c1SafeLic.rows[0].code_masked).toContain("****");
    await setSession("service_role", null);

    // 3. Anti pass-the-hash dans activate_license_key_atomic (rejette SHA256:... et 64-hex direct)
    const pthPrefixed = await db.query<{ result: any }>(
      "SELECT public.activate_license_key_atomic($1::uuid, $2::text, $3::text) AS result",
      [CLIENT_TWO_UUID, "c2@pdi.dz", toHashedLicenseStorageCode("PDI-BAS-EEE5-FFF6-GGG7-HHH8")]
    );
    expect(pthPrefixed.rows[0].result.ok).toBe(false);
    expect(pthPrefixed.rows[0].result.statusCode).toBe(400);
    expect(pthPrefixed.rows[0].result.code).toBe("license/invalid-code");

    const pthRawHex = await db.query<{ result: any }>(
      "SELECT public.activate_license_key_atomic($1::uuid, $2::text, $3::text) AS result",
      [CLIENT_TWO_UUID, "c2@pdi.dz", hashLicenseCodeSha256("PDI-BAS-EEE5-FFF6-GGG7-HHH8")]
    );
    expect(pthRawHex.rows[0].result.ok).toBe(false);
    expect(pthRawHex.rows[0].result.statusCode).toBe(400);

    // 4. Activation via activate_license_key_atomic avec la clé en clair : succès + zéro fuite de code/code_hash
    const actRes = await db.query<{ result: any }>(
      "SELECT public.activate_license_key_atomic($1::uuid, $2::text, $3::text) AS result",
      [CLIENT_TWO_UUID, "c2@pdi.dz", "PDI-BAS-EEE5-FFF6-GGG7-HHH8"]
    );
    expect(actRes.rows[0].result.ok).toBe(true);
    expect(actRes.rows[0].result.licenseKey.code).toBeUndefined();
    expect(actRes.rows[0].result.licenseKey.code_hash).toBeUndefined();
    expect(actRes.rows[0].result.licenseKey.codeMasked).toContain("****");

    // Audit d'activation avec codeMasked et sans plaintext ni hash brut
    const actAudit = await db.query<{ metadata: any }>(
      "SELECT metadata FROM public.audit_logs WHERE event_type = 'license_key_activated' ORDER BY created_at DESC LIMIT 1"
    );
    expect(actAudit.rows[0].metadata.codeMasked).toContain("****");
    expect(actAudit.rows[0].metadata.hashAlgorithm).toBe("sha256");
    expect(JSON.stringify(actAudit.rows[0])).not.toContain("PDI-BAS-EEE5-FFF6-GGG7-HHH8");

    // 5. Deuxième tentative avec la même clé -> 409 réutilisation bloquée ; course concurrente -> 1 seule activation
    const reuseRes = await db.query<{ result: any }>(
      "SELECT public.activate_license_key_atomic($1::uuid, $2::text, $3::text) AS result",
      [CLIENT_TWO_UUID, "c2@pdi.dz", "PDI-BAS-EEE5-FFF6-GGG7-HHH8"]
    );
    expect(reuseRes.rows[0].result.ok).toBe(false);
    expect(reuseRes.rows[0].result.statusCode).toBe(409);

    const racePlain = "PDI-PRO-RACE-1111-2222-3333";
    const raceHash = hashLicenseCodeSha256(racePlain);
    await db.query(
      `INSERT INTO public.license_keys (id, code, code_hash, code_masked, type, plan, status, max_users, expires_at)
       VALUES ('cccccccc-8888-4888-8888-ccccccccccc8'::uuid, $1, $2, 'PDI-PRO-****-****-3333', 'YEARLY', 'pro', 'generated', 1, now() + interval '30 days')`,
      [`SHA256:${raceHash.toUpperCase()}`, raceHash]
    );
    const [raceA, raceB] = await Promise.all([
      db.query<{ result: any }>(
        "SELECT public.activate_license_key_atomic($1::uuid, $2::text, $3::text) AS result",
        [CLIENT_UUID, "c1@pdi.dz", racePlain]
      ),
      db.query<{ result: any }>(
        "SELECT public.activate_license_key_atomic($1::uuid, $2::text, $3::text) AS result",
        [CLIENT_TWO_UUID, "c2@pdi.dz", racePlain]
      ),
    ]);
    expect([raceA.rows[0].result.ok, raceB.rows[0].result.ok].sort()).toEqual([false, true]);
    expect([raceA.rows[0].result.statusCode, raceB.rows[0].result.statusCode].sort()).toEqual([200, 409]);

    // 6. Contrôle max_users / capacité : clé dont max_users est saturé par une souscription existante -> 409 LICENSE_USAGE_LIMIT_REACHED
    const licCapId = "cccccccc-9999-4999-8999-ccccccccccc9";
    const capPlain = "PDI-PRO-CAPA-1111-2222-3333";
    const capHash = hashLicenseCodeSha256(capPlain);
    await db.query(
      `INSERT INTO public.license_keys (id, code, code_hash, code_masked, type, plan, status, max_users, expires_at)
       VALUES ($1::uuid, $2, $3, 'PDI-PRO-****-****-3333', 'YEARLY', 'pro', 'generated', 1, now() + interval '30 days')`,
      [licCapId, `SHA256:${capHash.toUpperCase()}`, capHash]
    );
    await db.query(
      `INSERT INTO public.subscriptions (user_id, plan, billing_cycle, status, provider, license_key_id)
       VALUES ($1::uuid, 'pro', 'yearly', 'active', 'license_key', $2::uuid)`,
      [CLIENT_UUID, licCapId]
    );
    const capRes = await db.query<{ result: any }>(
      "SELECT public.activate_license_key_atomic($1::uuid, $2::text, $3::text) AS result",
      [CLIENT_TWO_UUID, "c2@pdi.dz", capPlain]
    );
    expect(capRes.rows[0].result.ok).toBe(false);
    expect(capRes.rows[0].result.statusCode).toBe(409);
    expect(capRes.rows[0].result.code).toBe("LICENSE_USAGE_LIMIT_REACHED");

    // 7. RPC atomique sa03_mutate_subscription_atomic + contrat d'idempotence (actor_user_id, scope, resource_id, idempotency_key)
    const r1 = await db.query<{ result: any }>(
      "SELECT public.sa03_mutate_subscription_atomic($1::uuid, $2::uuid, 'renew', NULL, 'sql_atomic_idemp_001', 'Quarterly check') AS result",
      [SUPER_ADMIN_UUID, SUB_ACTIVE_UUID]
    );
    expect(r1.rows[0].result.ok).toBe(true);
    expect(r1.rows[0].result.idempotentReplay).toBe(false);
    const endAfterFirst = r1.rows[0].result.subscription.current_period_end;
    const auditCountAfterR1 = Number(
      (await db.query<{ c: string }>("SELECT count(*)::text AS c FROM public.audit_logs")).rows[0].c
    );

    // 7a. Même (actor, scope, resource, key) avec reason modifié -> 409 commercial/idempotency-key-payload-mismatch
    const mismatchReason = await db.query<{ result: any }>(
      "SELECT public.sa03_mutate_subscription_atomic($1::uuid, $2::uuid, 'renew', NULL, 'sql_atomic_idemp_001', 'Tampered reason') AS result",
      [SUPER_ADMIN_UUID, SUB_ACTIVE_UUID]
    );
    expect(mismatchReason.rows[0].result.ok).toBe(false);
    expect(mismatchReason.rows[0].result.statusCode).toBe(409);
    expect(mismatchReason.rows[0].result.code).toBe("commercial/idempotency-key-payload-mismatch");

    // 7b. Même (actor, scope='subscription_change_plan', resource, key) avec plan différent -> 409 commercial/idempotency-key-payload-mismatch
    const cp1 = await db.query<{ result: any }>(
      "SELECT public.sa03_mutate_subscription_atomic($1::uuid, $2::uuid, 'change_plan', 'basic', 'sql_plan_idemp_001', 'Downgrade check') AS result",
      [SUPER_ADMIN_UUID, SUB_ACTIVE_UUID]
    );
    expect(cp1.rows[0].result.ok).toBe(true);
    expect(cp1.rows[0].result.subscription.plan).toBe("basic");

    const mismatchPlan = await db.query<{ result: any }>(
      "SELECT public.sa03_mutate_subscription_atomic($1::uuid, $2::uuid, 'change_plan', 'team', 'sql_plan_idemp_001', 'Downgrade check') AS result",
      [SUPER_ADMIN_UUID, SUB_ACTIVE_UUID]
    );
    expect(mismatchPlan.rows[0].result.ok).toBe(false);
    expect(mismatchPlan.rows[0].result.statusCode).toBe(409);
    expect(mismatchPlan.rows[0].result.code).toBe("commercial/idempotency-key-payload-mismatch");

    // Restauration plan='pro' (paiement completed 'pro' déjà présent sur SUB_ACTIVE_UUID)
    const cpRestore = await db.query<{ result: any }>(
      "SELECT public.sa03_mutate_subscription_atomic($1::uuid, $2::uuid, 'change_plan', 'pro', 'sql_plan_restore_01', 'Restore pro') AS result",
      [SUPER_ADMIN_UUID, SUB_ACTIVE_UUID]
    );
    expect(cpRestore.rows[0].result.ok).toBe(true);
    expect(cpRestore.rows[0].result.subscription.plan).toBe("pro");

    // 7c. Même acteur, même scope ('subscription_renew'), ressource DIFFÉRENTE, même clé -> PAS de collision
    const subSecondUuid = "bbbbbbbb-5555-4555-8555-bbbbbbbbbbb5";
    await db.query(
      `INSERT INTO public.subscriptions (id, user_id, plan, billing_cycle, status, provider, current_period_start, current_period_end)
       VALUES ($1::uuid, $2::uuid, 'pro', 'monthly', 'active', 'paddle', now() - interval '1 day', now() + interval '20 days')`,
      [subSecondUuid, CLIENT_UUID]
    );
    await db.query(
      `INSERT INTO public.payments (id, order_id, user_id, subscription_id, user_email, plan, billing_cycle, amount, currency, provider, status)
       VALUES ('aaaaaaaa-5555-4555-8555-aaaaaaaaaaa5'::uuid, 'ORD_PADDLE_RLS_2', $1::uuid, $2::uuid, 'c1@pdi.dz', 'pro', 'monthly', 49.00, 'EUR', 'paddle', 'completed')`,
      [CLIENT_UUID, subSecondUuid]
    );
    const diffResourceSameKey = await db.query<{ result: any }>(
      "SELECT public.sa03_mutate_subscription_atomic($1::uuid, $2::uuid, 'renew', NULL, 'sql_atomic_idemp_001', 'Quarterly check') AS result",
      [SUPER_ADMIN_UUID, subSecondUuid]
    );
    expect(diffResourceSameKey.rows[0].result.ok).toBe(true);
    expect(diffResourceSameKey.rows[0].result.idempotentReplay).toBe(false);

    // 7d. Même acteur, scope DIFFÉRENT ('subscription_suspend' vs 'subscription_renew'), même ressource, même clé -> PAS de collision
    const diffScopeSameKey = await db.query<{ result: any }>(
      "SELECT public.sa03_mutate_subscription_atomic($1::uuid, $2::uuid, 'suspend', NULL, 'sql_atomic_idemp_001', 'Audit hold') AS result",
      [SUPER_ADMIN_UUID, SUB_ACTIVE_UUID]
    );
    expect(diffScopeSameKey.rows[0].result.ok).toBe(true);
    expect(diffScopeSameKey.rows[0].result.idempotentReplay).toBe(false);
    expect(diffScopeSameKey.rows[0].result.subscription.status).toBe("suspended");

    const reactRes = await db.query<{ result: any }>(
      "SELECT public.sa03_mutate_subscription_atomic($1::uuid, $2::uuid, 'reactivate', NULL, 'sql_reactivate_idemp_003', 'Cleared') AS result",
      [SUPER_ADMIN_UUID, SUB_ACTIVE_UUID]
    );
    expect(reactRes.rows[0].result.ok).toBe(true);
    expect(reactRes.rows[0].result.subscription.status).toBe("active");

    // 7e. Rejeu du premier renew -> restitue le snapshot d'origine sans ajouter d'audit_logs ni re-muter
    const auditCountBeforeReplay = Number(
      (await db.query<{ c: string }>("SELECT count(*)::text AS c FROM public.audit_logs")).rows[0].c
    );
    const r2 = await db.query<{ result: any }>(
      "SELECT public.sa03_mutate_subscription_atomic($1::uuid, $2::uuid, 'renew', NULL, 'sql_atomic_idemp_001', 'Quarterly check') AS result",
      [SUPER_ADMIN_UUID, SUB_ACTIVE_UUID]
    );
    expect(r2.rows[0].result.ok).toBe(true);
    expect(r2.rows[0].result.idempotentReplay).toBe(true);
    expect(r2.rows[0].result.subscription.current_period_end).toBe(endAfterFirst);
    const auditCountAfterReplay = Number(
      (await db.query<{ c: string }>("SELECT count(*)::text AS c FROM public.audit_logs")).rows[0].c
    );
    expect(auditCountAfterReplay).toBe(auditCountBeforeReplay);
    expect(auditCountAfterR1).toBeGreaterThan(0);

    // 7f. Isolation multi-acteurs sur la contrainte SQL UNIQUE(actor_user_id, scope, resource_id, idempotency_key)
    //     sans créer de second super_admin, + rejet 403 d'un p_actor_user_id non super_admin
    const nonSaActor = await db.query<{ result: any }>(
      "SELECT public.sa03_mutate_subscription_atomic($1::uuid, $2::uuid, 'renew', NULL, 'sql_atomic_idemp_001', 'Quarterly check') AS result",
      [CLIENT_UUID, SUB_ACTIVE_UUID]
    );
    expect(nonSaActor.rows[0].result.ok).toBe(false);
    expect(nonSaActor.rows[0].result.statusCode).toBe(403);
    expect(nonSaActor.rows[0].result.code).toBe("admin/unverified-actor-session");

    await expect(
      db.query(
        `INSERT INTO public.admin_idempotency_keys (scope, resource_id, idempotency_key, actor_user_id, request_hash)
         VALUES ('subscription_renew', $1::uuid, 'sql_atomic_idemp_001', $2::uuid, $3)`,
        [SUB_ACTIVE_UUID, CLIENT_UUID, "a".repeat(64)]
      )
    ).resolves.not.toThrow();

    // Un doublon exact du même 4-uplet (actor_user_id, scope, resource_id, idempotency_key) reste bloqué (23505)
    await expect(
      db.query(
        `INSERT INTO public.admin_idempotency_keys (scope, resource_id, idempotency_key, actor_user_id, request_hash)
         VALUES ('subscription_renew', $1::uuid, 'sql_atomic_idemp_001', $2::uuid, $3)`,
        [SUB_ACTIVE_UUID, CLIENT_UUID, "b".repeat(64)]
      )
    ).rejects.toThrow(/uq_admin_idempotency_actor_scope_res_key|unique constraint|duplicate key/i);

    // Vérification exacte des colonnes de la contrainte SQL uq_admin_idempotency_actor_scope_res_key
    const idempConstraintCols = await db.query<{ cols: string[] }>(`
      SELECT array_agg(att.attname::text ORDER BY u.ord) AS cols
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS u(attnum, ord)
      JOIN pg_attribute att ON att.attrelid = c.oid AND att.attnum = u.attnum
      WHERE n.nspname = 'public'
        AND c.relname = 'admin_idempotency_keys'
        AND con.conname = 'uq_admin_idempotency_actor_scope_res_key'
      GROUP BY con.oid
    `);
    expect(idempConstraintCols.rows[0].cols).toEqual([
      "actor_user_id",
      "scope",
      "resource_id",
      "idempotency_key",
    ]);

    // 8. Transaction rollback SQL complet si audit_logs échoue (aucune mutation ni clé d'idempotence persistée)
    await db.exec(`
      CREATE OR REPLACE FUNCTION public.test_abort_audit_insert()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'simulated pg audit write failure';
      END;
      $$;
      CREATE TRIGGER trg_test_abort_audit
      BEFORE INSERT ON public.audit_logs
      FOR EACH ROW EXECUTE FUNCTION public.test_abort_audit_insert();
    `);
    await expect(
      db.query(
        "SELECT public.sa03_mutate_subscription_atomic($1::uuid, $2::uuid, 'suspend', NULL, 'sql_rollback_idemp_01', 'Should rollback') AS result",
        [SUPER_ADMIN_UUID, SUB_ACTIVE_UUID]
      )
    ).rejects.toThrow(/simulated pg audit write failure/i);

    const subStatusAfterAbort = await db.query<{ status: string }>(
      "SELECT status FROM public.subscriptions WHERE id = $1::uuid",
      [SUB_ACTIVE_UUID]
    );
    expect(subStatusAfterAbort.rows[0].status).toBe("active");
    const rolledBackIdemp = await db.query(
      "SELECT id FROM public.admin_idempotency_keys WHERE idempotency_key = 'sql_rollback_idemp_01'"
    );
    expect(rolledBackIdemp.rows).toHaveLength(0);
    await db.exec("DROP TRIGGER IF EXISTS trg_test_abort_audit ON public.audit_logs; DROP FUNCTION IF EXISTS public.test_abort_audit_insert();");

    // 9. Garde privilèges : authenticated ne peut pas exécuter les RPC ni lire admin_idempotency_keys
    await setSession("authenticated", CLIENT_UUID);
    await expect(
      db.query(
        "SELECT public.sa03_mutate_subscription_atomic($1::uuid, $2::uuid, 'suspend', NULL, NULL, NULL)",
        [SUPER_ADMIN_UUID, SUB_ACTIVE_UUID]
      )
    ).rejects.toThrow(/permission denied|Forbidden/i);
    await expect(
      db.query("SELECT id FROM public.admin_idempotency_keys")
    ).rejects.toThrow(/permission denied/i);
    await setSession("service_role", null);

    // 10. Super Admin principal préservé à l'identique (aucun second super_admin)
    const allSuperAdmins = await db.query<{ id: string; email: string; role: string; status: string }>(
      "SELECT id, email, role, status FROM public.profiles WHERE role = 'super_admin'"
    );
    expect(allSuperAdmins.rows).toEqual([
      {
        id: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        role: "super_admin",
        status: "active",
      },
    ]);
  });

  it("C4. bloque le pré-vol SQL (abort sans suppression) en cas de collision ou d'incohérence préexistante code vs code_hash", async () => {
    const isolatedDb = new PGlite();
    try {
      await isolatedDb.exec(`
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN BYPASSRLS;
        CREATE SCHEMA IF NOT EXISTS auth;
        CREATE TABLE auth.users (id uuid PRIMARY KEY, email text UNIQUE, email_confirmed_at timestamptz);
        CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;
        CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'anon'); $$;
        CREATE SCHEMA IF NOT EXISTS storage;
        CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false, file_size_limit bigint, allowed_mime_types text[]);
        CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text NOT NULL REFERENCES storage.buckets(id), name text NOT NULL, owner uuid, created_at timestamptz DEFAULT now());
        ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
        CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array(name, '/'); $$;
        GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
        GRANT USAGE ON SCHEMA storage TO authenticated, service_role;
        CREATE OR REPLACE FUNCTION public.rls_auto_enable()
        RETURNS event_trigger
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog
        AS $rls$
        DECLARE
          cmd record;
        BEGIN
          FOR cmd IN
            SELECT *
            FROM pg_event_trigger_ddl_commands()
            WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
              AND object_type IN ('table', 'partitioned table')
          LOOP
            IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') THEN
              BEGIN
                EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
              EXCEPTION
                WHEN OTHERS THEN NULL;
              END;
            END IF;
          END LOOP;
        END;
        $rls$;
        GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO PUBLIC, anon, authenticated;
        CREATE EVENT TRIGGER ensure_rls ON ddl_command_end EXECUTE FUNCTION public.rls_auto_enable();
      `);
      for (const rel of MIG06_MIGRATION_FILES) {
        const sql = fs.readFileSync(path.join(ROOT, rel), "utf8");
        await isolatedDb.exec(sql);
      }

      // Collision insensible à la casse dans license_keys existant -> pré-vol DOIT interrompre sans supprimer
      await isolatedDb.exec(`
        INSERT INTO public.license_keys (id, code, type, plan, status, expires_at)
        VALUES
          ('cccccccc-5555-4555-8555-ccccccccccc5', 'PDI-COLLISION-TEST-01', 'YEARLY', 'pro', 'generated', now() + interval '30 days'),
          ('cccccccc-6666-4666-8666-ccccccccccc6', 'pdi-collision-test-01', 'YEARLY', 'pro', 'generated', now() + interval '30 days');
      `);

      const fix01Sql = fs.readFileSync(
        path.join(ROOT, "docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql"),
        "utf8"
      );
      await expect(isolatedDb.exec(fix01Sql)).rejects.toThrow(/collisions detected/i);
      await isolatedDb.exec("ROLLBACK;");

      const remaining = await isolatedDb.query<{ count: string }>("SELECT count(*)::text FROM public.license_keys");
      expect(Number(remaining.rows[0].count)).toBe(2);
    } finally {
      await isolatedDb.close();
    }
  }, 30_000);
});

// ============================================================================
// SECTION D — SA-03-FIX-01 : HACHAGE LICENCES, ROLLBACKS VÉRIFIÉS, CONCURRENCE & BORNES
// ============================================================================

describe("SA-03-FIX-01 — D. Sécurisation clés de licence, rollbacks vérifiés, concurrence renew & bornes maxUsers", () => {
  it("D1. vérifie le cycle complet A1 (stockage hashé uniquement, validation serveur, activation sans fuite code, collision 409, UI sans hash)", async () => {
    const now = Date.now();
    const futureIso = new Date(now + 120 * 86_400_000).toISOString();
    const pastIso = new Date(now - 5 * 86_400_000).toISOString();

    const mock = createInMemorySupabaseSa03Client({
      profiles: [
        {
          id: SUPER_ADMIN_UUID,
          email: SUPER_ADMIN_EMAIL,
          name: "Primary Super Admin",
          role: "super_admin",
          status: "active",
        },
        {
          id: CLIENT_UUID,
          email: "client1@orthogonal.dz",
          name: "Client One",
          role: "client",
          status: "active",
        },
      ],
      payments: [],
      payment_webhook_events: [],
      subscriptions: [],
      license_keys: [
        {
          id: LIC_GENERATED_UUID,
          code: "PDI-LEGACY-PLAIN-001",
          type: "LEGACY_YEAR",
          plan: "pro",
          status: "generated",
          assigned_to_email: null,
          assigned_user_id: null,
          activated_by_email: null,
          activated_by_user_id: null,
          activated_at: null,
          expires_at: futureIso,
          max_users: 1,
          created_at: pastIso,
          updated_at: pastIso,
        },
      ],
      commercial_visits: [],
    });

    const service = createSupabaseSuperAdminSa03Service(mock as any);
    const adminSession = {
      provider: "supabase" as const,
      userId: SUPER_ADMIN_UUID,
      email: SUPER_ADMIN_EMAIL,
      role: "super_admin" as const,
      status: "active" as const,
      emailConfirmed: true,
      emailConfirmedAt: "2026-11-20T08:00:00.000Z",
      isSuperAdmin: true,
      tokenExp: Math.floor(Date.now() / 1000) + 3600,
      tokenIat: Math.floor(Date.now() / 1000),
      profile: {
        id: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        name: "Primary Super Admin",
        displayName: "Primary Super Admin",
        role: "super_admin" as const,
        status: "active" as const,
        accountType: "enterprise" as const,
        subscriptionPlan: "lifetime" as const,
        company: null,
        country: null,
        countryCode: null,
        city: null,
        createdAt: pastIso,
        updatedAt: pastIso,
      },
    };

    // 1. Création clé : projection minimale dédiée (LICENSE_KEYS_CREATE_VERIFY_PROJECTION), code/code_hash/code_masked persistés, plaintext retourné une seule fois
    mock.clearLicenseKeySelectCalls();
    const created = await service.createLicenseKey({
      actorSession: adminSession,
      plan: "pro",
      type: "PRO_ANNUAL",
      expiresAt: futureIso,
      maxUsers: 3,
      assignedToEmail: "client1@orthogonal.dz",
    });
    expect(mock.getLicenseKeySelectCalls()).toEqual([LICENSE_KEYS_CREATE_VERIFY_PROJECTION]);
    expect((created.licenseKey as unknown as Record<string, unknown>).code).toBeUndefined();
    expect((created.licenseKey as unknown as Record<string, unknown>).code_hash).toBeUndefined();
    const issuedCode = created.issuedCode;
    const storedRow = mock.db.license_keys.find((r) => r.id === created.licenseKey.id);
    expect(storedRow?.code).toBe(toHashedLicenseStorageCode(issuedCode));
    expect(storedRow?.code_hash).toBe(hashLicenseCodeSha256(issuedCode));
    expect(isCanonicalLicenseCodeHash(storedRow?.code_hash)).toBe(true);
    expect(storedRow?.code_masked).toBe(created.licenseKey.codeMasked);
    expect(storedRow?.code).not.toBe(issuedCode);

    // 1b. Vérification post-écriture R2 : suppression compensatoire si code_hash ou code_masked absent en retour DB
    const countBeforeIncomplete = mock.db.license_keys.length;
    mock.armMissingCanonicalColumnsOnLicenseInsertOnce();
    await expect(
      service.createLicenseKey({
        actorSession: adminSession,
        plan: "pro",
        type: "PRO_INCOMPLETE",
        expiresAt: futureIso,
      })
    ).rejects.toMatchObject({
      code: "admin/mutation-verification-failed",
      statusCode: 503,
    });
    expect(mock.db.license_keys).toHaveLength(countBeforeIncomplete);

    // 2. Lecture admin (listLicenseKeys) + UI SSR : projection sûre SANS code ni code_hash
    mock.clearLicenseKeySelectCalls();
    const listPayload = await service.listLicenseKeys();
    const listSelects = mock.getLicenseKeySelectCalls();
    expect(listSelects).toEqual([LICENSE_KEYS_ADMIN_SAFE_PROJECTION]);
    for (const sel of listSelects) {
      const cols = sel.split(",").map((c) => c.trim());
      expect(cols).not.toContain("code");
      expect(cols).not.toContain("code_hash");
    }
    expect(JSON.stringify(listPayload)).not.toContain(issuedCode);
    expect(JSON.stringify(listPayload)).not.toContain(hashLicenseCodeSha256(issuedCode));
    expect(JSON.stringify(listPayload)).not.toContain("codeHashPrefix");
    const uiHtml = renderToStaticMarkup(
      React.createElement(Sa03LicenseKeysSection, {
        locale: "fr",
        initialData: listPayload,
      })
    );
    expect(uiHtml).not.toContain("sha256:");
    expect(uiHtml).not.toContain(issuedCode);
    expect(uiHtml).not.toContain(hashLicenseCodeSha256(issuedCode));

    // 2b. Lecture détail abonnement lié à une licence + mutateLicenseKey : projections sans code ni code_hash
    const subLinkedLicId = "bbbbbbbb-7777-4777-8777-bbbbbbbbbbb7";
    mock.db.subscriptions.push({
      id: subLinkedLicId,
      user_id: CLIENT_UUID,
      plan: "pro",
      billing_cycle: "yearly",
      status: "active",
      provider: "license_key",
      license_key_id: created.licenseKey.id,
      current_period_start: pastIso,
      current_period_end: futureIso,
      created_at: pastIso,
      updated_at: pastIso,
    });
    mock.clearLicenseKeySelectCalls();
    const subDetail = await service.getSubscriptionDetail(subLinkedLicId);
    const subDetailSelects = mock.getLicenseKeySelectCalls();
    expect(subDetailSelects).toContain(LICENSE_KEYS_ADMIN_SAFE_PROJECTION);
    for (const sel of subDetailSelects) {
      const cols = sel.split(",").map((c) => c.trim());
      expect(cols).not.toContain("code");
      expect(cols).not.toContain("code_hash");
    }
    expect(subDetail.licenseKey?.id).toBe(created.licenseKey.id);
    expect(JSON.stringify(subDetail)).not.toContain(issuedCode);
    expect(JSON.stringify(subDetail)).not.toContain(hashLicenseCodeSha256(issuedCode));

    // 3. Validation serveur par empreinte : chemin canonique utilise LICENSE_KEYS_VALIDATION_INTERNAL_PROJECTION (sans `code`)
    mock.clearLicenseKeySelectCalls();
    const validCheck = await service.validateLicenseKey({
      licenseCode: `  ${issuedCode.toLowerCase()}  `,
      userEmail: "client1@orthogonal.dz",
    });
    expect(validCheck.valid).toBe(true);
    expect(validCheck.code).toBe("license/valid");
    expect(mock.getLicenseKeySelectCalls()).toEqual([
      LICENSE_KEYS_VALIDATION_INTERNAL_PROJECTION,
    ]);
    expect(
      LICENSE_KEYS_VALIDATION_INTERNAL_PROJECTION.split(",").map((c) => c.trim())
    ).not.toContain("code");
    expect(JSON.stringify(validCheck)).not.toContain(issuedCode);
    expect(JSON.stringify(validCheck)).not.toContain(hashLicenseCodeSha256(issuedCode));

    const passTheHashPrefixedCheck = await service.validateLicenseKey({
      licenseCode: toHashedLicenseStorageCode(issuedCode),
    });
    expect(passTheHashPrefixedCheck.valid).toBe(false);
    expect(passTheHashPrefixedCheck.code).toBe("license/invalid-code");

    const passTheHashHexCheck = await service.validateLicenseKey({
      licenseCode: hashLicenseCodeSha256(issuedCode),
    });
    expect(passTheHashHexCheck.valid).toBe(false);
    expect(passTheHashHexCheck.code).toBe("license/invalid-code");

    const mismatchCheck = await service.validateLicenseKey({
      licenseCode: issuedCode,
      userEmail: "other@orthogonal.dz",
    });
    expect(mismatchCheck.valid).toBe(false);
    expect(mismatchCheck.code).toBe("license/email-mismatch");

    const invalidCheck = await service.validateLicenseKey({
      licenseCode: "PDI-PRO-0000-0000-0000-0000",
    });
    expect(invalidCheck.valid).toBe(false);
    expect(invalidCheck.code).toBe("license/not-found");

    // Clé historique plaintext toujours reconnue en lecture/validation (repli explicite) sans réécriture silencieuse
    mock.clearLicenseKeySelectCalls();
    const legacyCheck = await service.validateLicenseKey({
      licenseCode: "PDI-LEGACY-PLAIN-001",
    });
    expect(legacyCheck.valid).toBe(true);
    expect(mock.getLicenseKeySelectCalls()).toContain(
      LICENSE_KEYS_LEGACY_VALIDATION_PROJECTION
    );
    expect(
      mock.db.license_keys.find((r) => r.id === LIC_GENERATED_UUID)?.code
    ).toBe("PDI-LEGACY-PLAIN-001");

    // 4. Activation via createSupabaseBusinessActionsService + précheck registerUserAccount : projections cloisonnées
    const rpcCalls: Array<Record<string, unknown>> = [];
    const clientWithRpc = {
      ...mock,
      auth: {
        admin: {
          createUser: async () => ({
            data: { user: { id: "99999999-9999-4999-8999-999999999999" } },
            error: null,
          }),
          deleteUser: async () => ({ error: null }),
        },
      },
      rpc: async (fnName: string, args: Record<string, unknown>) => {
        if (fnName === "activate_license_key_atomic") {
          rpcCalls.push(args);
          const rawArg = String(args.p_license_code ?? "").trim().toUpperCase();
          if (isRawLicenseHashInput(rawArg)) {
            return { data: { ok: false, statusCode: 400, code: "license/invalid-code" }, error: null };
          }
          const targetHash = hashLicenseCodeSha256(rawArg);
          const target = mock.db.license_keys.find(
            (k) =>
              k.code_hash === targetHash ||
              String(k.code).toUpperCase() === rawArg
          );
          if (!target) {
            return { data: { ok: false, statusCode: 404, code: "LICENSE_NOT_FOUND" }, error: null };
          }
          if (target.status !== "generated") {
            return { data: { ok: false, statusCode: 409, code: "LICENSE_ALREADY_USED_OR_REVOKED" }, error: null };
          }
          target.status = "active";
          return {
            data: {
              ok: true,
              statusCode: 200,
              profile: { id: CLIENT_UUID, status: "active", license_key: target.code },
              licenseKey: { ...target },
            },
            error: null,
          };
        }
        return { data: null, error: { code: "42883", message: "unknown rpc" } };
      },
    };
    const business = createSupabaseBusinessActionsService(clientWithRpc as any);

    // Précheck inscription sur clé canonique : sélectionne uniquement `id, code_hash, ...` (jamais `code`)
    mock.clearLicenseKeySelectCalls();
    const regPrecheck = await business.registerUserAccount({
      email: "client1@orthogonal.dz",
      password: "StrongPassword!123",
      name: "Client One",
      activationKey: issuedCode,
    });
    expect(regPrecheck.ok).toBe(true);
    expect(mock.getLicenseKeySelectCalls()).toEqual([
      "id, code_hash, plan, status, assigned_to_email, expires_at",
    ]);

    // Tentative pass-the-hash bloquée avant même la RPC
    const pthAct = await business.activateLicenseKey({
      userId: CLIENT_UUID,
      userEmail: "client1@orthogonal.dz",
      licenseCode: toHashedLicenseStorageCode(issuedCode),
    });
    expect(pthAct.ok).toBe(false);
    expect(pthAct.statusCode).toBe(400);
    expect(pthAct.code).toBe("license/invalid-code");
    expect(rpcCalls).toHaveLength(0);

    const actResult = await business.activateLicenseKey({
      userId: CLIENT_UUID,
      userEmail: "client1@orthogonal.dz",
      licenseCode: `  ${issuedCode.toLowerCase()}  `,
    });
    expect(actResult.ok).toBe(true);
    expect(rpcCalls[0].p_license_code).toBe(issuedCode);
    expect((actResult.licenseKey as Record<string, unknown>)?.code).toBeUndefined();
    expect((actResult.licenseKey as Record<string, unknown>)?.code_hash).toBeUndefined();
    expect((actResult.profile as Record<string, unknown>)?.license_key).toBeUndefined();
    expect(String((actResult.licenseKey as Record<string, unknown>)?.codeMasked ?? "")).toContain("****");

    // Réutilisation bloquée (409) & validateLicenseKey sur clé expirée / révoquée
    const replayAct = await business.activateLicenseKey({
      userId: CLIENT_UUID,
      userEmail: "client1@orthogonal.dz",
      licenseCode: issuedCode,
    });
    expect(replayAct.ok).toBe(false);
    expect(replayAct.statusCode).toBe(409);

    // Mutation admin (mutateLicenseKey) : aucune projection ne sélectionne `code` ni `code_hash`
    mock.clearLicenseKeySelectCalls();
    const revokedMut = await service.mutateLicenseKey({
      actorSession: adminSession,
      licenseId: LIC_GENERATED_UUID,
      action: "revoke",
      reason: "R2 revoke check",
    });
    const mutateSelects = mock.getLicenseKeySelectCalls();
    expect(mutateSelects).toEqual([
      LICENSE_KEYS_ADMIN_SAFE_PROJECTION,
      "id",
      LICENSE_KEYS_MUTATION_VERIFY_PROJECTION,
    ]);
    for (const sel of mutateSelects) {
      const cols = sel.split(",").map((c) => c.trim());
      expect(cols).not.toContain("code");
      expect(cols).not.toContain("code_hash");
    }
    expect(JSON.stringify(revokedMut)).not.toContain("PDI-LEGACY-PLAIN-001");

    const revokedCheck = await service.validateLicenseKey({
      licenseCode: "PDI-LEGACY-PLAIN-001",
    });
    expect(revokedCheck.valid).toBe(false);
    expect(revokedCheck.code).toBe("commercial/license-terminal-state");

    const expiredIssued = await service.createLicenseKey({
      actorSession: adminSession,
      plan: "basic",
      type: "EXPIRED_CHECK",
      expiresAt: futureIso,
    });
    const expRow = mock.db.license_keys.find((r) => r.id === expiredIssued.licenseKey.id);
    if (expRow) {
      expRow.expires_at = pastIso;
    }
    const expiredCheck = await service.validateLicenseKey({
      licenseCode: expiredIssued.issuedCode,
    });
    expect(expiredCheck.valid).toBe(false);
    expect(expiredCheck.code).toBe("license/expired");

    // 5. Collision hash (23505) -> 409 commercial/license-duplicate-code
    mock.armDuplicateLicenseInsertOnce();
    await expect(
      service.createLicenseKey({
        actorSession: adminSession,
        plan: "pro",
        type: "PRO_ANNUAL",
        expiresAt: futureIso,
      })
    ).rejects.toMatchObject({
      code: "commercial/license-duplicate-code",
      statusCode: 409,
    });
  });

  it("D2. empêche tout double renouvellement concurrent sur renew et lève admin/rollback-failed si la compensation échoue", async () => {
    const now = Date.now();
    const initialEnd = new Date(now + 20 * 86_400_000).toISOString();
    const pastIso = new Date(now - 3 * 86_400_000).toISOString();
    const futureIso = new Date(now + 90 * 86_400_000).toISOString();

    const mock = createInMemorySupabaseSa03Client({
      profiles: [
        { id: SUPER_ADMIN_UUID, email: SUPER_ADMIN_EMAIL, role: "super_admin", status: "active" },
        { id: CLIENT_UUID, email: "client1@orthogonal.dz", role: "client", status: "active" },
      ],
      payments: [
        {
          id: PAY_COMPLETED_UUID,
          user_id: CLIENT_UUID,
          subscription_id: SUB_ACTIVE_UUID,
          plan: "pro",
          status: "completed",
          created_at: pastIso,
        },
        {
          id: "aaaaaaaa-6666-4666-8666-aaaaaaaaaaa6",
          user_id: CLIENT_UUID,
          subscription_id: SUB_PAST_PERIOD_UUID,
          plan: "pro",
          status: "completed",
          created_at: pastIso,
        },
      ],
      payment_webhook_events: [],
      subscriptions: [
        {
          id: SUB_ACTIVE_UUID,
          user_id: CLIENT_UUID,
          plan: "pro",
          billing_cycle: "monthly",
          status: "active",
          provider: "paddle",
          current_period_start: pastIso,
          current_period_end: initialEnd,
          canceled_at: null,
          created_at: pastIso,
          updated_at: pastIso,
        },
        {
          id: SUB_PAST_PERIOD_UUID,
          user_id: CLIENT_UUID,
          plan: "pro",
          billing_cycle: "monthly",
          status: "active",
          provider: "paddle",
          current_period_start: pastIso,
          current_period_end: initialEnd,
          canceled_at: null,
          created_at: pastIso,
          updated_at: pastIso,
        },
      ],
      license_keys: [
        {
          id: LIC_GENERATED_UUID,
          code: toHashedLicenseStorageCode("PDI-PRO-CONC-1111-2222-3333-4444-5555"),
          type: "PRO_MONTH",
          plan: "pro",
          status: "generated",
          assigned_to_email: null,
          assigned_user_id: null,
          expires_at: futureIso,
          max_users: 1,
          created_at: pastIso,
          updated_at: pastIso,
        },
      ],
      commercial_visits: [],
    });

    const service = createSupabaseSuperAdminSa03Service(mock as any);
    const adminSession = {
      provider: "supabase" as const,
      userId: SUPER_ADMIN_UUID,
      email: SUPER_ADMIN_EMAIL,
      role: "super_admin" as const,
      status: "active" as const,
      emailConfirmed: true,
      emailConfirmedAt: "2026-11-20T08:00:00.000Z",
      isSuperAdmin: true,
      tokenExp: Math.floor(Date.now() / 1000) + 3600,
      tokenIat: Math.floor(Date.now() / 1000),
      profile: {
        id: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        name: "Primary Super Admin",
        displayName: "Primary Super Admin",
        role: "super_admin" as const,
        status: "active" as const,
        accountType: "enterprise" as const,
        subscriptionPlan: "lifetime" as const,
        company: null,
        country: null,
        countryCode: null,
        city: null,
        createdAt: pastIso,
        updatedAt: pastIso,
      },
    };

    // 1. Deux requêtes concurrentes avec la même clé d'idempotence -> 1 seul avancement de période
    const [r1, r2] = await Promise.all([
      service.mutateSubscription({
        actorSession: adminSession,
        subscriptionId: SUB_ACTIVE_UUID,
        action: "renew",
        idempotencyKey: "parallel_renew_key_001",
      }),
      service.mutateSubscription({
        actorSession: adminSession,
        subscriptionId: SUB_ACTIVE_UUID,
        action: "renew",
        idempotencyKey: "parallel_renew_key_001",
      }),
    ]);

    expect([r1.idempotentReplay, r2.idempotentReplay].sort()).toEqual([false, true]);
    expect(r1.subscription.currentPeriodEnd).toBe(r2.subscription.currentPeriodEnd);
    const expectedSingleEnd = new Date(Date.parse(initialEnd) + 30 * 86_400_000).toISOString();
    expect(r1.subscription.currentPeriodEnd).toBe(expectedSingleEnd);
    expect(
      mock.db.audit_logs.filter((a) => a.event_type === "commercial_subscription_renewed")
    ).toHaveLength(1);
    expect(mock.db.admin_idempotency_keys).toHaveLength(1);
    expect(mock.db.admin_idempotency_keys[0].request_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      Date.parse(mock.db.admin_idempotency_keys[0].expires_at) -
        Date.parse(mock.db.admin_idempotency_keys[0].created_at)
    ).toBeGreaterThanOrEqual(29 * 86_400_000);

    // 1b. Même (actor, scope, resource, key) avec payload différent (reason) -> 409 commercial/idempotency-key-payload-mismatch
    await expect(
      service.mutateSubscription({
        actorSession: adminSession,
        subscriptionId: SUB_ACTIVE_UUID,
        action: "renew",
        idempotencyKey: "parallel_renew_key_001",
        reason: "Different reason payload",
      })
    ).rejects.toMatchObject({
      code: "commercial/idempotency-key-payload-mismatch",
      statusCode: 409,
    });

    // 1b-bis. Même (actor, scope='subscription_change_plan', resource, key) avec plan différent -> 409
    const cpOk = await service.mutateSubscription({
      actorSession: adminSession,
      subscriptionId: SUB_ACTIVE_UUID,
      action: "change_plan",
      plan: "basic",
      idempotencyKey: "plan_change_idemp_001",
    });
    expect(cpOk.subscription.plan).toBe("basic");
    expect(cpOk.idempotentReplay).toBe(false);
    await expect(
      service.mutateSubscription({
        actorSession: adminSession,
        subscriptionId: SUB_ACTIVE_UUID,
        action: "change_plan",
        plan: "team",
        idempotencyKey: "plan_change_idemp_001",
      })
    ).rejects.toMatchObject({
      code: "commercial/idempotency-key-payload-mismatch",
      statusCode: 409,
    });

    // Restauration plan='pro' (paiement completed 'pro' présent sur SUB_ACTIVE_UUID)
    const cpRestore = await service.mutateSubscription({
      actorSession: adminSession,
      subscriptionId: SUB_ACTIVE_UUID,
      action: "change_plan",
      plan: "pro",
      idempotencyKey: "plan_restore_idemp_001",
    });
    expect(cpRestore.subscription.plan).toBe("pro");

    // 1b-ter. Contrat canonique (actor_user_id, scope, resource_id, idempotency_key) :
    //         - Ressource différente avec même clé et même scope -> succès indépendant
    //         - Opération/scope différente avec même clé et même ressource -> succès indépendant
    //         - TTL expiré -> purgé uniquement sur le 4-uplet cible, permettant une nouvelle exécution légitime
    const diffRes = await service.mutateSubscription({
      actorSession: adminSession,
      subscriptionId: SUB_PAST_PERIOD_UUID,
      action: "renew",
      idempotencyKey: "parallel_renew_key_001",
    });
    expect(diffRes.idempotentReplay).toBe(false);

    const diffScope = await service.mutateSubscription({
      actorSession: adminSession,
      subscriptionId: SUB_ACTIVE_UUID,
      action: "suspend",
      idempotencyKey: "parallel_renew_key_001",
    });
    expect(diffScope.idempotentReplay).toBe(false);
    expect(diffScope.subscription.status).toBe("suspended");

    // Réactivation avant tests rollback/TTL
    await service.mutateSubscription({
      actorSession: adminSession,
      subscriptionId: SUB_ACTIVE_UUID,
      action: "reactivate",
      idempotencyKey: "reactivate_before_ttl_001",
    });

    // Expiration simulée de la clé sur (SUPER_ADMIN, subscription_renew, SUB_ACTIVE, parallel_renew_key_001)
    const targetRenewEntry = mock.db.admin_idempotency_keys.find(
      (k) =>
        k.actor_user_id === SUPER_ADMIN_UUID &&
        k.scope === "subscription_renew" &&
        k.resource_id === SUB_ACTIVE_UUID &&
        k.idempotency_key === "parallel_renew_key_001"
    );
    expect(targetRenewEntry).toBeDefined();
    if (targetRenewEntry) {
      targetRenewEntry.expires_at = pastIso;
    }
    const postTtlRenew = await service.mutateSubscription({
      actorSession: adminSession,
      subscriptionId: SUB_ACTIVE_UUID,
      action: "renew",
      idempotencyKey: "parallel_renew_key_001",
    });
    expect(postTtlRenew.idempotentReplay).toBe(false);
    expect(Date.parse(postTtlRenew.subscription.currentPeriodEnd ?? "")).toBeGreaterThan(
      Date.parse(expectedSingleEnd)
    );
    // La clé valide sur SUB_PAST_PERIOD_UUID n'a pas été purgée
    expect(
      mock.db.admin_idempotency_keys.some(
        (k) =>
          k.scope === "subscription_renew" &&
          k.resource_id === SUB_PAST_PERIOD_UUID &&
          k.idempotency_key === "parallel_renew_key_001"
      )
    ).toBe(true);

    // 1c. Renew sans idempotencyKey -> 400 commercial/idempotency-key-required
    await expect(
      service.mutateSubscription({
        actorSession: adminSession,
        subscriptionId: SUB_ACTIVE_UUID,
        action: "renew",
      })
    ).rejects.toMatchObject({
      code: "commercial/idempotency-key-required",
      statusCode: 400,
    });

    // 1d. Fail-closed strict si la RPC atomique est absente : aucun fallback vers scan audit_logs
    mock.setAtomicRpcEnabled(false);
    await expect(
      service.mutateSubscription({
        actorSession: adminSession,
        subscriptionId: SUB_ACTIVE_UUID,
        action: "renew",
        idempotencyKey: "missing_rpc_key_001",
      })
    ).rejects.toMatchObject({
      code: "commercial/atomic-idempotency-migration-required",
      statusCode: 503,
    });
    await expect(
      service.mutateSubscription({
        actorSession: adminSession,
        subscriptionId: SUB_ACTIVE_UUID,
        action: "suspend",
        idempotencyKey: "missing_rpc_suspend_001",
      })
    ).rejects.toMatchObject({
      code: "commercial/atomic-idempotency-migration-required",
      statusCode: 503,
    });

    // 2. Simulation d'échec de rollback après échec d'audit sur mutateSubscription (fallback CAS sans idempotencyKey) -> 503 admin/rollback-failed
    mock.setFailAuditInsert(true);
    mock.armFailNextRollbackAfterAuditError(true);
    await expect(
      service.mutateSubscription({
        actorSession: adminSession,
        subscriptionId: SUB_ACTIVE_UUID,
        action: "suspend",
      })
    ).rejects.toMatchObject({
      code: "admin/rollback-failed",
      statusCode: 503,
    });
    mock.setAtomicRpcEnabled(true);

    // 3. Simulation d'échec de rollback après échec d'audit sur createLicenseKey -> 503 admin/rollback-failed
    mock.armFailNextRollbackAfterAuditError(true);
    await expect(
      service.createLicenseKey({
        actorSession: adminSession,
        plan: "pro",
        type: "PRO_ROLLBACK",
        expiresAt: futureIso,
      })
    ).rejects.toMatchObject({
      code: "admin/rollback-failed",
      statusCode: 503,
    });

    // 4. Simulation d'échec de rollback après échec d'audit sur mutateLicenseKey -> 503 admin/rollback-failed
    //    et vérification que même le rollback n'accède ni à `code` ni à `code_hash`
    mock.clearLicenseKeySelectCalls();
    mock.armFailNextRollbackAfterAuditError(true);
    await expect(
      service.mutateLicenseKey({
        actorSession: adminSession,
        licenseId: LIC_GENERATED_UUID,
        action: "revoke",
      })
    ).rejects.toMatchObject({
      code: "admin/rollback-failed",
      statusCode: 503,
    });
    expect(mock.getLicenseKeySelectCalls()).toContain(
      LICENSE_KEYS_ROLLBACK_VERIFY_PROJECTION
    );
    for (const sel of mock.getLicenseKeySelectCalls()) {
      const cols = sel.split(",").map((c) => c.trim());
      expect(cols).not.toContain("code");
      expect(cols).not.toContain("code_hash");
    }
    mock.setFailAuditInsert(false);
  });

  it("D3. rejette toute quantité maxUsers invalide, non numérique ou hors plafond du plan (aucune coercition Number)", async () => {
    const mock = createInMemorySupabaseSa03Client({
      profiles: [
        { id: SUPER_ADMIN_UUID, email: SUPER_ADMIN_EMAIL, role: "super_admin", status: "active" },
      ],
      payments: [],
      payment_webhook_events: [],
      subscriptions: [],
      license_keys: [],
      commercial_visits: [],
    });

    const gateway: SupabaseServerAuthGateway = {
      async verifyAccessTokenAndGetUser(token: string) {
        if (token) {
          return {
            id: SUPER_ADMIN_UUID,
            email: SUPER_ADMIN_EMAIL,
            email_confirmed_at: "2026-11-20T08:00:00.000Z",
          };
        }
        return null;
      },
      async findProfileByUserId() {
        return mock.db.profiles[0] as any;
      },
    };

    const sa03Service = createSupabaseSuperAdminSa03Service(mock as any);
    const started = await startServer({
      host: "127.0.0.1",
      port: 0,
      attachFrontend: false,
      env: { NODE_ENV: "test", SUPABASE_URL: TEST_SUPABASE_URL },
      dependencies: {
        supabaseAuthGateway: gateway,
        supabaseAdminClient: mock as any,
        supabaseAdminSa03Service: sa03Service,
      },
    });

    try {
      const token = makeSupabaseJwt(SUPER_ADMIN_UUID, SUPER_ADMIN_EMAIL);
      const futureIso = new Date(Date.now() + 30 * 86_400_000).toISOString();
      const invalidCases: Array<{ plan: string; maxUsers: unknown }> = [
        { plan: "pro", maxUsers: true },
        { plan: "pro", maxUsers: "2" },
        { plan: "pro", maxUsers: null },
        { plan: "pro", maxUsers: 0 },
        { plan: "pro", maxUsers: -5 },
        { plan: "pro", maxUsers: 1.5 },
        { plan: "basic", maxUsers: 2 },
        { plan: "pro", maxUsers: 10 },
        { plan: "enterprise", maxUsers: 1001 },
      ];

      for (const tc of invalidCases) {
        const res = await fetch(
          `http://127.0.0.1:${started.port}/api/admin/supabase/commercial/license-keys`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              plan: tc.plan,
              type: "VALIDATION_CHECK",
              expiresAt: futureIso,
              maxUsers: tc.maxUsers,
            }),
          }
        );
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.code).toBe("commercial/invalid-license-payload");
      }
      expect(mock.db.license_keys).toHaveLength(0);

      // Rejet HTTP pass-the-hash sur POST /api/licenses/activate (SHA256:<HEX> et 64-hex direct)
      const hashInputs = [
        `SHA256:${"A".repeat(64)}`,
        "b".repeat(64),
      ];
      for (const hashCandidate of hashInputs) {
        const activateRes = await fetch(
          `http://127.0.0.1:${started.port}/api/licenses/activate`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ licenseCode: hashCandidate }),
          }
        );
        expect(activateRes.status).toBe(400);
        const activateBody = await activateRes.json();
        expect(activateBody.code).toBe("license/invalid-code");
      }

      // Vérifie que Sa03SubscriptionsSection génère idempotencyKey pour chaque action (pas uniquement renew)
      const subsUiSrc = fs.readFileSync(
        path.join(ROOT, "src/pdi/superadmin/Sa03SubscriptionsSection.tsx"),
        "utf8"
      );
      expect(subsUiSrc).toContain("createBrowserIdempotencyKey");
      expect(subsUiSrc).toContain("idempotencyKey: createBrowserIdempotencyKey(");
    } finally {
      await started.close();
    }
  });
});
