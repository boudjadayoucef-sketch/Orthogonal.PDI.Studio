/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-01 (LOT 1)
 * Fondations Super Admin natif Supabase :
 * - Identité Super Admin immuable de référence
 * - Modèle centralisé et typé de capacités et permissions administratives
 * - Architecture complète de navigation (14 sections fonctionnelles cibles)
 * - Contrats partagés sans aucun secret ni dépendance serveur
 * ============================================================================
 */

export const SA01_PROTECTED_SUPER_ADMIN_UUID =
  "7243efe7-113d-45f2-8f2e-044799b25ff0" as const;

export const SA01_PROTECTED_SUPER_ADMIN_EMAIL =
  "orthogonaleng@gmail.com" as const;

export const SA01_REQUIRED_SUPER_ADMIN_ROLE = "super_admin" as const;
export const SA01_REQUIRED_SUPER_ADMIN_STATUS = "active" as const;

/**
 * Capacités administratives typées (SA-01 Section 6).
 * Aucune capacité supplémentaire n'est accordée aux rôles non-super_admin.
 */
export type SupabaseAdminCapability =
  | "admin.dashboard.read"
  | "admin.profiles.read"
  | "admin.audit_logs.read"
  | "admin.accounts.manage"
  | "admin.commercial.manage"
  | "admin.content_communications.manage"
  | "admin.settings.manage";

export type SupabaseAdminCapabilityLotStatus =
  | "operational_sa01"
  | "contract_ready_next_lots";

export interface SupabaseAdminCapabilityDescriptor {
  readonly id: SupabaseAdminCapability;
  readonly label: string;
  readonly category: "consultation" | "gestion";
  readonly description: string;
  readonly lotStatus: SupabaseAdminCapabilityLotStatus;
  readonly allowedRoles: readonly ["super_admin"];
}

const CAPABILITY_LIST: readonly SupabaseAdminCapabilityDescriptor[] = [
  {
    id: "admin.dashboard.read",
    label: "Consultation du tableau de bord",
    category: "consultation",
    description:
      "Lecture autoritative des indicateurs globaux PostgreSQL Supabase (profils, projets, licences, journaux d'audit).",
    lotStatus: "operational_sa01",
    allowedRoles: ["super_admin"],
  },
  {
    id: "admin.profiles.read",
    label: "Consultation des profils",
    category: "consultation",
    description:
      "Lecture des profils utilisateurs autoritatifs (public.profiles) et de leur état d'activation.",
    lotStatus: "operational_sa01",
    allowedRoles: ["super_admin"],
  },
  {
    id: "admin.audit_logs.read",
    label: "Consultation des journaux d'audit",
    category: "consultation",
    description:
      "Lecture des traces d'audit administratives et opérationnelles (public.audit_logs).",
    lotStatus: "operational_sa01",
    allowedRoles: ["super_admin"],
  },
  {
    id: "admin.accounts.manage",
    label: "Gestion des comptes",
    category: "gestion",
    description:
      "Opérations serveur contrôlées sur les rôles et comptes utilisateurs avec protection absolue du Super Admin.",
    lotStatus: "operational_sa01",
    allowedRoles: ["super_admin"],
  },
  {
    id: "admin.commercial.manage",
    label: "Gestion commerciale",
    category: "gestion",
    description:
      "Contrats de supervision des paiements, abonnements, clés de licence et visites commerciales (opérations métier prévues aux lots suivants).",
    lotStatus: "contract_ready_next_lots",
    allowedRoles: ["super_admin"],
  },
  {
    id: "admin.content_communications.manage",
    label: "Gestion des contenus et communications",
    category: "gestion",
    description:
      "Contrats de gestion des retours utilisateurs (public.feedback), Sanity CMS et analytique Clarity (lots suivants).",
    lotStatus: "contract_ready_next_lots",
    allowedRoles: ["super_admin"],
  },
  {
    id: "admin.settings.manage",
    label: "Gestion des paramètres administratifs",
    category: "gestion",
    description:
      "Contrats de configuration applicative, restrictions géographiques (public.app_settings) et maintenance Storage.",
    lotStatus: "contract_ready_next_lots",
    allowedRoles: ["super_admin"],
  },
] as const;

export const SUPABASE_ADMIN_CAPABILITY_BY_ID: Readonly<
  Record<SupabaseAdminCapability, SupabaseAdminCapabilityDescriptor>
> = Object.fromEntries(CAPABILITY_LIST.map((item) => [item.id, item])) as Record<
  SupabaseAdminCapability,
  SupabaseAdminCapabilityDescriptor
>;

export const SUPABASE_ADMIN_CAPABILITY_CATALOG: readonly SupabaseAdminCapabilityDescriptor[] &
  Readonly<Record<SupabaseAdminCapability, SupabaseAdminCapabilityDescriptor>> = Object.assign(
  [...CAPABILITY_LIST],
  SUPABASE_ADMIN_CAPABILITY_BY_ID
);

export const ALL_SUPABASE_ADMIN_CAPABILITIES: readonly SupabaseAdminCapability[] =
  CAPABILITY_LIST.map((item) => item.id);

const VALID_SUPABASE_ADMIN_CAPABILITY_SET: ReadonlySet<string> = new Set<string>(
  ALL_SUPABASE_ADMIN_CAPABILITIES
);

export function isValidSupabaseAdminCapability(
  value: unknown
): value is SupabaseAdminCapability {
  return typeof value === "string" && VALID_SUPABASE_ADMIN_CAPABILITY_SET.has(value);
}

export const isSupabaseAdminCapability = isValidSupabaseAdminCapability;

/**
 * Sujet minimal vérifié par le serveur pour le calcul des capacités administratives.
 * Ne doit jamais provenir d'une source navigateur non vérifiée.
 */
export interface VerifiedSuperAdminAuthoritySubject {
  readonly userId?: string | null;
  readonly email?: string | null;
  readonly role?: string | null;
  readonly status?: string | null;
  readonly emailConfirmed?: boolean | null;
  readonly emailConfirmedAt?: string | null;
  readonly isSuperAdmin?: boolean | null;
}

/**
 * Vérifie strictement si un sujet correspond à un Super Admin actif et confirmé.
 */
export function isVerifiedActiveSuperAdminSubject(
  subject: VerifiedSuperAdminAuthoritySubject | null | undefined
): boolean {
  if (!subject || typeof subject !== "object") {
    return false;
  }
  const hasConfirmedEmail =
    subject.emailConfirmed === true ||
    (subject.emailConfirmed !== false &&
      typeof subject.emailConfirmedAt === "string" &&
      subject.emailConfirmedAt.trim().length > 0);

  if (!hasConfirmedEmail) {
    return false;
  }

  if (subject.isSuperAdmin === false) {
    return false;
  }

  if (
    subject.userId !== undefined &&
    (typeof subject.userId !== "string" || subject.userId.trim().length === 0)
  ) {
    return false;
  }

  if (
    subject.email !== undefined &&
    (typeof subject.email !== "string" || subject.email.trim().length === 0)
  ) {
    return false;
  }

  return (
    subject.role === SA01_REQUIRED_SUPER_ADMIN_ROLE &&
    subject.status === SA01_REQUIRED_SUPER_ADMIN_STATUS
  );
}

/**
 * Résout la liste exacte des capacités administratives accordées par le serveur.
 * Comportement fail-closed : retourne `[]` pour tout rôle autre que `super_admin`
 * actif avec email confirmé (aucune permission accordée à `admin`, `client`, `guest`, `demo`).
 */
export function resolveGrantedSupabaseAdminCapabilities(
  subject: VerifiedSuperAdminAuthoritySubject | null | undefined
): SupabaseAdminCapability[] {
  if (!isVerifiedActiveSuperAdminSubject(subject)) {
    return [];
  }
  return [...ALL_SUPABASE_ADMIN_CAPABILITIES];
}

/**
 * Vérifie si un sujet vérifié dispose d'une capacité administrative spécifique.
 */
export function hasSupabaseAdminCapability(
  subject: VerifiedSuperAdminAuthoritySubject | null | undefined,
  capability: SupabaseAdminCapability
): boolean {
  if (!isValidSupabaseAdminCapability(capability)) {
    return false;
  }
  if (!isVerifiedActiveSuperAdminSubject(subject)) {
    return false;
  }
  return VALID_SUPABASE_ADMIN_CAPABILITY_SET.has(capability);
}

/**
 * Les 14 sections fonctionnelles cibles de la console Super Admin (SA-01 Section 8).
 */
export type SupabaseSuperAdminSectionId =
  | "overview"
  | "users_accounts"
  | "login_journal"
  | "country_restrictions"
  | "payments"
  | "subscriptions"
  | "license_keys"
  | "commercial_visits"
  | "subscriber_usage"
  | "feedback"
  | "sanity_cms"
  | "clarity"
  | "audit_logs"
  | "settings";

export type SupabaseSuperAdminSectionAvailability =
  | "operational_sa01"
  | "pending_development";

export interface SupabaseSuperAdminSectionDefinition {
  readonly id: SupabaseSuperAdminSectionId;
  readonly order: number;
  readonly label: string;
  readonly titleFr: string;
  readonly availability: SupabaseSuperAdminSectionAvailability;
  readonly requiredCapability: SupabaseAdminCapability;
  readonly dataSourceLabel: string;
  readonly description: string;
}

export const SUPABASE_SUPER_ADMIN_SECTIONS: readonly SupabaseSuperAdminSectionDefinition[] = [
  {
    id: "overview",
    order: 1,
    label: "Overview",
    titleFr: "Vue d'ensemble Super Admin",
    availability: "operational_sa01",
    requiredCapability: "admin.dashboard.read",
    dataSourceLabel: "GET /api/admin/supabase/overview (PostgreSQL Supabase)",
    description:
      "Synthèse autoritative vérifiée côté serveur : identité Super Admin, capacités actives, compteurs PostgreSQL, aperçu des profils et journaux d'audit récents.",
  },
  {
    id: "users_accounts",
    order: 2,
    label: "Users & Accounts",
    titleFr: "Utilisateurs & Comptes",
    availability: "operational_sa01",
    requiredCapability: "admin.profiles.read",
    dataSourceLabel: "Table public.profiles (via GET /api/admin/supabase/overview)",
    description:
      "Consultation des profils utilisateurs enregistrés dans public.profiles (rôle, statut, offre, plan). Les opérations d'administration avancée des comptes relèvent des lots suivants.",
  },
  {
    id: "login_journal",
    order: 3,
    label: "Login Journal",
    titleFr: "Journal des connexions",
    availability: "pending_development",
    requiredCapability: "admin.profiles.read",
    dataSourceLabel: "Table public.connection_logs",
    description:
      "Module de consultation de l'historique des connexions (public.connection_logs) réservé aux prochains lots Super Admin.",
  },
  {
    id: "country_restrictions",
    order: 4,
    label: "Country Restrictions",
    titleFr: "Restrictions géographiques",
    availability: "pending_development",
    requiredCapability: "admin.settings.manage",
    dataSourceLabel: "Table public.app_settings (country_restrictions)",
    description:
      "Module d'administration des pays autorisés et passerelles régionales (public.app_settings) prévu dans un lot ultérieur.",
  },
  {
    id: "payments",
    order: 5,
    label: "Payments",
    titleFr: "Transactions & Paiements",
    availability: "pending_development",
    requiredCapability: "admin.commercial.manage",
    dataSourceLabel: "Tables public.payments & public.payment_webhook_events",
    description:
      "Module de supervision des commandes et paiements Paddle / Slick-Pay (public.payments) prévu dans un lot ultérieur.",
  },
  {
    id: "subscriptions",
    order: 6,
    label: "Subscriptions",
    titleFr: "Abonnements",
    availability: "pending_development",
    requiredCapability: "admin.commercial.manage",
    dataSourceLabel: "Table public.subscriptions",
    description:
      "Module de gestion du cycle de vie des abonnements (public.subscriptions) prévu dans un lot ultérieur.",
  },
  {
    id: "license_keys",
    order: 7,
    label: "License Keys",
    titleFr: "Clés de licence",
    availability: "pending_development",
    requiredCapability: "admin.commercial.manage",
    dataSourceLabel: "Table public.license_keys",
    description:
      "Module de génération, attribution et révocation des clés de licence (public.license_keys) prévu dans un lot ultérieur.",
  },
  {
    id: "commercial_visits",
    order: 8,
    label: "Commercial Visits",
    titleFr: "Visites commerciales",
    availability: "pending_development",
    requiredCapability: "admin.commercial.manage",
    dataSourceLabel: "Table public.commercial_visits",
    description:
      "Module de suivi des visites et prospections commerciales (public.commercial_visits) prévu dans un lot ultérieur.",
  },
  {
    id: "subscriber_usage",
    order: 9,
    label: "Subscriber Usage",
    titleFr: "Activité des abonnés",
    availability: "pending_development",
    requiredCapability: "admin.profiles.read",
    dataSourceLabel: "Table public.subscriber_usage",
    description:
      "Module d'analyse de l'utilisation des modules CAO/PD&I par abonné (public.subscriber_usage) prévu dans un lot ultérieur.",
  },
  {
    id: "feedback",
    order: 10,
    label: "Feedback",
    titleFr: "Retours utilisateurs",
    availability: "pending_development",
    requiredCapability: "admin.content_communications.manage",
    dataSourceLabel: "Table public.feedback",
    description:
      "Module de traitement et qualification des retours utilisateurs (public.feedback) prévu dans un lot ultérieur.",
  },
  {
    id: "sanity_cms",
    order: 11,
    label: "Sanity CMS",
    titleFr: "Sanity CMS",
    availability: "pending_development",
    requiredCapability: "admin.content_communications.manage",
    dataSourceLabel: "Intégration indépendante Sanity CMS",
    description:
      "Module de pilotage éditorial Sanity CMS (intégration externe indépendante) prévu dans un lot ultérieur.",
  },
  {
    id: "clarity",
    order: 12,
    label: "Clarity",
    titleFr: "Microsoft Clarity",
    availability: "pending_development",
    requiredCapability: "admin.content_communications.manage",
    dataSourceLabel: "Intégration indépendante Microsoft Clarity",
    description:
      "Module de consultation télémétrique Microsoft Clarity (intégration externe indépendante) prévu dans un lot ultérieur.",
  },
  {
    id: "audit_logs",
    order: 13,
    label: "Audit Logs",
    titleFr: "Journaux d'audit administratifs",
    availability: "operational_sa01",
    requiredCapability: "admin.audit_logs.read",
    dataSourceLabel: "Table public.audit_logs (via GET /api/admin/supabase/overview)",
    description:
      "Consultation des traces d'audit serveur immuables enregistrées dans public.audit_logs.",
  },
  {
    id: "settings",
    order: 14,
    label: "Settings",
    titleFr: "Paramètres administratifs",
    availability: "pending_development",
    requiredCapability: "admin.settings.manage",
    dataSourceLabel: "Table public.app_settings",
    description:
      "Module de configuration globale et paramètres système (public.app_settings) prévu dans un lot ultérieur.",
  },
] as const;

export const SA01_OPERATIONAL_SECTION_IDS: readonly SupabaseSuperAdminSectionId[] =
  SUPABASE_SUPER_ADMIN_SECTIONS.filter((sec) => sec.availability === "operational_sa01").map(
    (sec) => sec.id
  );

export const SA01_PENDING_DEVELOPMENT_SECTION_IDS: readonly SupabaseSuperAdminSectionId[] =
  SUPABASE_SUPER_ADMIN_SECTIONS.filter((sec) => sec.availability === "pending_development").map(
    (sec) => sec.id
  );

export function getSupabaseSuperAdminSection(
  sectionId: SupabaseSuperAdminSectionId
): SupabaseSuperAdminSectionDefinition {
  const found = SUPABASE_SUPER_ADMIN_SECTIONS.find((sec) => sec.id === sectionId);
  if (!found) {
    throw new Error(`Unknown Super Admin section ID: ${String(sectionId)}`);
  }
  return found;
}

