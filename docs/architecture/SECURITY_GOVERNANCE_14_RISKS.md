# Gouvernance Sécurité Permanente — Matrice des 14 Risques (`S01`–`S14`)

**Référentiel :** Workflow 4.3 — Orthogonal PD&I Studio (Architecture cible 100 % Supabase / Portabilité Hostinger KVM 2)  
**Dernier audit intégré :** `SA-03-FIX-01` (4 décembre 2026)  
**Règle d'intégrité :** Aucun contrôle n'est déclaré `PASS` sans preuve locale vérifiable (code + tests exécutés). Les configurations distantes (Supabase Cloud, Vercel Production, historique GitHub Actions) restent explicitement `À AUDITER` tant qu'elles n'ont pas été inspectées en session autorisée.

---

## 1. Matrice transversale des 14 risques

| ID | Risque | Statut | Périmètre & Contrôles implémentés | Fichiers responsables | Tests liés | Lot Roadmap |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **S01** | Routes admin non protégées | `PASS` (local/HTTP) / `À AUDITER` (prod Vercel) | Double barrière `requireSupabaseSuperAdmin` + `requireSupabaseAdminCapability` sur `/api/admin/**` et `/api/admin/supabase/commercial/**` ; identité résolue uniquement via JWT + `public.profiles` ; UI gated dans `PdiUnifiedApp.tsx`. | `server.ts`, `src/server/supabaseAuth.ts`, `src/pdi/superadmin/PdiUnifiedApp.tsx` | `sa01SuperAdminFoundation.spec.ts`, `sa02SuperAdminUsersAndObservability.spec.ts`, `sa03CommercialManagement.spec.ts` | `SA-01`, `SA-02`, `SA-03` |
| **S02** | IDOR (accès aux données d'un autre client) | `PASS` | Politiques RLS strictes `MIG-06` (`projects`, `project_files`, `project_members`, `payments`, `subscriptions`, `license_keys`, `notifications`) + vérification `session.userId` côté serveur (`server.ts`, `supabaseRepositories.ts`). Aucune route client `/api/invoices` exposée sans auth. | `supabase/migrations/20261128000100_mig06_supabase_complete_schema.sql`, `server.ts`, `src/server/supabaseRepositories.ts` | `mig06P0Fixes.spec.ts`, `sa03CommercialManagement.spec.ts` (C1) | `MIG-06`, `SA-03`, `SA-04` |
| **S03** | Clés API & secrets exposés côté frontend | `PASS` | `service_role` et `SUPABASE_SECRET_KEY` strictement serveur ; `.env*` ignoré par `.gitignore` ; aucune exposition de `codeHash` / `codeHashPrefix` au navigateur après `SA-03-FIX-01` ; `SECRET_SCAN_LEAKS=0` dans `src/` et `dist/`. | `.gitignore`, `.env.example`, `src/lib/supabaseSuperAdminSa03Api.ts`, `src/pdi/superadmin/Sa03LicenseKeysSection.tsx`, `src/server/supabaseSuperAdminSa03Service.ts` | `sa01SuperAdminFoundation.spec.ts`, `sa03CommercialManagement.spec.ts` (A3), Secret Scanner local | `SA-01`, `SA-03-FIX-01` |
| **S04** | Manipulation des prix depuis le navigateur | `PARTIEL` | Création de commande `/api/payments/orders` : prix, devise et fournisseur calculés exclusivement côté serveur (`pendingOrderRoute.ts` + `pdiPaymentGateway.ts`), rejet `422` de toute falsification client. Écart restant : comparaison montant/devise webhook Paddle avant réactivation auto-completion. | `src/security/payments/pendingOrderRoute.ts`, `src/pdi/payment/pdiPaymentGateway.ts`, `src/security/webhooks/paymentOrderAssociation.ts` | Tests `src/security/payments/*`, `sa03CommercialManagement.spec.ts` | `SA-03-FIX-01`, `Pré-Beta` |
| **S05** | Quantités négatives ou abusives | `PASS` | Validation stricte `typeof maxUsers === "number"`, entier fini, bornes `[1..1000]` et plafonds par plan (`basic:1, pro:5, team:50, enterprise:1000`) sans coercition `Number()` dans `server.ts` ; pagination bornée `[1..100]` ; `batchSize` réconciliation `[1..200]`. | `server.ts`, `src/server/supabaseSuperAdminSa03Service.ts` | `sa03CommercialManagement.spec.ts` (SA-03-FIX-01 A4) | `SA-03-FIX-01` |
| **S06** | Faux paiements & contournement webhook | `PARTIEL` | Signature HMAC-SHA256 rawBody Paddle + fenêtre anti-replay + lease fencing atomique ; aucune activation sur `/success` ; Slick-Pay fail-closed (`canAutoActivate: false`). Module Paiements maintenu `PARTIEL` (`refundSupported=false`, `manualConfirmSupported=false`, `slickPayWebhookActive=false`). | `src/security/webhookAuth.ts`, `src/security/webhooks/paymentWebhookProcessor.ts`, `src/pdi/payment/pdiPaymentGateway.ts`, `src/server/supabaseSuperAdminSa03Service.ts` | `src/security/tests/webhook*.spec.ts`, `sa03CommercialManagement.spec.ts` (B2) | `SA-03`, `Pré-Beta` |
| **S07** | Codes promo infinis & concurrence | `NON APPLICABLE` (promos) / `PASS` (concurrence SA-03) | Aucun système de codes promo/coupons n'existe dans le codebase. Sur `renew` et mutations SA-03 : mutex par ressource (`withResourceLock`), CAS optimiste (`status`/`plan`/`current_period_end`), RPC SQL `FOR UPDATE` + `admin_idempotency_keys` proposée. | `src/server/supabaseSuperAdminSa03Service.ts`, `docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql` | `sa03CommercialManagement.spec.ts` (A2 concurrence + PGlite) | `SA-03-FIX-01` (`Promos: Pré-Beta si ajoutés`) |
| **S08** | Mass assignment & escalade de rôle | `PASS` | Trigger SQL `guard_profile_privileged_fields()` + rejet `admin/forbidden-client-actor-override` + listes blanches strictes SA-02/SA-03 ; rôles jamais lus depuis `user_metadata` / `app_metadata`. | `supabase/migrations/20261123000100_mig02_supabase_core_schema.sql`, `src/server/supabaseSuperAdminSa02Service.ts`, `src/server/supabaseSuperAdminSa03Service.ts` | `sa01SuperAdminFoundation.spec.ts`, `sa02SuperAdminUsersAndObservability.spec.ts`, `sa03CommercialManagement.spec.ts` (B1, B3) | `SA-01`, `SA-02`, `SA-03` |
| **S09** | OTP, Magic Link & brute-force | `PARTIEL` / `À AUDITER` (Supabase distant) | `BoundedRateLimiter`, `EmailAntiBombingThrottler`, rate-limiting `/api` dans `server.ts`, gestion `429` sur `resetPasswordForEmail`. Paramètres Auth distants Supabase (TTL OTP, max tentatives, CAPTCHA, rate limits SMTP) non vérifiables hors ligne. | `src/security/sec01SecurityService.ts`, `server.ts`, `src/lib/supabaseAuth.ts` | `src/security/tests/sec01*.spec.ts` | `Pré-Beta`, `Pré-Prod MVP` |
| **S10** | Prompt injection & outils IA | `À DÉVELOPPER` | Aucun LLM cloud ni appel Gemini/YOLO actif aujourd'hui (`openCvSketchDetector.ts` 100 % OpenCV local). Tout futur lot IA (Vision/Assistant/Génération) devra isoler les entrées utilisateur, interdire l'exécution de commandes SQL/Admin par le modèle et appliquer des schémas stricts. | `src/pdi/sketch/openCvSketchDetector.ts` (local sans LLM) | À créer lors du lot IA | `Post-SA-04 / Lot IA` |
| **S11** | XSS & contenu utilisateur non échappé | `PARTIEL` | JSX React échappe par défaut, mais des rendus HTML directs (`innerHTML` / `document.write`) existent dans les modules d'export/impression et calculateurs historiques (hors périmètre SA-03). Remédiation planifiée via échappement HTML strict / DOMPurify. | `src/components/project-management/views/RapportMensuelView.tsx`, `src/components/project-management/hooks/useExportHandlers.ts`, `src/pdi/impression/IsoPrintModal.tsx`, `src/components/Calculators.tsx` | À ajouter dans le lot Export/SA-04 | `SA-04` |
| **S12** | Uploads & fichiers malveillants | `PARTIEL` | Supabase Storage (`/api/files*`) : bucket privé, validation magic-bytes + en-têtes exécutables, IDOR projet, URLs signées courtes, réconciliation. Écarts restants : import SVG client dans `IsometrieModuleV48d.tsx` sans assainisseur SVG et absence de scan antivirus asynchrone. | `server.ts`, `src/server/supabaseStorageService.ts`, `src/pdi/isometric/engine/IsometrieModuleV48d.tsx` | `mig06P0Fixes.spec.ts` (LOT P0-03 & A-03) | `MIG-06`, `Pré-Beta` |
| **S13** | Fuites `.env` & historique Git | `PARTIEL` (local `PASS`, distant `À AUDITER`) | `.gitignore` bloque `.env*` et clés ; `.env.example` ne contient que des placeholders ; scan regex local `0` fuite. Historique `.git` et journaux GitHub Actions distants non inspectables depuis la sandbox AI Studio. | `.gitignore`, `.env.example`, `.github/workflows/security.yml` | Scan local regex (`SECRET_SCAN_LEAKS=0`) | `SA-01`..`MVP` |
| **S14** | Injection SQL & PostgREST | `PASS` | Requêtes PostgREST paramétrées + `escapePostgrestIlike` (durci pour `\`) + validation UUID/ISO stricte ; RPC `SECURITY DEFINER` avec `SET search_path = pg_catalog, public, auth` et garde `is_service_role()`. | `src/server/supabaseSuperAdminSa03Service.ts`, `supabase/migrations/20261128000100_mig06_supabase_complete_schema.sql`, `docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql` | `mig06P0Fixes.spec.ts`, `sa03CommercialManagement.spec.ts` (C1) | `MIG-06`, `SA-03-FIX-01` |

---

## 2. Portes de sécurité obligatoires par lot (`SA-04` → `MVP`)

### Porte d'entrée (avant écriture de code)
1. Vérification du `HEAD` réel du workspace et identification explicite des écarts de baseline.
2. Audit *read-only* des fichiers cibles et des politiques RLS / RPC SQL associées.
3. Aucun nouveau champ sensible (secret, hash, token, `service_role`) exposé côté navigateur ni journalisé dans `audit_logs`.

### Porte de sortie (avant validation d'un lot)
1. `npx tsc --noEmit` sans erreur.
2. Suite de tests ciblée + suite complète `npx vitest run` (`100 %` PASS sans suppression de test).
3. `npm run build` (client Vite + vérifications build serveur) + `npm run lint` sans erreur.
4. Scan local de fuites de secrets (`SECRET_SCAN_LEAKS=0`) sur le code source et `dist/`.
5. Séparation explicite dans le rapport final entre : preuves locales vérifiées, propositions SQL non appliquées, et configurations distantes (`À AUDITER`).

### Conditions de réévaluation obligatoire
Toute modification touchant l'un des éléments suivants déclenche une réévaluation immédiate des risques associés :
- Ajout/modification d'une route `/api/**` ou politique RLS (`S01`, `S02`, `S08`, `S14`).
- Activation d'un webhook ou fournisseur de paiement (`Paddle` auto-completion, `Slick-Pay` : `S04`, `S06`).
- Intégration de code promo/remise (`S05`, `S07`).
- Activation d'un assistant IA / Vision cloud (`S10`).
- Modification des exports HTML/PDF/SVG ou de l'upload (`S11`, `S12`).
