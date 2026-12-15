# Contrat d'intégration & Préparation du Staging — `apps/marketing-site/` (Lot LP-04)

> **Statut** : Préparation contractuelle et architecture de staging (`LP-04`).  
> **Non-raccordement volontaire** : ce document et les contrats associés ne déclenchent **aucune bascule de production**, **aucune suppression** de `HomePdi.tsx` / `PdiUnifiedApp.tsx`, et **aucun appel actif** vers Supabase Auth, Sanity ou Clarity.

---

## 1. Synthèse de l'audit technique (Phase 0 — Codebase vérifiée)

| Composant / Domaine | État réel vérifié dans le workspace | Impact pour l'intégration `apps/marketing-site/` |
|---|---|---|
| **Points d'entrée & routage SaaS** | `vercel.json` racine construit le SaaS racine (`npm run build:vercel-api && vite build` → `dist/`), réécrit `/api/(.*)` → `/api` (`api/index.ts` → `api/_vercelHandler.cjs`) et tout le reste → `/index.html`. `src/App.tsx` route `?pdi_workspace=secondary` vers `PdiSecondaryWorkspaceApp`, sinon monte `PdiUnifiedApp`. | `apps/marketing-site/` possède son propre `package.json`, `vite.config.ts` (`dist/`), `vitest.config.ts` et `index.html`, mais le `vercel.json` racine **ne le construit ni ne le déploie**. Un projet Vercel dédié (ou une stratégie multi-projets en LP-05+) est nécessaire pour un déploiement isolé. |
| **Machine à états `PdiUnifiedApp.tsx`** | Gère `stage: "landing" \| "auth" \| "app"` (`sessionStorage` clé `pdi.stage.v4`), synchronisé avec les hash `#landing` / `#commercial`, `#auth` / `#login` / `#connexion`, `#app`, et les routes de récupération (`/auth/reset-password`, `/reset-password`, `type=recovery`, `token_hash`, `code`). `HomePdi.tsx` s'affiche sur `stage === "landing"` ; `PdiIllustratorHome.tsx` est un lanceur interne authentifié dans `stage === "app"` (`activeModule === "home"`). | **Manque identifié pour LP-05+** : `PdiUnifiedApp.tsx` et `PdiAuthPage.tsx` ne gèrent actuellement **aucun paramètre externe `returnTo` / `redirect`** pour renvoyer un utilisateur déconnecté ou annulant la connexion vers un domaine marketing distinct (`onBackToLanding` bascule uniquement vers `#landing` interne, et `handleLogoutToHome` vers `#auth`). |
| **Authentification Supabase** | Client navigateur (`src/lib/supabase.ts`) utilisant uniquement `VITE_SUPABASE_URL` + `VITE_SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_*`, rejet strict des `sb_secret_` et JWT hérités). Toute session est vérifiée côté serveur par `GET /api/auth/supabase/session` (JWT + `public.profiles`, blocage Sandbox, zéro confiance aux métadonnées client ou `localStorage` pour `super_admin`, `emailVerified === true` requis). | `apps/marketing-site/` reste **100 % sans authentification ni SDK Supabase**. Tous les parcours compte (connexion, inscription, réinitialisation) redirigent vers l'application SaaS. |
| **Endpoints publics & Proxy Sanity** | Endpoints publics actifs dans `server.ts` : `/api/health`, `/healthz`, `/api/public/countries`, `/api/health/assets`, `/api/style/main.css`. **`GET /api/public/announcements` N'EXISTE PAS encore** (`SANITY_PUBLIC_PROXY_READY_FOR_B2 = false` dans `src/lib/sanity.ts`, et `sa04SanityServerClient.spec.ts` vérifie son absence dans `server.ts`). Le contrat cible Lot `04-B2` est modélisé dans `src/pdi/superadmin/sa04SanityFoundation.ts`. | Le site marketing doit fonctionner **fail-closed** en état `unavailable` (bloc d'annonces masqué ou neutre, zéro annonce factice, zéro appel direct `*.api.sanity.io` / `*.apicdn.sanity.io`). |
| **Gouvernance Microsoft Clarity** | Politique fail-closed (`src/lib/clarityGovernance.ts`, `clarityLifecycle.ts`, `clarityConsentStorage.ts` clé `pdi.privacy.clarity_consent.v1`, `ClarityConsentBanner.tsx`) : désactivé par défaut (`unavailable`), opt-in versionné sans PII (`2026-12-14.v1` / `04-C.1.v1`), révocation immédiate, bloqué en Sandbox, session authentifiée, `#auth`, workspace, paiement/licences et Admin. **`@microsoft/clarity` est absent de `apps/marketing-site/`.** | Zéro SDK ni cookie dans `apps/marketing-site/` en LP-04. Contrat prêt pour une activation opt-in encadrée en lot ultérieur, sous réserve d'autorisation CSP explicite. |
| **CSP, CORS, Vite & Conflits** | `server.ts` valide `ALLOWED_ORIGINS` en liste blanche stricte sans wildcard `*` en production (`sec01SecurityService.ts`). Le SaaS applique `html, body { background-color: #020617 !important; }` dans `/index.html`, alors que `apps/marketing-site/` isole ses styles sous `.oe-marketing-root` (`#0A0D10` et `#FFFFFF` sur `#studio-live`). La CSP SaaS (`buildContentSecurityPolicy`) autorise `script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https://apis.google.com` (sans domaine Clarity). | 1. Isolation CSS propre tant que les deux apps sont construites séparément.<br>2. Tout appel cross-origin de la vitrine vers `/api/public/announcements` exigera l'ajout de l'origine marketing dans `ALLOWED_ORIGINS` du SaaS.<br>3. **Divergence tarifaire constatée** : `PdiAuthPage.tsx` (`PDI_OFFERS` : `25 € / 49 € / 125 € / 350 €` + DZD) vs maquette marketing LP-03 (`€19–29 / €49–79 / €129–249 / Custom`). Alignement commercial requis avant bascule. |

---

## 2. Contrats d'intégration détaillés (Section 4)

### A. Contrat de Navigation & Gestion des Placeholders

Aucun domaine définitif n'étant encore validé à l'étape LP-04, toutes les URL externes utilisent des **placeholders explicitement typés** (`.invalid` ou non activés) évalués par `src/contracts/navigationContract.ts`.

| Rôle | Variable / Source | Cible contractuelle LP-05+ | Comportement garanti en LP-04 (avant raccordement) |
|---|---|---|---|
| **URL publique du site marketing** | `VITE_MARKETING_PUBLIC_URL` | Placeholder : `<PLACEHOLDER_MARKETING_ORIGIN>` (ex. `https://www-staging.orthogonalpdi.invalid`) | Si absente, HTTP non sécurisé ou domaine `.invalid`/placeholder → considérée **non configurée** (`isConfigured: false`). |
| **URL publique de l'application SaaS** | `VITE_SAAS_APP_URL` | Placeholder : `<PLACEHOLDER_SAAS_ORIGIN>` (ex. `https://app-staging.orthogonalpdi.invalid`) | Tant que `VITE_SAAS_HANDOFF_ENABLED !== "true"` ou que l'origine est un placeholder/invalide, `liveHandoffEnabled = false` et `href = null`. |
| **URL de connexion utilisateur** | `destinations.saasSignIn` | `<SAAS_ORIGIN>/#auth` (onglet `login` dans `PdiUnifiedApp`) | Le bouton footer ouvre `CommercialNoticeModal` (« Raccordement SaaS à venir ») ; aucun lien mort `href="#"` ni route fictive `/login`. |
| **URL d'inscription (Essai 30 jours)** | `destinations.saasSignUp` | `<SAAS_ORIGIN>/#auth` (requiert ajout support `?tab=register` dans `PdiUnifiedApp` en LP-05 si ouverture directe sur inscription souhaitée) | Ouvre `CommercialNoticeModal` avec état `placeholder_unwired`. |
| **URL de récupération de mot de passe** | `destinations.saasResetPassword` | `<SAAS_ORIGIN>/auth/reset-password` (ou `<SAAS_ORIGIN>/#auth` pour déclenchement) | Ouvre `CommercialNoticeModal` sans déclencher d'appel Supabase Auth. |
| **Retour vers le site vitrine depuis le SaaS** | `isAllowedPostAuthReturnUrl()` | Option `?returnTo=<VITE_MARKETING_PUBLIC_URL>` validée par **liste blanche stricte d'origines HTTPS** | **Prérequis LP-05 côté SaaS** : `PdiUnifiedApp` ne traite pas encore `?returnTo=`. Tout paramètre de retour futur devra rejeter `javascript:`, `data:`, URL relatives ambiguës et domaines hors liste blanche (zéro open redirect). |
| **Liens internes & CTA sections** | `useMarketingNavigation.ts` | Ancres de section `#top`, `#studio-live`, `#suite-overview`, `#comparison`, `#compliance`, `#rd-roadmap`, `#pricing` | Opérationnels 100 % localement ; les CTA commerciaux ouvrent `CommercialNoticeModal` de manière sûre. |

### B. Contrat d'Authentification (Supabase — Autorité Unique)

1. **Autorité d'identité unique** : Supabase Auth + vérification serveur `GET /api/auth/supabase/session` dans le SaaS demeurent la seule autorité d'identité.
2. **Zéro manipulation d'identifiants dans `apps/marketing-site/`** :
   - Aucun formulaire de mot de passe, aucune gestion de session JWT, aucun import `@supabase/supabase-js`.
   - Aucun accès aux clés `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, ni même `VITE_SUPABASE_PUBLISHABLE_KEY` sur le site marketing.
3. **Préservation stricte des rôles & du Super Admin** :
   - Le rôle `super_admin`, les capacités `admin.*` et l'exigence `emailVerified === true` ne peuvent jamais être contournés ni transmis par URL/paramètre depuis le site marketing.
   - `HomePdi.tsx`, `PdiAuthPage.tsx` et `PdiUnifiedApp.tsx` restent inchangés en LP-04.

### C. Contrat Sanity CMS (Annonces publiques)

1. **Proxy serveur exclusif** :
   - Aucun import `@sanity/client`, aucun appel navigateur vers `*.api.sanity.io` ou `*.apicdn.sanity.io`, aucune variable `SANITY_API_TOKEN` / `SANITY_WEBHOOK_SECRET` / `VITE_SANITY_*` dans `apps/marketing-site/`.
   - Seul l'endpoint public SaaS cible **`GET {VITE_PUBLIC_API_BASE_URL}/api/public/announcements`** (`cache: "no-store"`, lecture seule) est autorisé une fois implémenté côté SaaS (`Lot 04-B2`).
2. **État réel en LP-04 (`ANNOUNCEMENTS_PROXY_AVAILABLE_IN_BACKEND = false`)** :
   - `server.ts` ne sert pas encore `/api/public/announcements`.
   - `fetchPublicAnnouncements()` dans `src/contracts/announcementsContract.ts` retourne immédiatement en mode fail-closed `status: "unavailable"`, `shouldRenderSection: false`, `announcements: []` sans générer d'erreur réseau 404 dans le navigateur.
   - **Zéro annonce fictive** : aucune donnée simulée n'est affichée tant que le proxy serveur réel n'est pas actif et ne retourne pas au moins un document valide avec `status === "published"`.
3. **Filtrage et sécurité des contenus** :
   - Rejet strict de tout brouillon (`drafts.*`, `status !== "published"`), de balises HTML dans `title`, de balises `<script>`, `<iframe>`, `javascript:`, `on*=` dans `content`, et de tout rendu HTML brut (`dangerouslySetInnerHTML` interdit).

### D. Contrat Microsoft Clarity & Consentement (`04-C.1`)

1. **Absence totale de SDK en LP-04** : `ANALYTICS_SDK_EMBEDDED_IN_LP04 = false` ; `@microsoft/clarity` est absent des dépendances de `apps/marketing-site/`.
2. **Fail-closed par défaut** : tant que `VITE_CLARITY_CONSENT_ENABLED !== "true"` et qu'un consentement explicite versionné n'a pas été enregistré (`pdi.privacy.clarity_consent.v1`, `policyVersion: "2026-12-14.v1"`, `mechanismVersion: "04-C.1.v1"`), aucun chargement SDK ni suivi n'est permis.
3. **Zéro donnée personnelle (PII)** : l'enregistrement de consentement autorise exclusivement les 4 champs `{ policyVersion, mechanismVersion, decision, timestamp }`.
4. **Périmètre strict & blocage contexte sensible** : `evaluateMarketingAnalyticsPolicy()` bloque toute exécution si l'utilisateur est authentifié, en Sandbox, ou sur une route/ancre contenant `auth`, `login`, `register`, `reset-password`, `admin`, `payment`, `billing`, `subscription`, `license`, `isometric`, `sketch`, `cad`, `workspace`.
5. **Compatibilité CSP future** : si Clarity est activé en LP-05+ sur le site vitrine, la directive `script-src` / `connect-src` de l'hébergement marketing devra autoriser explicitement les hôtes officiels Clarity (`https://www.clarity.ms` / `https://*.clarity.ms`) sans recourir à `*` ni modifier la CSP du workspace SaaS authentifié.

### E. Contrat de Langues (`EN` / `FR`) & Cohérence de navigation

1. **Langue par défaut** : `en` (`DEFAULT_LANGUAGE = "en"`, `<html lang="en">` dans `apps/marketing-site/index.html`).
2. **Synchronisation DOM dynamique** : `App.tsx` met à jour `document.documentElement.lang = language` et `data-lang={language}` lors du basculement `EN` / `FR` sans rechargement de page.
3. **Continuité inter-applications (préparation LP-05)** : si l'utilisateur clique sur un CTA SaaS en `FR` ou `EN`, un paramètre non sensible optionnel `?lang=en|fr` pourra accompagner la redirection vers `#auth` (en restant cohérent avec la locale UI SaaS sans jamais altérer la sécurité ou les droits).

---

## 3. Stratégie de déploiement Staging isolé (Section 5)

### Diagnostic de compatibilité actuelle (`apps/marketing-site/` vs racine)

- **Peut-on compiler et prévisualiser `apps/marketing-site/` indépendamment dès aujourd'hui ?**  
  **Oui** : `apps/marketing-site/` dispose de ses propres `package.json`, `package-lock.json`, `vite.config.ts` (`outDir: "dist"`, port dev `3100`, preview `3101`), `vitest.config.ts`, `tsconfig.json` et CSS isolée `.oe-marketing-root`.
- **Le `vercel.json` racine actuel déploie-t-il `apps/marketing-site/` ?**  
  **Non** : le `vercel.json` racine cible exclusivement le cœur SaaS (`buildCommand: "npm run build:vercel-api && vite build"`, `outputDirectory: "dist"`, rewrites `/api/(.*)`). Il ne doit pas être modifié pour le staging marketing.

### Architecture cible recommandée pour le staging (LP-05 — sans modification d'infra en LP-04)

Déployer deux projets distincts et hermétiques :

1. **Projet 1 — Application SaaS (existant, inchangé)** :
   - Racine dépôt (`/`), serveur Express + API `/api/*` + PostgreSQL / Supabase + Auth + Workspace CAD (`HomePdi.tsx` conservée tant que la bascule n'est pas validée).
   - Domaine staging : `<PLACEHOLDER_SAAS_STAGING_ORIGIN>` (ex. `https://app-staging.orthogonalpdi.invalid`).
2. **Projet 2 — Vitrine Marketing (nouveau projet Vercel statique en LP-05)** :
   - **Root Directory** : `apps/marketing-site`
   - **Framework Preset** : `Vite`
   - **Install Command** : `npm ci`
   - **Build Command** : `npm run build`
   - **Output Directory** : `dist`
   - Domaine staging : `<PLACEHOLDER_MARKETING_STAGING_ORIGIN>` (ex. `https://www-staging.orthogonalpdi.invalid`).

### Liste exacte des variables d'environnement (`apps/marketing-site/`, zéro secret)

| Variable | Obligatoire | Valeur LP-04 (Préparation) | Valeur cible Staging (LP-05+) | Rôle |
|---|---|---|---|---|
| `VITE_MARKETING_PUBLIC_URL` | Recommandée | Vide (ou `.invalid`) | Origine HTTPS du site vitrine staging | Origine publique canonique & retour post-auth autorisé |
| `VITE_SAAS_APP_URL` | Oui | `https://app-staging.orthogonalpdi.invalid` | Origine HTTPS du SaaS staging | Origine cible des liens `#auth` et `/auth/reset-password` |
| `VITE_SAAS_HANDOFF_ENABLED` | Oui | `false` | `true` (après validation domaines) | Interrupteur global activant les liens externes vers le SaaS |
| `VITE_PUBLIC_API_BASE_URL` | Conditionnelle | Vide | Origine HTTPS du backend SaaS staging (si cross-origin) | Base URL pour `GET /api/public/announcements` |
| `VITE_PUBLIC_ANNOUNCEMENTS_ENABLED` | Oui | `false` | `true` (uniquement après Lot `04-B2`) | Active la requête HTTP publique vers Sanity proxy |
| `VITE_CLARITY_CONSENT_ENABLED` | Oui | `false` | `false` ou `true` selon validation juridique/CSP | Active l'UI de consentement opt-in Clarity |
| `VITE_CLARITY_PROJECT_ID` | Optionnelle | Vide | ID alphanumérique public (si activé) | Identifiant public projet Clarity |
| `VITE_DEFAULT_LANGUAGE` | Optionnelle | `en` | `en` (ou `fr`) | Langue initiale de l'interface |

> **Rappel sécurité** : aucune clé `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SANITY_API_TOKEN`, `SANITY_WEBHOOK_SECRET`, `CLARITY_API_TOKEN`, `DATABASE_URL` ou secret webhook ne doit jamais exister dans l'environnement du projet `apps/marketing-site/`.

### Changements nécessaires pour le raccordement LP-05 (non appliqués en LP-04)

1. Ajouter un fichier `apps/marketing-site/vercel.json` dédié (dans le sous-dossier uniquement, sans toucher au `vercel.json` racine) pour poser les en-têtes HTTP de sécurité (`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`) et le fallback `/index.html`.
2. Renseigner l'origine exacte du staging marketing dans `ALLOWED_ORIGINS` du backend SaaS afin d'autoriser les requêtes CORS `GET` sur `/api/public/announcements`.
3. Implémenter côté SaaS `GET /api/public/announcements` (Lot `04-B2`) et, si souhaité, le support sécurisé de `?tab=register` / `?returnTo=` par liste blanche dans `PdiUnifiedApp.tsx`.
4. Trancher l'écart commercial entre les offres affichées sur `PdiAuthPage.tsx` (`25 € / 49 € / 125 € / 350 €` + DZD) et celles du site marketing (`€19–29 / €49–79 / €129–249 / Custom`).

---

## 4. Critères Go / No-Go avant la bascule vers LP-05

- [x] `apps/marketing-site/` compile, passe ses tests unitaires/contrats et ses vérifications TypeScript en totale autonomie.
- [x] Zéro import interne SaaS, zéro SDK Auth/Sanity/Clarity, zéro secret dans `src/`, `.env.example` et `dist/`.
- [x] Isolation CSS stricte `.oe-marketing-root` vérifiée (`#studio-live` sur `#FFFFFF`, fond sombre `#0A0D10`).
- [ ] Domaines définitifs staging/production fournis et validés (remplacement des `.invalid`).
- [ ] Alignement tarifaire officiel validé entre la vitrine et le tunnel d'abonnement SaaS.
- [ ] Proxy serveur `GET /api/public/announcements` déployé et testé côté SaaS (`Lot 04-B2`).
- [ ] Revue CORS (`ALLOWED_ORIGINS`) et en-têtes CSP effectuée sur les deux environnements staging avant ouverture publique.
