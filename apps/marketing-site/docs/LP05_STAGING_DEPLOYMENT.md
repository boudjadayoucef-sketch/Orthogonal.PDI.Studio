# LP-05 — Préparation du déploiement Vercel indépendant & Staging (`apps/marketing-site/`)

> **Statut** : Préparation technique locale et documentaire (`LP-05`).  
> Aucune création de projet Vercel, modification DNS, variable distante ni bascule de production n'est exécutée par ce document.

---

## 1. Architecture de déploiement indépendant

L'application marketing `apps/marketing-site/` est une Single Page Application (SPA) statique React + Vite totalement autonome :

- **Projet Vercel SaaS existant (inchangé)** : déployé depuis la racine du dépôt (`/`) via le `vercel.json` racine (`npm run build:vercel-api && vite build` → `dist/`, rewrites `/api/(.*)` → `/api`). Il continue de servir l'application métier, Supabase Auth, PostgreSQL, les moteurs CAD/ISO/3D et `HomePdi.tsx`.
- **Futur projet Vercel Marketing (séparé)** : déployé depuis le sous-dossier `apps/marketing-site/` avec son propre fichier `apps/marketing-site/vercel.json`, son propre `package.json`, son propre `package-lock.json` et son propre répertoire de sortie `dist/`.
- **Isolation totale** :
  - Zéro fonction serverless `/api/*` dans le projet marketing.
  - Zéro dépendance `@supabase/supabase-js`, `@sanity/client`, `@microsoft/clarity`, `firebase`, `express` ou code `src/pdi/`.
  - Zéro ressource CDN externe requise au runtime (polices système locales, 7 assets statiques locaux, CSS encapsulée `.oe-marketing-root`).

---

## 2. Root Directory Vercel

- **Root Directory** : `apps/marketing-site`
- **Include source files outside of the Root Directory in the Build Step** : désactivé (non requis — le build marketing est 100 % autonome).

---

## 3. Build Command

- **Framework Preset** : `Vite`
- **Install Command** : `npm ci` (exécuté dans `apps/marketing-site/` à partir de `apps/marketing-site/package-lock.json`)
- **Build Command** : `npm run build` (`vite build`)

---

## 4. Output Directory

- **Output Directory** : `dist` (relatif au Root Directory `apps/marketing-site`, générant `apps/marketing-site/dist/`)

---

## 5. Version Node requise

- **Node.js Version dans Vercel** : **`22.x`**
- **Justification de cohérence** :
  - `.github/workflows/ci.yml` exécute le job `marketing` sur `node-version: 22`.
  - `apps/marketing-site/package.json` déclare `"@types/node": "^22.20.8"` avec `typescript ~5.8.2`, `vite ^6.2.3` et `vitest ^5.0.3`.

---

## 6. Variables d'environnement et valeurs placeholders

Toutes les variables du projet Vercel marketing sont exclusivement publiques (`VITE_*`). Aucune clé privée ni aucun jeton serveur ne doit jamais y être renseigné.

| Variable | Obligatoire | Valeur LP-05 (Préparation / Preview isolée) | Rôle & règle de validation |
|---|---|---|---|
| `VITE_MARKETING_PUBLIC_URL` | Non en LP-05 | *(vide)* | Ne pas renseigner tant que le domaine public marketing n'est pas validé. |
| `VITE_SAAS_APP_URL` | Oui | `https://app-staging.orthogonalpdi.invalid` | Placeholder `.invalid` conservé jusqu'à validation du domaine SaaS réel et autorisation de bascule. |
| `VITE_SAAS_HANDOFF_ENABLED` | Oui | `false` | Maintient les destinations externes à l'état `placeholder_unwired` (modales informatives sûres). |
| `VITE_PUBLIC_API_BASE_URL` | Non en LP-05 | *(vide)* | Ne pas renseigner tant que le raccordement backend n'est pas autorisé. |
| `VITE_PUBLIC_ANNOUNCEMENTS_ENABLED` | Oui | `false` | Désactive tout appel HTTP vers le futur endpoint `/api/public/announcements`. |
| `VITE_CLARITY_CONSENT_ENABLED` | Oui | `false` | Désactive tout mécanisme Clarity en LP-05. |
| `VITE_CLARITY_PROJECT_ID` | Non en LP-05 | *(vide)* | Aucun SDK ni identifiant Clarity actif en LP-05. |
| `VITE_DEFAULT_LANGUAGE` | Optionnelle | `en` | Langue par défaut (`en` ou `fr`). |

> **Règle impérative pour le raccordement futur des annonces (`GET /api/public/announcements`)** :  
> Lorsque les annonces publiques seront activées dans un lot ultérieur depuis un domaine marketing distinct de celui du SaaS, **`VITE_PUBLIC_API_BASE_URL` devra obligatoirement désigner l'origine HTTPS réelle du backend SaaS** (par exemple `https://<DOMAINE_SAAS_VALIDE>`). **Une URL relative (`/api/public/announcements`) ne doit pas être utilisée** depuis un projet Vercel marketing séparé, car elle ciblerait l'hôte statique de la vitrine (sans routes `/api/`) au lieu du serveur SaaS.

---

## 7. Headers de sécurité configurés (`apps/marketing-site/vercel.json`)

Un audit préalable de `index.html`, `src/` et `src/styles/marketing.css` confirme qu'aucune police distante, aucun script tiers, aucun style inline (`style=`) ni aucune image `data:image` ne sont utilisés. Les en-têtes suivants s'appliquent sur `/(.*)` sans wildcard permissif :

| En-tête HTTP | Valeur configurée | Rôle |
|---|---|---|
| `Content-Security-Policy` | `default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; frame-src 'none'; object-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; upgrade-insecure-requests` | Bloque tout script/style inline, tout eval, tout chargement tiers ou cadrage iframe tant que le site reste purement statique. |
| `X-Content-Type-Options` | `nosniff` | Empêche le MIME-sniffing des assets statiques. |
| `X-Frame-Options` | `DENY` | Protection anti-clickjacking redondante avec `frame-ancestors 'none'`. |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Limite l'fuite d'URL complètes vers l'extérieur. |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=()` | Désactive les API matérielles et de paiement navigateur non utilisées. |
| `Cross-Origin-Opener-Policy` | `same-origin` | Isole le contexte de navigation de la fenêtre. |
| `Cross-Origin-Resource-Policy` | `same-origin` | Protège les assets statiques contre l'inclusion tierce non autorisée. |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | Force HTTPS après la première visite sur domaine validé. |

> **Évolution prévue lors du raccordement ultérieur** : si `VITE_PUBLIC_API_BASE_URL` est activé sur un domaine SaaS distinct, `connect-src` devra être complété exclusivement par l'origine HTTPS exacte du SaaS (sans `*`). De même, toute activation ultérieure et approuvée de Clarity nécessitera l'ajout explicite de ses hôtes officiels dans `script-src`/`connect-src`.

---

## 8. Procédure de création du projet Vercel séparé

1. Ne modifier en aucun cas le projet Vercel SaaS existant ni le `vercel.json` racine.
2. Dans le dashboard Vercel, sélectionner **Add New → Project** et importer le dépôt cible.
3. Configurer les paramètres suivants avant le premier déploiement :
   - **Root Directory** : `apps/marketing-site`
   - **Framework Preset** : `Vite`
   - **Node.js Version** : `22.x`
   - **Install Command** : `npm ci`
   - **Build Command** : `npm run build`
   - **Output Directory** : `dist`
4. Renseigner les variables d'environnement de la section 6 (avec flags `false` et placeholder `.invalid` en phase de préparation).
5. Enregistrer sans rattacher de domaine de production tant que les contrôles Staging/Preview ne sont pas validés.

---

## 9. Procédure de déploiement Preview / Staging

1. **Preview** : chaque push sur une branche de travail ou Pull Request déclenche automatiquement une URL de prévisualisation Vercel isolée pour le projet marketing (si activé). Vérifier dans les logs Vercel que le build s'exécute bien dans `apps/marketing-site` (`dist/` généré).
2. **Staging** : après validation de la branche dédiée ou création d'un environnement Staging dans Vercel :
   - Associer l'environnement Staging du projet marketing à ses variables dédiées (flags à `false` tant que le raccordement SaaS n'est pas autorisé).
   - Déclencher un déploiement Staging et relever l'URL HTTPS générée par Vercel (ou le sous-domaine Staging une fois le DNS validé).

---

## 10. Contrôles post-déploiement

Après déploiement Preview ou Staging, exécuter systématiquement les vérifications suivantes :

1. **HTTP & CSP** : inspecter les en-têtes de réponse (`curl -I <URL_DEPLOYEE>`) et vérifier la présence de `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` et le statut `200` sur `/` et une route SPA secondaire.
2. **Console & Réseau navigateur** : zéro erreur JS, zéro violation CSP (`Refused to load...`), zéro requête réseau sortante vers Supabase, Sanity, Clarity ou un backend non configuré.
3. **Assets visuels** : vérifier le chargement HTTP `200` de `/assets/favicon-64.png`, `/assets/favicon.svg`, `/assets/apple-touch-icon.png` ainsi que des visuels embarqués (éditeur isométrique, vue 3D, badge PD&I, logo).
4. **Rendu & interactions** : vérifier les 9 blocs dans l'ordre d'origine, le fond blanc `#FFFFFF` de `#studio-live`, le fond `#0A0D10`, le basculement `EN` / `FR`, le rail latéral repliable, les onglets CAD (`2D/Iso Editor` / `3D Spatial View`), la modale Configuration requise et les modales d'avis (`data-integration-status="placeholder_unwired"`).
5. **Non-régression SaaS** : confirmer que l'application SaaS principale (`HomePdi.tsx`, `/api/health`, `/#auth`) reste totalement inchangée et opérationnelle.

---

## 11. Procédure de rollback du projet marketing

Le projet marketing étant indépendant et purement statique :

1. Dans le dashboard Vercel du **projet marketing uniquement**, ouvrir l'onglet **Deployments**.
2. Sélectionner le dernier déploiement validé précédemment et cliquer sur **Promote to Production** (ou **Rollback / Redeploy** selon l'environnement ciblé).
3. En cas de problème majeur sur un domaine custom futur, repasser les flags `VITE_SAAS_HANDOFF_ENABLED` / `VITE_PUBLIC_ANNOUNCEMENTS_ENABLED` / `VITE_CLARITY_CONSENT_ENABLED` à `false` puis redéployer, ou réorienter le routage vers l'état précédent sans aucun arrêt du SaaS.

---

## 12. Liste des prérequis restant à valider avant staging réel

- [ ] Choix et validation humaine des noms de domaine Staging et Production (marketing et SaaS) + enregistrements DNS.
- [ ] Création manuelle du projet Vercel séparé pointant sur `apps/marketing-site` (Node `22.x`).
- [ ] Alignement officiel des tarifs commerciaux entre `PdiAuthPage.tsx` et la section Pricing de la vitrine.
- [ ] Implémentation et déploiement côté SaaS de `GET /api/public/announcements` (`Lot 04-B2`) avant activation de `VITE_PUBLIC_ANNOUNCEMENTS_ENABLED=true`.
- [ ] Ajout de l'origine HTTPS exacte du site marketing dans `ALLOWED_ORIGINS` du backend SaaS et dans `connect-src` de `apps/marketing-site/vercel.json` avant activation des appels cross-origin.
- [ ] Décision et implémentation éventuelle côté SaaS (`PdiUnifiedApp.tsx`) des paramètres sécurisés `?tab=register` et `?returnTo=` par liste blanche stricte d'origines avant passage de `VITE_SAAS_HANDOFF_ENABLED=true`.
- [ ] Décision produit/juridique et ajout des hôtes Clarity autorisés en CSP avant toute future activation de `VITE_CLARITY_CONSENT_ENABLED=true`.

---

## 13. Distinction entre Preview, Staging et Production

| Environnement | Objectif | Sources / Branches | Variables & Flags | Accès / Exposition |
|---|---|---|---|---|
| **Preview** | Valider techniquement chaque PR / branche (build, CSP, rendu responsive) sur URL éphémère Vercel | Branches de feature / PR | Placeholders `.invalid`, tous flags à `false` | URL Vercel générée automatiquement, interne équipe |
| **Staging** | Répéter à l'identique la configuration cible (tests d'intégration inter-apps une fois prérequis validés) | Branche de staging / pré-production dédiée | Origines Staging réelles HTTPS (dès validation), `VITE_PUBLIC_API_BASE_URL` vers SaaS Staging si activé | Sous-domaine Staging dédié ou accès restreint équipe |
| **Production** | Servir la vitrine publique officielle reliée au portail SaaS de production validé | Branche `main` après Go/No-Go complet | Domaines de production validés, CORS/CSP verrouillés sur origines exactes, suivi actif uniquement sur consentement | Domaine vitrine public final |
