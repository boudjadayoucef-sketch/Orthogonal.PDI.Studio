/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — MIG-06-REMOTE-ALIGNMENT-09 (Sections 5 & 6)
 * Spécification exacte des politiques RLS des 17 tables publiques et
 * diagnostics SQL lecture seule (`PASS` / `FAIL` / `NOT_VERIFIABLE`)
 * ============================================================================
 *
 * Ce module définit la spécification explicite et exhaustive :
 * - des 17 tables publiques (`public.*`) avec RLS activé et forcé ;
 * - des 57 politiques RLS exactes attendues (nom, commande, rôles, USING, WITH CHECK) ;
 * - des 20 signatures `regprocedure` de fonctions SQL (`owner`, `SECURITY DEFINER/INVOKER`, `search_path`, ACL) ;
 * - des 4 politiques normalisées sur `storage.objects` (SELECT authenticated, INSERT/UPDATE/DELETE service_role) ;
 * - des privilèges table effectifs et hérités sur `storage.objects` (PUBLIC, anon, authenticated, service_role).
 *
 * Règles de verdict strictes :
 * - Chaque contrôle renvoie exclusivement `PASS`, `FAIL` ou `NOT_VERIFIABLE`.
 * - Aucun contrôle ne repose sur un simple nombre minimal de politiques.
 * - Toute politique manquante, supplémentaire, permissive inattendue, mauvais rôle,
 *   mauvaise commande, mauvaise expression `USING` ou mauvaise expression `WITH CHECK`
 *   fait basculer le diagnostic en `FAIL`.
 * - Tout défaut d'accès au catalogue (`pg_policies`, `pg_class`, `pg_proc`, `storage.*`, `auth.users`)
 *   renvoie explicitement `NOT_VERIFIABLE` (jamais `PASS`).
 */

export type DiagnosticVerdict = "PASS" | "FAIL" | "NOT_VERIFIABLE";

export interface ExpectedRlsPolicySpec {
  readonly tablename: string;
  readonly policyname: string;
  readonly cmd: "SELECT" | "INSERT" | "UPDATE" | "DELETE" | "ALL";
  readonly roles: "{service_role}" | "{authenticated}";
  readonly qual: string | null;
  readonly withCheck: string | null;
}

/**
 * Spécification exhaustive des 57 politiques RLS attendues sur les 17 tables publiques
 * (alignée sur les migrations `20261123000200`, `20261123000300` et `20261128000200`).
 *
 * Remarque de normalisation PostgreSQL :
 * `pg_policies` déparse `col IN ('a', 'b')` en `(col = ANY (ARRAY['a'::text, 'b'::text]))`.
 * La fonction de normalisation SQL compare les expressions après suppression des espaces,
 * parenthèses, casts `::text`/`::uuid` et préfixes `public.`.
 */
export const EXPECTED_17_TABLES_RLS_SPEC: readonly ExpectedRlsPolicySpec[] = [
  // 1. public.profiles (5 politiques)
  {
    tablename: "profiles",
    policyname: "profiles_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "profiles",
    policyname: "profiles_select_self_or_super_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "((id = auth.uid()) OR is_super_admin())",
    withCheck: null,
  },
  {
    tablename: "profiles",
    policyname: "profiles_select_admin_support_readonly",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "is_admin_or_super_admin()",
    withCheck: null,
  },
  {
    tablename: "profiles",
    policyname: "profiles_insert_self_client_only",
    cmd: "INSERT",
    roles: "{authenticated}",
    qual: null,
    withCheck:
      "((id = auth.uid()) AND (role = 'client') AND (status = 'pending_activation') AND (account_type = 'basic') AND (subscription_plan = 'monthly') AND (firebase_uid IS NULL))",
  },
  {
    tablename: "profiles",
    policyname: "profiles_update_self_presentation_only",
    cmd: "UPDATE",
    roles: "{authenticated}",
    qual: "(id = auth.uid())",
    withCheck: "(id = auth.uid())",
  },

  // 2. public.user_identity_mappings (2 politiques)
  {
    tablename: "user_identity_mappings",
    policyname: "identity_mappings_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "user_identity_mappings",
    policyname: "identity_mappings_select_self_or_super_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "((supabase_user_id = auth.uid()) OR is_super_admin())",
    withCheck: null,
  },

  // 3. public.projects (5 politiques)
  {
    tablename: "projects",
    policyname: "projects_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "projects",
    policyname: "projects_select_member_or_super_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "((owner_id = auth.uid()) OR is_project_member(id) OR is_super_admin())",
    withCheck: null,
  },
  {
    tablename: "projects",
    policyname: "projects_insert_owner_only",
    cmd: "INSERT",
    roles: "{authenticated}",
    qual: null,
    withCheck: "((auth.uid() IS NOT NULL) AND (owner_id = auth.uid()))",
  },
  {
    tablename: "projects",
    policyname: "projects_update_authorized_member",
    cmd: "UPDATE",
    roles: "{authenticated}",
    qual: "can_edit_project(id)",
    withCheck: "can_edit_project(id)",
  },
  {
    tablename: "projects",
    policyname: "projects_delete_owner_or_super_admin",
    cmd: "DELETE",
    roles: "{authenticated}",
    qual: "((owner_id = auth.uid()) OR is_super_admin())",
    withCheck: null,
  },

  // 4. public.project_members (5 politiques)
  {
    tablename: "project_members",
    policyname: "project_members_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "project_members",
    policyname: "project_members_select_self_or_owner_or_super_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "((user_id = auth.uid()) OR is_project_owner(project_id) OR is_super_admin())",
    withCheck: null,
  },
  {
    tablename: "project_members",
    policyname: "project_members_insert_project_owner_only",
    cmd: "INSERT",
    roles: "{authenticated}",
    qual: null,
    withCheck:
      "(is_project_owner(project_id) AND (member_role = ANY (ARRAY['editor', 'viewer'])) AND ((invited_by IS NULL) OR (invited_by = auth.uid())))",
  },
  {
    tablename: "project_members",
    policyname: "project_members_update_project_owner_only",
    cmd: "UPDATE",
    roles: "{authenticated}",
    qual: "is_project_owner(project_id)",
    withCheck:
      "(is_project_owner(project_id) AND (member_role = ANY (ARRAY['editor', 'viewer'])))",
  },
  {
    tablename: "project_members",
    policyname: "project_members_delete_owner_or_self_leave",
    cmd: "DELETE",
    roles: "{authenticated}",
    qual: "(is_project_owner(project_id) OR (user_id = auth.uid()))",
    withCheck: null,
  },

  // 5. public.project_files (5 politiques)
  {
    tablename: "project_files",
    policyname: "project_files_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "project_files",
    policyname: "project_files_select_member_or_super_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "(is_project_member(project_id) OR is_super_admin())",
    withCheck: null,
  },
  {
    tablename: "project_files",
    policyname: "project_files_insert_editor_only",
    cmd: "INSERT",
    roles: "{authenticated}",
    qual: null,
    withCheck: "(can_edit_project(project_id) AND (owner_id = auth.uid()))",
  },
  {
    tablename: "project_files",
    policyname: "project_files_update_editor_only",
    cmd: "UPDATE",
    roles: "{authenticated}",
    qual: "can_edit_project(project_id)",
    withCheck: "can_edit_project(project_id)",
  },
  {
    tablename: "project_files",
    policyname: "project_files_delete_editor_or_super_admin",
    cmd: "DELETE",
    roles: "{authenticated}",
    qual: "(can_edit_project(project_id) OR is_super_admin())",
    withCheck: null,
  },

  // 6. public.license_keys (2 politiques)
  {
    tablename: "license_keys",
    policyname: "license_keys_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "license_keys",
    policyname: "license_keys_select_assigned_or_super_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "((assigned_user_id = auth.uid()) OR (activated_by_user_id = auth.uid()) OR is_super_admin())",
    withCheck: null,
  },

  // 7. public.subscriptions (2 politiques)
  {
    tablename: "subscriptions",
    policyname: "subscriptions_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "subscriptions",
    policyname: "subscriptions_select_self_or_super_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "((user_id = auth.uid()) OR is_super_admin())",
    withCheck: null,
  },

  // 8. public.payments (2 politiques)
  {
    tablename: "payments",
    policyname: "payments_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "payments",
    policyname: "payments_select_self_or_super_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "((user_id = auth.uid()) OR is_super_admin())",
    withCheck: null,
  },

  // 9. public.connection_logs (2 politiques)
  {
    tablename: "connection_logs",
    policyname: "connection_logs_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "connection_logs",
    policyname: "connection_logs_select_self_or_super_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "((user_id = auth.uid()) OR is_super_admin())",
    withCheck: null,
  },

  // 10. public.subscriber_usage (3 politiques)
  {
    tablename: "subscriber_usage",
    policyname: "subscriber_usage_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "subscriber_usage",
    policyname: "subscriber_usage_select_self_or_super_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "((user_id = auth.uid()) OR is_super_admin())",
    withCheck: null,
  },
  {
    tablename: "subscriber_usage",
    policyname: "subscriber_usage_insert_self_only",
    cmd: "INSERT",
    roles: "{authenticated}",
    qual: null,
    withCheck: "((user_id = auth.uid()) AND current_user_matches_profile_email(user_email))",
  },

  // 11. public.audit_logs (2 politiques)
  {
    tablename: "audit_logs",
    policyname: "audit_logs_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "audit_logs",
    policyname: "audit_logs_select_super_admin_only",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "is_super_admin()",
    withCheck: null,
  },

  // 12. public.feedback (5 politiques)
  {
    tablename: "feedback",
    policyname: "feedback_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "feedback",
    policyname: "feedback_select_self_or_super_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "((user_id = auth.uid()) OR is_super_admin())",
    withCheck: null,
  },
  {
    tablename: "feedback",
    policyname: "feedback_select_admin_support_readonly",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "is_admin_or_super_admin()",
    withCheck: null,
  },
  {
    tablename: "feedback",
    policyname: "feedback_insert_self_only",
    cmd: "INSERT",
    roles: "{authenticated}",
    qual: null,
    withCheck:
      "((user_id = auth.uid()) AND current_user_matches_profile_email(user_email) AND (status = 'new') AND (admin_notes IS NULL))",
  },
  {
    tablename: "feedback",
    policyname: "feedback_update_super_admin_only",
    cmd: "UPDATE",
    roles: "{authenticated}",
    qual: "is_super_admin()",
    withCheck: "is_super_admin()",
  },

  // 13. public.payment_webhook_events (2 politiques)
  {
    tablename: "payment_webhook_events",
    policyname: "payment_webhook_events_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "payment_webhook_events",
    policyname: "payment_webhook_events_select_super_admin_only",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "is_super_admin()",
    withCheck: null,
  },

  // 14. public.app_settings (4 politiques)
  {
    tablename: "app_settings",
    policyname: "app_settings_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "app_settings",
    policyname: "app_settings_select_public_or_super_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "((is_public = true) OR is_super_admin())",
    withCheck: null,
  },
  {
    tablename: "app_settings",
    policyname: "app_settings_insert_super_admin_only",
    cmd: "INSERT",
    roles: "{authenticated}",
    qual: null,
    withCheck: "is_super_admin()",
  },
  {
    tablename: "app_settings",
    policyname: "app_settings_update_super_admin_only",
    cmd: "UPDATE",
    roles: "{authenticated}",
    qual: "is_super_admin()",
    withCheck: "is_super_admin()",
  },

  // 15. public.commercial_visits (2 politiques)
  {
    tablename: "commercial_visits",
    policyname: "commercial_visits_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "commercial_visits",
    policyname: "commercial_visits_select_admin_or_super_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "is_admin_or_super_admin()",
    withCheck: null,
  },

  // 16. public.notifications (4 politiques)
  {
    tablename: "notifications",
    policyname: "notifications_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "notifications",
    policyname: "notifications_select_recipient_or_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "((recipient_user_id = auth.uid()) OR is_admin_or_super_admin())",
    withCheck: null,
  },
  {
    tablename: "notifications",
    policyname: "notifications_insert_admin_or_self",
    cmd: "INSERT",
    roles: "{authenticated}",
    qual: null,
    withCheck:
      "(((actor_user_id = auth.uid()) AND ((recipient_user_id = auth.uid()) OR is_admin_or_super_admin())) OR is_super_admin())",
  },
  {
    tablename: "notifications",
    policyname: "notifications_update_recipient_or_super_admin",
    cmd: "UPDATE",
    roles: "{authenticated}",
    qual: "((recipient_user_id = auth.uid()) OR is_super_admin())",
    withCheck: "((recipient_user_id = auth.uid()) OR is_super_admin())",
  },

  // 17. public.interactive_diagrams (5 politiques)
  {
    tablename: "interactive_diagrams",
    policyname: "interactive_diagrams_service_role_all",
    cmd: "ALL",
    roles: "{service_role}",
    qual: "true",
    withCheck: "true",
  },
  {
    tablename: "interactive_diagrams",
    policyname: "interactive_diagrams_select_owner_shared_or_admin",
    cmd: "SELECT",
    roles: "{authenticated}",
    qual: "((owner_id = auth.uid()) OR ((is_shared = true) AND (project_id IS NOT NULL) AND is_project_member(project_id)) OR is_admin_or_super_admin())",
    withCheck: null,
  },
  {
    tablename: "interactive_diagrams",
    policyname: "interactive_diagrams_insert_owner_only",
    cmd: "INSERT",
    roles: "{authenticated}",
    qual: null,
    withCheck:
      "((owner_id = auth.uid()) AND (is_shared = false) AND ((project_id IS NULL) OR can_edit_project(project_id)))",
  },
  {
    tablename: "interactive_diagrams",
    policyname: "interactive_diagrams_update_owner_or_super_admin",
    cmd: "UPDATE",
    roles: "{authenticated}",
    qual: "((owner_id = auth.uid()) OR is_super_admin())",
    withCheck:
      "(((owner_id = auth.uid()) OR is_super_admin()) AND ((project_id IS NULL) OR can_edit_project(project_id)))",
  },
  {
    tablename: "interactive_diagrams",
    policyname: "interactive_diagrams_delete_owner_or_super_admin",
    cmd: "DELETE",
    roles: "{authenticated}",
    qual: "((owner_id = auth.uid()) OR is_super_admin())",
    withCheck: null,
  },
];

function escapeSqlLiteral(val: string | null): string {
  if (val === null) return "NULL";
  return `'${val.replace(/'/g, "''")}'`;
}

/**
 * Construit la requête SQL lecture seule complète de diagnostic RLS (17 tables / 57 politiques exactes),
 * fonctions (20 signatures), contraintes `project_files`, bucket/politiques/privilèges `storage.objects`,
 * et intégrité Super Admin.
 *
 * Retourne exclusivement `PASS`, `FAIL` ou `NOT_VERIFIABLE` par contrôle.
 * L'option `simulateInsufficientCatalogAccess` permet de vérifier dans les tests négatifs
 * que l'absence de privilèges de lecture catalogue retourne `NOT_VERIFIABLE` et jamais `PASS`.
 */
export function buildStrictReadOnlySecurityDiagnosticSql(options?: {
  simulateInsufficientCatalogAccess?: boolean;
}): string {
  const expectedPolicyValues = EXPECTED_17_TABLES_RLS_SPEC.map(
    (p) =>
      `(${escapeSqlLiteral(p.tablename)}, ${escapeSqlLiteral(p.policyname)}, ${escapeSqlLiteral(
        p.cmd
      )}, ${escapeSqlLiteral(p.roles)}, ${escapeSqlLiteral(p.qual)}, ${escapeSqlLiteral(
        p.withCheck
      )})`
  ).join(",\n            ");

  const catalogOverride = options?.simulateInsufficientCatalogAccess ? "false" : "true";

  return `
        WITH catalog_access AS (
          SELECT
            (${catalogOverride}::boolean
              AND has_table_privilege(current_user, 'pg_catalog.pg_policies', 'SELECT')
              AND has_table_privilege(current_user, 'pg_catalog.pg_class', 'SELECT')
              AND has_table_privilege(current_user, 'pg_catalog.pg_namespace', 'SELECT')
            ) AS can_verify_public_rls,
            (${catalogOverride}::boolean
              AND has_table_privilege(current_user, 'pg_catalog.pg_proc', 'SELECT')
              AND has_table_privilege(current_user, 'pg_catalog.pg_namespace', 'SELECT')
            ) AS can_verify_functions,
            (${catalogOverride}::boolean
              AND has_table_privilege(current_user, 'pg_catalog.pg_constraint', 'SELECT')
              AND has_table_privilege(current_user, 'pg_catalog.pg_attribute', 'SELECT')
            ) AS can_verify_constraints,
            (${catalogOverride}::boolean
              AND has_table_privilege(current_user, 'pg_catalog.pg_policies', 'SELECT')
              AND has_table_privilege(current_user, 'pg_catalog.pg_class', 'SELECT')
              AND to_regclass('storage.objects') IS NOT NULL
              AND to_regclass('storage.buckets') IS NOT NULL
              AND has_table_privilege(current_user, 'storage.buckets', 'SELECT')
            ) AS can_verify_storage,
            (${catalogOverride}::boolean
              AND to_regclass('auth.users') IS NOT NULL
              AND has_table_privilege(current_user, 'auth.users', 'SELECT')
              AND has_table_privilege(current_user, 'public.profiles', 'SELECT')
            ) AS can_verify_auth_users
        ),
        expected_tables(tablename, origin_migration) AS (
          VALUES
            ('profiles', '20261123000100'),
            ('user_identity_mappings', '20261123000100'),
            ('projects', '20261123000100'),
            ('project_members', '20261123000100'),
            ('project_files', '20261123000100'),
            ('license_keys', '20261123000100'),
            ('subscriptions', '20261123000100'),
            ('payments', '20261123000100'),
            ('connection_logs', '20261123000100'),
            ('subscriber_usage', '20261123000100'),
            ('audit_logs', '20261123000100'),
            ('feedback', '20261123000100'),
            ('payment_webhook_events', '20261128000100'),
            ('app_settings', '20261128000100'),
            ('commercial_visits', '20261128000100'),
            ('notifications', '20261128000100'),
            ('interactive_diagrams', '20261128000100')
        ),
        expected_public_policies(tablename, policyname, expected_cmd, expected_roles, expected_qual, expected_with_check) AS (
          VALUES
            ${expectedPolicyValues}
        ),
        actual_public_policies AS (
          SELECT
            pol.tablename,
            pol.policyname,
            pol.permissive,
            pol.roles,
            pol.roles::text AS roles_txt,
            pol.cmd,
            pol.qual AS raw_qual,
            pol.with_check AS raw_with_check,
            regexp_replace(lower(COALESCE(pol.qual, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS norm_qual,
            regexp_replace(lower(COALESCE(pol.with_check, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS norm_check
          FROM pg_catalog.pg_policies pol
          WHERE pol.schemaname = 'public'
            AND pol.tablename IN (SELECT tablename FROM expected_tables)
        ),
        per_expected_policy_audit AS (
          SELECT
            ep.tablename,
            ep.policyname,
            CASE
              WHEN ap.policyname IS NULL THEN 'FAIL'
              WHEN ap.permissive <> 'PERMISSIVE' THEN 'FAIL'
              WHEN ap.cmd <> ep.expected_cmd THEN 'FAIL'
              WHEN ap.roles_txt <> ep.expected_roles THEN 'FAIL'
              WHEN (ep.expected_qual IS NULL AND ap.raw_qual IS NOT NULL)
                OR (ep.expected_qual IS NOT NULL AND ap.norm_qual <> regexp_replace(lower(ep.expected_qual), '[\\s()]+|::text|::uuid|public\\.', '', 'g'))
                THEN 'FAIL'
              WHEN (ep.expected_with_check IS NULL AND ap.raw_with_check IS NOT NULL)
                OR (ep.expected_with_check IS NOT NULL AND ap.norm_check <> regexp_replace(lower(ep.expected_with_check), '[\\s()]+|::text|::uuid|public\\.', '', 'g'))
                THEN 'FAIL'
              ELSE 'PASS'
            END AS policy_verdict
          FROM expected_public_policies ep
          LEFT JOIN actual_public_policies ap
            ON ap.tablename = ep.tablename AND ap.policyname = ep.policyname
        ),
        unexpected_or_extra_public_policies AS (
          SELECT ap.tablename, ap.policyname
          FROM actual_public_policies ap
          LEFT JOIN expected_public_policies ep
            ON ep.tablename = ap.tablename AND ep.policyname = ap.policyname
          WHERE ep.policyname IS NULL
             OR ap.roles && ARRAY['public', 'anon']::name[]
        ),
        per_table_audit AS (
          SELECT
            et.tablename,
            CASE
              WHEN c.oid IS NOT NULL
               AND c.relrowsecurity = true
               AND c.relforcerowsecurity = true
               AND (
                 SELECT bool_and(pe.policy_verdict = 'PASS')
                 FROM per_expected_policy_audit pe
                 WHERE pe.tablename = et.tablename
               )
               AND (
                 SELECT count(*)
                 FROM actual_public_policies ap
                 WHERE ap.tablename = et.tablename
               ) = (
                 SELECT count(*)
                 FROM expected_public_policies ep
                 WHERE ep.tablename = et.tablename
               )
               AND NOT EXISTS (
                 SELECT 1
                 FROM unexpected_or_extra_public_policies ux
                 WHERE ux.tablename = et.tablename
               )
              THEN 'PASS'
              ELSE 'FAIL'
            END AS table_verdict
          FROM expected_tables et
          LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = 'public'
          LEFT JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = et.tablename AND c.relkind = 'r'
        ),
        table_summary AS (
          SELECT
            count(*) = 17
            AND bool_and(table_verdict = 'PASS') AS ok
          FROM per_table_audit
        ),
        exact_57_policies_summary AS (
          SELECT
            (SELECT count(*) = 57 AND bool_and(policy_verdict = 'PASS') FROM per_expected_policy_audit)
            AND (SELECT count(*) = 0 FROM unexpected_or_extra_public_policies) AS ok
        ),
        expected_functions(regproc_sig, proname, expected_secdef, expected_search_path, expected_public_exec, expected_anon_exec, expected_auth_exec, expected_sr_exec) AS (
          VALUES
            ('public.is_service_role()', 'is_service_role', false, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.is_super_admin()', 'is_super_admin', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.is_admin_or_super_admin()', 'is_admin_or_super_admin', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.is_project_member(uuid)', 'is_project_member', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.is_project_owner(uuid)', 'is_project_owner', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.can_edit_project(uuid)', 'can_edit_project', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.current_auth_email_matches(text)', 'current_auth_email_matches', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.current_user_matches_profile_email(text)', 'current_user_matches_profile_email', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.activate_license_key_atomic(uuid,text,text)', 'activate_license_key_atomic', true, 'search_path=pg_catalog, public, auth', false, false, false, true),
            ('public.acquire_webhook_event_lease(text,text,text,text,text,integer)', 'acquire_webhook_event_lease', true, 'search_path=pg_catalog, public, auth', false, false, false, true),
            ('public.associate_paddle_order_atomic(text,text,text,text,text,uuid,text,text,text,jsonb)', 'associate_paddle_order_atomic', true, 'search_path=pg_catalog, public, auth', false, false, false, true),
            ('public.complete_webhook_event_lease(text,text)', 'complete_webhook_event_lease', true, 'search_path=pg_catalog, public, auth', false, false, false, true),
            ('public.fail_webhook_event_lease(text,text,text)', 'fail_webhook_event_lease', true, 'search_path=pg_catalog, public, auth', false, false, false, true),
            ('public.guard_interactive_diagram_sharing()', 'guard_interactive_diagram_sharing', false, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.guard_profile_privileged_fields()', 'guard_profile_privileged_fields', false, 'search_path=pg_catalog, public, auth', true, true, true, true),
            ('public.guard_project_immutability()', 'guard_project_immutability', false, 'search_path=pg_catalog, public, auth', true, true, true, true),
            ('public.guard_project_member_role()', 'guard_project_member_role', false, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.guard_project_file_immutability()', 'guard_project_file_immutability', false, 'search_path=pg_catalog, public, auth', true, true, true, true),
            ('public.guard_feedback_fields()', 'guard_feedback_fields', false, 'search_path=pg_catalog, public, auth', true, true, true, true),
            ('public.set_current_timestamp_updated_at()', 'set_current_timestamp_updated_at', false, 'search_path=pg_catalog, public', true, true, true, true)
        ),
        per_function_audit AS (
          SELECT
            ef.regproc_sig,
            CASE
              WHEN p.oid IS NOT NULL
               AND n.nspname = 'public'
               AND pg_catalog.pg_get_userbyid(p.proowner) IN ('postgres', 'supabase_admin')
               AND (
                 SELECT count(*)
                 FROM pg_catalog.pg_proc p2
                 WHERE p2.pronamespace = n.oid AND p2.proname = ef.proname
               ) = 1
               AND p.prosecdef = ef.expected_secdef
               AND p.proconfig = ARRAY[ef.expected_search_path]::text[]
               AND (p.proacl IS NULL OR array_to_string(p.proacl, ',') ~ '(^|,)=[^/]*X') = ef.expected_public_exec
               AND pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') = ef.expected_anon_exec
               AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') = ef.expected_auth_exec
               AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') = ef.expected_sr_exec
              THEN 'PASS'
              ELSE 'FAIL'
            END AS fn_verdict
          FROM expected_functions ef
          LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(ef.regproc_sig)
          LEFT JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        ),
        functions_summary AS (
          SELECT
            count(*) = 20
            AND bool_and(fn_verdict = 'PASS') AS ok
          FROM per_function_audit
        ),
        file_kind_check AS (
          SELECT
            count(*) = 1
            AND bool_and(
              con.conname = 'project_files_file_kind_check'
              AND (
                SELECT array_agg(m[1] ORDER BY m[1])
                FROM regexp_matches(pg_catalog.pg_get_constraintdef(con.oid), '''([^'']+)''', 'g') AS m
              ) = ARRAY['attachment', 'cad_export', 'drive_file', 'isometric', 'storage_file']::text[]
            ) AS ok
          FROM pg_catalog.pg_constraint con
          JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
          JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
          JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attnum = con.conkey[1]
          WHERE nsp.nspname = 'public'
            AND rel.relname = 'project_files'
            AND con.contype = 'c'
            AND cardinality(con.conkey) = 1
            AND att.attname = 'file_kind'
        ),
        deletion_state_check AS (
          SELECT
            count(*) = 1
            AND bool_and(
              con.conname = 'project_files_deletion_state_check'
              AND (
                SELECT array_agg(m[1] ORDER BY m[1])
                FROM regexp_matches(pg_catalog.pg_get_constraintdef(con.oid), '''([^'']+)''', 'g') AS m
              ) = ARRAY['active', 'deleted', 'deletion_pending']::text[]
            ) AS ok
          FROM pg_catalog.pg_constraint con
          JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
          JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
          JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attnum = con.conkey[1]
          WHERE nsp.nspname = 'public'
            AND rel.relname = 'project_files'
            AND con.contype = 'c'
            AND cardinality(con.conkey) = 1
            AND att.attname = 'deletion_state'
        ),
        bucket_check AS (
          SELECT
            count(*) = 1
            AND bool_and(
              b.public = false
              AND b.file_size_limit = 52428800
              AND cardinality(b.allowed_mime_types) = 13
              AND (SELECT count(DISTINCT m) FROM unnest(b.allowed_mime_types) AS m) = 13
              AND b.allowed_mime_types @> ARRAY[
                'application/json','application/pdf','application/zip','application/dxf',
                'application/octet-stream','application/vnd.google-earth.kml+xml',
                'application/vnd.google-earth.kmz','text/plain','text/csv',
                'image/png','image/jpeg','image/svg+xml','image/webp'
              ]::text[]
              AND ARRAY[
                'application/json','application/pdf','application/zip','application/dxf',
                'application/octet-stream','application/vnd.google-earth.kml+xml',
                'application/vnd.google-earth.kmz','text/plain','text/csv',
                'image/png','image/jpeg','image/svg+xml','image/webp'
              ]::text[] @> b.allowed_mime_types
            ) AS ok
          FROM storage.buckets b
          WHERE b.id = 'pdi-project-files'
        ),
        expected_storage_policies(policyname, expected_cmd, expected_roles, expected_qual, expected_with_check) AS (
          VALUES
            (
              'pdi_storage_select_owner_or_super_admin',
              'SELECT',
              '{authenticated}',
              $pol$(bucket_id = 'pdi-project-files') AND (((split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND public.is_project_member((split_part(name, '/', 2))::uuid)) OR public.is_super_admin())$pol$,
              NULL
            ),
            (
              'pdi_storage_insert_owner_prefix_only',
              'INSERT',
              '{service_role}',
              NULL,
              $pol$(bucket_id = 'pdi-project-files') AND public.is_service_role() AND (position('..' in name) = 0) AND (split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (split_part(name, '/', 3) <> '') AND (split_part(name, '/', 4) = '') AND (split_part(name, '/', 3) ~* '^[a-zA-Z0-9_-]+(\\.[a-zA-Z0-9_-]+)*\\.(json|pdf|zip|dxf|dwg|pcf|iso|stp|step|igs|iges|ifc|kml|kmz|txt|csv|png|jpg|jpeg|svg|webp)$') AND (split_part(name, '/', 3) !~* '\\.(exe|dll|so|dylib|msi|apk|bat|cmd|sh|bash|ps1|vbs|vbe|js|jsx|ts|tsx|mjs|cjs|html|htm|xhtml|shtml|php|phtml|py|rb|pl|jar|war|com|scr|pif|hta|cpl|reg|inf|scf|lnk|jsp|asp|aspx|cgi|wasm)(\\.|$)')$pol$
            ),
            (
              'pdi_storage_update_owner_prefix_only',
              'UPDATE',
              '{service_role}',
              $pol$(bucket_id = 'pdi-project-files') AND public.is_service_role()$pol$,
              $pol$(bucket_id = 'pdi-project-files') AND public.is_service_role() AND (position('..' in name) = 0) AND (split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (split_part(name, '/', 3) <> '') AND (split_part(name, '/', 4) = '') AND (split_part(name, '/', 3) ~* '^[a-zA-Z0-9_-]+(\\.[a-zA-Z0-9_-]+)*\\.(json|pdf|zip|dxf|dwg|pcf|iso|stp|step|igs|iges|ifc|kml|kmz|txt|csv|png|jpg|jpeg|svg|webp)$') AND (split_part(name, '/', 3) !~* '\\.(exe|dll|so|dylib|msi|apk|bat|cmd|sh|bash|ps1|vbs|vbe|js|jsx|ts|tsx|mjs|cjs|html|htm|xhtml|shtml|php|phtml|py|rb|pl|jar|war|com|scr|pif|hta|cpl|reg|inf|scf|lnk|jsp|asp|aspx|cgi|wasm)(\\.|$)')$pol$
            ),
            (
              'pdi_storage_delete_owner_or_super_admin',
              'DELETE',
              '{service_role}',
              $pol$(bucket_id = 'pdi-project-files') AND public.is_service_role()$pol$,
              NULL
            )
        ),
        normalized_storage_policies AS (
          SELECT
            esp.policyname,
            esp.expected_cmd,
            esp.expected_roles,
            esp.expected_qual,
            esp.expected_with_check,
            pol.permissive,
            pol.roles::text AS roles_txt,
            pol.cmd,
            pol.qual AS raw_qual,
            pol.with_check AS raw_with_check,
            regexp_replace(lower(COALESCE(pol.qual, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS norm_qual,
            regexp_replace(lower(COALESCE(pol.with_check, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS norm_check,
            regexp_replace(lower(COALESCE(esp.expected_qual, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS expected_norm_qual,
            regexp_replace(lower(COALESCE(esp.expected_with_check, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS expected_norm_check
          FROM expected_storage_policies esp
          LEFT JOIN pg_catalog.pg_policies pol
            ON pol.schemaname = 'storage' AND pol.tablename = 'objects' AND pol.policyname = esp.policyname
        ),
        per_storage_policy_audit AS (
          SELECT
            nsp.policyname,
            CASE
              WHEN nsp.cmd IS NULL THEN 'FAIL'
              WHEN nsp.permissive <> 'PERMISSIVE' OR nsp.roles_txt <> nsp.expected_roles OR nsp.cmd <> nsp.expected_cmd THEN 'FAIL'
              WHEN (nsp.expected_qual IS NULL AND nsp.raw_qual IS NOT NULL)
                OR (nsp.expected_qual IS NOT NULL AND nsp.norm_qual <> nsp.expected_norm_qual) THEN 'FAIL'
              WHEN (nsp.expected_with_check IS NULL AND nsp.raw_with_check IS NOT NULL)
                OR (nsp.expected_with_check IS NOT NULL AND nsp.norm_check <> nsp.expected_norm_check) THEN 'FAIL'
              ELSE 'PASS'
            END AS policy_verdict
          FROM normalized_storage_policies nsp
        ),
        storage_policies_summary AS (
          SELECT
            count(*) = 4
            AND bool_and(policy_verdict = 'PASS')
            AND (
              SELECT count(*) = 4
              FROM pg_catalog.pg_policies p_all
              WHERE p_all.schemaname = 'storage'
                AND p_all.tablename = 'objects'
            ) AS ok
          FROM per_storage_policy_audit
        ),
        no_direct_client_mutation_policy_check AS (
          SELECT
            count(*) = 0 AS ok
          FROM pg_catalog.pg_policies pol
          WHERE pol.schemaname = 'storage'
            AND pol.tablename = 'objects'
            AND (
              (pol.cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL') AND pol.roles && ARRAY['public', 'anon', 'authenticated']::name[])
              OR pol.policyname NOT IN (
                'pdi_storage_select_owner_or_super_admin',
                'pdi_storage_insert_owner_prefix_only',
                'pdi_storage_update_owner_prefix_only',
                'pdi_storage_delete_owner_or_super_admin'
              )
            )
        ),
        no_excessive_storage_privileges_check AS (
          SELECT
            (
              SELECT
                c.relrowsecurity = true
                AND (c.relacl IS NULL OR array_to_string(c.relacl, ',') !~ '(^|,)=[^/]*[arwdDxt]')
              FROM pg_catalog.pg_class c
              JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'storage' AND c.relname = 'objects'
            )
            AND NOT has_table_privilege('anon', 'storage.objects', 'SELECT')
            AND NOT has_table_privilege('anon', 'storage.objects', 'INSERT')
            AND NOT has_table_privilege('anon', 'storage.objects', 'UPDATE')
            AND NOT has_table_privilege('anon', 'storage.objects', 'DELETE')
            AND NOT has_table_privilege('anon', 'storage.objects', 'TRUNCATE')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'INSERT')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'UPDATE')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'DELETE')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'TRUNCATE')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'TRIGGER')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'REFERENCES')
            AND has_table_privilege('service_role', 'storage.objects', 'SELECT')
            AND has_table_privilege('service_role', 'storage.objects', 'INSERT')
            AND has_table_privilege('service_role', 'storage.objects', 'UPDATE')
            AND has_table_privilege('service_role', 'storage.objects', 'DELETE') AS ok
        ),
        super_admin_check AS (
          SELECT
            count(*) = 1
            AND bool_and(
              p.email = 'orthogonaleng@gmail.com'
              AND p.role = 'super_admin'
              AND p.status = 'active'
              AND u.email = 'orthogonaleng@gmail.com'
              AND u.email_confirmed_at IS NOT NULL
            ) AS ok
          FROM public.profiles p
          JOIN auth.users u ON u.id = p.id
          WHERE p.id = '7243efe7-113d-45f2-8f2e-044799b25ff0'::uuid
        )
        SELECT 'ALL_17_PUBLIC_TABLES_AND_FORCED_RLS' AS check_id,
          CASE
            WHEN NOT (SELECT can_verify_public_rls FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END AS verdict
        FROM table_summary
        UNION ALL
        SELECT 'EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH',
          CASE
            WHEN NOT (SELECT can_verify_public_rls FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM exact_57_policies_summary
        UNION ALL
        SELECT 'ALL_20_FUNCTIONS_EXACT_REGPROCEDURE_SIGNATURES',
          CASE
            WHEN NOT (SELECT can_verify_functions FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM functions_summary
        UNION ALL
        SELECT 'SINGLE_EXACT_5_VALUE_FILE_KIND_CHECK_CONSTRAINT',
          CASE
            WHEN NOT (SELECT can_verify_constraints FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM file_kind_check
        UNION ALL
        SELECT 'PROJECT_FILES_DELETION_STATE_LIFECYCLE_CONSTRAINT',
          CASE
            WHEN NOT (SELECT can_verify_constraints FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM deletion_state_check
        UNION ALL
        SELECT 'STORAGE_BUCKET_13_EXACT_MIMES',
          CASE
            WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM bucket_check
        UNION ALL
        SELECT 'STORAGE_OBJECTS_4_NORMALIZED_HARDENED_POLICIES',
          CASE
            WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM storage_policies_summary
        UNION ALL
        SELECT 'NO_DIRECT_CLIENT_STORAGE_MUTATION_POLICY',
          CASE
            WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM no_direct_client_mutation_policy_check
        UNION ALL
        SELECT 'NO_EXCESSIVE_STORAGE_OBJECTS_PRIVILEGES',
          CASE
            WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM no_excessive_storage_privileges_check
        UNION ALL
        SELECT 'SUPER_ADMIN_IMMUTABLE_INTEGRITY',
          CASE
            WHEN NOT (SELECT can_verify_auth_users FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM super_admin_check;
  `;
}

/**
 * Requête SQL d'inspection détaillée en lecture seule pour `storage.objects`
 * (propriétaire, relrowsecurity, relforcerowsecurity, relacl, privilèges effectifs et hérités
 * de PUBLIC, anon, authenticated et service_role, ainsi que la liste complète des politiques RLS).
 */
export const STORAGE_OBJECTS_DETAILED_PRIVILEGES_DIAGNOSTIC_SQL = `
SELECT
  c.relname AS table_name,
  pg_catalog.pg_get_userbyid(c.relowner) AS table_owner,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced,
  COALESCE(array_to_string(c.relacl, ', '), '(default)') AS raw_relacl,
  (c.relacl IS NOT NULL AND array_to_string(c.relacl, ',') ~ '(^|,)=[^/]*[arwdDxt]') AS public_has_any_privilege,
  has_table_privilege('anon', 'storage.objects', 'SELECT') AS anon_select,
  has_table_privilege('anon', 'storage.objects', 'INSERT') AS anon_insert,
  has_table_privilege('anon', 'storage.objects', 'UPDATE') AS anon_update,
  has_table_privilege('anon', 'storage.objects', 'DELETE') AS anon_delete,
  has_table_privilege('authenticated', 'storage.objects', 'SELECT') AS authenticated_select,
  has_table_privilege('authenticated', 'storage.objects', 'INSERT') AS authenticated_insert,
  has_table_privilege('authenticated', 'storage.objects', 'UPDATE') AS authenticated_update,
  has_table_privilege('authenticated', 'storage.objects', 'DELETE') AS authenticated_delete,
  has_table_privilege('authenticated', 'storage.objects', 'TRUNCATE') AS authenticated_truncate,
  has_table_privilege('authenticated', 'storage.objects', 'TRIGGER') AS authenticated_trigger,
  has_table_privilege('authenticated', 'storage.objects', 'REFERENCES') AS authenticated_references,
  has_table_privilege('service_role', 'storage.objects', 'SELECT') AS service_role_select,
  has_table_privilege('service_role', 'storage.objects', 'INSERT') AS service_role_insert,
  has_table_privilege('service_role', 'storage.objects', 'UPDATE') AS service_role_update,
  has_table_privilege('service_role', 'storage.objects', 'DELETE') AS service_role_delete,
  (
    SELECT count(*)
    FROM pg_catalog.pg_policies pol
    WHERE pol.schemaname = 'storage' AND pol.tablename = 'objects'
  ) AS policy_count,
  (
    SELECT count(*)
    FROM pg_catalog.pg_policies pol
    WHERE pol.schemaname = 'storage'
      AND pol.tablename = 'objects'
      AND pol.cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')
      AND pol.roles && ARRAY['public', 'anon', 'authenticated']::name[]
  ) AS client_mutation_policy_count
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'storage' AND c.relname = 'objects';
`;
