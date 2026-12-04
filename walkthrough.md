# Security Summary

Targeted security reconciliation **SA-03-FIX-01-R2** completing **SA-03-FIX-01** across canonical license storage, anti-pass-the-hash enforcement, SQL migration safety, and atomic subscription idempotency:

1. **Canonical License Storage (`code`, `code_hash`, `code_masked`)**:
   - Updated Drizzle schema (`src/db/supabaseSchema.ts`) and `createLicenseKey()` (`src/server/supabaseSuperAdminSa03Service.ts`) to insert all three canonical columns atomically (`code = SHA256:<64HEX>`, `code_hash = <64hex>`, `code_masked = PDI-<PLAN>-****-****-<LAST4>`), verify all three fields on read-back, and run verified compensating deletion (`503 admin/mutation-verification-failed` or `503 admin/rollback-failed`) on any mismatch or missing canonical column.
   - Added SQL column-level `SELECT` restriction in `docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql` revoking table-level `SELECT` from `authenticated` and granting column-level `SELECT` excluding `code` and `code_hash` while preserving `MIG-02` `SELECT id` compatibility.
2. **Anti Pass-the-Hash & Explicit Legacy Compatibility**:
   - Exported `isRawLicenseHashInput`, `normalizeLicenseCodeForHash`, `isCanonicalLicenseCodeHash`, and `computeSubscriptionIdempotencyRequestHash`.
   - Rejected `SHA256:...` and raw 64-hex hash submissions (`400 license/invalid-code`) in `validateLicenseKey()`, `registerUserAccount()`, `activateLicenseKey()`, `POST /api/licenses/activate` (`server.ts`), and `public.activate_license_key_atomic()`.
   - Preserved explicit read-only legacy fallback (`code_hash` first, then `code` candidates) without any silent row rewrite on read.
3. **PG-17 Safe Idempotent SQL Migration (`docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql`)**:
   - Pre-flight `DO $$` aborts without data loss on NULL/empty codes, ambiguous 64-hex codes, pre-existing `code_hash` mismatches, or post-normalization collisions.
   - Safe backfill + `NOT NULL`, `UNIQUE (code_hash)`, hex/mask/cross-column `CHECK` constraints, `max_users` usage-limit check in `activate_license_key_atomic`, and post-DDL assertions verifying 0 overloads, `SECURITY DEFINER`, `search_path = pg_catalog, public, auth`, `has_function_privilege`, and `FORCE ROW LEVEL SECURITY` on `admin_idempotency_keys`.
   - Not executed remotely against Supabase.
4. **Atomic Idempotency & Strict Fail-Closed Semantics**:
   - Removed `checkRenewalAuditReplay()` and non-atomic `audit_logs` replay fallback.
   - Bound idempotency to `(actor_user_id, scope, resource_id, idempotency_key)` + canonical SHA-256 `request_hash` with `409 commercial/idempotency-key-payload-mismatch` on payload divergence, exact `result_snapshot` replay, 30-day `expires_at` TTL, and `503 commercial/atomic-idempotency-migration-required` when `sa03_mutate_subscription_atomic` is unavailable.
   - Updated `Sa03SubscriptionsSection.tsx` to generate and attach `idempotencyKey` on all 6 subscription actions.

## PoC Verification

Verified locally in TypeScript, Express HTTP integration, and PostgreSQL (`PGlite`):
- **Canonical storage & read-back rollback (`D1`)**: `createLicenseKey()` persists `code`, `code_hash`, and `code_masked`; simulated missing `code_hash`/`code_masked` on insert triggers verified deletion (`503 admin/mutation-verification-failed`) with zero leaked plaintext.
- **Anti Pass-the-Hash (`C3`, `D1`, `D3`)**: Submitting `SHA256:<64HEX>` or `<64hex>` returns `400 license/invalid-code` on `validateLicenseKey`, `business.activateLicenseKey`, HTTP `POST /api/licenses/activate`, and `activate_license_key_atomic`.
- **PGlite Migration & Pre-flight (`C3`, `C4`)**: Repeated execution of `docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql` is idempotent; duplicate/ambiguous collision inputs abort cleanly without modifying existing rows (`C4`); column-level `SELECT code, code_hash` fails for `authenticated` while `SELECT id, code_masked` succeeds; concurrent `Promise.all` activation allows 1 success and 1 `409`; `max_users` limit returns `409 LICENSE_USAGE_LIMIT_REACHED`; `sa03_mutate_subscription_atomic` rejects tampered `request_hash` with `409 commercial/idempotency-key-payload-mismatch`, replays original `result_snapshot`, rolls back cleanly when `audit_logs` raises, and leaves Primary Super Admin `7243efe7-113d-45f2-8f2e-044799b25ff0` untouched.
- **Fail-closed Atomic Idempotency (`D2`)**: When `sa03_mutate_subscription_atomic` is disabled, `renew` or any mutation carrying `idempotencyKey` fails closed with `503 commercial/atomic-idempotency-migration-required`.
