# ORTHOGONAL PD&I STUDIO — SA-04 LOT 02
## Settings Management, Country Restrictions & Portability (Vercel MVP → Hostinger KVM 2)

**Baseline:** `main` (Supabase Exclusive Backend)  
**Scope:** SA-04 Lot 02 (`public.app_settings`, `country_restrictions`, Super Admin Settings UI, Server Enforcement, Runtime Portability)

---

## 1. Architecture & Separation of Responsibilities

Orthogonal PD&I Studio isolates core Express/Node.js business logic from hosting-specific adapters:

| Layer | Files | Hosting Dependency | Notes |
| --- | --- | --- | --- |
| **Shared Domain Contracts** | `src/pdi/superadmin/sa04SettingsFoundation.ts`, `src/pdi/superadmin/supabaseSuperAdminFoundation.ts`, `src/pdi/data/pdiGeoData.ts`, `src/pdi/payment/pdiPaymentGateway.ts` | None (pure TypeScript) | Zero `process.env`, zero Node/Vercel/browser SDKs. |
| **Server Business & Enforcement** | `src/server/supabaseSuperAdminSa04Service.ts`, `src/server/supabaseRepositories.ts`, `src/server/supabaseAdminAudit.ts`, `src/security/payments/pendingOrderRoute.ts` | Standard Node.js (`>=20`) + `@supabase/supabase-js` | Receives `SupabaseClient` / verified session via dependency injection. Zero Vercel imports, zero direct `process.env` reads. |
| **Express App Core** | `server.ts` (`createPdiExpressApp`, `startServer`) | Standard Node.js + Express (`PORT` env var) | Single authoritative HTTP router (`/api/admin/supabase/settings*`, `/api/public/countries`, `/api/auth/supabase/register`, `/api/payments/orders`, webhooks, static/Vite). |
| **Vercel Serverless Adapter (MVP only)** | `api/index.ts`, `src/server/vercelHandler.ts`, `vercel.json`, build artifact `api/_vercelHandler.cjs` | Vercel Serverless Functions | Thin adapter wrapping `createPdiExpressApp()` without `app.listen()`. Enriches `ALLOWED_ORIGINS` from Vercel host headers and injects production defaults only when `VERCEL=1`. |
| **Hostinger KVM 2 Target Runtime** | `dist/server.cjs` + `dist/` (`npm run build`, `npm start`) | Standard Linux VPS + Node.js 20 LTS + Reverse Proxy (Nginx/Caddy) | Runs `startServer()` directly (`node dist/server.cjs`) on `PORT=3000` behind TLS reverse proxy. |

---

## 2. Environment Variables Matrix

### Required Across All Environments (Vercel MVP & Hostinger KVM 2)
- `SUPABASE_URL` / `VITE_SUPABASE_URL`: Target Supabase project URL (`https://ffskadagffdiwsdaszxu.supabase.co`)
- `VITE_SUPABASE_ANON_KEY` (or `VITE_SUPABASE_PUBLISHABLE_KEY`): Public browser key
- `SUPABASE_SECRET_KEY`: Server-side `service_role` / `sb_secret_*` key (NEVER exposed to browser)
- `NODE_ENV`: `production` (or `development` locally)
- `PDI_ENV` / `VITE_PDI_ENV`: Must match (`production` in production; `sandbox` forbidden in production)
- `ALLOWED_ORIGINS`: Comma-separated explicit HTTPS origins (`https://...`)
- `PADDLE_WEBHOOK_SECRET_KEY` / `SLICKPAY_WEBHOOK_SECRET`: Webhook HMAC verification secrets

### Hostinger KVM 2 Specific / Tunable Settings
- `PORT`: Listening port for `dist/server.cjs` (default `3000`)
- `TRUST_PROXY`: Set cleanly (`1` or explicit hop count) behind Nginx reverse proxy on KVM 2
- `PDI_UPLOAD_MAX_BYTES`: Up to `52428800` (50 MB — bucket limit) on KVM 2 (vs `3145728` / 3 MB Vercel Serverless cap)
- `PDI_HTTP_BODY_LIMIT`: Up to `68mb` on KVM 2 (vs `4352kb` Vercel Serverless cap)
- `VERCEL`: Unset / `undefined` on Hostinger KVM 2 (disables Vercel-specific origin/env hooks automatically)

---

## 3. SA-04 Lot 02 Server Contracts

- **Admin Endpoints (`super_admin` active + confirmed email + `admin.settings.manage`):**
  - `GET /api/admin/supabase/settings` → returns whitelisted keys (`["country_restrictions"]`), current validated configuration, explicit `sourceStatus` (`database`, `default_fallback`, `invalid_config`), `isPublic`, `updatedBy`, `updatedByEmail`, `updatedAt`.
  - `PUT /api/admin/supabase/settings/:key` → strictly restricted to whitelist (`country_restrictions`), rejects unknown keys, rejects client actor overrides (`actorUserId`, `x-pdi-actor-id`, etc.), rejects server-managed fields (`updatedBy`, `createdAt`, `updatedAt`), rejects silent coercion and sensitive patterns/keys (`password`, `secret`, `token`, `sb_secret_*`, JWTs, private keys), records fail-closed audit in `public.audit_logs` with compensating rollback if audit insertion fails.
- **Canonical Enforcement (`country_restrictions`):**
  - `GET /api/public/countries` reads `public.app_settings` (`key = 'country_restrictions'`, `is_public = true`). Returns `default_fallback` only if row is absent (or server has no Supabase config); fails closed (`503`) if DB row is invalid or DB query errors.
  - `POST /api/auth/supabase/register` validates `countryCode` via `evaluateCountryEligibility()` **before** license precheck or `auth.admin.createUser`, rejects blocked/unknown countries (`403 auth/country-not-allowed`), fails closed (`503`) on invalid/unavailable DB config, and stores canonical `payment_gateway` and `currency`.
  - `POST /api/payments/orders` enforces `evaluateCountryEligibility()` fail-closed (`403` blocked country / `503` invalid or unavailable config) before creating pending orders and enforces provider/currency consistency.

### Product Currency Note (EUR vs USD Catalog)
`src/pdi/data/pdiGeoData.ts` declares `currency: "USD"` for `US`, `CA`, `SA`, `AE`, and `QA`, whereas `src/pdi/payment/pdiPaymentGateway.ts` currently defines only `PDI_PRICING_DZD` (`DZD`) and `PDI_PRICING_INTERNATIONAL` (`EUR`). Until a dedicated USD tariff catalog is approved by product, countries routed through `paddle` record their country `currency` (`EUR` or `USD`) on user profile metadata while server-authoritative Paddle checkout orders bill in `EUR` per `PDI_PRICING_INTERNATIONAL` (any client attempt to tamper with order currency/amount is rejected `422`).
