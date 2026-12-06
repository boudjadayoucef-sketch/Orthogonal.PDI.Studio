# SA-03-FIX-01-R2 / R2-FIX-01 — Modèle Canonique des Clés de Licence, Idempotence Atomique & Procédure de Déploiement

**Projet :** Orthogonal PD&I Studio  
**Lot :** `SA-03-FIX-01-R2` & `SA-03-FIX-01-R2-FIX-01` (Réconciliation applicative + SQL avant migration distante)  
**Backend unique :** Supabase (PostgreSQL 17) — Portabilité préservée pour Hostinger KVM 2  
**Statut d'application :** Code applicatif, migration SQL (`docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql`) et tests locaux prêts et vérifiés sur `PGlite`. **Aucune migration SQL distante appliquée dans ce lot.**

---

## 1. Modèle canonique de stockage des clés de licence (`public.license_keys`)

### 1.1 Contrat de colonnes canoniques
Chaque nouvelle ligne créée via `createLicenseKey()` (`src/server/supabaseSuperAdminSa03Service.ts`) ou normalisée par la migration `docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql` respecte l'invariant strict à trois colonnes :

| Colonne | Format canonique | Contrainte SQL | Visibilité |
| :--- | :--- | :--- | :--- |
| `code` | `SHA256:<64HEX>` (majuscules) | `NOT NULL` + `CHECK (code = 'SHA256:' \|\| upper(code_hash))` | `service_role` uniquement (`SELECT` révoqué pour `authenticated` / `anon`) |
| `code_hash` | `<64hex>` (SHA-256 hex minuscule du code normalisé `upper(trim(raw))`) | `NOT NULL` + `UNIQUE` (`uq_license_keys_code_hash`) + `CHECK (code_hash ~ '^[0-9a-f]{64}$')` | `service_role` uniquement (`SELECT` révoqué pour `authenticated` / `anon`) |
| `code_masked` | `PDI-<PLAN>-****-****-<LAST4>` | `NOT NULL` + `CHECK` interdisant `SHA256:` / 64-hex brut et imposant `****` | Seul identifiant d'affichage exposé aux écrans admin/client |

### 1.2 Invariants de création côté serveur (`createLicenseKey`)
1. Génération CSPRNG 128 bits (`PDI-<PLAN>-<8x4HEX>`).
2. Calcul du hash canonique `code_hash` (`hashLicenseCodeSha256`), du stockage `code = SHA256:<HEX>` (`toHashedLicenseStorageCode`), et du masque `code_masked` (`maskLicenseCodeForDisplay`).
3. Insertion atomique des trois colonnes (`code`, `code_hash`, `code_masked`) et relecture explicite post-écriture des colonnes de contrôle.
4. **Vérification post-écriture bloquante** : si `code` !== `SHA256:<HEX>`, `code_hash` !== hash attendu, ou `code_masked` invalide/vide, le service exécute immédiatement une suppression compensatoire vérifiée (`admin/mutation-verification-failed`, ou `503 admin/rollback-failed` si la suppression échoue) et n'émet jamais le code en clair.
5. `audit_logs` enregistre uniquement `codeMasked`, `hashAlgorithm: "sha256"` et `canonicalHashStored: true` — jamais la clé brute ni son empreinte.

### 1.3 Projections SQL cloisonnées sur `public.license_keys` (`SA-03-FIX-01-R2-FIX-01`)
Toute projection partagée incluant `code` ou `code_hash` dans les lectures administratives a été supprimée (`LICENSE_KEYS_SAFE_ADMIN_COLUMNS` retirée). Chaque requête PostgREST sur `public.license_keys` utilise une projection explicite strictement proportionnée à son besoin métier :

| Projection / Constante | Colonnes SQL sélectionnées | Contient `code` / `code_hash` | Usages exacts |
| :--- | :--- | :--- | :--- |
| `LICENSE_KEYS_ADMIN_SAFE_PROJECTION` | `id, code_masked, type, plan, status, assigned_to_email, assigned_user_id, activated_by_email, activated_by_user_id, activated_at, expires_at, max_users, created_at, updated_at` | Non / Non | `listLicenseKeys()`, `getSubscriptionDetail()`, pré-lecture `mutateLicenseKey()` |
| `LICENSE_KEYS_MUTATION_VERIFY_PROJECTION` | `id, code_masked, status, assigned_to_email, assigned_user_id, expires_at, updated_at` | Non / Non | Vérification post-mutation dans `mutateLicenseKey()` (`assign`, `revoke`, `expire`) |
| `LICENSE_KEYS_ROLLBACK_VERIFY_PROJECTION` | `id, status, assigned_to_email, assigned_user_id, expires_at` | Non / Non | Vérification compensatoire après échec d'audit dans `mutateLicenseKey()` |
| `LICENSE_KEYS_CREATE_VERIFY_PROJECTION` | `id, code, code_hash, code_masked, status, plan, expires_at, max_users` | Oui / Oui *(vérification post-insert uniquement)* | `createLicenseKey()` : contrôle d'intégrité interne post-insert (jamais sérialisé ni journalisé) |
| `LICENSE_KEYS_VALIDATION_INTERNAL_PROJECTION` | `id, code_hash, code_masked, type, plan, status, assigned_to_email, assigned_user_id, activated_by_email, activated_by_user_id, activated_at, expires_at, max_users, created_at, updated_at` | Non / Oui | `validateLicenseKey()` (lookup canonique serveur sur `code_hash` uniquement) |
| `LICENSE_KEYS_LEGACY_VALIDATION_PROJECTION` | `id, code, code_masked, type, plan, status, assigned_to_email, assigned_user_id, activated_by_email, activated_by_user_id, activated_at, expires_at, max_users, created_at, updated_at` | Oui / Non | `validateLicenseKey()` (repli legacy explicite si ligne sans `code_hash` ou pré-migration `42703`/`PGRST204`) |
| `resolveSubscriptionEntitlement` (inline) | `id, status, plan, expires_at` | Non / Non | Vérification de légitimité financière des abonnements liés |
| `LICENSE_PRECHECK_CANONICAL_PROJECTION` (`supabaseRepositories.ts`) | `id, code_hash, plan, status, assigned_to_email, expires_at` | Non / Oui | `registerUserAccount()` pré-contrôle lecture seule canonique |
| `LICENSE_PRECHECK_LEGACY_PROJECTION` (`supabaseRepositories.ts`) | `id, code, plan, status, assigned_to_email, expires_at` | Oui / Non | `registerUserAccount()` repli legacy pré-migration |

---

## 2. Compatibilité ascendante (Legacy), Anti Pass-the-Hash & Politique d'extinction

### 2.1 Garde anti Pass-the-Hash (`isRawLicenseHashInput`)
Avant tout calcul SHA-256 ou appel RPC :
- `validateLicenseKey()` (`src/server/supabaseSuperAdminSa03Service.ts`)
- `registerUserAccount()` et `activateLicenseKey()` (`src/server/supabaseRepositories.ts`)
- `POST /api/licenses/activate` (`server.ts`)
- `public.activate_license_key_atomic(...)` (SQL `SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql`)

rejettent systématiquement (`400 license/invalid-code`) toute entrée correspondant à `^sha256:` (insensible à la casse) ou à une chaîne hexadécimale brute de 64 caractères (`^[0-9a-f]{64}$`). Un attaquant qui disposerait d'une empreinte `code` ou `code_hash` ne peut donc pas l'utiliser comme secret d'activation.

### 2.2 Chemins de lecture explicites (zéro réécriture silencieuse)
- **Chemin canonique prioritaire** : recherche sur `code_hash = sha256(upper(trim(input)))`.
- **Fallback explicite pré-migration / legacy** :
  - Si la colonne `code_hash` est encore absente en base (`42703` / `PGRST204`), ou si une ligne historique pré-backfill n'a pas encore `code_hash`, la recherche vérifie `code` successivement sur :
    1. `SHA256:<64HEX>` (`toHashedLicenseStorageCode`)
    2. `sha256:<64hex>`
    3. `upper(trim(input))` (legacy plaintext)
  - **Aucune écriture silencieuse** (`UPDATE`) n'est effectuée lors des lectures (`validateLicenseKey`, `registerUserAccount`, `listLicenseKeys`). La migration des lignes historiques relève exclusivement de la migration SQL contrôlée après sauvegarde.
- **`listLicenseKeys` (recherche exacte admin)** : si le terme saisi ressemble à un code complet non-hashé, la recherche interroge `code_hash.eq.<hash>` en plus de `code_masked.ilike`, `assigned_to_email.ilike`, `activated_by_email.ilike`, sans jamais renvoyer `code` ni `code_hash`.

### 2.3 Politique d'extinction (Sunset Policy)
1. **Phase R2 (actuelle)** : double écriture canonique à la création (`code`, `code_hash`, `code_masked`) + double lecture (canonique `code_hash` puis fallback legacy sans réécriture).
2. **Après exécution validée de `SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql` sur Staging puis Production** : toutes les lignes existantes sont backfillées et contraintes (`NOT NULL` + `UNIQUE (code_hash)` + `CHECK`).
3. **Phase post-migration (lot ultérieur dédié)** : une fois vérifié qu'aucune base connectée ne contient plus de ligne sans `code_hash`, le fallback legacy de lecture sur `license_keys.code` pourra être retiré proprement.

---

## 3. Contrat d'idempotence atomique (`admin_idempotency_keys` & `sa03_mutate_subscription_atomic`)

### 3.1 Suppression du fallback fragile
`checkRenewalAuditReplay()` (scan `audit_logs` + fallback non atomique) a été **supprimé** de `src/server/supabaseSuperAdminSa03Service.ts`.
Toute mutation d'abonnement passée avec `action === "renew"` ou avec un `idempotencyKey` non vide exige la RPC SQL `public.sa03_mutate_subscription_atomic` ; si la RPC est absente (`42883` / `PGRST202`), le serveur échoue fermé avec `503 commercial/atomic-idempotency-migration-required`.

### 3.2 Clé d'idempotence et empreinte canonique de requête (`request_hash`)
- Table : `public.admin_idempotency_keys` (RLS activée + forcée `FORCE ROW LEVEL SECURITY`, zéro accès `anon` / `authenticated`).
- **Contrat d'unicité canonique réconcilié (`SA-03-FIX-01-R2-FIX-01`)** : `UNIQUE (actor_user_id, scope, resource_id, idempotency_key)` (`uq_admin_idempotency_actor_scope_res_key`), avec `scope = 'subscription_' || v_action` (`'subscription_renew'`, `'subscription_suspend'`, `'subscription_reactivate'`, `'subscription_cancel'`, `'subscription_expire'`, `'subscription_change_plan'`).
  - *Justification technique* : chacune des quatre composantes est fournie et sémantiquement discriminante dans `sa03_mutate_subscription_atomic` (`p_actor_user_id`, `'subscription_' || v_action`, `p_subscription_id`, `v_idemp_key`). Un même `idempotency_key` utilisé par deux acteurs différents, sur deux ressources distinctes ou pour deux actions distinctes (`scope`) ne crée plus de collision artificielle, tandis que toute réutilisation sur le même quadrant `(actor_user_id, scope, resource_id, idempotency_key)` est strictement sérialisée et contrôlée via `request_hash`.
- Empreinte canonique `request_hash` (`64` hex SHA-256) calculée sur la chaîne normalisée avec séparateur unitaire ASCII (`\x1f` / `chr(31)`) :
  - `lower(actor_user_id)`
  - `scope` (`'subscription_' || action`)
  - `lower(subscription_id)`
  - `action`
  - `lower(trim(coalesce(plan, '')))`
  - `trim(coalesce(reason, ''))`
- **Comportement en exécution SQL (`pg_advisory_xact_lock` + `FOR UPDATE`)** :
  1. Verrou transactionnel 2 clés 64 bits : `pg_advisory_xact_lock(hashtext(lower(actor) || ':' || scope), hashtext(lower(resource_id) || ':' || idempotency_key))`.
  2. Purge transactionnelle préalable des clés expirées pour ce quadrant `(actor_user_id, scope, resource_id, idempotency_key)` (`expires_at <= now()`).
  3. Vérification dans `admin_idempotency_keys` sur `(actor_user_id, scope, resource_id, idempotency_key)` :
     - Si la clé existe déjà avec un `request_hash` différent (ex. `plan` ou `reason` modifié) → **rejet `409 commercial/idempotency-key-payload-mismatch`** sans muter `subscriptions`.
     - Si la clé existe avec le même `request_hash` → restitution immédiate de `result_snapshot` (`idempotentReplay: true`) sans modifier l'abonnement ni ré-émettre d'audit.
  4. Sinon : exécution atomique de la mutation d'abonnement + insertion `audit_logs` + enregistrement `admin_idempotency_keys` (`result_snapshot`, `expires_at = now() + interval '30 days'`). En cas d'échec d'audit, PostgreSQL annule l'intégralité de la transaction.
  5. Garde anti-usurpation d'acteur côté Express (`server.ts`) : tout alias client (`actorUserId`, `actor_user_id`, `actorEmail`, `actor_email`, `actorId`, `actor_id`, `x-pdi-actor-id`, `x-actor-id`) est rejeté en `403 admin/forbidden-client-actor-override`.

### 3.3 Rétention et purge (`expires_at`)
- Chaque clé d'idempotence a un TTL de **30 jours** (`expires_at = now() + interval '30 days'`), indexé par `idx_admin_idempotency_expires_at`.
- Purge opportuniste intégrée à chaque appel de `sa03_mutate_subscription_atomic` sur les clés expirées, complétable côté DBA par une tâche planifiée `DELETE FROM public.admin_idempotency_keys WHERE expires_at <= now();`.

---

## 4. Procédure de déploiement manuel distant (`SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql`)

> **Avertissement strict :** Ce script modifie le format stocké dans `public.license_keys.code` pour les clés historiques encore en clair. Il est **interdit** de l'exécuter sans sauvegarde préalable et sans exécution préalable sur un environnement Staging.

### Étape 1 — Requêtes de pré-validation en lecture seule (Staging puis Production)
Exécuter ces contrôles avant toute transaction DDL :
```sql
-- 1. Codes NULL ou vides
SELECT id, status FROM public.license_keys WHERE code IS NULL OR btrim(code) = '';

-- 2. Codes ambigus (64 hex nus non préfixés SHA256:)
SELECT id, status FROM public.license_keys WHERE btrim(code) ~* '^[0-9a-f]{64}$';

-- 3. Collisions de normalisation (deux lignes produisant le même hash canonique)
WITH normalized AS (
  SELECT id,
    CASE
      WHEN upper(btrim(code)) LIKE 'SHA256:%' THEN lower(substring(btrim(code) FROM 8))
      ELSE encode(extensions.digest(convert_to(upper(btrim(code)), 'UTF8'), 'sha256'), 'hex')
    END AS target_hash
  FROM public.license_keys
)
SELECT target_hash, count(*), array_agg(id)
FROM normalized
GROUP BY target_hash
HAVING count(*) > 1;
```

### Étape 2 — Sauvegarde obligatoire avant migration
Réaliser une sauvegarde chiffrée hors ligne de `public.license_keys` (et des tables liées) :
```bash
pg_dump --format=custom --table=public.license_keys --table=public.subscriptions --table=public.audit_logs "$DATABASE_URL" -f "backup_pre_sa03_fix01_r2_$(date +%Y%m%d_%H%M%S).dump"
```

### Étape 3 — Test complet sur Staging
1. Exécuter `docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql` sur Staging dans une session `service_role` / propriétaire SQL.
2. Vérifier que le script se termine sans erreur (les assertions `DO $$` pré-vol et post-DDL valident automatiquement l'intégrité).
3. Tester les parcours API Staging : création de clé, validation, activation (`POST /api/licenses/activate`), rejet pass-the-hash (`400`), renouvellement idempotent + rejeu snapshot + rejet payload mismatch (`409`).

### Étape 4 — Application contrôlée en Production & requêtes de vérification post-migration
1. Appliquer `docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql` en Production (en fenêtre de maintenance courte).
2. Exécuter les vérifications post-migration :
```sql
-- Zéro ligne non conforme restante
SELECT count(*) AS invalid_rows
FROM public.license_keys
WHERE code !~ '^SHA256:[0-9A-F]{64}$'
   OR code_hash !~ '^[0-9a-f]{64}$'
   OR code <> 'SHA256:' || upper(code_hash)
   OR code_masked IS NULL
   OR code_masked NOT LIKE '%****%';

-- Privilèges colonnes sur license_keys pour authenticated
SELECT column_name, privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public' AND table_name = 'license_keys' AND grantee = 'authenticated'
ORDER BY column_name;

-- État du Super Admin principal
SELECT id, email, role, status
FROM public.profiles
WHERE id = '7243efe7-113d-45f2-8f2e-044799b25ff0';
```

### Étape 5 — Limites explicites de rollback SQL
- **Irréversibilité cryptographique du backfill** : SHA-256 étant une fonction à sens unique, une fois `code` remplacé par `SHA256:<64HEX>`, les anciennes clés en clair ne peuvent **pas** être recalculées depuis la base seule. Tout retour arrière complet vers des codes en clair historiques nécessite impérativement la restauration de la sauvegarde `pg_dump` prise à l'Étape 2.
- **Rollback structurel (DDL/RPC uniquement)** : en cas d'incident sur les nouvelles RPC/contraintes après backup disponible, restaurer `public.license_keys` depuis le dump, puis supprimer `sa03_mutate_subscription_atomic` et `admin_idempotency_keys` si nécessaire.

---

## 5. Rapport d'audit des privilèges SQL `SECURITY DEFINER`

Les deux fonctions critiques définies dans `docs/migrations/SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql` respectent le durcissement maximal PostgreSQL 17 :

| Fonction | Signatures uniques | `SECURITY DEFINER` & `search_path` | Garde interne | Privilèges `EXECUTE` |
| :--- | :--- | :--- | :--- | :--- |
| `public.activate_license_key_atomic(uuid, text, text)` | `1` signature (0 overload vérifié post-DDL) | `SECURITY DEFINER`, `SET search_path = pg_catalog, public, auth` | `IF NOT public.is_service_role() THEN RAISE EXCEPTION 'Forbidden...'` | `PUBLIC`: révoqué, `anon`: révoqué, `authenticated`: révoqué, `service_role`: accordé |
| `public.sa03_mutate_subscription_atomic(uuid, uuid, text, text, text, text)` | `1` signature (0 overload vérifié post-DDL) | `SECURITY DEFINER`, `SET search_path = pg_catalog, public, auth` | `IF NOT public.is_service_role() THEN RAISE EXCEPTION 'Forbidden...'` | `PUBLIC`: révoqué, `anon`: révoqué, `authenticated`: révoqué, `service_role`: accordé |

De plus, sur `public.license_keys` :
- `REVOKE SELECT ON TABLE public.license_keys FROM authenticated;` suivi de `GRANT SELECT (id, type, plan, status, assigned_to_email, assigned_user_id, activated_by_email, activated_by_user_id, activated_at, expires_at, max_users, created_at, updated_at, code_masked) ON TABLE public.license_keys TO authenticated;`
- Préserve la compatibilité `MIG-02` (`SELECT id FROM public.license_keys`) tout en bloquant au niveau privilèges SQL toute lecture directe de `code` et `code_hash` par `authenticated` ou `anon`.

---

## 6. Rapport de protection du compte Super Admin principal

- **Identité protégée :**
  - `id` : `7243efe7-113d-45f2-8f2e-044799b25ff0`
  - `email` : `orthogonaleng@gmail.com`
  - `role` : `super_admin`
  - `status` : `active`
- **Vérifications effectuées dans `SA-03-FIX-01-R2` & `SA-03-FIX-01-R2-FIX-01` :**
  - Aucune modification de `auth.users` ou des données de production ; aucun second compte `super_admin` créé.
  - La migration SQL `SA-03_FIX01_LICENSE_HASH_AND_IDEMPOTENCY.sql` ne modifie ni `public.profiles` ni les politiques RLS d'identité Super Admin.
  - Les tests `PGlite` (`sa03CommercialManagement.spec.ts` `C3`) et les tests d'intégration HTTP (`B3`) vérifient explicitement que l'enregistrement `7243efe7-113d-45f2-8f2e-044799b25ff0` (`orthogonaleng@gmail.com`, `super_admin`, `active`) demeure strictement inchangé et unique.
