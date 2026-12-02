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
            (SELECT count(*) = ${EXPECTED_17_TABLES_RLS_SPEC.length} AND bool_and(policy_verdict = 'PASS') FROM per_expected_policy_audit)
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
              $pol$(bucket_id = 'pdi-project-files') AND (CASE WHEN (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN public.is_project_member((split_part(name, '/', 2))::uuid) ELSE false END OR public.is_super_admin())$pol$,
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
 * (propriétaire réel, relrowsecurity, relforcerowsecurity, relacl, privilèges effectifs et hérités
 * de PUBLIC, anon, authenticated et service_role sur SELECT, INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER et REFERENCES,
 * liste des politiques RLS, et distinction explicite :
 *   1. `REVOKED` : privilèges SQL de mutation et de contournement effectivement révoqués pour PUBLIC/anon/authenticated ;
 *   2. `GRANTED_BUT_BLOCKED_BY_RLS` : uniquement si TOUTES les conditions de sécurité sont démontrées :
 *      - `table_owner = 'supabase_storage_admin'`,
 *      - `rls_enabled = true`,
 *      - aucun privilège accordé à `PUBLIC` (`public_has_any_privilege = false`),
 *      - aucun privilège contournant RLS (`TRUNCATE`, `TRIGGER`, `REFERENCES`) accordé à `PUBLIC`, `anon` ou `authenticated`,
 *      - 0 politique RLS permissive/restrictive de mutation pour `public`, `anon` ou `authenticated` (`client_mutation_policy_count = 0`),
 *      - les 4 politiques RLS durcies exactes sont présentes (`exact_4_hardened_policies_present = true`),
 *      - `service_role` conserve ses privilèges serveur (`SELECT`, `INSERT`, `UPDATE`, `DELETE`) ;
 *   3. `EXPOSED_UNSAFE` : RLS désactivé, politique de mutation cliente présente, privilège `PUBLIC` présent,
 *      ou privilège non protégé par RLS (`TRUNCATE`, `TRIGGER`, `REFERENCES`) accordé à `PUBLIC`, `anon` ou `authenticated` ;
 *   4. `NOT_VERIFIABLE` : catalogue système ou table `storage.objects` inaccessible / non vérifiable).
 */
export function buildStorageObjectsDetailedPrivilegesDiagnosticSql(options?: {
  simulateInsufficientCatalogAccess?: boolean;
}): string {
  const catalogOverride = options?.simulateInsufficientCatalogAccess ? "false" : "true";

  return `
WITH catalog_access AS (
  SELECT
    (${catalogOverride}::boolean
      AND has_table_privilege(current_user, 'pg_catalog.pg_policies', 'SELECT')
      AND has_table_privilege(current_user, 'pg_catalog.pg_class', 'SELECT')
      AND has_table_privilege(current_user, 'pg_catalog.pg_namespace', 'SELECT')
      AND to_regclass('storage.objects') IS NOT NULL
    ) AS can_verify_storage_privileges
),
expected_storage_policies(policyname, expected_cmd, expected_roles, expected_qual, expected_with_check) AS (
  VALUES
    (
      'pdi_storage_select_owner_or_super_admin',
      'SELECT',
      '{authenticated}',
      $pol$(bucket_id = 'pdi-project-files') AND (CASE WHEN (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN public.is_project_member((split_part(name, '/', 2))::uuid) ELSE false END OR public.is_super_admin())$pol$,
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
    pol.permissive,
    pol.roles::text AS roles_txt,
    pol.cmd,
    pol.qual AS raw_qual,
    pol.with_check AS raw_with_check,
    esp.expected_cmd,
    esp.expected_roles,
    esp.expected_qual,
    esp.expected_with_check,
    regexp_replace(lower(COALESCE(pol.qual, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS norm_qual,
    regexp_replace(lower(COALESCE(pol.with_check, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS norm_check,
    regexp_replace(lower(COALESCE(esp.expected_qual, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS expected_norm_qual,
    regexp_replace(lower(COALESCE(esp.expected_with_check, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS expected_norm_check
  FROM expected_storage_policies esp
  LEFT JOIN pg_catalog.pg_policies pol
    ON pol.schemaname = 'storage' AND pol.tablename = 'objects' AND pol.policyname = esp.policyname
),
exact_storage_policies_check AS (
  SELECT
    count(*) = 4
    AND bool_and(
      nsp.cmd IS NOT NULL
      AND nsp.permissive = 'PERMISSIVE'
      AND nsp.roles_txt = nsp.expected_roles
      AND nsp.cmd = nsp.expected_cmd
      AND (
        (nsp.expected_qual IS NULL AND nsp.raw_qual IS NULL)
        OR (nsp.expected_qual IS NOT NULL AND nsp.norm_qual = nsp.expected_norm_qual)
      )
      AND (
        (nsp.expected_with_check IS NULL AND nsp.raw_with_check IS NULL)
        OR (nsp.expected_with_check IS NOT NULL AND nsp.norm_check = nsp.expected_norm_check)
      )
    )
    AND (
      SELECT count(*) = 4
      FROM pg_catalog.pg_policies p_all
      WHERE p_all.schemaname = 'storage' AND p_all.tablename = 'objects'
    ) AS exact_4_hardened_policies_present
  FROM normalized_storage_policies nsp
),
storage_priv_raw AS (
  SELECT
    c.relname AS table_name,
    pg_catalog.pg_get_userbyid(c.relowner) AS table_owner,
    c.relrowsecurity AS rls_enabled,
    c.relforcerowsecurity AS rls_forced,
    COALESCE(array_to_string(c.relacl, ', '), '(default)') AS raw_relacl,
    (c.relacl IS NOT NULL AND array_to_string(c.relacl, ',') ~ '(^|,)=[^/]*[arwdDxt]') AS public_has_any_privilege,
    (c.relacl IS NOT NULL AND array_to_string(c.relacl, ',') ~ '(^|,)=[^/]*r') AS public_select,
    (c.relacl IS NOT NULL AND array_to_string(c.relacl, ',') ~ '(^|,)=[^/]*a') AS public_insert,
    (c.relacl IS NOT NULL AND array_to_string(c.relacl, ',') ~ '(^|,)=[^/]*w') AS public_update,
    (c.relacl IS NOT NULL AND array_to_string(c.relacl, ',') ~ '(^|,)=[^/]*d') AS public_delete,
    (c.relacl IS NOT NULL AND array_to_string(c.relacl, ',') ~ '(^|,)=[^/]*D') AS public_truncate,
    (c.relacl IS NOT NULL AND array_to_string(c.relacl, ',') ~ '(^|,)=[^/]*t') AS public_trigger,
    (c.relacl IS NOT NULL AND array_to_string(c.relacl, ',') ~ '(^|,)=[^/]*x') AS public_references,
    has_table_privilege('anon', 'storage.objects', 'SELECT') AS anon_select,
    has_table_privilege('anon', 'storage.objects', 'INSERT') AS anon_insert,
    has_table_privilege('anon', 'storage.objects', 'UPDATE') AS anon_update,
    has_table_privilege('anon', 'storage.objects', 'DELETE') AS anon_delete,
    has_table_privilege('anon', 'storage.objects', 'TRUNCATE') AS anon_truncate,
    has_table_privilege('anon', 'storage.objects', 'TRIGGER') AS anon_trigger,
    has_table_privilege('anon', 'storage.objects', 'REFERENCES') AS anon_references,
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
    has_table_privilege('service_role', 'storage.objects', 'TRUNCATE') AS service_role_truncate,
    has_table_privilege('service_role', 'storage.objects', 'TRIGGER') AS service_role_trigger,
    has_table_privilege('service_role', 'storage.objects', 'REFERENCES') AS service_role_references,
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
    ) AS client_mutation_policy_count,
    (SELECT exact_4_hardened_policies_present FROM exact_storage_policies_check) AS exact_4_hardened_policies_present
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE (SELECT can_verify_storage_privileges FROM catalog_access)
    AND n.nspname = 'storage'
    AND c.relname = 'objects'
)
SELECT
  s.*,
  CASE
    -- 1. Tout privilège échappant à RLS (TRUNCATE, TRIGGER, REFERENCES) ou accordé à PUBLIC,
    --    ou absence de RLS, ou politique de mutation cliente, ou absence des 4 politiques durcies,
    --    ou perte des privilèges service_role est immédiatement classé EXPOSED_UNSAFE.
    --    (RLS ne protège JAMAIS contre TRUNCATE !)
    WHEN s.rls_enabled IS NOT TRUE
      OR s.client_mutation_policy_count > 0
      OR s.exact_4_hardened_policies_present IS NOT TRUE
      OR s.public_has_any_privilege = true
      OR s.public_select = true
      OR s.public_insert = true
      OR s.public_update = true
      OR s.public_delete = true
      OR s.public_truncate = true
      OR s.public_trigger = true
      OR s.public_references = true
      OR s.anon_truncate = true
      OR s.anon_trigger = true
      OR s.anon_references = true
      OR s.authenticated_truncate = true
      OR s.authenticated_trigger = true
      OR s.authenticated_references = true
      OR s.service_role_select IS NOT TRUE
      OR s.service_role_insert IS NOT TRUE
      OR s.service_role_update IS NOT TRUE
      OR s.service_role_delete IS NOT TRUE
    THEN 'EXPOSED_UNSAFE'
    -- 2. REVOKED : tous les privilèges de mutation et de lecture anon sont révoqués
    WHEN NOT s.anon_select
     AND NOT s.anon_insert
     AND NOT s.anon_update
     AND NOT s.anon_delete
     AND NOT s.authenticated_insert
     AND NOT s.authenticated_update
     AND NOT s.authenticated_delete
    THEN 'REVOKED'
    -- 3. GRANTED_BUT_BLOCKED_BY_RLS : uniquement si la table appartient à supabase_storage_admin
    --    et que TOUTES les conditions de sécurité ci-dessus sont démontrées (RLS actif, 0 TRUNCATE/TRIGGER/REFERENCES,
    --    0 privilège PUBLIC, 0 politique de mutation cliente, 4 politiques durcies actives)
    WHEN s.table_owner = 'supabase_storage_admin'
     AND s.rls_enabled = true
     AND s.client_mutation_policy_count = 0
     AND s.exact_4_hardened_policies_present = true
    THEN 'GRANTED_BUT_BLOCKED_BY_RLS'
    ELSE 'EXPOSED_UNSAFE'
  END AS privilege_disposition
FROM storage_priv_raw s
UNION ALL
SELECT
  'objects'::name AS table_name,
  NULL::name AS table_owner,
  NULL::boolean AS rls_enabled,
  NULL::boolean AS rls_forced,
  NULL::text AS raw_relacl,
  NULL::boolean AS public_has_any_privilege,
  NULL::boolean AS public_select,
  NULL::boolean AS public_insert,
  NULL::boolean AS public_update,
  NULL::boolean AS public_delete,
  NULL::boolean AS public_truncate,
  NULL::boolean AS public_trigger,
  NULL::boolean AS public_references,
  NULL::boolean AS anon_select,
  NULL::boolean AS anon_insert,
  NULL::boolean AS anon_update,
  NULL::boolean AS anon_delete,
  NULL::boolean AS anon_truncate,
  NULL::boolean AS anon_trigger,
  NULL::boolean AS anon_references,
  NULL::boolean AS authenticated_select,
  NULL::boolean AS authenticated_insert,
  NULL::boolean AS authenticated_update,
  NULL::boolean AS authenticated_delete,
  NULL::boolean AS authenticated_truncate,
  NULL::boolean AS authenticated_trigger,
  NULL::boolean AS authenticated_references,
  NULL::boolean AS service_role_select,
  NULL::boolean AS service_role_insert,
  NULL::boolean AS service_role_update,
  NULL::boolean AS service_role_delete,
  NULL::boolean AS service_role_truncate,
  NULL::boolean AS service_role_trigger,
  NULL::boolean AS service_role_references,
  NULL::bigint AS policy_count,
  NULL::bigint AS client_mutation_policy_count,
  NULL::boolean AS exact_4_hardened_policies_present,
  'NOT_VERIFIABLE'::text AS privilege_disposition
WHERE NOT (SELECT can_verify_storage_privileges FROM catalog_access)
   OR NOT EXISTS (SELECT 1 FROM storage_priv_raw);
`;
}

export const STORAGE_OBJECTS_DETAILED_PRIVILEGES_DIAGNOSTIC_SQL =
  buildStorageObjectsDetailedPrivilegesDiagnosticSql();

/**
 * MIG-06-REMOTE-ALIGNMENT-10 (Sections 4, 5 & 9) :
 * Construit le diagnostic SQL complet en lecture seule couvrant les 12 points obligatoires
 * avant/après application distante sur Supabase :
 *  1. ALL_17_PUBLIC_TABLES_AND_FORCED_RLS
 *  2. EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH
 *  3. ALL_20_CORE_FUNCTIONS_EXACT_REGPROCEDURE_SIGNATURES
 *  4. DELETION_LEASE_4_FUNCTIONS_EXACT_SIGNATURES
 *  5. RLS_AUTO_ENABLE_AND_ENSURE_RLS_EVENT_TRIGGER
 *  6. STORAGE_BUCKET_13_EXACT_MIMES
 *  7. STORAGE_OBJECTS_4_NORMALIZED_HARDENED_POLICIES
 *  8. NO_DIRECT_CLIENT_STORAGE_MUTATION_POLICY
 *  9. STORAGE_OBJECTS_PRIVILEGES_AND_RLS_MUTATION_BLOCK
 * 10. PROJECT_FILES_COLUMNS_AND_CONSTRAINTS
 * 11. PROJECT_FILES_IMMUTABILITY_TRIGGER_ACTIVE
 * 12. SUPER_ADMIN_IMMUTABLE_INTEGRITY
 * 13. PROJECT_FILES_DELETION_STATE_CONSISTENCY
 *
 * Chaque contrôle produit exclusivement `PASS`, `FAIL` ou `NOT_VERIFIABLE`.
 */
export function buildAlignment10ComprehensiveDiagnosticSql(options?: {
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
              AND has_table_privilege(current_user, 'pg_catalog.pg_proc', 'SELECT')
              AND has_table_privilege(current_user, 'pg_catalog.pg_event_trigger', 'SELECT')
            ) AS can_verify_event_triggers,
            (${catalogOverride}::boolean
              AND has_table_privilege(current_user, 'pg_catalog.pg_constraint', 'SELECT')
              AND has_table_privilege(current_user, 'pg_catalog.pg_attribute', 'SELECT')
              AND has_table_privilege(current_user, 'pg_catalog.pg_trigger', 'SELECT')
            ) AS can_verify_constraints_and_triggers,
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
            ) AS can_verify_auth_users,
            (${catalogOverride}::boolean
              AND to_regclass('public.project_files') IS NOT NULL
              AND has_table_privilege(current_user, 'public.project_files', 'SELECT')
            ) AS can_verify_project_files_data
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
          SELECT count(*) = 17 AND bool_and(table_verdict = 'PASS') AS ok
          FROM per_table_audit
        ),
        exact_57_policies_summary AS (
          SELECT
            (SELECT count(*) = ${EXPECTED_17_TABLES_RLS_SPEC.length} AND bool_and(policy_verdict = 'PASS') FROM per_expected_policy_audit)
            AND (SELECT count(*) = 0 FROM unexpected_or_extra_public_policies) AS ok
        ),
        expected_core_functions(regproc_sig, proname, expected_secdef, expected_search_path, expected_public_exec, expected_anon_exec, expected_auth_exec, expected_sr_exec) AS (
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
        core_functions_summary AS (
          SELECT
            count(*) = 20
            AND bool_and(
              p.oid IS NOT NULL
              AND n.nspname = 'public'
              AND pg_catalog.pg_get_userbyid(p.proowner) IN ('postgres', 'supabase_admin')
              AND (SELECT count(*) FROM pg_catalog.pg_proc p2 WHERE p2.pronamespace = n.oid AND p2.proname = ef.proname) = 1
              AND p.prosecdef = ef.expected_secdef
              AND p.proconfig = ARRAY[ef.expected_search_path]::text[]
              AND (p.proacl IS NULL OR array_to_string(p.proacl, ',') ~ '(^|,)=[^/]*X') = ef.expected_public_exec
              AND pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') = ef.expected_anon_exec
              AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') = ef.expected_auth_exec
              AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') = ef.expected_sr_exec
            ) AS ok
          FROM expected_core_functions ef
          LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(ef.regproc_sig)
          LEFT JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        ),
        expected_deletion_lease_functions(regproc_sig, proname) AS (
          VALUES
            ('public.acquire_project_file_deletion_lease(uuid,uuid,text,integer)', 'acquire_project_file_deletion_lease'),
            ('public.claim_pending_project_file_deletion_batch(text,integer,integer,integer)', 'claim_pending_project_file_deletion_batch'),
            ('public.complete_project_file_deletion_lease(uuid,text)', 'complete_project_file_deletion_lease'),
            ('public.fail_project_file_deletion_lease(uuid,text,text)', 'fail_project_file_deletion_lease')
        ),
        deletion_lease_functions_summary AS (
          SELECT
            count(*) = 4
            AND bool_and(
              p.oid IS NOT NULL
              AND n.nspname = 'public'
              AND pg_catalog.pg_get_userbyid(p.proowner) IN ('postgres', 'supabase_admin')
              AND (SELECT count(*) FROM pg_catalog.pg_proc p2 WHERE p2.pronamespace = n.oid AND p2.proname = df.proname) = 1
              AND p.prosecdef = true
              AND p.proconfig = ARRAY['search_path=pg_catalog, public, auth']::text[]
              AND NOT (p.proacl IS NULL OR array_to_string(p.proacl, ',') ~ '(^|,)=[^/]*X')
              AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
              AND NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
              AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
            ) AS ok
          FROM expected_deletion_lease_functions df
          LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(df.regproc_sig)
          LEFT JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        ),
        rls_auto_enable_check AS (
          SELECT
            count(*) = 1
            AND bool_and(
              p.pronargs = 0
              AND pg_catalog.format_type(p.prorettype, NULL) = 'event_trigger'
              AND pg_catalog.pg_get_userbyid(p.proowner) IN ('postgres', 'supabase_admin')
              AND p.prosecdef = true
              AND p.proconfig @> ARRAY['search_path=pg_catalog']::text[]
              AND NOT (p.proacl IS NULL OR array_to_string(p.proacl, ',') ~ '(^|,)=[^/]*X')
              AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
              AND NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
              AND EXISTS (
                SELECT 1
                FROM pg_catalog.pg_event_trigger evt
                WHERE evt.evtname = 'ensure_rls'
                  AND evt.evtfoid = p.oid
                  AND evt.evtenabled <> 'D'
              )
            ) AS ok
          FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname = 'rls_auto_enable'
        ),
        project_files_columns_and_constraints_check AS (
          SELECT
            -- 1. Contrainte file_kind (5 valeurs exactes)
            (
              SELECT
                count(*) = 1
                AND bool_and(
                  con.conname = 'project_files_file_kind_check'
                  AND (
                    SELECT array_agg(m[1] ORDER BY m[1])
                    FROM regexp_matches(pg_catalog.pg_get_constraintdef(con.oid), '''([^'']+)''', 'g') AS m
                  ) = ARRAY['attachment', 'cad_export', 'drive_file', 'isometric', 'storage_file']::text[]
                )
              FROM pg_catalog.pg_constraint con
              JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
              JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
              JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attnum = con.conkey[1]
              WHERE nsp.nspname = 'public' AND rel.relname = 'project_files'
                AND con.contype = 'c' AND cardinality(con.conkey) = 1 AND att.attname = 'file_kind'
            )
            -- 2. Contrainte deletion_state (3 valeurs exactes)
            AND (
              SELECT
                count(*) = 1
                AND bool_and(
                  con.conname = 'project_files_deletion_state_check'
                  AND (
                    SELECT array_agg(m[1] ORDER BY m[1])
                    FROM regexp_matches(pg_catalog.pg_get_constraintdef(con.oid), '''([^'']+)''', 'g') AS m
                  ) = ARRAY['active', 'deleted', 'deletion_pending']::text[]
                )
              FROM pg_catalog.pg_constraint con
              JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
              JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
              JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attnum = con.conkey[1]
              WHERE nsp.nspname = 'public' AND rel.relname = 'project_files'
                AND con.contype = 'c' AND cardinality(con.conkey) = 1 AND att.attname = 'deletion_state'
            )
            -- 3. Contrainte deletion_lease_token
            AND EXISTS (
              SELECT 1
              FROM pg_catalog.pg_constraint con
              JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
              JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
              WHERE nsp.nspname = 'public' AND rel.relname = 'project_files'
                AND con.conname = 'project_files_deletion_lease_token_check'
            )
            -- 4. Présence des colonnes Storage & bail de suppression distribuée
            AND (
              SELECT count(*) = 11
              FROM pg_catalog.pg_attribute att
              JOIN pg_catalog.pg_class rel ON rel.oid = att.attrelid
              JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
              WHERE nsp.nspname = 'public'
                AND rel.relname = 'project_files'
                AND att.attnum > 0
                AND NOT att.attisdropped
                AND att.attname IN (
                  'storage_bucket',
                  'storage_path',
                  'checksum_sha256',
                  'deletion_state',
                  'deletion_requested_at',
                  'deletion_completed_at',
                  'deletion_attempts',
                  'deletion_last_error',
                  'deletion_requested_by',
                  'deletion_lease_token',
                  'deletion_lease_expires_at'
                )
            ) AS ok
        ),
        project_files_immutability_trigger_check AS (
          SELECT
            count(*) = 1
            AND bool_and(
              tg.tgenabled <> 'D'
              AND (tg.tgtype & 2) <> 0   -- BEFORE
              AND (tg.tgtype & 4) <> 0   -- INSERT
              AND (tg.tgtype & 8) <> 0   -- DELETE
              AND (tg.tgtype & 16) <> 0  -- UPDATE
              AND p.proname = 'guard_project_file_immutability'
            ) AS ok
          FROM pg_catalog.pg_trigger tg
          JOIN pg_catalog.pg_class rel ON rel.oid = tg.tgrelid
          JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
          JOIN pg_catalog.pg_proc p ON p.oid = tg.tgfoid
          WHERE nsp.nspname = 'public'
            AND rel.relname = 'project_files'
            AND tg.tgname = 'trg_project_files_guard_immutability'
            AND NOT tg.tgisinternal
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
              $pol$(bucket_id = 'pdi-project-files') AND (CASE WHEN (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN public.is_project_member((split_part(name, '/', 2))::uuid) ELSE false END OR public.is_super_admin())$pol$,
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
        storage_privileges_and_rls_block_check AS (
          SELECT
            (
              SELECT
                c.relrowsecurity = true
                -- Aucun privilège (SELECT, INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES) accordé à PUBLIC
                AND (c.relacl IS NULL OR array_to_string(c.relacl, ',') !~ '(^|,)=[^/]*[arwdDxt]')
                -- Aucun privilège contournant RLS (TRUNCATE, TRIGGER, REFERENCES) accordé à anon ou authenticated
                AND NOT has_table_privilege('anon', 'storage.objects', 'TRUNCATE')
                AND NOT has_table_privilege('anon', 'storage.objects', 'TRIGGER')
                AND NOT has_table_privilege('anon', 'storage.objects', 'REFERENCES')
                AND NOT has_table_privilege('authenticated', 'storage.objects', 'TRUNCATE')
                AND NOT has_table_privilege('authenticated', 'storage.objects', 'TRIGGER')
                AND NOT has_table_privilege('authenticated', 'storage.objects', 'REFERENCES')
                AND (
                  -- Cas 1 : Privilèges SQL DML effectivement révoqués
                  (
                    NOT has_table_privilege('anon', 'storage.objects', 'SELECT')
                    AND NOT has_table_privilege('anon', 'storage.objects', 'INSERT')
                    AND NOT has_table_privilege('anon', 'storage.objects', 'UPDATE')
                    AND NOT has_table_privilege('anon', 'storage.objects', 'DELETE')
                    AND NOT has_table_privilege('authenticated', 'storage.objects', 'INSERT')
                    AND NOT has_table_privilege('authenticated', 'storage.objects', 'UPDATE')
                    AND NOT has_table_privilege('authenticated', 'storage.objects', 'DELETE')
                  )
                  OR
                  -- Cas 2 : Table appartenant à supabase_storage_admin avec uniquement des privilèges DML soumis à RLS,
                  --         RLS activé + 0 politique de mutation client + 4 politiques durcies exactes
                  (
                    pg_catalog.pg_get_userbyid(c.relowner) = 'supabase_storage_admin'
                    AND c.relrowsecurity = true
                  )
                )
              FROM pg_catalog.pg_class c
              JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'storage' AND c.relname = 'objects'
            )
            AND (SELECT ok FROM storage_policies_summary)
            AND (SELECT ok FROM no_direct_client_mutation_policy_check)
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
        ),
        deletion_state_consistency_check AS (
          SELECT
            NOT EXISTS (
              SELECT 1
              FROM public.project_files pf
              WHERE pf.deletion_state NOT IN ('active', 'deletion_pending', 'deleted')
                 OR (pf.deletion_state = 'deleted' AND pf.deletion_lease_token IS NOT NULL)
            ) AS ok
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
        SELECT 'ALL_20_CORE_FUNCTIONS_EXACT_REGPROCEDURE_SIGNATURES',
          CASE
            WHEN NOT (SELECT can_verify_functions FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM core_functions_summary
        UNION ALL
        SELECT 'DELETION_LEASE_4_FUNCTIONS_EXACT_SIGNATURES',
          CASE
            WHEN NOT (SELECT can_verify_functions FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM deletion_lease_functions_summary
        UNION ALL
        SELECT 'RLS_AUTO_ENABLE_AND_ENSURE_RLS_EVENT_TRIGGER',
          CASE
            WHEN NOT (SELECT can_verify_event_triggers FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM rls_auto_enable_check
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
        SELECT 'STORAGE_OBJECTS_PRIVILEGES_AND_RLS_MUTATION_BLOCK',
          CASE
            WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM storage_privileges_and_rls_block_check
        UNION ALL
        SELECT 'PROJECT_FILES_COLUMNS_AND_CONSTRAINTS',
          CASE
            WHEN NOT (SELECT can_verify_constraints_and_triggers FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM project_files_columns_and_constraints_check
        UNION ALL
        SELECT 'PROJECT_FILES_IMMUTABILITY_TRIGGER_ACTIVE',
          CASE
            WHEN NOT (SELECT can_verify_constraints_and_triggers FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM project_files_immutability_trigger_check
        UNION ALL
        SELECT 'SUPER_ADMIN_IMMUTABLE_INTEGRITY',
          CASE
            WHEN NOT (SELECT can_verify_auth_users FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM super_admin_check
        UNION ALL
        SELECT 'PROJECT_FILES_DELETION_STATE_CONSISTENCY',
          CASE
            WHEN NOT (SELECT can_verify_project_files_data FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM deletion_state_consistency_check;
  `;
}

/**
 * ============================================================================
 * MIG-06 REMOTE ALIGNMENT — PHASE 1/2 (Section 7)
 * Diagnostic SQL en lecture seule des 10 contrôles obligatoires de la Phase 1 :
 *  1. PHASE1_01_ALL_17_PUBLIC_TABLES_PRESENT
 *  2. PHASE1_02_FIVE_NEW_TABLES_EXACT_STRUCTURE
 *  3. PHASE1_03_PROJECT_FILES_PHASE1_COLUMNS
 *  4. PHASE1_04_PROJECT_FILES_FILE_KIND_STORAGE_FILE_CONSTRAINT
 *  5. PHASE1_05_FOREIGN_KEYS_CONSTRAINTS_AND_INDEXES
 *  6. PHASE1_06_FIVE_NEW_TABLES_RLS_ENABLED_AND_FORCED
 *  7. PHASE1_07_TWELVE_MIG02_TABLES_UNMODIFIED
 *  8. PHASE1_08_FIVE_NEW_TABLES_INITIAL_PRIVILEGES
 *  9. PHASE1_09_PHASE1_RPC_FUNCTIONS_EXACT_SIGNATURES
 * 10. PHASE1_10_NO_PHASE2_OBJECTS_PREMATURE_OR_DUPLICATED
 *
 * Chaque contrôle retourne exclusivement `PASS`, `FAIL` ou `NOT_VERIFIABLE`.
 * ============================================================================
 */
export function buildMig06Phase1SchemaDiagnosticSql(options?: {
  simulateInsufficientCatalogAccess?: boolean;
}): string {
  const catalogOverride = options?.simulateInsufficientCatalogAccess ? "false" : "true";

  const mig02ExpectedPolicies = EXPECTED_17_TABLES_RLS_SPEC.filter(
    (p) =>
      ![
        "payment_webhook_events",
        "app_settings",
        "commercial_visits",
        "notifications",
        "interactive_diagrams",
      ].includes(p.tablename) &&
      p.policyname !== "profiles_select_admin_support_readonly" &&
      p.policyname !== "feedback_select_admin_support_readonly"
  );

  const mig02PolicyValues = mig02ExpectedPolicies
    .map(
      (p) =>
        `(${escapeSqlLiteral(p.tablename)}, ${escapeSqlLiteral(p.policyname)}, ${escapeSqlLiteral(
          p.cmd
        )}, ${escapeSqlLiteral(p.roles)}, ${escapeSqlLiteral(p.qual)}, ${escapeSqlLiteral(
          p.withCheck
        )})`
    )
    .join(",\n            ");

  return `
    WITH catalog_access AS (
      SELECT
        (${catalogOverride}::boolean
          AND has_table_privilege(current_user, 'pg_catalog.pg_class', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_namespace', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_attribute', 'SELECT')
        ) AS can_verify_tables_and_columns,
        (${catalogOverride}::boolean
          AND has_table_privilege(current_user, 'pg_catalog.pg_constraint', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_index', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_trigger', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_attribute', 'SELECT')
        ) AS can_verify_constraints_and_indexes,
        (${catalogOverride}::boolean
          AND has_table_privilege(current_user, 'pg_catalog.pg_policies', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_class', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_namespace', 'SELECT')
        ) AS can_verify_rls_and_privileges,
        (${catalogOverride}::boolean
          AND has_table_privilege(current_user, 'pg_catalog.pg_proc', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_namespace', 'SELECT')
        ) AS can_verify_functions
    ),
    -- 1. Présence des 17 tables métier attendues (12 MIG-02 + 5 Phase 1)
    expected_17_tables(tablename, phase_origin) AS (
      VALUES
        ('profiles', 'MIG-02'),
        ('user_identity_mappings', 'MIG-02'),
        ('projects', 'MIG-02'),
        ('project_members', 'MIG-02'),
        ('project_files', 'MIG-02'),
        ('license_keys', 'MIG-02'),
        ('subscriptions', 'MIG-02'),
        ('payments', 'MIG-02'),
        ('connection_logs', 'MIG-02'),
        ('subscriber_usage', 'MIG-02'),
        ('audit_logs', 'MIG-02'),
        ('feedback', 'MIG-02'),
        ('payment_webhook_events', 'MIG-06-PHASE-1'),
        ('app_settings', 'MIG-06-PHASE-1'),
        ('commercial_visits', 'MIG-06-PHASE-1'),
        ('notifications', 'MIG-06-PHASE-1'),
        ('interactive_diagrams', 'MIG-06-PHASE-1')
    ),
    check_01_all_17_tables AS (
      SELECT
        count(*) = 17
        AND bool_and(c.oid IS NOT NULL) AS ok
      FROM expected_17_tables et
      LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = 'public'
      LEFT JOIN pg_catalog.pg_class c
        ON c.relnamespace = n.oid AND c.relname = et.tablename AND c.relkind = 'r'
    ),
    -- 2. Structure exacte des 5 tables créées en Phase 1 (47 colonnes exactes, types SQL, NOT NULL, valeurs DEFAULT, 0 colonne superflue)
    expected_phase1_columns(tablename, colname, expected_type, expected_notnull, expected_default_norm) AS (
      VALUES
        ('payment_webhook_events', 'document_id', 'text', true, NULL),
        ('payment_webhook_events', 'provider', 'text', true, NULL),
        ('payment_webhook_events', 'event_id', 'text', true, NULL),
        ('payment_webhook_events', 'event_type', 'text', true, NULL),
        ('payment_webhook_events', 'status', 'text', true, '''processing'''),
        ('payment_webhook_events', 'attempt_count', 'integer', true, '1'),
        ('payment_webhook_events', 'lease_token', 'text', false, NULL),
        ('payment_webhook_events', 'lease_expires_at', 'timestamp with time zone', false, NULL),
        ('payment_webhook_events', 'completed_at', 'timestamp with time zone', false, NULL),
        ('payment_webhook_events', 'last_error_code', 'text', false, NULL),
        ('payment_webhook_events', 'created_at', 'timestamp with time zone', true, 'now'),
        ('payment_webhook_events', 'updated_at', 'timestamp with time zone', true, 'now'),
        ('app_settings', 'key', 'text', true, NULL),
        ('app_settings', 'value', 'jsonb', true, '''{}'''),
        ('app_settings', 'is_public', 'boolean', true, 'false'),
        ('app_settings', 'updated_by', 'uuid', false, NULL),
        ('app_settings', 'created_at', 'timestamp with time zone', true, 'now'),
        ('app_settings', 'updated_at', 'timestamp with time zone', true, 'now'),
        ('commercial_visits', 'id', 'uuid', true, 'gen_random_uuid'),
        ('commercial_visits', 'visitor_user_id', 'uuid', false, NULL),
        ('commercial_visits', 'visitor_email', 'text', false, NULL),
        ('commercial_visits', 'country', 'text', false, NULL),
        ('commercial_visits', 'country_code', 'character(2)', false, NULL),
        ('commercial_visits', 'city', 'text', false, NULL),
        ('commercial_visits', 'source', 'text', false, NULL),
        ('commercial_visits', 'page_path', 'text', false, NULL),
        ('commercial_visits', 'user_agent', 'text', false, NULL),
        ('commercial_visits', 'created_at', 'timestamp with time zone', true, 'now'),
        ('notifications', 'id', 'uuid', true, 'gen_random_uuid'),
        ('notifications', 'recipient_user_id', 'uuid', false, NULL),
        ('notifications', 'actor_user_id', 'uuid', false, NULL),
        ('notifications', 'project_id', 'uuid', false, NULL),
        ('notifications', 'title', 'text', true, NULL),
        ('notifications', 'message', 'text', true, NULL),
        ('notifications', 'severity', 'text', true, '''info'''),
        ('notifications', 'read_at', 'timestamp with time zone', false, NULL),
        ('notifications', 'metadata', 'jsonb', true, '''{}'''),
        ('notifications', 'created_at', 'timestamp with time zone', true, 'now'),
        ('interactive_diagrams', 'id', 'text', true, NULL),
        ('interactive_diagrams', 'owner_id', 'uuid', true, NULL),
        ('interactive_diagrams', 'project_id', 'uuid', false, NULL),
        ('interactive_diagrams', 'title', 'text', true, NULL),
        ('interactive_diagrams', 'category', 'text', true, '''general'''),
        ('interactive_diagrams', 'is_shared', 'boolean', true, 'false'),
        ('interactive_diagrams', 'data', 'jsonb', true, '''{}'''),
        ('interactive_diagrams', 'created_at', 'timestamp with time zone', true, 'now'),
        ('interactive_diagrams', 'updated_at', 'timestamp with time zone', true, 'now')
    ),
    actual_phase1_columns AS (
      SELECT
        c.relname AS tablename,
        a.attname AS colname,
        pg_catalog.format_type(a.atttypid, a.atttypmod) AS actual_type,
        a.attnotnull AS actual_notnull,
        CASE
          WHEN ad.adbin IS NOT NULL THEN
            regexp_replace(
              lower(pg_catalog.pg_get_expr(ad.adbin, ad.adrelid)),
              '[\\s()]+|::text|::jsonb|::boolean|::integer|::uuid|::timestampwithtimezone|::timestamptz|pg_catalog\\.|public\\.',
              '',
              'g'
            )
          ELSE NULL
        END AS actual_default_norm
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
      LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = c.oid AND ad.adnum = a.attnum
      WHERE n.nspname = 'public'
        AND c.relname IN (
          'payment_webhook_events',
          'app_settings',
          'commercial_visits',
          'notifications',
          'interactive_diagrams'
        )
        AND a.attnum > 0
        AND NOT a.attisdropped
    ),
    check_02_five_tables_structure AS (
      SELECT
        (SELECT count(*) = 47 FROM expected_phase1_columns)
        AND (SELECT count(*) = 47 FROM actual_phase1_columns)
        AND NOT EXISTS (
          SELECT 1
          FROM expected_phase1_columns e
          FULL OUTER JOIN actual_phase1_columns a
            ON a.tablename = e.tablename AND a.colname = e.colname
          WHERE e.colname IS NULL
             OR a.colname IS NULL
             OR a.actual_type <> e.expected_type
             OR a.actual_notnull <> e.expected_notnull
             OR a.actual_default_norm IS DISTINCT FROM e.expected_default_norm
        ) AS ok
    ),
    -- 3. Colonnes attendues de project_files en Phase 1 (23 colonnes MIG-02 + 3 colonnes Storage Phase 1 = exactement 26 colonnes, 0 colonne supplémentaire)
    expected_project_files_phase1_cols(colname, expected_type, expected_notnull) AS (
      VALUES
        ('id', 'uuid', true),
        ('project_id', 'uuid', true),
        ('owner_id', 'uuid', true),
        ('legacy_drive_record_id', 'integer', false),
        ('legacy_isometric_id', 'text', false),
        ('file_kind', 'text', true),
        ('name', 'text', true),
        ('mime_type', 'text', true),
        ('size_bytes', 'bigint', false),
        ('size_label', 'text', false),
        ('drive_file_id', 'text', false),
        ('web_view_link', 'text', false),
        ('icon_link', 'text', false),
        ('thumbnail_link', 'text', false),
        ('is_pdi_project', 'boolean', true),
        ('drawing_number', 'text', false),
        ('line_pid', 'text', false),
        ('fluid_code', 'text', false),
        ('status', 'text', true),
        ('data_json', 'jsonb', false),
        ('last_synced_at', 'timestamp with time zone', false),
        ('created_at', 'timestamp with time zone', true),
        ('updated_at', 'timestamp with time zone', true),
        ('storage_bucket', 'text', false),
        ('storage_path', 'text', false),
        ('checksum_sha256', 'text', false)
    ),
    actual_project_files_phase1_cols AS (
      SELECT
        a.attname AS colname,
        pg_catalog.format_type(a.atttypid, a.atttypmod) AS actual_type,
        a.attnotnull AS actual_notnull
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = 'public'
        AND c.relname = 'project_files'
        AND a.attnum > 0
        AND NOT a.attisdropped
    ),
    check_03_project_files_columns AS (
      SELECT
        (SELECT count(*) = 26 FROM expected_project_files_phase1_cols)
        AND (SELECT count(*) = 26 FROM actual_project_files_phase1_cols)
        AND NOT EXISTS (
          SELECT 1
          FROM expected_project_files_phase1_cols epf
          FULL OUTER JOIN actual_project_files_phase1_cols apf
            ON apf.colname = epf.colname
          WHERE epf.colname IS NULL
             OR apf.colname IS NULL
             OR apf.actual_type <> epf.expected_type
             OR apf.actual_notnull <> epf.expected_notnull
        ) AS ok
    ),
    -- 4. Présence de storage_file dans la contrainte unique project_files_file_kind_check (expression complète normalisée strictement égale à l'expression Phase 1 à 5 valeurs, convalidated = true, aucune autre contrainte CHECK sur file_kind, et les 3 contraintes Storage Phase 1 exactes et validées)
    check_04_file_kind_constraint AS (
      SELECT
        (
          SELECT
            count(*) = 1
            AND bool_and(
              con.conname = 'project_files_file_kind_check'
              AND con.convalidated = true
              AND cardinality(con.conkey) = 1
              AND regexp_replace(lower(pg_catalog.pg_get_constraintdef(con.oid)), '[\\s()\\[\\]]+|::text|pg_catalog\\.', '', 'g')
                  = 'checkfile_kind=anyarray''drive_file'',''storage_file'',''isometric'',''cad_export'',''attachment'''
            )
          FROM pg_catalog.pg_constraint con
          JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
          JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
          JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attname = 'file_kind' AND att.attnum > 0 AND NOT att.attisdropped
          WHERE nsp.nspname = 'public'
            AND rel.relname = 'project_files'
            AND con.contype = 'c'
            AND (
              att.attnum = ANY(con.conkey)
              OR pg_catalog.pg_get_constraintdef(con.oid) ~* '\\mfile_kind\\M'
            )
        )
        AND EXISTS (
          SELECT 1
          FROM pg_catalog.pg_constraint con
          WHERE con.conrelid = to_regclass('public.project_files')
            AND con.contype = 'c'
            AND con.conname = 'project_files_storage_bucket_check'
            AND con.convalidated = true
            AND regexp_replace(lower(pg_catalog.pg_get_constraintdef(con.oid)), '[\\s()]+|::text|::integer|pg_catalog\\.', '', 'g')
              = regexp_replace(lower('CHECK (storage_bucket IS NULL OR char_length(btrim(storage_bucket)) >= 1 AND char_length(btrim(storage_bucket)) <= 128)'), '[\\s()]+|::text|::integer|pg_catalog\\.', '', 'g')
        )
        AND EXISTS (
          SELECT 1
          FROM pg_catalog.pg_constraint con
          WHERE con.conrelid = to_regclass('public.project_files')
            AND con.contype = 'c'
            AND con.conname = 'project_files_storage_path_check'
            AND con.convalidated = true
            AND regexp_replace(lower(pg_catalog.pg_get_constraintdef(con.oid)), '[\\s()]+|::text|::integer|pg_catalog\\.', '', 'g')
              = regexp_replace(lower('CHECK (storage_path IS NULL OR char_length(btrim(storage_path)) >= 1 AND char_length(btrim(storage_path)) <= 512)'), '[\\s()]+|::text|::integer|pg_catalog\\.', '', 'g')
        )
        AND EXISTS (
          SELECT 1
          FROM pg_catalog.pg_constraint con
          WHERE con.conrelid = to_regclass('public.project_files')
            AND con.contype = 'c'
            AND con.conname = 'project_files_checksum_sha256_check'
            AND con.convalidated = true
            AND regexp_replace(lower(pg_catalog.pg_get_constraintdef(con.oid)), '[\\s()]+|::text|::integer|pg_catalog\\.', '', 'g')
              = regexp_replace(lower('CHECK (checksum_sha256 IS NULL OR checksum_sha256 ~ ''^[0-9a-fA-F]{64}$'')'), '[\\s()]+|::text|::integer|pg_catalog\\.', '', 'g')
        ) AS ok
    ),
    -- 5. Vérification complète des définitions réelles : 5 PK, 1 UNIQUE, 7 FK, 22 CHECK, 5 INDEX, 3 TRIGGERS updated_at
    expected_pks(tablename, expected_pk_cols) AS (
      VALUES
        ('payment_webhook_events', ARRAY['document_id']::text[]),
        ('app_settings', ARRAY['key']::text[]),
        ('commercial_visits', ARRAY['id']::text[]),
        ('notifications', ARRAY['id']::text[]),
        ('interactive_diagrams', ARRAY['id']::text[])
    ),
    actual_pks AS (
      SELECT
        rel.relname AS tablename,
        ARRAY(
          SELECT att.attname::text
          FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attnum = k.attnum
          ORDER BY k.ord
        ) AS actual_pk_cols
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
      JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
      WHERE nsp.nspname = 'public'
        AND rel.relname IN (
          'payment_webhook_events',
          'app_settings',
          'commercial_visits',
          'notifications',
          'interactive_diagrams'
        )
        AND con.contype = 'p'
    ),
    actual_uniques AS (
      SELECT
        rel.relname AS tablename,
        con.conname,
        ix.indisunique,
        ARRAY(
          SELECT att.attname::text
          FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attnum = k.attnum
          ORDER BY k.ord
        ) AS actual_uq_cols
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
      JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
      LEFT JOIN pg_catalog.pg_index ix ON ix.indexrelid = con.conindid
      WHERE nsp.nspname = 'public'
        AND rel.relname IN (
          'payment_webhook_events',
          'app_settings',
          'commercial_visits',
          'notifications',
          'interactive_diagrams'
        )
        AND con.contype = 'u'
    ),
    expected_fks(tablename, local_cols, ref_table, ref_cols, expected_deltype) AS (
      VALUES
        ('app_settings', ARRAY['updated_by']::text[], 'profiles', ARRAY['id']::text[], 'n'),
        ('commercial_visits', ARRAY['visitor_user_id']::text[], 'profiles', ARRAY['id']::text[], 'n'),
        ('notifications', ARRAY['recipient_user_id']::text[], 'profiles', ARRAY['id']::text[], 'c'),
        ('notifications', ARRAY['actor_user_id']::text[], 'profiles', ARRAY['id']::text[], 'n'),
        ('notifications', ARRAY['project_id']::text[], 'projects', ARRAY['id']::text[], 'c'),
        ('interactive_diagrams', ARRAY['owner_id']::text[], 'profiles', ARRAY['id']::text[], 'c'),
        ('interactive_diagrams', ARRAY['project_id']::text[], 'projects', ARRAY['id']::text[], 'n')
    ),
    actual_fks AS (
      SELECT
        rel.relname AS tablename,
        ARRAY(
          SELECT att.attname::text
          FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attnum = k.attnum
          ORDER BY k.ord
        ) AS local_cols,
        ref_rel.relname AS ref_table,
        ARRAY(
          SELECT ratt.attname::text
          FROM unnest(con.confkey) WITH ORDINALITY AS rk(attnum, ord)
          JOIN pg_catalog.pg_attribute ratt ON ratt.attrelid = ref_rel.oid AND ratt.attnum = rk.attnum
          ORDER BY rk.ord
        ) AS ref_cols,
        con.confdeltype::text AS actual_deltype,
        con.convalidated AS actual_convalidated
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
      JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
      JOIN pg_catalog.pg_class ref_rel ON ref_rel.oid = con.confrelid
      JOIN pg_catalog.pg_namespace ref_nsp ON ref_nsp.oid = ref_rel.relnamespace
      WHERE nsp.nspname = 'public'
        AND ref_nsp.nspname = 'public'
        AND rel.relname IN (
          'payment_webhook_events',
          'app_settings',
          'commercial_visits',
          'notifications',
          'interactive_diagrams'
        )
        AND con.contype = 'f'
    ),
    expected_checks(tablename, colname, expected_expr_raw) AS (
      VALUES
        ('payment_webhook_events', 'document_id', 'CHECK (char_length(btrim(document_id)) >= 8 AND char_length(btrim(document_id)) <= 160)'),
        ('payment_webhook_events', 'provider', 'CHECK (provider = ANY (ARRAY[''paddle''::text, ''slickpay_baridimob''::text]))'),
        ('payment_webhook_events', 'event_id', 'CHECK (char_length(btrim(event_id)) >= 1 AND char_length(btrim(event_id)) <= 160)'),
        ('payment_webhook_events', 'event_type', 'CHECK (char_length(btrim(event_type)) >= 1 AND char_length(btrim(event_type)) <= 128)'),
        ('payment_webhook_events', 'status', 'CHECK (status = ANY (ARRAY[''processing''::text, ''completed''::text, ''failed''::text]))'),
        ('payment_webhook_events', 'attempt_count', 'CHECK (attempt_count >= 1)'),
        ('payment_webhook_events', 'lease_token', 'CHECK (lease_token IS NULL OR char_length(btrim(lease_token)) >= 8 AND char_length(btrim(lease_token)) <= 128)'),
        ('payment_webhook_events', 'last_error_code', 'CHECK (last_error_code IS NULL OR char_length(btrim(last_error_code)) >= 1 AND char_length(btrim(last_error_code)) <= 96)'),
        ('app_settings', 'key', 'CHECK (key ~ ''^[a-z0-9_.-]{2,96}$'')'),
        ('commercial_visits', 'visitor_email', 'CHECK (visitor_email IS NULL OR char_length(btrim(visitor_email)) >= 3 AND char_length(btrim(visitor_email)) <= 320)'),
        ('commercial_visits', 'country', 'CHECK (country IS NULL OR char_length(country) <= 100)'),
        ('commercial_visits', 'country_code', 'CHECK (country_code IS NULL OR country_code ~ ''^[A-Z]{2}$'')'),
        ('commercial_visits', 'city', 'CHECK (city IS NULL OR char_length(city) <= 100)'),
        ('commercial_visits', 'source', 'CHECK (source IS NULL OR char_length(source) <= 120)'),
        ('commercial_visits', 'page_path', 'CHECK (page_path IS NULL OR char_length(page_path) <= 255)'),
        ('commercial_visits', 'user_agent', 'CHECK (user_agent IS NULL OR char_length(user_agent) <= 500)'),
        ('notifications', 'title', 'CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 200)'),
        ('notifications', 'message', 'CHECK (char_length(btrim(message)) >= 1 AND char_length(btrim(message)) <= 2000)'),
        ('notifications', 'severity', 'CHECK (severity = ANY (ARRAY[''info''::text, ''warning''::text, ''success''::text, ''critical''::text]))'),
        ('interactive_diagrams', 'id', 'CHECK (char_length(btrim(id)) >= 1 AND char_length(btrim(id)) <= 128)'),
        ('interactive_diagrams', 'title', 'CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 200)'),
        ('interactive_diagrams', 'category', 'CHECK (char_length(btrim(category)) >= 1 AND char_length(btrim(category)) <= 80)')
    ),
    expected_checks_norm AS (
      SELECT
        tablename,
        colname,
        regexp_replace(lower(expected_expr_raw), '[\\s()\\[\\]]+|::text|::integer|::bpchar|::character|pg_catalog\\.', '', 'g') AS expected_norm
      FROM expected_checks
    ),
    actual_checks_norm AS (
      SELECT
        rel.relname AS tablename,
        CASE
          WHEN cardinality(con.conkey) = 1 THEN att.attname::text
          ELSE '<multi_or_table_level>'
        END AS colname,
        regexp_replace(lower(pg_catalog.pg_get_constraintdef(con.oid)), '[\\s()\\[\\]]+|::text|::integer|::bpchar|::character|pg_catalog\\.', '', 'g') AS actual_norm,
        con.convalidated AS actual_convalidated
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
      JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
      LEFT JOIN pg_catalog.pg_attribute att
        ON att.attrelid = rel.oid AND cardinality(con.conkey) = 1 AND att.attnum = con.conkey[1]
      WHERE nsp.nspname = 'public'
        AND rel.relname IN (
          'payment_webhook_events',
          'app_settings',
          'commercial_visits',
          'notifications',
          'interactive_diagrams'
        )
        AND con.contype = 'c'
    ),
    expected_indexes(indexname, tablename, expected_unique, expected_cols, expected_desc_flags, expected_pred_norm) AS (
      VALUES
        (
          'idx_project_files_storage_bucket_path_unique',
          'project_files',
          true,
          ARRAY['storage_bucket', 'storage_path']::text[],
          ARRAY[false, false]::boolean[],
          'storage_bucketisnotnullandstorage_pathisnotnull'
        ),
        (
          'idx_payment_webhook_events_status_expires',
          'payment_webhook_events',
          false,
          ARRAY['status', 'lease_expires_at']::text[],
          ARRAY[false, false]::boolean[],
          NULL
        ),
        (
          'idx_commercial_visits_created',
          'commercial_visits',
          false,
          ARRAY['created_at']::text[],
          ARRAY[true]::boolean[],
          NULL
        ),
        (
          'idx_notifications_recipient_created',
          'notifications',
          false,
          ARRAY['recipient_user_id', 'created_at']::text[],
          ARRAY[false, true]::boolean[],
          NULL
        ),
        (
          'idx_interactive_diagrams_owner_updated',
          'interactive_diagrams',
          false,
          ARRAY['owner_id', 'updated_at']::text[],
          ARRAY[false, true]::boolean[],
          NULL
        )
    ),
    actual_indexes AS (
      SELECT
        idx_cls.relname AS indexname,
        tbl_cls.relname AS tablename,
        ix.indisunique AS actual_unique,
        ARRAY(
          SELECT att.attname::text
          FROM unnest(ix.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_catalog.pg_attribute att ON att.attrelid = tbl_cls.oid AND att.attnum = k.attnum
          WHERE k.ord <= ix.indnkeyatts
          ORDER BY k.ord
        ) AS actual_cols,
        ARRAY(
          SELECT ((ix.indoption::smallint[])[k.ord - 1] & 1) = 1
          FROM generate_series(1, ix.indnkeyatts) AS k(ord)
          ORDER BY k.ord
        ) AS actual_desc_flags,
        CASE
          WHEN ix.indpred IS NOT NULL THEN
            regexp_replace(lower(pg_catalog.pg_get_expr(ix.indpred, ix.indrelid)), '[\\s()]+|::text', '', 'g')
          ELSE NULL
        END AS actual_pred_norm
      FROM pg_catalog.pg_index ix
      JOIN pg_catalog.pg_class idx_cls ON idx_cls.oid = ix.indexrelid
      JOIN pg_catalog.pg_class tbl_cls ON tbl_cls.oid = ix.indrelid
      JOIN pg_catalog.pg_namespace nsp ON nsp.oid = idx_cls.relnamespace
      WHERE nsp.nspname = 'public'
        AND idx_cls.relname IN (
          'idx_project_files_storage_bucket_path_unique',
          'idx_payment_webhook_events_status_expires',
          'idx_commercial_visits_created',
          'idx_notifications_recipient_created',
          'idx_interactive_diagrams_owner_updated'
        )
    ),
    expected_triggers(tgname, tablename) AS (
      VALUES
        ('trg_payment_webhook_events_set_updated_at', 'payment_webhook_events'),
        ('trg_app_settings_set_updated_at', 'app_settings'),
        ('trg_interactive_diagrams_set_updated_at', 'interactive_diagrams')
    ),
    actual_triggers AS (
      SELECT
        tg.tgname,
        rel.relname AS tablename,
        tg.tgfoid,
        tg.tgtype,
        tg.tgenabled::text AS tgenabled
      FROM pg_catalog.pg_trigger tg
      JOIN pg_catalog.pg_class rel ON rel.oid = tg.tgrelid
      JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
      WHERE nsp.nspname = 'public'
        AND NOT tg.tgisinternal
        AND rel.relname IN (
          'payment_webhook_events',
          'app_settings',
          'commercial_visits',
          'notifications',
          'interactive_diagrams'
        )
    ),
    check_05_fks_constraints_indexes AS (
      SELECT
        -- 5a. 5 clés primaires exactes et leurs colonnes exactes
        (SELECT count(*) = 5 FROM actual_pks)
        AND NOT EXISTS (
          SELECT 1
          FROM expected_pks e
          FULL OUTER JOIN actual_pks a ON a.tablename = e.tablename
          WHERE e.tablename IS NULL
             OR a.tablename IS NULL
             OR a.actual_pk_cols IS DISTINCT FROM e.expected_pk_cols
        )
        -- 5b. Contrainte UNIQUE uq_payment_webhook_events_provider_event sur (provider, event_id)
        AND (SELECT count(*) = 1 FROM actual_uniques)
        AND EXISTS (
          SELECT 1
          FROM actual_uniques u
          WHERE u.tablename = 'payment_webhook_events'
            AND u.conname = 'uq_payment_webhook_events_provider_event'
            AND u.indisunique IS TRUE
            AND u.actual_uq_cols = ARRAY['provider', 'event_id']::text[]
        )
        -- 5c. Les 7 clés étrangères exactes (colonnes locales, tables/colonnes cibles, règle ON DELETE et convalidated = true)
        AND (SELECT count(*) = 7 FROM actual_fks)
        AND NOT EXISTS (
          SELECT 1
          FROM expected_fks e
          FULL OUTER JOIN actual_fks a
            ON a.tablename = e.tablename AND a.local_cols = e.local_cols
          WHERE e.tablename IS NULL
             OR a.tablename IS NULL
             OR a.ref_table IS DISTINCT FROM e.ref_table
             OR a.ref_cols IS DISTINCT FROM e.ref_cols
             OR a.actual_deltype IS DISTINCT FROM e.expected_deltype
             OR a.actual_convalidated IS NOT TRUE
        )
        -- 5d. Les 22 contraintes CHECK exactes et validées sur les 5 nouvelles tables (8 + 1 + 7 + 3 + 3)
        AND (SELECT count(*) = 22 FROM actual_checks_norm)
        AND NOT EXISTS (
          SELECT 1
          FROM expected_checks_norm e
          FULL OUTER JOIN actual_checks_norm a
            ON a.tablename = e.tablename AND a.colname = e.colname AND a.actual_norm = e.expected_norm AND a.actual_convalidated IS TRUE
          WHERE e.expected_norm IS NULL OR a.actual_norm IS NULL
        )
        -- 5e. Les 5 index Phase 1 exacts (colonnes, ordre ASC/DESC, unicité, prédicat)
        AND (SELECT count(*) = 5 FROM actual_indexes)
        AND NOT EXISTS (
          SELECT 1
          FROM expected_indexes e
          LEFT JOIN actual_indexes a ON a.indexname = e.indexname AND a.tablename = e.tablename
          WHERE a.indexname IS NULL
             OR a.actual_unique IS DISTINCT FROM e.expected_unique
             OR a.actual_cols IS DISTINCT FROM e.expected_cols
             OR a.actual_desc_flags IS DISTINCT FROM e.expected_desc_flags
             OR a.actual_pred_norm IS DISTINCT FROM e.expected_pred_norm
        )
        -- 5f. Les 3 triggers updated_at exacts (table, fonction set_current_timestamp_updated_at, BEFORE UPDATE FOR EACH ROW)
        AND (SELECT count(*) = 3 FROM actual_triggers)
        AND NOT EXISTS (
          SELECT 1
          FROM expected_triggers e
          FULL OUTER JOIN actual_triggers a
            ON a.tgname = e.tgname AND a.tablename = e.tablename
          WHERE e.tgname IS NULL
             OR a.tgname IS NULL
             OR a.tgfoid IS DISTINCT FROM to_regprocedure('public.set_current_timestamp_updated_at()')
             OR a.tgtype <> 19
             OR a.tgenabled <> 'O'
        ) AS ok
    ),
    -- 6. RLS ENABLE et FORCE sur les 5 nouvelles tables
    check_06_five_tables_rls_forced AS (
      SELECT
        count(*) = 5
        AND bool_and(c.relrowsecurity = true AND c.relforcerowsecurity = true) AS ok
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
        AND c.relname IN (
          'payment_webhook_events',
          'app_settings',
          'commercial_visits',
          'notifications',
          'interactive_diagrams'
        )
    ),
    -- 7. Absence de modification des 12 tables MIG-02 (RLS ENABLE+FORCE et les 38 politiques MIG-02 intactes)
    expected_mig02_policies(tablename, policyname, expected_cmd, expected_roles, expected_qual, expected_with_check) AS (
      VALUES
        ${mig02PolicyValues}
    ),
    actual_mig02_policies AS (
      SELECT
        pol.tablename,
        pol.policyname,
        pol.permissive,
        pol.roles::text AS roles_txt,
        pol.cmd,
        pol.qual AS raw_qual,
        pol.with_check AS raw_with_check,
        regexp_replace(lower(COALESCE(pol.qual, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS norm_qual,
        regexp_replace(lower(COALESCE(pol.with_check, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS norm_check
      FROM pg_catalog.pg_policies pol
      WHERE pol.schemaname = 'public'
        AND pol.tablename IN (
          'profiles',
          'user_identity_mappings',
          'projects',
          'project_members',
          'project_files',
          'license_keys',
          'subscriptions',
          'payments',
          'connection_logs',
          'subscriber_usage',
          'audit_logs',
          'feedback'
        )
    ),
    check_07_mig02_tables_unmodified AS (
      SELECT
        (
          SELECT count(*) = 12 AND bool_and(c.relrowsecurity = true AND c.relforcerowsecurity = true)
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relkind = 'r'
            AND c.relname IN (
              'profiles',
              'user_identity_mappings',
              'projects',
              'project_members',
              'project_files',
              'license_keys',
              'subscriptions',
              'payments',
              'connection_logs',
              'subscriber_usage',
              'audit_logs',
              'feedback'
            )
        )
        AND (SELECT count(*) = 38 FROM actual_mig02_policies)
        AND (
          SELECT count(*) = 38
            AND bool_and(
              ap.policyname IS NOT NULL
              AND ap.permissive = 'PERMISSIVE'
              AND ap.cmd = ep.expected_cmd
              AND ap.roles_txt = ep.expected_roles
              AND (
                (ep.expected_qual IS NULL AND ap.raw_qual IS NULL)
                OR (
                  ep.expected_qual IS NOT NULL
                  AND ap.norm_qual = regexp_replace(lower(ep.expected_qual), '[\\s()]+|::text|::uuid|public\\.', '', 'g')
                )
              )
              AND (
                (ep.expected_with_check IS NULL AND ap.raw_with_check IS NULL)
                OR (
                  ep.expected_with_check IS NOT NULL
                  AND ap.norm_check = regexp_replace(lower(ep.expected_with_check), '[\\s()]+|::text|::uuid|public\\.', '', 'g')
                )
              )
            )
          FROM expected_mig02_policies ep
          LEFT JOIN actual_mig02_policies ap
            ON ap.tablename = ep.tablename AND ap.policyname = ep.policyname
        ) AS ok
    ),
    -- 8. Droits initiaux des 5 nouvelles tables (REVOKE ALL pour PUBLIC, anon, authenticated ; GRANT ALL pour service_role ; 0 politique métier en Phase 1)
    check_08_five_tables_initial_privileges AS (
      SELECT
        count(*) = 5
        AND bool_and(
          (c.relacl IS NULL OR array_to_string(c.relacl, ',') !~ '(^|,)=[^/]*[arwdDxt]')
          AND NOT has_table_privilege('anon', c.oid, 'SELECT')
          AND NOT has_table_privilege('anon', c.oid, 'INSERT')
          AND NOT has_table_privilege('anon', c.oid, 'UPDATE')
          AND NOT has_table_privilege('anon', c.oid, 'DELETE')
          AND NOT has_table_privilege('anon', c.oid, 'TRUNCATE')
          AND NOT has_table_privilege('anon', c.oid, 'REFERENCES')
          AND NOT has_table_privilege('anon', c.oid, 'TRIGGER')
          AND NOT has_table_privilege('authenticated', c.oid, 'SELECT')
          AND NOT has_table_privilege('authenticated', c.oid, 'INSERT')
          AND NOT has_table_privilege('authenticated', c.oid, 'UPDATE')
          AND NOT has_table_privilege('authenticated', c.oid, 'DELETE')
          AND NOT has_table_privilege('authenticated', c.oid, 'TRUNCATE')
          AND NOT has_table_privilege('authenticated', c.oid, 'REFERENCES')
          AND NOT has_table_privilege('authenticated', c.oid, 'TRIGGER')
          AND has_table_privilege('service_role', c.oid, 'SELECT')
          AND has_table_privilege('service_role', c.oid, 'INSERT')
          AND has_table_privilege('service_role', c.oid, 'UPDATE')
          AND has_table_privilege('service_role', c.oid, 'DELETE')
        )
        AND NOT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_policies pol
          WHERE pol.schemaname = 'public'
            AND pol.tablename IN (
              'payment_webhook_events',
              'app_settings',
              'commercial_visits',
              'notifications',
              'interactive_diagrams'
            )
        ) AS ok
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
        AND c.relname IN (
          'payment_webhook_events',
          'app_settings',
          'commercial_visits',
          'notifications',
          'interactive_diagrams'
        )
    ),
    -- 9. Fonctions de Phase 1 et signatures exactes (5 RPC SECURITY DEFINER service_role uniquement, sans surcharge ni doublon)
    expected_phase1_functions(regproc_sig, proname) AS (
      VALUES
        ('public.acquire_webhook_event_lease(text,text,text,text,text,integer)', 'acquire_webhook_event_lease'),
        ('public.associate_paddle_order_atomic(text,text,text,text,text,uuid,text,text,text,jsonb)', 'associate_paddle_order_atomic'),
        ('public.complete_webhook_event_lease(text,text)', 'complete_webhook_event_lease'),
        ('public.fail_webhook_event_lease(text,text,text)', 'fail_webhook_event_lease'),
        ('public.activate_license_key_atomic(uuid,text,text)', 'activate_license_key_atomic')
    ),
    check_09_phase1_functions AS (
      SELECT
        count(*) = 5
        AND bool_and(
          p.oid IS NOT NULL
          AND n.nspname = 'public'
          AND pg_catalog.format_type(p.prorettype, NULL) = 'jsonb'
          AND pg_catalog.pg_get_userbyid(p.proowner) IN ('postgres', 'supabase_admin')
          AND (
            SELECT count(*)
            FROM pg_catalog.pg_proc p2
            WHERE p2.pronamespace = n.oid AND p2.proname = ef.proname
          ) = 1
          AND p.prosecdef = true
          AND p.proconfig = ARRAY['search_path=pg_catalog, public, auth']::text[]
          AND NOT (p.proacl IS NULL OR array_to_string(p.proacl, ',') ~ '(^|,)=[^/]*X')
          AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
          AND NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
          AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
        ) AS ok
      FROM expected_phase1_functions ef
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(ef.regproc_sig)
      LEFT JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    ),
    -- 10. Absence de duplication ou création prématurée des objets prévus pour la Phase 2
    check_10_no_phase2_objects_premature AS (
      SELECT
        -- 10a. Aucune des 4 RPC de bail de suppression distribuée de Phase 2 n'existe en Phase 1
        to_regprocedure('public.acquire_project_file_deletion_lease(uuid,uuid,text,integer)') IS NULL
        AND to_regprocedure('public.claim_pending_project_file_deletion_batch(text,integer,integer,integer)') IS NULL
        AND to_regprocedure('public.complete_project_file_deletion_lease(uuid,text)') IS NULL
        AND to_regprocedure('public.fail_project_file_deletion_lease(uuid,text,text)') IS NULL
        -- 10b. Aucune fonction RLS/trigger de Phase 2 n'existe en Phase 1
        AND to_regprocedure('public.is_admin_or_super_admin()') IS NULL
        AND to_regprocedure('public.guard_interactive_diagram_sharing()') IS NULL
        -- 10c. Aucune colonne de suppression / bail de Phase 2 sur project_files n'est créée en Phase 1
        AND NOT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_attribute a
          WHERE a.attrelid = to_regclass('public.project_files')
            AND a.attnum > 0
            AND NOT a.attisdropped
            AND a.attname IN (
              'deletion_state',
              'deletion_requested_at',
              'deletion_completed_at',
              'deletion_attempts',
              'deletion_last_error',
              'deletion_requested_by',
              'deletion_lease_token',
              'deletion_lease_expires_at'
            )
        )
        -- 10d. Aucune politique sur storage.objects n'est créée en Phase 1
        AND NOT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_policies pol
          WHERE pol.schemaname = 'storage' AND pol.tablename = 'objects'
        ) AS ok
    )
    SELECT 'PHASE1_01_ALL_17_PUBLIC_TABLES_PRESENT' AS check_id,
      CASE
        WHEN NOT (SELECT can_verify_tables_and_columns FROM catalog_access) THEN 'NOT_VERIFIABLE'
        WHEN ok THEN 'PASS'
        ELSE 'FAIL'
      END AS verdict
    FROM check_01_all_17_tables
    UNION ALL
    SELECT 'PHASE1_02_FIVE_NEW_TABLES_EXACT_STRUCTURE',
      CASE
        WHEN NOT (SELECT can_verify_tables_and_columns FROM catalog_access) THEN 'NOT_VERIFIABLE'
        WHEN ok THEN 'PASS'
        ELSE 'FAIL'
      END
    FROM check_02_five_tables_structure
    UNION ALL
    SELECT 'PHASE1_03_PROJECT_FILES_PHASE1_COLUMNS',
      CASE
        WHEN NOT (SELECT can_verify_tables_and_columns FROM catalog_access) THEN 'NOT_VERIFIABLE'
        WHEN ok THEN 'PASS'
        ELSE 'FAIL'
      END
    FROM check_03_project_files_columns
    UNION ALL
    SELECT 'PHASE1_04_PROJECT_FILES_FILE_KIND_STORAGE_FILE_CONSTRAINT',
      CASE
        WHEN NOT (SELECT can_verify_constraints_and_indexes FROM catalog_access) THEN 'NOT_VERIFIABLE'
        WHEN ok THEN 'PASS'
        ELSE 'FAIL'
      END
    FROM check_04_file_kind_constraint
    UNION ALL
    SELECT 'PHASE1_05_FOREIGN_KEYS_CONSTRAINTS_AND_INDEXES',
      CASE
        WHEN NOT (SELECT can_verify_constraints_and_indexes FROM catalog_access) THEN 'NOT_VERIFIABLE'
        WHEN ok THEN 'PASS'
        ELSE 'FAIL'
      END
    FROM check_05_fks_constraints_indexes
    UNION ALL
    SELECT 'PHASE1_06_FIVE_NEW_TABLES_RLS_ENABLED_AND_FORCED',
      CASE
        WHEN NOT (SELECT can_verify_rls_and_privileges FROM catalog_access) THEN 'NOT_VERIFIABLE'
        WHEN ok THEN 'PASS'
        ELSE 'FAIL'
      END
    FROM check_06_five_tables_rls_forced
    UNION ALL
    SELECT 'PHASE1_07_TWELVE_MIG02_TABLES_UNMODIFIED',
      CASE
        WHEN NOT (SELECT can_verify_rls_and_privileges FROM catalog_access) THEN 'NOT_VERIFIABLE'
        WHEN ok THEN 'PASS'
        ELSE 'FAIL'
      END
    FROM check_07_mig02_tables_unmodified
    UNION ALL
    SELECT 'PHASE1_08_FIVE_NEW_TABLES_INITIAL_PRIVILEGES',
      CASE
        WHEN NOT (SELECT can_verify_rls_and_privileges FROM catalog_access) THEN 'NOT_VERIFIABLE'
        WHEN ok THEN 'PASS'
        ELSE 'FAIL'
      END
    FROM check_08_five_tables_initial_privileges
    UNION ALL
    SELECT 'PHASE1_09_PHASE1_RPC_FUNCTIONS_EXACT_SIGNATURES',
      CASE
        WHEN NOT (SELECT can_verify_functions FROM catalog_access) THEN 'NOT_VERIFIABLE'
        WHEN ok THEN 'PASS'
        ELSE 'FAIL'
      END
    FROM check_09_phase1_functions
    UNION ALL
    SELECT 'PHASE1_10_NO_PHASE2_OBJECTS_PREMATURE_OR_DUPLICATED',
      CASE
        WHEN NOT (
          (SELECT can_verify_tables_and_columns FROM catalog_access)
          AND (SELECT can_verify_rls_and_privileges FROM catalog_access)
          AND (SELECT can_verify_functions FROM catalog_access)
        ) THEN 'NOT_VERIFIABLE'
        WHEN ok THEN 'PASS'
        ELSE 'FAIL'
      END
    FROM check_10_no_phase2_objects_premature;
  `;
}

export const MIG06_PHASE1_SCHEMA_DIAGNOSTIC_SQL = buildMig06Phase1SchemaDiagnosticSql();

/**
 * ============================================================================
 * MIG-06 REMOTE ALIGNMENT — PHASE 2/2 (Section 10)
 * Diagnostic SQL final complet de la Phase 2 (21 contrôles structurés) :
 * Retourne pour chaque contrôle :
 *   - `check_id`
 *   - `verdict` (`PASS` | `FAIL` | `NOT_VERIFIABLE`)
 *   - `details`
 *   - `expected`
 *   - `actual`
 *
 * Liste des 21 contrôles :
 *  1. PHASE2_01_FIVE_PHASE1_TABLES_COMPATIBILITY
 *  2. PHASE2_02_FIVE_TABLES_RLS_ENABLED_AND_FORCED
 *  3. PHASE2_03_FIVE_TABLES_EXACT_RLS_POLICIES
 *  4. PHASE2_04_FIVE_TABLES_EFFECTIVE_GRANTS
 *  5. PHASE2_05_STORAGE_BUCKET_PRIVATE_EXISTENCE
 *  6. PHASE2_06_STORAGE_BUCKET_SIZE_AND_13_MIMES
 *  7. PHASE2_07_STORAGE_OBJECTS_4_EXACT_POLICIES
 *  8. PHASE2_08_STORAGE_OBJECTS_FOUR_ROLES_PRIVILEGES
 *  9. PHASE2_09_STORAGE_NO_DANGEROUS_DIRECT_PRIVILEGES
 * 10. PHASE2_10_PROJECT_FILES_DELETION_AND_LEASE_COLUMNS
 * 11. PHASE2_11_DELETION_LEASE_4_RPCS_DEFINITIONS
 * 12. PHASE2_12_DELETION_LEASE_4_RPCS_SECDEF_AND_SEARCH_PATH
 * 13. PHASE2_13_DELETION_LEASE_4_RPCS_ACL
 * 14. PHASE2_14_DELETION_STATE_MACHINE_CONSTRAINTS_AND_DATA
 * 15. PHASE2_15_LEASE_ACQUISITION_FOR_UPDATE_ATOMICITY
 * 16. PHASE2_16_CONCURRENT_RACE_SKIP_LOCKED_AND_FENCING
 * 17. PHASE2_17_TERMINAL_DELETED_STATE_DB_TRIGGER_PROTECTION
 * 18. PHASE2_18_RECONCILIATION_AUDIT_LOGS_FAIL_CLOSED_SCHEMA
 * 19. PHASE2_19_RLS_AUTO_ENABLE_ACL_SECURITY
 * 20. PHASE2_20_RLS_AUTO_ENABLE_OWNER_BODY_AND_EVENT_TRIGGER
 * 21. PHASE2_21_FULL_MIG06_57_POLICIES_24_FUNCTIONS_COHERENCE
 * ============================================================================
 */
export function buildMig06Phase2ComprehensiveDiagnosticSql(options?: {
  simulateInsufficientCatalogAccess?: boolean;
}): string {
  const catalogOverride = options?.simulateInsufficientCatalogAccess ? "false" : "true";

  const expectedAll57PolicyValues = EXPECTED_17_TABLES_RLS_SPEC.map(
    (p) =>
      `(${escapeSqlLiteral(p.tablename)}, ${escapeSqlLiteral(p.policyname)}, ${escapeSqlLiteral(
        p.cmd
      )}, ${escapeSqlLiteral(p.roles)}, ${escapeSqlLiteral(p.qual)}, ${escapeSqlLiteral(
        p.withCheck
      )})`
  ).join(",\n        ");

  const expectedPhase2FiveTablesPolicies = EXPECTED_17_TABLES_RLS_SPEC.filter((p) =>
    [
      "payment_webhook_events",
      "app_settings",
      "commercial_visits",
      "notifications",
      "interactive_diagrams",
    ].includes(p.tablename)
  );

  const expectedFiveTablesPolicyValues = expectedPhase2FiveTablesPolicies
    .map(
      (p) =>
        `(${escapeSqlLiteral(p.tablename)}, ${escapeSqlLiteral(p.policyname)}, ${escapeSqlLiteral(
          p.cmd
        )}, ${escapeSqlLiteral(p.roles)}, ${escapeSqlLiteral(p.qual)}, ${escapeSqlLiteral(
          p.withCheck
        )})`
    )
    .join(",\n        ");

  return `
    WITH catalog_access AS (
      SELECT
        (${catalogOverride}::boolean
          AND has_table_privilege(current_user, 'pg_catalog.pg_class', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_namespace', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_attribute', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_constraint', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_index', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_trigger', 'SELECT')
        ) AS can_verify_schema,
        (${catalogOverride}::boolean
          AND has_table_privilege(current_user, 'pg_catalog.pg_policies', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_class', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_namespace', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_attribute', 'SELECT')
        ) AS can_verify_rls,
        (${catalogOverride}::boolean
          AND has_table_privilege(current_user, 'pg_catalog.pg_proc', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_namespace', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_trigger', 'SELECT')
        ) AS can_verify_functions,
        (${catalogOverride}::boolean
          AND has_table_privilege(current_user, 'pg_catalog.pg_proc', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_event_trigger', 'SELECT')
        ) AS can_verify_event_triggers,
        (${catalogOverride}::boolean
          AND has_table_privilege(current_user, 'pg_catalog.pg_policies', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_class', 'SELECT')
          AND to_regclass('storage.objects') IS NOT NULL
          AND to_regclass('storage.buckets') IS NOT NULL
          AND has_table_privilege(current_user, 'storage.buckets', 'SELECT')
        ) AS can_verify_storage,
        (${catalogOverride}::boolean
          AND to_regclass('public.project_files') IS NOT NULL
          AND has_table_privilege(current_user, 'public.project_files', 'SELECT')
        ) AS can_verify_project_files_data
    ),
    -- 1. Compatibilité avec les 5 tables Phase 1 (47 colonnes exactes, 5 PK, 1 UNIQUE, 7 FK validées, 22 CHECK validées)
    expected_phase1_columns(tablename, colname, expected_type, expected_notnull, expected_default_norm) AS (
      VALUES
        ('payment_webhook_events', 'document_id', 'text', true, NULL),
        ('payment_webhook_events', 'provider', 'text', true, NULL),
        ('payment_webhook_events', 'event_id', 'text', true, NULL),
        ('payment_webhook_events', 'event_type', 'text', true, NULL),
        ('payment_webhook_events', 'status', 'text', true, '''processing'''),
        ('payment_webhook_events', 'attempt_count', 'integer', true, '1'),
        ('payment_webhook_events', 'lease_token', 'text', false, NULL),
        ('payment_webhook_events', 'lease_expires_at', 'timestamp with time zone', false, NULL),
        ('payment_webhook_events', 'completed_at', 'timestamp with time zone', false, NULL),
        ('payment_webhook_events', 'last_error_code', 'text', false, NULL),
        ('payment_webhook_events', 'created_at', 'timestamp with time zone', true, 'now'),
        ('payment_webhook_events', 'updated_at', 'timestamp with time zone', true, 'now'),
        ('app_settings', 'key', 'text', true, NULL),
        ('app_settings', 'value', 'jsonb', true, '''{}'''),
        ('app_settings', 'is_public', 'boolean', true, 'false'),
        ('app_settings', 'updated_by', 'uuid', false, NULL),
        ('app_settings', 'created_at', 'timestamp with time zone', true, 'now'),
        ('app_settings', 'updated_at', 'timestamp with time zone', true, 'now'),
        ('commercial_visits', 'id', 'uuid', true, 'gen_random_uuid'),
        ('commercial_visits', 'visitor_user_id', 'uuid', false, NULL),
        ('commercial_visits', 'visitor_email', 'text', false, NULL),
        ('commercial_visits', 'country', 'text', false, NULL),
        ('commercial_visits', 'country_code', 'character(2)', false, NULL),
        ('commercial_visits', 'city', 'text', false, NULL),
        ('commercial_visits', 'source', 'text', false, NULL),
        ('commercial_visits', 'page_path', 'text', false, NULL),
        ('commercial_visits', 'user_agent', 'text', false, NULL),
        ('commercial_visits', 'created_at', 'timestamp with time zone', true, 'now'),
        ('notifications', 'id', 'uuid', true, 'gen_random_uuid'),
        ('notifications', 'recipient_user_id', 'uuid', false, NULL),
        ('notifications', 'actor_user_id', 'uuid', false, NULL),
        ('notifications', 'project_id', 'uuid', false, NULL),
        ('notifications', 'title', 'text', true, NULL),
        ('notifications', 'message', 'text', true, NULL),
        ('notifications', 'severity', 'text', true, '''info'''),
        ('notifications', 'read_at', 'timestamp with time zone', false, NULL),
        ('notifications', 'metadata', 'jsonb', true, '''{}'''),
        ('notifications', 'created_at', 'timestamp with time zone', true, 'now'),
        ('interactive_diagrams', 'id', 'text', true, NULL),
        ('interactive_diagrams', 'owner_id', 'uuid', true, NULL),
        ('interactive_diagrams', 'project_id', 'uuid', false, NULL),
        ('interactive_diagrams', 'title', 'text', true, NULL),
        ('interactive_diagrams', 'category', 'text', true, '''general'''),
        ('interactive_diagrams', 'is_shared', 'boolean', true, 'false'),
        ('interactive_diagrams', 'data', 'jsonb', true, '''{}'''),
        ('interactive_diagrams', 'created_at', 'timestamp with time zone', true, 'now'),
        ('interactive_diagrams', 'updated_at', 'timestamp with time zone', true, 'now')
    ),
    actual_phase1_columns AS (
      SELECT
        c.relname AS tablename,
        a.attname AS colname,
        pg_catalog.format_type(a.atttypid, a.atttypmod) AS actual_type,
        a.attnotnull AS actual_notnull,
        CASE
          WHEN ad.adbin IS NOT NULL THEN
            regexp_replace(
              lower(pg_catalog.pg_get_expr(ad.adbin, ad.adrelid)),
              '[\\s()]+|::text|::jsonb|::boolean|::integer|::uuid|::timestampwithtimezone|::timestamptz|pg_catalog\\.|public\\.',
              '',
              'g'
            )
          ELSE NULL
        END AS actual_default_norm
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
      LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = c.oid AND ad.adnum = a.attnum
      WHERE n.nspname = 'public'
        AND c.relname IN (
          'payment_webhook_events',
          'app_settings',
          'commercial_visits',
          'notifications',
          'interactive_diagrams'
        )
        AND a.attnum > 0
        AND NOT a.attisdropped
    ),
    c01_phase1_compat AS (
      SELECT
        (SELECT count(*) = 47 FROM actual_phase1_columns)
        AND NOT EXISTS (
          SELECT 1
          FROM expected_phase1_columns e
          FULL OUTER JOIN actual_phase1_columns a ON a.tablename = e.tablename AND a.colname = e.colname
          WHERE e.colname IS NULL OR a.colname IS NULL
             OR a.actual_type <> e.expected_type
             OR a.actual_notnull <> e.expected_notnull
             OR a.actual_default_norm IS DISTINCT FROM e.expected_default_norm
        ) AS ok,
        (SELECT count(*)::text FROM actual_phase1_columns) AS actual_cnt
    ),
    -- 2. RLS ENABLE et FORCE des 5 tables Phase 1
    c02_five_tables_rls AS (
      SELECT
        count(*) = 5 AND bool_and(c.relrowsecurity = true AND c.relforcerowsecurity = true) AS ok,
        count(*) FILTER (WHERE c.relrowsecurity = true AND c.relforcerowsecurity = true)::text AS actual_cnt
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
        AND c.relname IN (
          'payment_webhook_events',
          'app_settings',
          'commercial_visits',
          'notifications',
          'interactive_diagrams'
        )
    ),
    -- 3. Politiques RLS exactes des 5 nouvelles tables (17 politiques exactes, 0 politique supplémentaire)
    expected_five_tables_policies(tablename, policyname, expected_cmd, expected_roles, expected_qual, expected_with_check) AS (
      VALUES
        ${expectedFiveTablesPolicyValues}
    ),
    actual_five_tables_policies AS (
      SELECT
        pol.tablename,
        pol.policyname,
        pol.permissive,
        pol.roles::text AS roles_txt,
        pol.cmd,
        pol.qual AS raw_qual,
        pol.with_check AS raw_with_check,
        regexp_replace(lower(COALESCE(pol.qual, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS norm_qual,
        regexp_replace(lower(COALESCE(pol.with_check, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS norm_check
      FROM pg_catalog.pg_policies pol
      WHERE pol.schemaname = 'public'
        AND pol.tablename IN (
          'payment_webhook_events',
          'app_settings',
          'commercial_visits',
          'notifications',
          'interactive_diagrams'
        )
    ),
    c03_five_tables_policies AS (
      SELECT
        (SELECT count(*) = 16 FROM actual_five_tables_policies)
        AND (
          SELECT count(*) = 16
            AND bool_and(
              ap.policyname IS NOT NULL
              AND ap.permissive = 'PERMISSIVE'
              AND ap.cmd = ep.expected_cmd
              AND ap.roles_txt = ep.expected_roles
              AND (
                (ep.expected_qual IS NULL AND ap.raw_qual IS NULL)
                OR (
                  ep.expected_qual IS NOT NULL
                  AND ap.norm_qual = regexp_replace(lower(ep.expected_qual), '[\\s()]+|::text|::uuid|public\\.', '', 'g')
                )
              )
              AND (
                (ep.expected_with_check IS NULL AND ap.raw_with_check IS NULL)
                OR (
                  ep.expected_with_check IS NOT NULL
                  AND ap.norm_check = regexp_replace(lower(ep.expected_with_check), '[\\s()]+|::text|::uuid|public\\.', '', 'g')
                )
              )
            )
          FROM expected_five_tables_policies ep
          LEFT JOIN actual_five_tables_policies ap
            ON ap.tablename = ep.tablename AND ap.policyname = ep.policyname
        ) AS ok,
        (SELECT count(*)::text FROM actual_five_tables_policies) AS actual_cnt
    ),
    -- 4. Grants effectifs sur les 5 nouvelles tables
    --    (notifications : INSERT = false, UPDATE table global = false pour authenticated,
    --     privilège de colonne UPDATE(read_at) = true uniquement, et UPDATE = false sur les 9 autres colonnes)
    expected_five_grants(tablename, auth_select, auth_insert, auth_update, auth_delete) AS (
      VALUES
        ('payment_webhook_events', true, false, false, false),
        ('app_settings', true, true, true, false),
        ('commercial_visits', true, false, false, false),
        ('notifications', true, false, false, false),
        ('interactive_diagrams', true, true, true, true)
    ),
    expected_notif_col_update_grants(colname, auth_col_update) AS (
      VALUES
        ('id', false),
        ('recipient_user_id', false),
        ('actor_user_id', false),
        ('project_id', false),
        ('title', false),
        ('message', false),
        ('severity', false),
        ('read_at', true),
        ('metadata', false),
        ('created_at', false)
    ),
    notif_column_grants_check AS (
      SELECT
        count(*) = 10
        AND (
          SELECT count(*) = 10
          FROM pg_catalog.pg_attribute a_all
          WHERE a_all.attrelid = to_regclass('public.notifications')
            AND a_all.attnum > 0
            AND NOT a_all.attisdropped
        )
        AND bool_and(
          a.attname IS NOT NULL
          AND NOT has_column_privilege('anon', to_regclass('public.notifications'), a.attnum, 'UPDATE')
          AND has_column_privilege('authenticated', to_regclass('public.notifications'), a.attnum, 'UPDATE') = ec.auth_col_update
          AND has_column_privilege('service_role', to_regclass('public.notifications'), a.attnum, 'UPDATE')
          AND (a.attacl IS NULL OR array_to_string(a.attacl, ',') !~ '(^|,)(=|anon=)[^/]*[arwdDxt]')
          AND (
            (
              ec.auth_col_update = true
              AND a.attacl IS NOT NULL
              AND array_to_string(a.attacl, ',') ~ '(^|,)authenticated=[^/]*w'
              AND array_to_string(a.attacl, ',') !~ '(^|,)authenticated=[^/]*[ardDxt]'
            )
            OR (
              ec.auth_col_update = false
              AND (a.attacl IS NULL OR array_to_string(a.attacl, ',') !~ '(^|,)authenticated=[^/]*w')
            )
          )
        ) AS col_ok
      FROM expected_notif_col_update_grants ec
      LEFT JOIN pg_catalog.pg_attribute a
        ON a.attrelid = to_regclass('public.notifications')
       AND a.attnum > 0
       AND NOT a.attisdropped
       AND a.attname = ec.colname
    ),
    c04_five_tables_grants AS (
      SELECT
        count(*) = 5
        AND bool_and(
          (c.relacl IS NULL OR array_to_string(c.relacl, ',') !~ '(^|,)=[^/]*[arwdDxt]')
          AND NOT has_table_privilege('anon', c.oid, 'SELECT')
          AND NOT has_table_privilege('anon', c.oid, 'INSERT')
          AND NOT has_table_privilege('anon', c.oid, 'UPDATE')
          AND NOT has_table_privilege('anon', c.oid, 'DELETE')
          AND NOT has_table_privilege('anon', c.oid, 'TRUNCATE')
          AND NOT has_table_privilege('anon', c.oid, 'REFERENCES')
          AND NOT has_table_privilege('anon', c.oid, 'TRIGGER')
          AND has_table_privilege('authenticated', c.oid, 'SELECT') = eg.auth_select
          AND has_table_privilege('authenticated', c.oid, 'INSERT') = eg.auth_insert
          AND has_table_privilege('authenticated', c.oid, 'UPDATE') = eg.auth_update
          AND has_table_privilege('authenticated', c.oid, 'DELETE') = eg.auth_delete
          AND NOT has_table_privilege('authenticated', c.oid, 'TRUNCATE')
          AND NOT has_table_privilege('authenticated', c.oid, 'REFERENCES')
          AND NOT has_table_privilege('authenticated', c.oid, 'TRIGGER')
          AND (
            eg.tablename <> 'notifications'
            OR (c.relacl IS NOT NULL AND array_to_string(c.relacl, ',') !~ '(^|,)authenticated=[^/]*[awdDxt]')
          )
          AND has_table_privilege('service_role', c.oid, 'SELECT')
          AND has_table_privilege('service_role', c.oid, 'INSERT')
          AND has_table_privilege('service_role', c.oid, 'UPDATE')
          AND has_table_privilege('service_role', c.oid, 'DELETE')
        )
        AND COALESCE((SELECT col_ok FROM notif_column_grants_check), false) AS ok
      FROM expected_five_grants eg
      JOIN pg_catalog.pg_namespace n ON n.nspname = 'public'
      JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = eg.tablename
    ),
    -- 5. Bucket privé pdi-project-files (existence, nom exact, public = false)
    c05_bucket_private AS (
      SELECT
        count(*) = 1
        AND bool_and(b.id = 'pdi-project-files' AND b.name = 'pdi-project-files' AND b.public = false) AS ok,
        COALESCE((SELECT format('id=%s,public=%s', b.id, b.public) FROM storage.buckets b WHERE b.id = 'pdi-project-files'), 'MISSING') AS actual_desc
      FROM storage.buckets b
      WHERE b.id = 'pdi-project-files'
    ),
    -- 6. Limites taille (52428800 = 50 MB) et 13 types MIME exacts
    c06_bucket_limits_and_mimes AS (
      SELECT
        count(*) = 1
        AND bool_and(
          b.file_size_limit = 52428800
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
        ) AS ok,
        COALESCE((SELECT format('size=%s,mimes=%s', b.file_size_limit, cardinality(b.allowed_mime_types)) FROM storage.buckets b WHERE b.id = 'pdi-project-files'), 'MISSING') AS actual_desc
      FROM storage.buckets b
      WHERE b.id = 'pdi-project-files'
    ),
    -- 7. Politiques Storage exactes (4 politiques durcies, 0 politique permissive ou supplémentaire)
    expected_storage_policies(policyname, expected_cmd, expected_roles, expected_qual, expected_with_check) AS (
      VALUES
        (
          'pdi_storage_select_owner_or_super_admin',
          'SELECT',
          '{authenticated}',
          $pol$(bucket_id = 'pdi-project-files') AND (CASE WHEN (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN public.is_project_member((split_part(name, '/', 2))::uuid) ELSE false END OR public.is_super_admin())$pol$,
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
    c07_storage_policies AS (
      SELECT
        (
          SELECT count(*) = 4
            AND bool_and(
              pol.policyname IS NOT NULL
              AND pol.permissive = 'PERMISSIVE'
              AND pol.roles::text = esp.expected_roles
              AND pol.cmd = esp.expected_cmd
              AND (
                (esp.expected_qual IS NULL AND pol.qual IS NULL)
                OR (
                  esp.expected_qual IS NOT NULL
                  AND regexp_replace(lower(COALESCE(pol.qual, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g')
                      = regexp_replace(lower(esp.expected_qual), '[\\s()]+|::text|::uuid|public\\.', '', 'g')
                )
              )
              AND (
                (esp.expected_with_check IS NULL AND pol.with_check IS NULL)
                OR (
                  esp.expected_with_check IS NOT NULL
                  AND regexp_replace(lower(COALESCE(pol.with_check, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g')
                      = regexp_replace(lower(esp.expected_with_check), '[\\s()]+|::text|::uuid|public\\.', '', 'g')
                )
              )
            )
          FROM expected_storage_policies esp
          LEFT JOIN pg_catalog.pg_policies pol
            ON pol.schemaname = 'storage' AND pol.tablename = 'objects' AND pol.policyname = esp.policyname
        )
        AND (
          SELECT count(*) = 4
          FROM pg_catalog.pg_policies p_all
          WHERE p_all.schemaname = 'storage' AND p_all.tablename = 'objects'
        ) AS ok,
        (SELECT count(*)::text FROM pg_catalog.pg_policies WHERE schemaname = 'storage' AND tablename = 'objects') AS actual_cnt
    ),
    -- 8. Privilèges Storage des 4 rôles (PUBLIC, anon, authenticated, service_role) et blocage RLS des mutations clientes
    c08_storage_four_roles_privs AS (
      SELECT
        c.relrowsecurity = true
        AND has_table_privilege('service_role', 'storage.objects', 'SELECT')
        AND has_table_privilege('service_role', 'storage.objects', 'INSERT')
        AND has_table_privilege('service_role', 'storage.objects', 'UPDATE')
        AND has_table_privilege('service_role', 'storage.objects', 'DELETE')
        AND (
          (
            NOT has_table_privilege('anon', 'storage.objects', 'SELECT')
            AND NOT has_table_privilege('anon', 'storage.objects', 'INSERT')
            AND NOT has_table_privilege('anon', 'storage.objects', 'UPDATE')
            AND NOT has_table_privilege('anon', 'storage.objects', 'DELETE')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'INSERT')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'UPDATE')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'DELETE')
          )
          OR (
            pg_catalog.pg_get_userbyid(c.relowner) = 'supabase_storage_admin'
            AND c.relrowsecurity = true
            AND (SELECT ok FROM c07_storage_policies)
          )
        ) AS ok,
        pg_catalog.pg_get_userbyid(c.relowner) AS owner_name
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'storage' AND c.relname = 'objects'
    ),
    -- 9. Absence de privilèges directs dangereux (PUBLIC, ou TRUNCATE / TRIGGER / REFERENCES pour anon ou authenticated)
    c09_storage_no_dangerous_privs AS (
      SELECT
        (c.relacl IS NULL OR array_to_string(c.relacl, ',') !~ '(^|,)=[^/]*[arwdDxt]')
        AND NOT has_table_privilege('anon', 'storage.objects', 'TRUNCATE')
        AND NOT has_table_privilege('anon', 'storage.objects', 'TRIGGER')
        AND NOT has_table_privilege('anon', 'storage.objects', 'REFERENCES')
        AND NOT has_table_privilege('authenticated', 'storage.objects', 'TRUNCATE')
        AND NOT has_table_privilege('authenticated', 'storage.objects', 'TRIGGER')
        AND NOT has_table_privilege('authenticated', 'storage.objects', 'REFERENCES')
        AND NOT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_policies pol
          WHERE pol.schemaname = 'storage'
            AND pol.tablename = 'objects'
            AND (
              (pol.cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL') AND pol.roles && ARRAY['public', 'anon', 'authenticated']::name[])
              OR pol.roles && ARRAY['public', 'anon']::name[]
            )
        ) AS ok
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'storage' AND c.relname = 'objects'
    ),
    -- 10. Colonnes de suppression et de lease attendues sur public.project_files (34 colonnes totales, 8 colonnes Phase 2, 4 contraintes CHECK validées, 3 index partiels)
    expected_pf_phase2_cols(colname, expected_type, expected_notnull) AS (
      VALUES
        ('deletion_state', 'text', true),
        ('deletion_requested_at', 'timestamp with time zone', false),
        ('deletion_completed_at', 'timestamp with time zone', false),
        ('deletion_attempts', 'integer', true),
        ('deletion_last_error', 'text', false),
        ('deletion_requested_by', 'uuid', false),
        ('deletion_lease_token', 'text', false),
        ('deletion_lease_expires_at', 'timestamp with time zone', false)
    ),
    c10_pf_deletion_columns AS (
      SELECT
        (
          SELECT count(*) = 34
          FROM pg_catalog.pg_attribute a
          WHERE a.attrelid = to_regclass('public.project_files')
            AND a.attnum > 0
            AND NOT a.attisdropped
        )
        AND NOT EXISTS (
          SELECT 1
          FROM expected_pf_phase2_cols e
          LEFT JOIN pg_catalog.pg_attribute a
            ON a.attrelid = to_regclass('public.project_files')
           AND a.attname = e.colname
           AND a.attnum > 0
           AND NOT a.attisdropped
          WHERE a.attname IS NULL
             OR pg_catalog.format_type(a.atttypid, a.atttypmod) <> e.expected_type
             OR a.attnotnull <> e.expected_notnull
        )
        AND EXISTS (
          SELECT 1
          FROM pg_catalog.pg_constraint con
          WHERE con.conrelid = to_regclass('public.project_files')
            AND con.conname = 'project_files_deletion_lease_token_check'
            AND con.contype = 'c'
            AND con.convalidated = true
            AND regexp_replace(lower(pg_catalog.pg_get_constraintdef(con.oid)), '[\\s()]+|::text|::integer|pg_catalog\\.', '', 'g')
                = regexp_replace(lower('CHECK (deletion_lease_token IS NULL OR char_length(btrim(deletion_lease_token)) >= 8 AND char_length(btrim(deletion_lease_token)) <= 128)'), '[\\s()]+|::text|::integer|pg_catalog\\.', '', 'g')
        )
        AND (
          SELECT count(*) = 3
          FROM pg_catalog.pg_index ix
          JOIN pg_catalog.pg_class idx_cls ON idx_cls.oid = ix.indexrelid
          WHERE ix.indrelid = to_regclass('public.project_files')
            AND idx_cls.relname IN (
              'idx_project_files_deletion_pending',
              'idx_project_files_project_active',
              'idx_project_files_deletion_pending_lease'
            )
        ) AS ok
    ),
    -- 11. Définitions et signatures exactes des 4 RPC de suppression distribuée
    expected_del_rpcs(regproc_sig, proname) AS (
      VALUES
        ('public.acquire_project_file_deletion_lease(uuid,uuid,text,integer)', 'acquire_project_file_deletion_lease'),
        ('public.claim_pending_project_file_deletion_batch(text,integer,integer,integer)', 'claim_pending_project_file_deletion_batch'),
        ('public.complete_project_file_deletion_lease(uuid,text)', 'complete_project_file_deletion_lease'),
        ('public.fail_project_file_deletion_lease(uuid,text,text)', 'fail_project_file_deletion_lease')
    ),
    c11_del_rpcs_defs AS (
      SELECT
        count(*) = 4
        AND bool_and(
          p.oid IS NOT NULL
          AND pg_catalog.format_type(p.prorettype, NULL) = 'jsonb'
          AND (
            SELECT count(*)
            FROM pg_catalog.pg_proc p2
            WHERE p2.pronamespace = n.oid AND p2.proname = d.proname
          ) = 1
          AND p.prosrc ~* 'is_service_role'
        ) AS ok
      FROM expected_del_rpcs d
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(d.regproc_sig)
      LEFT JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    ),
    -- 12. SECURITY DEFINER et search_path des 4 RPC de suppression
    c12_del_rpcs_secdef_search_path AS (
      SELECT
        count(*) = 4
        AND bool_and(
          p.oid IS NOT NULL
          AND p.prosecdef = true
          AND p.proconfig = ARRAY['search_path=pg_catalog, public, auth']::text[]
          AND pg_catalog.pg_get_userbyid(p.proowner) IN ('postgres', 'supabase_admin')
        ) AS ok
      FROM expected_del_rpcs d
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(d.regproc_sig)
    ),
    -- 13. ACL des 4 RPC de suppression (service_role uniquement, révoqué pour PUBLIC, anon, authenticated)
    c13_del_rpcs_acl AS (
      SELECT
        count(*) = 4
        AND bool_and(
          p.oid IS NOT NULL
          AND NOT (p.proacl IS NULL OR array_to_string(p.proacl, ',') ~ '(^|,)=[^/]*X')
          AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
          AND NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
          AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
        ) AS ok
      FROM expected_del_rpcs d
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(d.regproc_sig)
    ),
    -- 14. Machine à états de suppression (contrainte exacte active/deletion_pending/deleted validée + cohérence des lignes)
    c14_deletion_state_machine AS (
      SELECT
        (
          SELECT
            count(*) = 1
            AND bool_and(
              con.conname = 'project_files_deletion_state_check'
              AND con.convalidated = true
              AND cardinality(con.conkey) = 1
              AND regexp_replace(lower(pg_catalog.pg_get_constraintdef(con.oid)), '[\\s()\\[\\]]+|::text|pg_catalog\\.', '', 'g')
                  = 'checkdeletion_state=anyarray''active'',''deletion_pending'',''deleted'''
            )
          FROM pg_catalog.pg_constraint con
          JOIN pg_catalog.pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
          WHERE con.conrelid = to_regclass('public.project_files')
            AND con.contype = 'c'
            AND att.attname = 'deletion_state'
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.project_files pf
          WHERE pf.deletion_state NOT IN ('active', 'deletion_pending', 'deleted')
             OR (pf.deletion_state = 'deleted' AND pf.deletion_lease_token IS NOT NULL)
        ) AS ok
    ),
    -- 15. Atomicité de l'acquisition de lease (FOR UPDATE et vérification d'expiration dans acquire_project_file_deletion_lease)
    c15_lease_acquisition_atomicity AS (
      SELECT
        count(*) = 1
        AND bool_and(
          p.prosrc ~* 'FOR\\s+UPDATE'
          AND p.prosrc ~* 'deletion_lease_expires_at\\s*>\\s*v_now'
          AND p.prosrc ~* '''in_progress'''
          AND p.prosrc ~* '''acquired'''
          AND p.prosrc ~* '''already_deleted'''
        ) AS ok
      FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure('public.acquire_project_file_deletion_lease(uuid,uuid,text,integer)')
    ),
    -- 16. Protection contre les courses concurrentes (FOR UPDATE SKIP LOCKED dans claim_pending_project_file_deletion_batch + fencing sur deletion_lease_token dans complete/fail)
    c16_concurrent_race_protection AS (
      SELECT
        EXISTS (
          SELECT 1
          FROM pg_catalog.pg_proc p
          WHERE p.oid = to_regprocedure('public.claim_pending_project_file_deletion_batch(text,integer,integer,integer)')
            AND p.prosrc ~* 'FOR\\s+UPDATE\\s+SKIP\\s+LOCKED'
        )
        AND EXISTS (
          SELECT 1
          FROM pg_catalog.pg_proc p
          WHERE p.oid = to_regprocedure('public.complete_project_file_deletion_lease(uuid,text)')
            AND p.prosrc ~* 'deletion_lease_token\\s+IS\\s+DISTINCT\\s+FROM\\s+v_clean_token'
            AND p.prosrc ~* 'AND\\s+deletion_lease_token\\s*=\\s*v_clean_token'
        )
        AND EXISTS (
          SELECT 1
          FROM pg_catalog.pg_proc p
          WHERE p.oid = to_regprocedure('public.fail_project_file_deletion_lease(uuid,text,text)')
            AND p.prosrc ~* 'deletion_lease_token\\s+IS\\s+DISTINCT\\s+FROM\\s+v_clean_token'
            AND p.prosrc ~* 'AND\\s+deletion_lease_token\\s*=\\s*v_clean_token'
        ) AS ok
    ),
    -- 17. Protection du statut terminal deleted (trigger BEFORE INSERT OR UPDATE OR DELETE + garde dans fail_project_file_deletion_lease)
    c17_terminal_deleted_protection AS (
      SELECT
        EXISTS (
          SELECT 1
          FROM pg_catalog.pg_trigger tg
          JOIN pg_catalog.pg_proc p ON p.oid = tg.tgfoid
          WHERE tg.tgrelid = to_regclass('public.project_files')
            AND tg.tgname = 'trg_project_files_guard_immutability'
            AND NOT tg.tgisinternal
            AND tg.tgenabled = 'O'
            AND tg.tgtype = 31
            AND p.proname = 'guard_project_file_immutability'
            AND p.prosrc ~* 'OLD\\.deletion_state\\s*=\\s*''deleted''\\s+AND\\s+NEW\\.deletion_state\\s+IS\\s+DISTINCT\\s+FROM\\s+''deleted'''
            AND p.prosrc ~* 'OLD\\.deletion_state\\s*=\\s*''deletion_pending''\\s+AND\\s+NEW\\.deletion_state\\s*=\\s*''active'''
        )
        AND EXISTS (
          SELECT 1
          FROM pg_catalog.pg_proc p
          WHERE p.oid = to_regprocedure('public.fail_project_file_deletion_lease(uuid,text,text)')
            AND p.prosrc ~* 'ALREADY_TERMINAL_DELETED'
        ) AS ok
    ),
    -- 18. Réconciliation et audit fail-closed (table audit_logs avec RLS ENABLE+FORCE, accessible à service_role en INSERT/SELECT, index de réconciliation actifs)
    c18_reconciliation_audit_ready AS (
      SELECT
        EXISTS (
          SELECT 1
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relname = 'audit_logs'
            AND c.relrowsecurity = true
            AND c.relforcerowsecurity = true
            AND has_table_privilege('service_role', c.oid, 'INSERT')
            AND has_table_privilege('service_role', c.oid, 'SELECT')
            AND NOT has_table_privilege('anon', c.oid, 'INSERT')
            AND NOT has_table_privilege('authenticated', c.oid, 'DELETE')
        )
        AND EXISTS (
          SELECT 1
          FROM pg_catalog.pg_policies pol
          WHERE pol.schemaname = 'public'
            AND pol.tablename = 'audit_logs'
            AND pol.policyname = 'audit_logs_service_role_all'
            AND pol.roles::text = '{service_role}'
        ) AS ok
    ),
    -- 19. Sécurité ACL de public.rls_auto_enable() (EXECUTE révoqué de PUBLIC, anon et authenticated)
    c19_rls_auto_enable_acl AS (
      SELECT
        count(*) = 1
        AND bool_and(
          NOT (p.proacl IS NULL OR array_to_string(p.proacl, ',') ~ '(^|,)=[^/]*X')
          AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
          AND NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
        ) AS ok
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'rls_auto_enable'
    ),
    -- 20. Propriétaire, corps, SECURITY DEFINER, search_path et event trigger ensure_rls inchangés pour public.rls_auto_enable()
    c20_rls_auto_enable_integrity AS (
      SELECT
        count(*) = 1
        AND bool_and(
          p.pronargs = 0
          AND pg_catalog.format_type(p.prorettype, NULL) = 'event_trigger'
          AND pg_catalog.pg_get_userbyid(p.proowner) IN ('postgres', 'supabase_admin')
          AND p.prosecdef = true
          AND p.proconfig @> ARRAY['search_path=pg_catalog']::text[]
          AND p.prosrc ~* 'pg_event_trigger_ddl_commands'
          AND p.prosrc ~* 'ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY'
          AND EXISTS (
            SELECT 1
            FROM pg_catalog.pg_event_trigger evt
            WHERE evt.evtname = 'ensure_rls'
              AND evt.evtfoid = p.oid
              AND evt.evtevent = 'ddl_command_end'
              AND evt.evtenabled <> 'D'
          )
        ) AS ok
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'rls_auto_enable'
    ),
    -- 21. Cohérence globale entre migrations, code serveur et diagnostics (17 tables public RLS ENABLE+FORCE, 57 politiques exactes, 24 fonctions exactes)
    expected_all_57_policies(tablename, policyname, expected_cmd, expected_roles, expected_qual, expected_with_check) AS (
      VALUES
        ${expectedAll57PolicyValues}
    ),
    c21_global_coherence AS (
      SELECT
        (
          SELECT count(*) = 17 AND bool_and(c.relrowsecurity = true AND c.relforcerowsecurity = true)
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relkind = 'r'
            AND c.relname IN (
              'profiles','user_identity_mappings','projects','project_members','project_files',
              'license_keys','subscriptions','payments','connection_logs','subscriber_usage',
              'audit_logs','feedback','payment_webhook_events','app_settings','commercial_visits',
              'notifications','interactive_diagrams'
            )
        )
        AND (
          SELECT count(*) = ${EXPECTED_17_TABLES_RLS_SPEC.length}
          FROM pg_catalog.pg_policies pol
          WHERE pol.schemaname = 'public'
        )
        AND (
          SELECT count(*) = ${EXPECTED_17_TABLES_RLS_SPEC.length}
            AND bool_and(
              pol.policyname IS NOT NULL
              AND pol.permissive = 'PERMISSIVE'
              AND pol.cmd = ep.expected_cmd
              AND pol.roles::text = ep.expected_roles
              AND (
                (ep.expected_qual IS NULL AND pol.qual IS NULL)
                OR (
                  ep.expected_qual IS NOT NULL
                  AND regexp_replace(lower(COALESCE(pol.qual, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g')
                      = regexp_replace(lower(ep.expected_qual), '[\\s()]+|::text|::uuid|public\\.', '', 'g')
                )
              )
              AND (
                (ep.expected_with_check IS NULL AND pol.with_check IS NULL)
                OR (
                  ep.expected_with_check IS NOT NULL
                  AND regexp_replace(lower(COALESCE(pol.with_check, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g')
                      = regexp_replace(lower(ep.expected_with_check), '[\\s()]+|::text|::uuid|public\\.', '', 'g')
                )
              )
            )
          FROM expected_all_57_policies ep
          LEFT JOIN pg_catalog.pg_policies pol
            ON pol.schemaname = 'public' AND pol.tablename = ep.tablename AND pol.policyname = ep.policyname
        )
        AND to_regclass('public.support_profiles_view') IS NOT NULL
        AND NOT has_table_privilege('anon', 'public.support_profiles_view', 'SELECT')
        AND has_table_privilege('authenticated', 'public.support_profiles_view', 'SELECT')
        AND NOT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_attribute a
          WHERE a.attrelid = to_regclass('public.support_profiles_view')
            AND a.attnum > 0
            AND NOT a.attisdropped
            AND a.attname IN ('firebase_uid', 'payment_gateway', 'currency', 'photo_url', 'login_count', 'storage_used_kb')
        )
        AND (SELECT ok FROM c04_five_tables_grants)
        AND (SELECT ok FROM c11_del_rpcs_defs)
        AND (SELECT ok FROM c07_storage_policies) AS ok
    )
    SELECT
      'PHASE2_01_FIVE_PHASE1_TABLES_COMPATIBILITY' AS check_id,
      CASE WHEN NOT (SELECT can_verify_schema FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END AS verdict,
      'Compatibilité exacte avec les 47 colonnes, types, NOT NULL et DEFAULT des 5 tables Phase 1' AS details,
      '47 exact Phase 1 columns' AS expected,
      actual_cnt || ' columns' AS actual
    FROM c01_phase1_compat
    UNION ALL
    SELECT
      'PHASE2_02_FIVE_TABLES_RLS_ENABLED_AND_FORCED',
      CASE WHEN NOT (SELECT can_verify_rls FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Activation de ENABLE ROW LEVEL SECURITY et FORCE ROW LEVEL SECURITY sur les 5 nouvelles tables',
      '5 tables with RLS ENABLE+FORCE',
      actual_cnt || ' tables with RLS ENABLE+FORCE'
    FROM c02_five_tables_rls
    UNION ALL
    SELECT
      'PHASE2_03_FIVE_TABLES_EXACT_RLS_POLICIES',
      CASE WHEN NOT (SELECT can_verify_rls FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Vérification des 16 politiques RLS exactes sur les 5 nouvelles tables (rôles, commandes, USING, WITH CHECK)',
      '16 exact RLS policies on 5 Phase 1 tables',
      actual_cnt || ' policies found'
    FROM c03_five_tables_policies
    UNION ALL
    SELECT
      'PHASE2_04_FIVE_TABLES_EFFECTIVE_GRANTS',
      CASE WHEN NOT (SELECT can_verify_rls FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Vérification des grants SQL effectifs (PUBLIC=0, anon=0, authenticated=DML minimal avec UPDATE(read_at) uniquement sur notifications, service_role=ALL)',
      'exact minimal table & column grants on 5 tables',
      CASE WHEN ok THEN 'exact minimal table & column grants verified' ELSE 'grant mismatch detected' END
    FROM c04_five_tables_grants
    UNION ALL
    SELECT
      'PHASE2_05_STORAGE_BUCKET_PRIVATE_EXISTENCE',
      CASE WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Existence, nom exact et caractère privé (public=false) du bucket pdi-project-files',
      'id=pdi-project-files,public=false',
      actual_desc
    FROM c05_bucket_private
    UNION ALL
    SELECT
      'PHASE2_06_STORAGE_BUCKET_SIZE_AND_13_MIMES',
      CASE WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Limite de taille (52428800 octets = 50 Mo) et liste canonique exacte des 13 types MIME',
      'size=52428800,mimes=13',
      actual_desc
    FROM c06_bucket_limits_and_mimes
    UNION ALL
    SELECT
      'PHASE2_07_STORAGE_OBJECTS_4_EXACT_POLICIES',
      CASE WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Présence et définition complète des 4 politiques durcies sur storage.objects (SELECT authenticated, INSERT/UPDATE/DELETE service_role)',
      '4 hardened policies on storage.objects',
      actual_cnt || ' policies on storage.objects'
    FROM c07_storage_policies
    UNION ALL
    SELECT
      'PHASE2_08_STORAGE_OBJECTS_FOUR_ROLES_PRIVILEGES',
      CASE WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Privilèges Storage des 4 rôles (PUBLIC, anon, authenticated, service_role) et blocage RLS de toute mutation client',
      'client mutations blocked by REVOKE or RLS',
      CASE WHEN ok THEN 'verified (owner=' || COALESCE(owner_name, 'unknown') || ')' ELSE 'unsafe storage privileges' END
    FROM c08_storage_four_roles_privs
    UNION ALL
    SELECT
      'PHASE2_09_STORAGE_NO_DANGEROUS_DIRECT_PRIVILEGES',
      CASE WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Absence de privilèges directs non protégés par RLS (PUBLIC, TRUNCATE, TRIGGER, REFERENCES) et de politiques de mutation client',
      '0 non-RLS or PUBLIC privileges on storage.objects',
      CASE WHEN ok THEN '0 dangerous privileges' ELSE 'dangerous non-RLS privilege detected' END
    FROM c09_storage_no_dangerous_privs
    UNION ALL
    SELECT
      'PHASE2_10_PROJECT_FILES_DELETION_AND_LEASE_COLUMNS',
      CASE WHEN NOT (SELECT can_verify_schema FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Présence et types exacts des 8 colonnes Phase 2 de suppression/lease (34 colonnes totales sur project_files), contraintes validées et 3 index partiels',
      '34 columns + validated lease check + 3 partial indexes',
      CASE WHEN ok THEN '34 columns + constraints + indexes verified' ELSE 'project_files deletion/lease structure mismatch' END
    FROM c10_pf_deletion_columns
    UNION ALL
    SELECT
      'PHASE2_11_DELETION_LEASE_4_RPCS_DEFINITIONS',
      CASE WHEN NOT (SELECT can_verify_functions FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Existence, unicité de signature, type de retour jsonb et garde is_service_role() des 4 RPC de suppression distribuée',
      '4 exact RPC signatures returning jsonb',
      CASE WHEN ok THEN '4 exact RPCs verified' ELSE 'missing or invalid deletion lease RPCs' END
    FROM c11_del_rpcs_defs
    UNION ALL
    SELECT
      'PHASE2_12_DELETION_LEASE_4_RPCS_SECDEF_AND_SEARCH_PATH',
      CASE WHEN NOT (SELECT can_verify_functions FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'SECURITY DEFINER, propriétaire postgres et search_path=pg_catalog, public, auth sur les 4 RPC de suppression',
      'prosecdef=true, search_path=pg_catalog, public, auth',
      CASE WHEN ok THEN 'prosecdef & search_path verified on 4 RPCs' ELSE 'secdef or search_path mismatch' END
    FROM c12_del_rpcs_secdef_search_path
    UNION ALL
    SELECT
      'PHASE2_13_DELETION_LEASE_4_RPCS_ACL',
      CASE WHEN NOT (SELECT can_verify_functions FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'ACL des 4 RPC de suppression (EXECUTE révoqué de PUBLIC, anon, authenticated ; accordé uniquement à service_role)',
      'EXECUTE restricted to service_role only',
      CASE WHEN ok THEN 'ACL restricted to service_role' ELSE 'RPC executable by unauthorized role' END
    FROM c13_del_rpcs_acl
    UNION ALL
    SELECT
      'PHASE2_14_DELETION_STATE_MACHINE_CONSTRAINTS_AND_DATA',
      CASE
        WHEN NOT ((SELECT can_verify_schema FROM catalog_access) AND (SELECT can_verify_project_files_data FROM catalog_access))
        THEN 'NOT_VERIFIABLE'
        WHEN ok THEN 'PASS'
        ELSE 'FAIL'
      END,
      'Contrainte exacte validée project_files_deletion_state_check (active, deletion_pending, deleted) et cohérence des enregistrements',
      'valid deletion_state constraint and consistent rows',
      CASE WHEN ok THEN 'deletion_state machine valid' ELSE 'invalid deletion_state constraint or row' END
    FROM c14_deletion_state_machine
    UNION ALL
    SELECT
      'PHASE2_15_LEASE_ACQUISITION_FOR_UPDATE_ATOMICITY',
      CASE WHEN NOT (SELECT can_verify_functions FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Verrouillage atomique FOR UPDATE et contrôle d''expiration de bail dans acquire_project_file_deletion_lease',
      'FOR UPDATE lock + lease expiration check',
      CASE WHEN ok THEN 'atomic FOR UPDATE lease acquisition verified' ELSE 'missing FOR UPDATE or expiration check' END
    FROM c15_lease_acquisition_atomicity
    UNION ALL
    SELECT
      'PHASE2_16_CONCURRENT_RACE_SKIP_LOCKED_AND_FENCING',
      CASE WHEN NOT (SELECT can_verify_functions FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Protection contre les courses concurrentes via FOR UPDATE SKIP LOCKED et validation atomique du jeton propriétaire (fencing token)',
      'SKIP LOCKED + deletion_lease_token fencing',
      CASE WHEN ok THEN 'SKIP LOCKED and token fencing verified' ELSE 'missing SKIP LOCKED or token fencing' END
    FROM c16_concurrent_race_protection
    UNION ALL
    SELECT
      'PHASE2_17_TERMINAL_DELETED_STATE_DB_TRIGGER_PROTECTION',
      CASE WHEN NOT (SELECT can_verify_functions FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Protection irréversible du statut terminal deleted par le trigger BEFORE INSERT OR UPDATE OR DELETE et par fail_project_file_deletion_lease',
      'trigger tgtype=31 + terminal deleted guard',
      CASE WHEN ok THEN 'terminal deleted state protected at DB level' ELSE 'terminal deleted guard missing or disabled' END
    FROM c17_terminal_deleted_protection
    UNION ALL
    SELECT
      'PHASE2_18_RECONCILIATION_AUDIT_LOGS_FAIL_CLOSED_SCHEMA',
      CASE WHEN NOT (SELECT can_verify_rls FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Disponibilité et verrouillage RLS de public.audit_logs pour l''audit fail-closed de POST /api/admin/storage/reconcile-deletions',
      'audit_logs RLS forced + service_role INSERT/SELECT',
      CASE WHEN ok THEN 'audit_logs fail-closed schema ready' ELSE 'audit_logs schema or RLS mismatch' END
    FROM c18_reconciliation_audit_ready
    UNION ALL
    SELECT
      'PHASE2_19_RLS_AUTO_ENABLE_ACL_SECURITY',
      CASE WHEN NOT (SELECT can_verify_event_triggers FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Révocation effective de EXECUTE sur public.rls_auto_enable() pour PUBLIC, anon et authenticated',
      'PUBLIC=false, anon=false, authenticated=false',
      CASE WHEN ok THEN 'EXECUTE revoked from PUBLIC, anon, authenticated' ELSE 'rls_auto_enable still executable by client/public' END
    FROM c19_rls_auto_enable_acl
    UNION ALL
    SELECT
      'PHASE2_20_RLS_AUTO_ENABLE_OWNER_BODY_AND_EVENT_TRIGGER',
      CASE WHEN NOT (SELECT can_verify_event_triggers FROM catalog_access) THEN 'NOT_VERIFIABLE' WHEN ok THEN 'PASS' ELSE 'FAIL' END,
      'Préservation intégrale du propriétaire, du corps, de SECURITY DEFINER, de search_path=pg_catalog et du trigger événementiel ensure_rls',
      'owner=postgres, secdef=true, search_path=pg_catalog, ensure_rls enabled',
      CASE WHEN ok THEN 'owner, body, search_path and ensure_rls intact' ELSE 'rls_auto_enable or ensure_rls modified/missing' END
    FROM c20_rls_auto_enable_integrity
    UNION ALL
    SELECT
      'PHASE2_21_FULL_MIG06_57_POLICIES_24_FUNCTIONS_COHERENCE',
      CASE
        WHEN NOT ((SELECT can_verify_rls FROM catalog_access) AND (SELECT can_verify_functions FROM catalog_access) AND (SELECT can_verify_storage FROM catalog_access))
        THEN 'NOT_VERIFIABLE'
        WHEN ok THEN 'PASS'
        ELSE 'FAIL'
      END,
      'Cohérence globale finale entre les 17 tables public, les 55 politiques RLS, les 4 politiques Storage et les fonctions RPC serveur',
      '17 tables + 55 public policies + 4 storage policies + RPCs aligned',
      CASE WHEN ok THEN '100% coherent across SQL, server and diagnostics' ELSE 'global coherence mismatch' END
    FROM c21_global_coherence;
  `;
}

export const MIG06_PHASE2_COMPREHENSIVE_DIAGNOSTIC_SQL =
  buildMig06Phase2ComprehensiveDiagnosticSql();

/**
 * ============================================================================
 * MIG-06 REMOTE ALIGNMENT — PHASE 2 FIX-02
 * Diagnostic SQL granulaire des privilèges UPDATE (table + 10 colonnes) et ACL
 * (`pg_class.relacl` + `pg_attribute.attacl`) sur `public.notifications`.
 *
 * Distingue explicitement :
 *   1. Le privilège `UPDATE` global sur la table `public.notifications` (doit être `false` pour `authenticated` et `anon`, `true` pour `service_role`) ;
 *   2. Le privilège `UPDATE` sur la colonne `read_at` (doit être `true` pour `authenticated` et `service_role`, `false` pour `anon`) ;
 *   3. Les privilèges `UPDATE` sur chacune des 9 autres colonnes (`id`, `recipient_user_id`, `actor_user_id`,
 *      `project_id`, `title`, `message`, `severity`, `metadata`, `created_at` — doivent être `false` pour `authenticated` et `anon`, `true` pour `service_role`).
 * ============================================================================
 */
export function buildNotificationsColumnPrivilegesDiagnosticSql(options?: {
  simulateInsufficientCatalogAccess?: boolean;
}): string {
  const catalogOverride = options?.simulateInsufficientCatalogAccess ? "false" : "true";

  return `
    WITH catalog_access AS (
      SELECT
        (${catalogOverride}::boolean
          AND has_table_privilege(current_user, 'pg_catalog.pg_class', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_namespace', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_attribute', 'SELECT')
          AND to_regclass('public.notifications') IS NOT NULL
        ) AS can_verify
    ),
    table_level_check AS (
      SELECT
        'TABLE'::text AS target_type,
        'public.notifications'::text AS target_name,
        0 AS sort_order,
        COALESCE(array_to_string(c.relacl, ', '), '(default)') AS raw_acl,
        has_table_privilege('anon', c.oid, 'UPDATE') AS anon_update,
        has_table_privilege('authenticated', c.oid, 'UPDATE') AS authenticated_update,
        has_table_privilege('service_role', c.oid, 'UPDATE') AS service_role_update,
        false AS expected_authenticated_update,
        (
          c.relacl IS NOT NULL
          AND array_to_string(c.relacl, ',') !~ '(^|,)(=|anon=)[^/]*[arwdDxt]'
          AND array_to_string(c.relacl, ',') !~ '(^|,)authenticated=[^/]*[awdDxt]'
          AND has_table_privilege('authenticated', c.oid, 'SELECT') = true
          AND has_table_privilege('authenticated', c.oid, 'INSERT') = false
          AND has_table_privilege('authenticated', c.oid, 'UPDATE') = false
          AND has_table_privilege('authenticated', c.oid, 'DELETE') = false
          AND has_table_privilege('anon', c.oid, 'UPDATE') = false
          AND has_table_privilege('service_role', c.oid, 'SELECT') = true
          AND has_table_privilege('service_role', c.oid, 'INSERT') = true
          AND has_table_privilege('service_role', c.oid, 'UPDATE') = true
          AND has_table_privilege('service_role', c.oid, 'DELETE') = true
        ) AS acl_ok
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE (SELECT can_verify FROM catalog_access)
        AND n.nspname = 'public'
        AND c.relname = 'notifications'
    ),
    expected_columns(colname, sort_order, expected_auth_update) AS (
      VALUES
        ('id', 1, false),
        ('recipient_user_id', 2, false),
        ('actor_user_id', 3, false),
        ('project_id', 4, false),
        ('title', 5, false),
        ('message', 6, false),
        ('severity', 7, false),
        ('read_at', 8, true),
        ('metadata', 9, false),
        ('created_at', 10, false)
    ),
    column_level_checks AS (
      SELECT
        'COLUMN'::text AS target_type,
        ec.colname AS target_name,
        ec.sort_order,
        COALESCE(array_to_string(a.attacl, ', '), '(none)') AS raw_acl,
        CASE WHEN a.attnum IS NOT NULL THEN has_column_privilege('anon', 'public.notifications'::regclass, a.attnum, 'UPDATE') ELSE NULL END AS anon_update,
        CASE WHEN a.attnum IS NOT NULL THEN has_column_privilege('authenticated', 'public.notifications'::regclass, a.attnum, 'UPDATE') ELSE NULL END AS authenticated_update,
        CASE WHEN a.attnum IS NOT NULL THEN has_column_privilege('service_role', 'public.notifications'::regclass, a.attnum, 'UPDATE') ELSE NULL END AS service_role_update,
        ec.expected_auth_update AS expected_authenticated_update,
        (
          a.attnum IS NOT NULL
          AND has_column_privilege('anon', 'public.notifications'::regclass, a.attnum, 'UPDATE') = false
          AND has_column_privilege('authenticated', 'public.notifications'::regclass, a.attnum, 'UPDATE') = ec.expected_auth_update
          AND has_column_privilege('service_role', 'public.notifications'::regclass, a.attnum, 'UPDATE') = true
          AND (a.attacl IS NULL OR array_to_string(a.attacl, ',') !~ '(^|,)(=|anon=)[^/]*[arwdDxt]')
          AND (
            (
              ec.expected_auth_update = true
              AND a.attacl IS NOT NULL
              AND array_to_string(a.attacl, ',') ~ '(^|,)authenticated=[^/]*w'
              AND array_to_string(a.attacl, ',') !~ '(^|,)authenticated=[^/]*[ardDxt]'
            )
            OR (
              ec.expected_auth_update = false
              AND (a.attacl IS NULL OR array_to_string(a.attacl, ',') !~ '(^|,)authenticated=[^/]*w')
            )
          )
        ) AS acl_ok
      FROM expected_columns ec
      LEFT JOIN pg_catalog.pg_attribute a
        ON (SELECT can_verify FROM catalog_access)
       AND a.attrelid = to_regclass('public.notifications')
       AND a.attnum > 0
       AND NOT a.attisdropped
       AND a.attname = ec.colname
    ),
    combined AS (
      SELECT * FROM table_level_check
      UNION ALL
      SELECT
        'TABLE'::text,
        'public.notifications'::text,
        0,
        'NOT_VERIFIABLE'::text,
        NULL::boolean,
        NULL::boolean,
        NULL::boolean,
        false,
        false
      WHERE NOT (SELECT can_verify FROM catalog_access)
      UNION ALL
      SELECT * FROM column_level_checks
    )
    SELECT
      target_type,
      target_name,
      raw_acl,
      anon_update,
      authenticated_update,
      service_role_update,
      expected_authenticated_update,
      CASE
        WHEN NOT (SELECT can_verify FROM catalog_access) THEN 'NOT_VERIFIABLE'
        WHEN acl_ok IS TRUE THEN 'PASS'
        ELSE 'FAIL'
      END AS verdict
    FROM combined
    ORDER BY sort_order ASC;
  `;
}

export const NOTIFICATIONS_COLUMN_PRIVILEGES_DIAGNOSTIC_SQL =
  buildNotificationsColumnPrivilegesDiagnosticSql();

/**
 * Diagnostic SQL dédié MIG-06 FIX-03 :
 * Vérifie que `public.support_profiles_view` élimine l'alerte Supabase Security Advisor
 * `0010_security_definer_view` tout en préservant :
 * - `security_invoker = true` et `security_barrier = true` sur `public.support_profiles_view` ;
 * - l'absence totale de vue `security_definer_view` dans le schéma `public` ;
 * - l'exposition exclusive des 16 colonnes non sensibles (0 colonne sensible parmi
 *   `firebase_uid`, `payment_gateway`, `currency`, `photo_url`, `login_count`, `storage_used_kb`) ;
 * - le verrouillage ACL de `public.support_profiles_view` et de
 *   `public.list_support_accessible_profiles()` (`PUBLIC` et `anon` révoqués, `authenticated`
 *   et `service_role` autorisés en lecture/exécution uniquement) ;
 * - l'absence de tout élargissement des politiques RLS de `public.profiles`
 *   (conservation stricte des 4 politiques canoniques sans accès direct inter-utilisateurs pour `admin`).
 */
export function buildSupportProfilesViewSecurityInvokerDiagnosticSql(options?: {
  simulateInsufficientCatalogAccess?: boolean;
}): string {
  const catalogOverride = options?.simulateInsufficientCatalogAccess ? "false" : "true";

  return `
    WITH catalog_access AS (
      SELECT
        (${catalogOverride}::boolean
          AND has_table_privilege(current_user, 'pg_catalog.pg_class', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_namespace', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_attribute', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_proc', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_policy', 'SELECT')
          AND to_regclass('public.profiles') IS NOT NULL
          AND to_regclass('public.support_profiles_view') IS NOT NULL
        ) AS can_verify
    ),
    -- 1. Règle exacte Supabase Security Advisor 0010_security_definer_view sur le schéma public
    c01_no_public_security_definer_view AS (
      SELECT
        count(*) = 0 AS ok,
        COALESCE(string_agg(c.relname::text, ', ' ORDER BY c.relname), 'NONE') AS offending_views
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE (SELECT can_verify FROM catalog_access)
        AND n.nspname = 'public'
        AND c.relkind = 'v'
        AND NOT (
          'security_invoker=true' = ANY(coalesce(c.reloptions, ARRAY[]::text[]))
          OR 'security_invoker=1' = ANY(coalesce(c.reloptions, ARRAY[]::text[]))
          OR 'security_invoker=on' = ANY(coalesce(c.reloptions, ARRAY[]::text[]))
        )
    ),
    -- 2. Options exactes de public.support_profiles_view (security_invoker=true ET security_barrier=true)
    c02_view_reloptions AS (
      SELECT
        count(*) = 1
        AND bool_and(
          'security_invoker=true' = ANY(coalesce(c.reloptions, ARRAY[]::text[]))
          AND 'security_barrier=true' = ANY(coalesce(c.reloptions, ARRAY[]::text[]))
        ) AS ok,
        COALESCE(
          (
            SELECT array_to_string(c2.reloptions, ',')
            FROM pg_catalog.pg_class c2
            WHERE c2.oid = to_regclass('public.support_profiles_view')
          ),
          'NULL'
        ) AS actual_reloptions
      FROM pg_catalog.pg_class c
      WHERE (SELECT can_verify FROM catalog_access)
        AND c.oid = to_regclass('public.support_profiles_view')
        AND c.relkind = 'v'
    ),
    -- 3. 16 colonnes non sensibles exactes et 0 colonne sensible exposée
    expected_view_cols(attnum, col_name) AS (
      VALUES
        (1, 'id'),
        (2, 'email'),
        (3, 'name'),
        (4, 'display_name'),
        (5, 'company'),
        (6, 'country'),
        (7, 'country_code'),
        (8, 'city'),
        (9, 'role'),
        (10, 'account_type'),
        (11, 'subscription_plan'),
        (12, 'status'),
        (13, 'projects_count'),
        (14, 'last_login_at'),
        (15, 'created_at'),
        (16, 'updated_at')
    ),
    actual_view_cols AS (
      SELECT
        row_number() OVER (ORDER BY a.attnum)::integer AS attnum,
        a.attname::text AS col_name
      FROM pg_catalog.pg_attribute a
      WHERE (SELECT can_verify FROM catalog_access)
        AND a.attrelid = to_regclass('public.support_profiles_view')
        AND a.attnum > 0
        AND NOT a.attisdropped
    ),
    c03_view_columns AS (
      SELECT
        (SELECT count(*) = 16 FROM actual_view_cols)
        AND NOT EXISTS (
          SELECT 1
          FROM expected_view_cols e
          FULL OUTER JOIN actual_view_cols a ON a.attnum = e.attnum
          WHERE e.col_name IS DISTINCT FROM a.col_name
        )
        AND NOT EXISTS (
          SELECT 1
          FROM actual_view_cols a
          WHERE a.col_name IN (
            'firebase_uid',
            'payment_gateway',
            'currency',
            'photo_url',
            'login_count',
            'storage_used_kb'
          )
        ) AS ok,
        (SELECT count(*)::text FROM actual_view_cols) AS actual_col_count
    ),
    -- 4. Privilèges de public.support_profiles_view et de public.list_support_accessible_profiles()
    c04_view_and_helper_acl AS (
      SELECT
        (
          to_regprocedure('public.list_support_accessible_profiles()') IS NOT NULL
          AND NOT has_table_privilege('anon', to_regclass('public.support_profiles_view'), 'SELECT')
          AND has_table_privilege('authenticated', to_regclass('public.support_profiles_view'), 'SELECT')
          AND NOT has_table_privilege('authenticated', to_regclass('public.support_profiles_view'), 'INSERT')
          AND NOT has_table_privilege('authenticated', to_regclass('public.support_profiles_view'), 'UPDATE')
          AND NOT has_table_privilege('authenticated', to_regclass('public.support_profiles_view'), 'DELETE')
          AND has_table_privilege('service_role', to_regclass('public.support_profiles_view'), 'SELECT')
          AND NOT has_function_privilege('anon', to_regprocedure('public.list_support_accessible_profiles()'), 'EXECUTE')
          AND has_function_privilege('authenticated', to_regprocedure('public.list_support_accessible_profiles()'), 'EXECUTE')
          AND has_function_privilege('service_role', to_regprocedure('public.list_support_accessible_profiles()'), 'EXECUTE')
          AND EXISTS (
            SELECT 1
            FROM pg_catalog.pg_proc p
            WHERE p.oid = to_regprocedure('public.list_support_accessible_profiles()')
              AND p.prosecdef = true
              AND p.provolatile = 's'
              AND 'search_path=pg_catalog, public, auth' = ANY(coalesce(p.proconfig, ARRAY[]::text[]))
              AND NOT EXISTS (
                SELECT 1
                FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
                WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
              )
          )
        ) AS ok
      WHERE (SELECT can_verify FROM catalog_access)
    ),
    -- 5. Aucun élargissement direct de public.profiles (exactement les 4 politiques canoniques)
    c05_profiles_rls_unchanged AS (
      SELECT
        array_agg(pol.polname::text ORDER BY pol.polname) = ARRAY[
          'profiles_insert_self_client_only',
          'profiles_select_self_or_super_admin',
          'profiles_service_role_all',
          'profiles_update_self_presentation_only'
        ]::text[] AS ok,
        COALESCE(string_agg(pol.polname::text, ',' ORDER BY pol.polname), 'NONE') AS actual_policies
      FROM pg_catalog.pg_policy pol
      WHERE (SELECT can_verify FROM catalog_access)
        AND pol.polrelid = to_regclass('public.profiles')
    ),
    checks(sort_order, check_id, is_ok, details) AS (
      VALUES
        (
          1,
          'FIX03_01_NO_PUBLIC_SECURITY_DEFINER_VIEW',
          (SELECT ok FROM c01_no_public_security_definer_view),
          'Zero security_definer_view in schema public (offending=' || COALESCE((SELECT offending_views FROM c01_no_public_security_definer_view), 'N/A') || ')'
        ),
        (
          2,
          'FIX03_02_SUPPORT_PROFILES_VIEW_SECURITY_INVOKER_AND_BARRIER',
          (SELECT ok FROM c02_view_reloptions),
          'support_profiles_view reloptions=' || COALESCE((SELECT actual_reloptions FROM c02_view_reloptions), 'N/A')
        ),
        (
          3,
          'FIX03_03_SUPPORT_PROFILES_VIEW_16_NON_SENSITIVE_COLUMNS_ONLY',
          (SELECT ok FROM c03_view_columns),
          'support_profiles_view columns=' || COALESCE((SELECT actual_col_count FROM c03_view_columns), 'N/A')
        ),
        (
          4,
          'FIX03_04_SUPPORT_PROFILES_VIEW_AND_HELPER_ACL',
          (SELECT ok FROM c04_view_and_helper_acl),
          'support_profiles_view and list_support_accessible_profiles() hardened ACLs'
        ),
        (
          5,
          'FIX03_05_PROFILES_NO_DIRECT_CROSS_USER_ADMIN_POLICY',
          (SELECT ok FROM c05_profiles_rls_unchanged),
          'profiles policies=' || COALESCE((SELECT actual_policies FROM c05_profiles_rls_unchanged), 'N/A')
        )
    )
    SELECT
      check_id,
      CASE
        WHEN NOT (SELECT can_verify FROM catalog_access) THEN 'NOT_VERIFIABLE'
        WHEN is_ok IS TRUE THEN 'PASS'
        ELSE 'FAIL'
      END AS verdict,
      details
    FROM checks
    ORDER BY sort_order ASC;
  `;
}

export const SUPPORT_PROFILES_VIEW_SECURITY_INVOKER_DIAGNOSTIC_SQL =
  buildSupportProfilesViewSecurityInvokerDiagnosticSql();

/**
 * Diagnostic SQL dédié MIG-06 FIX-04 :
 * Vérifie que la fonction `SECURITY DEFINER` `public.list_support_accessible_profiles()`
 * et la vue `public.support_profiles_view` n'appellent plus `public.is_service_role()`
 * et ne dépendent jamais de `current_user` (qui prend la valeur du propriétaire
 * `postgres` sous `SECURITY DEFINER`), mais contrôlent explicitement le rôle JWT
 * authentifié `auth.role() = 'service_role'` combiné à l'exclusion des rôles clients
 * `authenticated` / `anon` dans la GUC PostgreSQL `role`.
 */
export function buildSupportProfilesRpcDirectAccessDiagnosticSql(options?: {
  simulateInsufficientCatalogAccess?: boolean;
}): string {
  const catalogOverride = options?.simulateInsufficientCatalogAccess ? "false" : "true";

  return `
    WITH catalog_access AS (
      SELECT
        (${catalogOverride}::boolean
          AND has_table_privilege(current_user, 'pg_catalog.pg_class', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_namespace', 'SELECT')
          AND has_table_privilege(current_user, 'pg_catalog.pg_proc', 'SELECT')
          AND to_regclass('public.support_profiles_view') IS NOT NULL
          AND to_regprocedure('public.list_support_accessible_profiles()') IS NOT NULL
        ) AS can_verify
    ),
    fn_inspect AS (
      SELECT
        p.prosecdef,
        p.provolatile,
        coalesce(p.proconfig, ARRAY[]::text[]) AS proconfig,
        pg_catalog.pg_get_functiondef(p.oid) AS fn_def,
        pg_catalog.pg_get_viewdef('public.support_profiles_view'::regclass, true) AS view_def
      FROM pg_catalog.pg_proc p
      WHERE (SELECT can_verify FROM catalog_access)
        AND p.oid = to_regprocedure('public.list_support_accessible_profiles()')
    ),
    c01_no_is_service_role_or_current_user AS (
      SELECT
        count(*) = 1
        AND bool_and(
          f.prosecdef = true
          AND f.provolatile = 's'
          AND 'search_path=pg_catalog, public, auth' = ANY(f.proconfig)
          AND lower(f.fn_def) !~ '\\mis_service_role\\M'
          AND lower(f.fn_def) !~ '\\mcurrent_user\\M'
          AND lower(f.view_def) !~ '\\mis_service_role\\M'
          AND lower(f.view_def) !~ '\\mcurrent_user\\M'
        ) AS ok
      FROM fn_inspect f
    ),
    c02_explicit_jwt_service_role_guard AS (
      SELECT
        count(*) = 1
        AND bool_and(
          lower(f.fn_def) ~ 'auth\\.role\\(\\)\\s*=\\s*''service_role'''
          AND lower(f.fn_def) ~ 'current_setting\\(''role'',\\s*true\\)'
          AND lower(f.fn_def) ~ 'is_admin_or_super_admin\\(\\)'
          AND lower(f.fn_def) ~ 'auth\\.uid\\(\\)'
        ) AS ok
      FROM fn_inspect f
    ),
    checks(sort_order, check_id, is_ok, details) AS (
      VALUES
        (
          1,
          'FIX04_01_RPC_NO_IS_SERVICE_ROLE_OR_CURRENT_USER',
          (SELECT ok FROM c01_no_is_service_role_or_current_user),
          'list_support_accessible_profiles() and support_profiles_view do not reference is_service_role() or current_user'
        ),
        (
          2,
          'FIX04_02_RPC_EXPLICIT_JWT_SERVICE_ROLE_GUARD',
          (SELECT ok FROM c02_explicit_jwt_service_role_guard),
          'list_support_accessible_profiles() enforces explicit auth.role() = service_role + GUC role exclusion guard'
        )
    )
    SELECT
      check_id,
      CASE
        WHEN NOT (SELECT can_verify FROM catalog_access) THEN 'NOT_VERIFIABLE'
        WHEN is_ok IS TRUE THEN 'PASS'
        ELSE 'FAIL'
      END AS verdict,
      details
    FROM checks
    ORDER BY sort_order ASC;
  `;
}

export const SUPPORT_PROFILES_RPC_DIRECT_ACCESS_DIAGNOSTIC_SQL =
  buildSupportProfilesRpcDirectAccessDiagnosticSql();


