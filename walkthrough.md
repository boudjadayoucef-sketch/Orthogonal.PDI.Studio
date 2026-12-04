# Security Summary

Targeted security audit and hardening for **SA-03-FIX-01** plus transversal review of the 14 application security risks (`S01`–`S14`):

1. **License Key Cryptographic Storage (`A1`)**:
   - Upgraded `createLicenseKey` (`src/server/supabaseSuperAdminSa03Service.ts`) to 128-bit CSPRNG codes (`crypto.randomBytes(16)`) and hash-only persistence (`SHA256:<HEX>`) in `public.license_keys.code`.
   - Removed `codeHashPrefix` from `Sa03LicenseKeySummary`, `Sa03ClientLicenseKeySummary`, and `Sa03LicenseKeysSection.tsx` so neither plaintext nor any hash/prefix leaves the server after creation.
   - Removed raw `codeHash` from `audit_logs.metadata`, recording only masked identifiers (`codeMasked`) and hash metadata flags.
   - Added `validateLicenseKey` server verification, `toHashedLicenseStorageCode` hash-first lookup in `registerUserAccount` and `activateLicenseKey` (`src/server/supabaseRepositories.ts`) with legacy pre-migration plaintext compatibility, and response sanitization stripping `code`, `code_hash`, and `profile.license_key`.
   - Authored proposed non-applied SQL migration `docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql` adding `code_hash` + `code_masked`, pre/post-validated backfill, and updated `activate_license_key_atomic`.
2. **Transactional Integrity, Verified Rollback & Atomic Idempotency (`A2`)**:
   - Added per-resource locking (`withResourceLock`) + optimistic CAS predicates + atomic SQL RPC path (`sa03_mutate_subscription_atomic` backed by `public.admin_idempotency_keys`) to prevent parallel `renew` double-processing.
   - Replaced blind compensating rollbacks with verified read-back validation against pre-mutation state; on rollback failure, records a best-effort `commercial_reconciliation_required` alert and throws `503 admin/rollback-failed`.
3. **Strict Quantity Bounds & Pricing Authority (`A3`/`A4`)**:
   - Removed `Number()` coercion on `maxUsers` in `server.ts`, enforced strict numeric integer validation and per-plan seat limits (`basic: 1, pro: 5, team: 50, enterprise: 1000`), and confirmed `PAYMENTS_CAPABILITIES` remains fail-closed (`PARTIEL`).
4. **Transversal 14-Risk Audit & Dependency Check (`B`/`C`)**:
   - Audited `S01`–`S14` across server routes, RLS migrations, payment webhooks, auth throttling, export HTML sinks (`S11 PARTIEL`), SVG/upload pipeline (`S12 PARTIEL`), and documented permanent gates in `docs/architecture/SECURITY_GOVERNANCE_14_RISKS.md`.
   - Executed read-only `npm audit --audit-level=high`: observed transitive advisories confined to legacy `firebase` / `firebase-tools` / `cross-spawn` / `brace-expansion` dependencies without modifying production lockfiles.

## PoC Verification

Verified after applying the `SA-03-FIX-01` code changes:
- **Hash-only DB storage & zero leak**: HTTP `POST /api/admin/supabase/commercial/license-keys` returns `issuedCode` once (`201`), persists `SHA256:<64-HEX>` in `license_keys.code`, omits `issuedCode` and `codeHash` from `GET /api/admin/supabase/commercial/license-keys`, browser summaries (`codeHashPrefix` removed), and `audit_logs`.
- **Concurrent renewal idempotency**: Concurrent `Promise.all` requests to `POST /api/admin/supabase/commercial/subscriptions/:id/action` with identical `idempotencyKey` advance `current_period_end` exactly once and return `idempotentReplay: true` on the duplicate request.
- **Verified rollback failure**: Simulated DB rollback failure after `audit_logs` write error returns `503 admin/rollback-failed` instead of silently succeeding or masking inconsistency.
- **Strict bounds rejection**: Non-integer, boolean, negative, and over-plan `maxUsers` payloads return `400 commercial/invalid-license-payload`.
- **PGlite PostgreSQL simulation**: Verified `docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql` backfill integrity, transactional rollback when `audit_logs` fails, and concurrent-safe `sa03_mutate_subscription_atomic` / `activate_license_key_atomic` execution locally.
