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
  | "admin.storage.read"
  | "admin.accounts.manage"
  | "admin.commercial.manage"
  | "admin.content_communications.manage"
  | "admin.settings.manage";

export type SupabaseAdminCapabilityLotStatus =
  | "operational_sa01"
  | "operational_sa03"
  | "operational_sa04"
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
    id: "admin.storage.read",
    label: "Consultation du stockage Supabase",
    category: "consultation",
    description:
      "Consultation strictement en lecture seule des métadonnées Storage (public.project_files), de l'occupation déclarée, des suppressions en attente et des diagnostics de sécurité.",
    lotStatus: "operational_sa04",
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
      "Supervision autoritative des paiements, cycle de vie des abonnements, clés de licence et visites commerciales (public.payments, public.subscriptions, public.license_keys, public.commercial_visits).",
    lotStatus: "operational_sa03",
    allowedRoles: ["super_admin"],
  },
  {
    id: "admin.content_communications.manage",
    label: "Gestion des contenus et communications",
    category: "gestion",
    description:
      "Gestion des retours utilisateurs, de la gouvernance Microsoft Clarity et des annonces éditoriales Sanity CMS via services serveur dédiés et audit obligatoire.",
    lotStatus: "operational_sa04",
    allowedRoles: ["super_admin"],
  },
  {
    id: "admin.settings.manage",
    label: "Gestion des paramètres administratifs",
    category: "gestion",
    description:
      "Gestion autoritative des paramètres applicatifs whitelistes et des restrictions géographiques (public.app_settings).",
    lotStatus: "operational_sa04",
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
  readonly grantedCapabilities?: readonly SupabaseAdminCapability[] | null;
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
  if (Array.isArray(subject?.grantedCapabilities)) {
    return subject.grantedCapabilities.filter((cap): cap is SupabaseAdminCapability =>
      isValidSupabaseAdminCapability(cap)
    );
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
  if (Array.isArray(subject?.grantedCapabilities)) {
    return subject.grantedCapabilities.includes(capability);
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
  | "settings"
  | "storage";

export type SupabaseSuperAdminSectionAvailability =
  | "operational_sa01"
  | "operational_sa02"
  | "operational_sa03"
  | "operational_sa04"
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
    dataSourceLabel: "Tables public.profiles & public.subscriptions (via /api/admin/supabase/users)",
    description:
      "Consultation complète, filtrage, pagination et gestion contrôlée des comptes et rôles (public.profiles) avec enrichissement abonnement en lecture seule (public.subscriptions).",
  },
  {
    id: "login_journal",
    order: 3,
    label: "Login Journal",
    titleFr: "Journal des connexions",
    availability: "operational_sa02",
    requiredCapability: "admin.profiles.read",
    dataSourceLabel: "Table public.connection_logs (via GET /api/admin/supabase/connection-logs)",
    description:
      "Journal des connexions vérifié côté serveur (public.connection_logs) avec filtres multi-critères, pagination et assainissement des en-têtes techniques.",
  },
  {
    id: "country_restrictions",
    order: 4,
    label: "Country Restrictions",
    titleFr: "Restrictions géographiques",
    availability: "operational_sa04",
    requiredCapability: "admin.settings.manage",
    dataSourceLabel:
      "Table public.app_settings (key = 'country_restrictions' via /api/admin/supabase/settings)",
    description:
      "Administration autoritative des pays autorisés à l'inscription et aux commandes, avec routage passerelle/devise (Slick-Pay / Paddle) et journalisation fail-closed.",
  },
  {
    id: "payments",
    order: 5,
    label: "Payments",
    titleFr: "Transactions & Paiements",
    availability: "operational_sa03",
    requiredCapability: "admin.commercial.manage",
    dataSourceLabel:
      "Tables public.payments & public.payment_webhook_events (via GET /api/admin/supabase/commercial/payments)",
    description:
      "Supervision autoritative des commandes et paiements Paddle / Slick-Pay (public.payments) et événements webhook vérifiés (public.payment_webhook_events), sans confirmation manuelle ni remboursement simulé.",
  },
  {
    id: "subscriptions",
    order: 6,
    label: "Subscriptions",
    titleFr: "Abonnements",
    availability: "operational_sa03",
    requiredCapability: "admin.commercial.manage",
    dataSourceLabel:
      "Table public.subscriptions (via /api/admin/supabase/commercial/subscriptions)",
    description:
      "Gestion contrôlée du cycle de vie des abonnements (public.subscriptions) avec preuve de paiement confirmé ou licence active avant activation, renouvellement idempotent et audit fail-closed.",
  },
  {
    id: "license_keys",
    order: 7,
    label: "License Keys",
    titleFr: "Clés de licence",
    availability: "operational_sa03",
    requiredCapability: "admin.commercial.manage",
    dataSourceLabel:
      "Table public.license_keys (via /api/admin/supabase/commercial/license-keys)",
    description:
      "Génération cryptographique CSPRNG, attribution contrôlée, suivi d'activation, expiration et révocation irréversible des clés de licence (public.license_keys).",
  },
  {
    id: "commercial_visits",
    order: 8,
    label: "Commercial Visits",
    titleFr: "Visites commerciales",
    availability: "operational_sa03",
    requiredCapability: "admin.commercial.manage",
    dataSourceLabel:
      "Table public.commercial_visits (via GET /api/admin/supabase/commercial/visits)",
    description:
      "Consultation vérifiée des visites commerciales (public.commercial_visits) avec agrégations calculées uniquement sur données réelles, sans conversion fictive.",
  },
  {
    id: "subscriber_usage",
    order: 9,
    label: "Subscriber Usage",
    titleFr: "Activité des abonnés",
    availability: "operational_sa02",
    requiredCapability: "admin.profiles.read",
    dataSourceLabel: "Table public.subscriber_usage (via GET /api/admin/supabase/subscriber-usage)",
    description:
      "Suivi réel de l'activité des abonnés (public.subscriber_usage) enrichi en lecture seule depuis public.profiles, sans métriques fictives.",
  },
  {
    id: "feedback",
    order: 10,
    label: "Feedback",
    titleFr: "Retours utilisateurs",
    availability: "operational_sa04",
    requiredCapability: "admin.content_communications.manage",
    dataSourceLabel:
      "Table public.feedback (via GET/PATCH /api/admin/supabase/feedback)",
    description:
      "Consultation, filtrage multi-critères, inspection et qualification (statut + notes administratives) des retours utilisateurs (public.feedback) avec audit fail-closed.",
  },
  {
    id: "sanity_cms",
    order: 11,
    label: "Sanity CMS",
    titleFr: "Sanity CMS",
    availability: "operational_sa04",
    requiredCapability: "admin.content_communications.manage",
    dataSourceLabel: "API serveur /api/admin/sanity/announcements (Sanity CMS)",
    description:
      "Gestion des annonces éditoriales via API serveur protégée Supabase, révisions Sanity et audit obligatoire.",
  },
  {
    id: "clarity",
    order: 12,
    label: "Clarity",
    titleFr: "Microsoft Clarity",
    availability: "operational_sa04",
    requiredCapability: "admin.content_communications.manage",
    dataSourceLabel:
      "Microsoft Clarity Data Export API & Gouvernance 04-C (via /api/admin/supabase/clarity)",
    description:
      "Supervision autoritative de l'état de configuration Microsoft Clarity, de la gouvernance consentement 04-C.1, de la conformité CSP SEC-01 et des métriques officielles Data Export API (zéro métrique fictive).",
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
    availability: "operational_sa04",
    requiredCapability: "admin.settings.manage",
    dataSourceLabel:
      "Table public.app_settings (via GET/PUT /api/admin/supabase/settings)",
    description:
      "Gestion contrôlée par liste blanche des paramètres applicatifs (public.app_settings) avec validation stricte, rejet des secrets et audit fail-closed.",
  },
  {
    id: "storage",
    order: 15,
    label: "Storage (Read-Only)",
    titleFr: "Stockage Supabase (Lecture seule)",
    availability: "operational_sa04",
    requiredCapability: "admin.storage.read",
    dataSourceLabel:
      "Table public.project_files (lecture seule via GET /api/admin/supabase/storage)",
    description:
      "Consultation strictement en lecture seule des métadonnées Storage Supabase, de la consommation enregistrée, des suppressions en attente, des erreurs connues et des diagnostics (PASS / FAIL / NOT_VERIFIABLE).",
  },
] as const;

export const SA01_OPERATIONAL_SECTION_IDS: readonly SupabaseSuperAdminSectionId[] =
  SUPABASE_SUPER_ADMIN_SECTIONS.filter((sec) => sec.availability === "operational_sa01").map(
    (sec) => sec.id
  );

export const SA02_OPERATIONAL_SECTION_IDS: readonly SupabaseSuperAdminSectionId[] =
  SUPABASE_SUPER_ADMIN_SECTIONS.filter(
    (sec) => sec.availability === "operational_sa01" || sec.availability === "operational_sa02"
  ).map((sec) => sec.id);

export const SA03_OPERATIONAL_SECTION_IDS: readonly SupabaseSuperAdminSectionId[] =
  SUPABASE_SUPER_ADMIN_SECTIONS.filter(
    (sec) =>
      sec.availability === "operational_sa01" ||
      sec.availability === "operational_sa02" ||
      sec.availability === "operational_sa03"
  ).map((sec) => sec.id);

export const SA04_OPERATIONAL_SECTION_IDS: readonly SupabaseSuperAdminSectionId[] =
  SUPABASE_SUPER_ADMIN_SECTIONS.filter(
    (sec) =>
      sec.availability === "operational_sa01" ||
      sec.availability === "operational_sa02" ||
      sec.availability === "operational_sa03" ||
      sec.availability === "operational_sa04"
  ).map((sec) => sec.id);

export const SA04_PENDING_DEVELOPMENT_SECTION_IDS: readonly SupabaseSuperAdminSectionId[] =
  SUPABASE_SUPER_ADMIN_SECTIONS.filter((sec) => sec.availability === "pending_development").map(
    (sec) => sec.id
  );

export const SA03_PENDING_DEVELOPMENT_SECTION_IDS: readonly SupabaseSuperAdminSectionId[] =
  SA04_PENDING_DEVELOPMENT_SECTION_IDS;

export const SA02_PENDING_DEVELOPMENT_SECTION_IDS: readonly SupabaseSuperAdminSectionId[] =
  SA04_PENDING_DEVELOPMENT_SECTION_IDS;

export const SA01_PENDING_DEVELOPMENT_SECTION_IDS: readonly SupabaseSuperAdminSectionId[] =
  SA04_PENDING_DEVELOPMENT_SECTION_IDS;

export const SA02_PROFILE_ROLES = [
  "super_admin",
  "admin",
  "client",
  "guest",
  "demo",
] as const;

export type Sa02ProfileRole = (typeof SA02_PROFILE_ROLES)[number];

export const SA02_MUTABLE_PROFILE_ROLES = ["admin", "client", "guest", "demo"] as const;

export type Sa02MutableProfileRole = (typeof SA02_MUTABLE_PROFILE_ROLES)[number];

export const SA02_PROFILE_STATUSES = [
  "active",
  "suspended",
  "pending_activation",
  "disabled",
  "revoked",
] as const;

export type Sa02ProfileStatus = (typeof SA02_PROFILE_STATUSES)[number];

export const SA02_ALLOWED_PROFILE_STATUS_TRANSITIONS: Readonly<
  Record<Sa02ProfileStatus, readonly Sa02ProfileStatus[]>
> = {
  pending_activation: ["active", "suspended", "disabled", "revoked"],
  active: ["suspended", "disabled", "revoked"],
  suspended: ["active", "disabled", "revoked"],
  disabled: ["active", "suspended", "revoked"],
  revoked: [],
};

export function isValidSa02ProfileRole(value: unknown): value is Sa02ProfileRole {
  return typeof value === "string" && (SA02_PROFILE_ROLES as readonly string[]).includes(value);
}

export function isValidSa02ProfileStatus(value: unknown): value is Sa02ProfileStatus {
  return typeof value === "string" && (SA02_PROFILE_STATUSES as readonly string[]).includes(value);
}

export function getAllowedProfileStatusTransitions(
  currentStatus: string
): readonly Sa02ProfileStatus[] {
  if (!isValidSa02ProfileStatus(currentStatus)) {
    return [];
  }
  return SA02_ALLOWED_PROFILE_STATUS_TRANSITIONS[currentStatus];
}

export function isAllowedProfileStatusTransition(
  currentStatus: string,
  nextStatus: string
): boolean {
  if (!isValidSa02ProfileStatus(currentStatus) || !isValidSa02ProfileStatus(nextStatus)) {
    return false;
  }
  if (currentStatus === nextStatus) {
    return false;
  }
  return SA02_ALLOWED_PROFILE_STATUS_TRANSITIONS[currentStatus].includes(nextStatus);
}

export function isProtectedSuperAdminProfile(target: {
  id?: string | null;
  email?: string | null;
  role?: string | null;
}): boolean {
  const normalizedId = typeof target.id === "string" ? target.id.trim().toLowerCase() : "";
  const normalizedEmail =
    typeof target.email === "string" ? target.email.trim().toLowerCase() : "";
  return (
    normalizedId === SA01_PROTECTED_SUPER_ADMIN_UUID ||
    normalizedEmail === SA01_PROTECTED_SUPER_ADMIN_EMAIL ||
    target.role === SA01_REQUIRED_SUPER_ADMIN_ROLE
  );
}

export function getSupabaseSuperAdminSection(
  sectionId: SupabaseSuperAdminSectionId
): SupabaseSuperAdminSectionDefinition {
  const found = SUPABASE_SUPER_ADMIN_SECTIONS.find((sec) => sec.id === sectionId);
  if (!found) {
    throw new Error(`Unknown Super Admin section ID: ${String(sectionId)}`);
  }
  return found;
}

// ============================================================================
// CONTRATS MÉTIER SA-03 (ALIGNÉS SUR LES CONTRAINTES POSTGRESQL MIG-02 / MIG-06)
// ============================================================================

export const SA03_PAYMENT_STATUSES = [
  "pending",
  "completed",
  "failed",
  "refunded",
] as const;

export type Sa03PaymentStatus = (typeof SA03_PAYMENT_STATUSES)[number];

export const SA03_PAYMENT_PROVIDERS = ["paddle", "slickpay_baridimob"] as const;

export type Sa03PaymentProvider = (typeof SA03_PAYMENT_PROVIDERS)[number];

export const SA03_PAYMENT_ASSOCIATION_STATUSES = [
  "unassociated",
  "associated",
] as const;

export type Sa03PaymentAssociationStatus =
  (typeof SA03_PAYMENT_ASSOCIATION_STATUSES)[number];

export const SA03_CURRENCIES = ["DZD", "EUR", "USD"] as const;

export type Sa03Currency = (typeof SA03_CURRENCIES)[number];

export const SA03_SUBSCRIPTION_PLANS = [
  "basic",
  "pro",
  "team",
  "enterprise",
] as const;

export type Sa03SubscriptionPlan = (typeof SA03_SUBSCRIPTION_PLANS)[number];

export const SA03_BILLING_CYCLES = [
  "monthly",
  "yearly",
  "trial",
  "lifetime",
] as const;

export type Sa03BillingCycle = (typeof SA03_BILLING_CYCLES)[number];

export const SA03_SUBSCRIPTION_STATUSES = [
  "active",
  "pending_activation",
  "past_due",
  "canceled",
  "suspended",
  "expired",
  "revoked",
] as const;

export type Sa03SubscriptionStatus = (typeof SA03_SUBSCRIPTION_STATUSES)[number];

export const SA03_SUBSCRIPTION_PROVIDERS = [
  "paddle",
  "slickpay_baridimob",
  "license_key",
  "manual_admin",
] as const;

export type Sa03SubscriptionProvider =
  (typeof SA03_SUBSCRIPTION_PROVIDERS)[number];

export const SA03_ALLOWED_SUBSCRIPTION_STATUS_TRANSITIONS: Readonly<
  Record<Sa03SubscriptionStatus, readonly Sa03SubscriptionStatus[]>
> = {
  pending_activation: ["active", "suspended", "canceled", "expired", "revoked"],
  active: ["suspended", "canceled", "expired", "revoked"],
  past_due: ["active", "suspended", "canceled", "expired", "revoked"],
  suspended: ["active", "canceled", "expired", "revoked"],
  canceled: ["active", "expired", "revoked"],
  expired: ["revoked"],
  revoked: [],
};

export const SA03_LICENSE_KEY_STATUSES = [
  "generated",
  "active",
  "revoked",
  "expired",
] as const;

export type Sa03LicenseKeyStatus = (typeof SA03_LICENSE_KEY_STATUSES)[number];

export const SA03_ALLOWED_LICENSE_STATUS_TRANSITIONS: Readonly<
  Record<Sa03LicenseKeyStatus, readonly Sa03LicenseKeyStatus[]>
> = {
  generated: ["revoked", "expired"],
  active: ["revoked", "expired"],
  expired: ["revoked"],
  revoked: [],
};

export function isValidSa03SubscriptionPlan(
  value: unknown
): value is Sa03SubscriptionPlan {
  return (
    typeof value === "string" &&
    (SA03_SUBSCRIPTION_PLANS as readonly string[]).includes(value)
  );
}

export function isValidSa03SubscriptionStatus(
  value: unknown
): value is Sa03SubscriptionStatus {
  return (
    typeof value === "string" &&
    (SA03_SUBSCRIPTION_STATUSES as readonly string[]).includes(value)
  );
}

export function isAllowedSubscriptionStatusTransition(
  currentStatus: string,
  nextStatus: string
): boolean {
  if (
    !isValidSa03SubscriptionStatus(currentStatus) ||
    !isValidSa03SubscriptionStatus(nextStatus)
  ) {
    return false;
  }
  if (currentStatus === nextStatus) {
    return false;
  }
  return SA03_ALLOWED_SUBSCRIPTION_STATUS_TRANSITIONS[currentStatus].includes(
    nextStatus
  );
}

export function isValidSa03LicenseKeyStatus(
  value: unknown
): value is Sa03LicenseKeyStatus {
  return (
    typeof value === "string" &&
    (SA03_LICENSE_KEY_STATUSES as readonly string[]).includes(value)
  );
}

export function isAllowedLicenseKeyStatusTransition(
  currentStatus: string,
  nextStatus: string
): boolean {
  if (
    !isValidSa03LicenseKeyStatus(currentStatus) ||
    !isValidSa03LicenseKeyStatus(nextStatus)
  ) {
    return false;
  }
  if (currentStatus === nextStatus) {
    return false;
  }
  return SA03_ALLOWED_LICENSE_STATUS_TRANSITIONS[currentStatus].includes(
    nextStatus
  );
}
