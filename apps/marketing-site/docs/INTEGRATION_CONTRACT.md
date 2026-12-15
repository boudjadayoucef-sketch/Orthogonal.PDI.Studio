# Contrat d'intégration — Module autonome `apps/marketing-site`

## 1. Indépendance du module

Le dossier `apps/marketing-site/` constitue une application front-end autonome et isolée dédiée exclusivement au site marketing et à la présentation publique d'**Orthogonal PD&I Studio**.

- **Zéro couplage avec le cœur SaaS** : le module ne partage ni store, ni contexte d'authentification, ni moteur métier (2D, isométrique, 3D, routage, normatif), ni composant interne du workspace (`HomePdi`, `PdiUnifiedApp`, `PdiAuthPage`, `PdiInfoModals`, `NetworkAnimation`).
- **Isolation CSS stricte** : l'ensemble des styles est encapsulé sous la classe racine `.oe-marketing-root` avec un point d'entrée `index.html` distinct (fond de base `#0A0D10`, sans dépendance au `#020617 !important` du SaaS racine).
- **Correction visuelle confirmée (LP-01 / LP-02)** : dans le document HTML source de référence (`docs/source-reference/orthogonal_engineering_landing_v3_3_5_updated.html`), la classe `.showcase-white-section` de `#studio-live` contenait par erreur `background-color: #46da84`. Conformément à la décision éditoriale validée, la surface `#studio-live` du module autonome utilise exclusivement le fond blanc **`#FFFFFF`**.

## 2. Commandes autonomes (développement, test, lint et build)

Toutes les commandes s'exécutent directement depuis `apps/marketing-site/` (ou avec `--prefix apps/marketing-site`) indépendamment du projet racine :

```bash
# Démarrage du serveur de développement isolé (port 3100, distinct du port 3000 du SaaS)
npm --prefix apps/marketing-site run dev

# Vérification TypeScript stricte
npm --prefix apps/marketing-site run lint

# Suite de tests Vitest autonome
npm --prefix apps/marketing-site test

# Build de production isolé (génère apps/marketing-site/dist/)
npm --prefix apps/marketing-site run build
```

## 3. Variables d'environnement publiques prévues

Aucune variable privée, aucun jeton et aucun secret serveur ne doivent figurer dans `.env*` côté navigateur ou dans le bundle `dist/`. Seules les variables publiques suivantes préfixées par `VITE_` sont prévues (voir `.env.example`) :

| Variable | Obligatoire (LP-03+) | Rôle futur |
|---|---|---|
| `VITE_SAAS_APP_URL` | Oui | Origine publique de l'application SaaS (ex. `https://app.orthogonalpdi.com`) utilisée par les CTA commerciaux et liens de compte (`/#auth`) sans coder en dur d'URL privée. |
| `VITE_PUBLIC_API_BASE_URL` | Non (vide = même origine) | Base URL publique servant à interroger exclusivement les contrats HTTP publics documentés du backend SaaS (aucune route privée ni admin). |

## 4. Restrictions strictes sur les imports et dépendances

Il est **strictement interdit** d'importer dans `apps/marketing-site/` :

- Tout fichier du cœur SaaS (`src/pdi/**`, `src/server/**`, `src/security/**`, `src/lib/**`, `server.ts`, `PdiInfoModals`, `NetworkAnimation`, `HomePdi`, `PdiUnifiedApp`, `PdiAuthPage`, moteurs 2D/ISO/3D/normatifs).
- `@supabase/supabase-js` ou toute logique d'authentification / gestion de session / RBAC / Super Admin.
- `@sanity/client`, les variables `SANITY_API_TOKEN` / `SANITY_WEBHOOK_SECRET`, ou tout appel réseau direct vers `*.api.sanity.io` ou `*.apicdn.sanity.io`.
- `@microsoft/clarity` en dehors d'une implémentation opt-in strictement conforme à la gouvernance `04-C.1` prévue en LP-04.

## 5. Statut du proxy public Sanity (non disponible à ce stade)

- Le proxy serveur public cible **`GET /api/public/announcements`** (Lot `04-B2`) **n'est pas considéré comme disponible** durant le Lot `LP-02`.
- Dans le cœur SaaS actuel, le client `src/lib/sanity.ts` maintient `SANITY_PUBLIC_PROXY_READY_FOR_B2 = false`.
- En conséquence, lors de l'intégration éditoriale en lot ultérieur (`LP-04`), le module marketing devra :
  1. Interroger uniquement `GET {VITE_PUBLIC_API_BASE_URL}/api/public/announcements` en lecture seule avec `cache: "no-store"` ;
  2. Afficher uniquement les annonces publiées (`status === "published"`, rejet strict de tout `draft` / `drafts.*`) sans HTML brut injecté ;
  3. Gérer explicitement et proprement les états `loading`, `available`, `empty`, `unconfigured`, `unavailable` et `error` sans jamais simuler ni inventer d'annonces factices.

## 6. Garanties Clarity & confidentialité requises pour LP-04 (Gouvernance 04-C.1)

Aucun SDK Clarity n'est embarqué ou activé en `LP-02`. Lorsque le suivi analytique public sera étudié en `LP-04`, il devra impérativement respecter les invariants suivants :

1. **Opt-in explicite obligatoire (fail-closed)** : Clarity reste totalement inactif et non chargé par défaut tant que le visiteur n'a pas exprimé un consentement positif explicite.
2. **Révocation immédiate** : l'utilisateur doit pouvoir refuser ou révoquer son consentement à tout moment, neutralisant immédiatement toute télémétrie.
3. **Périmètre strictement public et non authentifié** : Clarity ne doit jamais s'exécuter dans les parcours applicatifs authentifiés, espaces de travail, ni en présence de données personnelles (`PII`) ou d'environnement Sandbox non autorisé.
4. **Conformité CSP** : toute intégration ultérieure doit rester compatible avec les directives `Content-Security-Policy` validées côté production sans élargir abusivement `script-src`.

## 7. Principe de déploiement indépendant

Le module `apps/marketing-site/` est conçu pour être compilé (`dist/` propre) et déployé indépendamment du cœur SaaS (domaine vitrine public séparé ou cible de routage dédiée). La page historique `HomePdi` reste intacte et opérationnelle dans le cœur SaaS jusqu'à la bascule progressive validée en fin de trajectoire.
