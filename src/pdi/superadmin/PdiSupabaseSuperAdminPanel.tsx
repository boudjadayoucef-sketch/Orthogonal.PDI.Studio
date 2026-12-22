import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ShieldCheck,
  RefreshCw,
  Users,
  UserCheck,
  Shield,
  FolderKanban,
  KeyRound,
  FileClock,
  Lock,
  WifiOff,
  Loader2,
  Clock,
  CheckCircle2,
} from "lucide-react";
import {
  fetchSupabaseSuperAdminOverview,
  PdiSupabaseAuthError,
  type SupabaseAdminOverviewData,
} from "../../lib/supabaseAuth";
import {
  isValidSupabaseAdminCapability,
  SUPABASE_ADMIN_CAPABILITY_CATALOG,
  SUPABASE_SUPER_ADMIN_SECTIONS,
  type SupabaseAdminCapability,
  type SupabaseSuperAdminSectionDefinition,
  type SupabaseSuperAdminSectionId,
} from "./supabaseSuperAdminFoundation";
import {
  DEFAULT_SUPER_ADMIN_LOCALE,
  tAdmin,
  type SuperAdminLocale,
} from "./i18n";
import { Sa02UsersAccountsSection } from "./Sa02UsersAccountsSection";
import { Sa02LoginJournalSection } from "./Sa02LoginJournalSection";
import { Sa02SubscriberUsageSection } from "./Sa02SubscriberUsageSection";
import { Sa03PaymentsSection } from "./Sa03PaymentsSection";
import { Sa03SubscriptionsSection } from "./Sa03SubscriptionsSection";
import { Sa03LicenseKeysSection } from "./Sa03LicenseKeysSection";
import { Sa03CommercialVisitsSection } from "./Sa03CommercialVisitsSection";
import { Sa04SettingsAndCountriesSection } from "./Sa04SettingsAndCountriesSection";
import { Sa04FeedbackSection } from "./Sa04FeedbackSection";
import { Sa04ClaritySection } from "./Sa04ClaritySection";
import { Sa04StorageSection } from "./Sa04StorageSection";
import { Sa02SanityCmsSection } from "./Sa02SanityCmsSection";

export interface PdiSupabaseSuperAdminPanelProps {
  currentUserEmail?: string;
  onSwitchModule?: (mod: string) => void;
  fetchOverview?: () => Promise<SupabaseAdminOverviewData>;
  initialSection?: SupabaseSuperAdminSectionId;
  initialLocale?: SuperAdminLocale;
}

export type SupabaseSuperAdminPanelErrorKind =
  | "unauthorized"
  | "forbidden"
  | "network"
  | "unknown";

export interface SupabaseSuperAdminPanelError {
  kind: SupabaseSuperAdminPanelErrorKind;
  status: number | null;
  code: string | null;
  title: string;
  message: string;
}

export interface SupabaseSuperAdminPanelState {
  loading: boolean;
  overview: SupabaseAdminOverviewData | null;
  error: SupabaseSuperAdminPanelError | null;
}

export interface PdiSupabaseSuperAdminPanelViewProps {
  state: SupabaseSuperAdminPanelState;
  currentUserEmail?: string;
  onRefresh: () => void;
  onSwitchModule?: (mod: string) => void;
  activeSection?: SupabaseSuperAdminSectionId;
  onSelectSection?: (sectionId: SupabaseSuperAdminSectionId) => void;
  locale?: SuperAdminLocale;
  onChangeLocale?: (locale: SuperAdminLocale) => void;
}

const ALLOWED_OVERVIEW_KEYS: ReadonlySet<string> = new Set<string>([
  "generatedAt",
  "verifiedSuperAdmin",
  "capabilities",
  "counts",
  "profiles",
  "recentAuditLogs",
]);

export function isValidOverviewPayload(data: unknown): data is SupabaseAdminOverviewData {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return false;
  }
  const candidate = data as Partial<SupabaseAdminOverviewData> & Record<string, unknown>;
  if (!Object.keys(candidate).every((key) => ALLOWED_OVERVIEW_KEYS.has(key))) {
    return false;
  }
  if (
    candidate.capabilities !== undefined &&
    (!Array.isArray(candidate.capabilities) ||
      !candidate.capabilities.every((cap) => isValidSupabaseAdminCapability(cap)))
  ) {
    return false;
  }
  return Boolean(
    candidate.verifiedSuperAdmin &&
      typeof candidate.verifiedSuperAdmin.email === "string" &&
      candidate.verifiedSuperAdmin.email.trim().length > 0 &&
      typeof candidate.verifiedSuperAdmin.userId === "string" &&
      candidate.verifiedSuperAdmin.userId.trim().length > 0 &&
      candidate.counts &&
      typeof candidate.counts.profiles === "number" &&
      typeof candidate.counts.activeProfiles === "number" &&
      typeof candidate.counts.superAdmins === "number" &&
      typeof candidate.counts.projects === "number" &&
      typeof candidate.counts.licenseKeys === "number" &&
      typeof candidate.counts.auditLogs === "number" &&
      Array.isArray(candidate.profiles) &&
      Array.isArray(candidate.recentAuditLogs)
  );
}

export function validateOverviewPayload(data: unknown): SupabaseAdminOverviewData | null {
  return isValidOverviewPayload(data) ? data : null;
}

/**
 * Classifie les erreurs serveur/réseau sans jamais inventer de données administratives.
 */
export function classifySuperAdminPanelError(err: unknown): SupabaseSuperAdminPanelError {
  const status =
    err instanceof PdiSupabaseAuthError
      ? err.status
      : typeof (err as { status?: unknown })?.status === "number"
        ? (err as { status: number }).status
        : null;

  const code =
    err instanceof PdiSupabaseAuthError
      ? err.code
      : typeof (err as { code?: unknown })?.code === "string"
        ? (err as { code: string }).code
        : null;

  const rawMessage =
    err instanceof Error && typeof err.message === "string" && err.message.trim().length > 0
      ? err.message.trim()
      : null;

  if (status === 401) {
    return {
      kind: "unauthorized",
      status: 401,
      code: code ?? "auth/unauthorized",
      title: "Session expirée ou non authentifiée (HTTP 401)",
      message:
        rawMessage ||
        "Votre session Supabase n'est plus valide ou a expiré. Veuillez vous reconnecter.",
    };
  }

  if (status === 403) {
    return {
      kind: "forbidden",
      status: 403,
      code: code ?? "auth/forbidden-super-admin",
      title: "Accès Super Administrateur refusé (HTTP 403)",
      message:
        rawMessage ||
        "Le serveur a refusé l'accès à la console Super Administrateur pour ce compte.",
    };
  }

  const isNetworkFailure =
    status === 503 ||
    code === "server/network-error" ||
    err instanceof TypeError ||
    (rawMessage !== null && /failed to fetch|network|econnrefused|timeout|offline/i.test(rawMessage));

  if (isNetworkFailure) {
    return {
      kind: "network",
      status,
      code: code ?? "server/network-error",
      title: "Erreur réseau ou service indisponible",
      message:
        rawMessage ||
        "Impossible de joindre le serveur d'administration Supabase. Vérifiez votre connexion et réessayez.",
    };
  }

  return {
    kind: "unknown",
    status,
    code,
    title: "Erreur lors du chargement des données serveur",
    message:
      rawMessage ||
      "Impossible de charger la vue d'administration Supabase vérifiée par le serveur.",
  };
}

/**
 * Exécute le chargement fail-closed de la vue Super Admin depuis `GET /api/admin/supabase/overview`.
 * En cas d'erreur (réseau, 401, 403 ou réponse invalide), retourne strictement `overview: null`.
 */
export async function loadSupabaseSuperAdminPanelState(
  fetchOverviewFn: () => Promise<SupabaseAdminOverviewData> = fetchSupabaseSuperAdminOverview
): Promise<SupabaseSuperAdminPanelState> {
  try {
    const data = await fetchOverviewFn();
    if (!isValidOverviewPayload(data)) {
      return {
        loading: false,
        overview: null,
        error: {
          kind: "unknown",
          status: null,
          code: "server/invalid-overview-payload",
          title: "Réponse serveur invalide",
          message:
            "Les données administratives retournées par le serveur sont incomplètes ou invalides.",
        },
      };
    }

    return {
      loading: false,
      overview: data,
      error: null,
    };
  } catch (err) {
    return {
      loading: false,
      overview: null,
      error: classifySuperAdminPanelError(err),
    };
  }
}

function formatIsoDateFr(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("fr-FR");
}

function resolveSectionDefinition(
  sectionId: SupabaseSuperAdminSectionId | undefined
): SupabaseSuperAdminSectionDefinition {
  const found = SUPABASE_SUPER_ADMIN_SECTIONS.find((sec) => sec.id === sectionId);
  return found ?? SUPABASE_SUPER_ADMIN_SECTIONS[0];
}

function renderProfilesSection(overview: SupabaseAdminOverviewData) {
  return (
    <section
      data-testid="supabase-admin-profiles"
      style={{
        padding: 18,
        borderRadius: 14,
        background: "rgba(15, 23, 42, 0.9)",
        border: "1px solid rgba(148, 163, 184, 0.2)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          marginBottom: 12,
        }}
      >
        <h2 style={{ margin: 0, fontSize: 14, fontWeight: 900, color: "#F8FAFC" }}>
          Utilisateurs Supabase (public.profiles)
        </h2>
        <span
          style={{
            fontSize: 11,
            fontWeight: 800,
            color: "#38BDF8",
            padding: "2px 8px",
            borderRadius: 6,
            background: "rgba(56, 189, 248, 0.12)",
            border: "1px solid rgba(56, 189, 248, 0.3)",
          }}
        >
          {overview.profiles.length} profil(s)
        </span>
      </div>
      {overview.profiles.length === 0 ? (
        <p
          data-testid="supabase-admin-profiles-empty"
          style={{ fontSize: 12, color: "#94A3B8", margin: 0 }}
        >
          Aucun profil trouvé.
        </p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead>
              <tr
                style={{
                  textAlign: "left",
                  color: "#94A3B8",
                  borderBottom: "1px solid rgba(148,163,184,0.2)",
                }}
              >
                <th style={{ padding: "8px 6px" }}>Email</th>
                <th style={{ padding: "8px 6px" }}>Rôle</th>
                <th style={{ padding: "8px 6px" }}>Statut</th>
                <th style={{ padding: "8px 6px" }}>Offre</th>
              </tr>
            </thead>
            <tbody>
              {overview.profiles.map((p) => (
                <tr
                  key={p.id}
                  style={{ borderBottom: "1px solid rgba(148,163,184,0.1)" }}
                >
                  <td style={{ padding: "8px 6px", color: "#F8FAFC", fontWeight: 700 }}>
                    {p.email}
                  </td>
                  <td
                    style={{
                      padding: "8px 6px",
                      color: p.role === "super_admin" ? "#34D399" : "#CBD5E1",
                      fontWeight: 800,
                    }}
                  >
                    {p.role}
                  </td>
                  <td
                    style={{
                      padding: "8px 6px",
                      color: p.status === "active" ? "#86EFAC" : "#FCA5A5",
                    }}
                  >
                    {p.status}
                  </td>
                  <td style={{ padding: "8px 6px", color: "#94A3B8" }}>
                    {p.accountType}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function renderAuditLogsSection(overview: SupabaseAdminOverviewData) {
  return (
    <section
      data-testid="supabase-admin-audit-logs"
      style={{
        padding: 18,
        borderRadius: 14,
        background: "rgba(15, 23, 42, 0.9)",
        border: "1px solid rgba(148, 163, 184, 0.2)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          marginBottom: 12,
        }}
      >
        <h2 style={{ margin: 0, fontSize: 14, fontWeight: 900, color: "#F8FAFC" }}>
          Journaux d&apos;audit récents (public.audit_logs)
        </h2>
        <span
          style={{
            fontSize: 11,
            fontWeight: 800,
            color: "#C084FC",
            padding: "2px 8px",
            borderRadius: 6,
            background: "rgba(192, 132, 252, 0.12)",
            border: "1px solid rgba(192, 132, 252, 0.3)",
          }}
        >
          {overview.recentAuditLogs.length} entrée(s)
        </span>
      </div>
      {overview.recentAuditLogs.length === 0 ? (
        <p
          data-testid="supabase-admin-audit-logs-empty"
          style={{ fontSize: 12, color: "#94A3B8", margin: 0 }}
        >
          Aucun événement d&apos;audit enregistré.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {overview.recentAuditLogs.map((log) => (
            <div
              key={log.id}
              style={{
                padding: "10px 12px",
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.6)",
                border: "1px solid rgba(148, 163, 184, 0.14)",
                fontSize: 11.5,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <strong style={{ color: "#E2E8F0" }}>{log.eventType}</strong>
                <span
                  style={{
                    color:
                      log.severity === "critical"
                        ? "#FCA5A5"
                        : log.severity === "warning"
                          ? "#FDE68A"
                          : "#7DD3FC",
                    fontWeight: 800,
                    textTransform: "uppercase",
                    fontSize: 10,
                  }}
                >
                  {log.severity}
                </span>
              </div>
              <div style={{ color: "#64748B", marginTop: 4 }}>
                {log.resourceType}
                {log.resourceId ? ` (${log.resourceId})` : ""}
                {log.createdAt ? ` · ${formatIsoDateFr(log.createdAt)}` : ""}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export const PdiSupabaseSuperAdminPanelView: React.FC<PdiSupabaseSuperAdminPanelViewProps> = ({
  state,
  currentUserEmail,
  onRefresh,
  onSwitchModule,
  activeSection = "overview",
  onSelectSection,
  locale = DEFAULT_SUPER_ADMIN_LOCALE,
  onChangeLocale,
}) => {
  const { loading, overview, error } = state;
  const currentSectionDef = resolveSectionDefinition(activeSection);
  const grantedCapabilities: readonly SupabaseAdminCapability[] =
    !error && overview && Array.isArray(overview.capabilities)
      ? overview.capabilities.filter((cap): cap is SupabaseAdminCapability =>
          isValidSupabaseAdminCapability(cap)
        )
      : [];
  const grantedCapabilitySet = new Set<SupabaseAdminCapability>(grantedCapabilities);

  return (
    <div
      data-testid="pdi-supabase-super-admin-panel"
      style={{
        padding: "24px",
        color: "#E5EDF8",
        fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
        maxWidth: 1280,
        margin: "0 auto",
      }}
    >
      {/* En-tête autoritaire Super Admin Supabase */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          padding: "18px 20px",
          borderRadius: 16,
          background:
            "linear-gradient(135deg, rgba(14, 165, 233, 0.14), rgba(15, 23, 42, 0.96))",
          border: "1px solid rgba(56, 189, 248, 0.35)",
          marginBottom: 18,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: error
                ? "rgba(239, 68, 68, 0.16)"
                : "rgba(16, 185, 129, 0.16)",
              border: error
                ? "1px solid rgba(239, 68, 68, 0.4)"
                : "1px solid rgba(16, 185, 129, 0.4)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: error ? "#FCA5A5" : "#34D399",
            }}
          >
            {error ? <Lock size={22} /> : <ShieldCheck size={22} />}
          </div>
          <div>
            <div
              style={{
                fontSize: 10.5,
                fontWeight: 900,
                textTransform: "uppercase",
                letterSpacing: "0.08em",
                color: error ? "#FCA5A5" : "#34D399",
              }}
            >
              Supabase Auth · Autorisation vérifiée côté serveur (JWT + public.profiles)
            </div>
            <h1 style={{ margin: "4px 0 2px", fontSize: 20, fontWeight: 900, color: "#F8FAFC" }}>
              Console Super Administrateur Supabase
            </h1>
            {overview && !error ? (
              <div
                data-testid="supabase-admin-identity"
                style={{ fontSize: 12, color: "#94A3B8" }}
              >
                Super Admin vérifié :{" "}
                <strong style={{ color: "#E2E8F0" }}>
                  {overview.verifiedSuperAdmin.email}
                </strong>{" "}
                · ID : <code style={{ color: "#CBD5E1" }}>{overview.verifiedSuperAdmin.userId}</code>
                {" "}
                · Rôle : <strong style={{ color: "#34D399" }}>super_admin</strong>
                {" "}
                · Statut : <strong style={{ color: "#86EFAC" }}>active</strong>
                {overview.verifiedSuperAdmin.emailConfirmedAt ? (
                  <span>
                    {" "}
                    · Email confirmé le{" "}
                    {formatIsoDateFr(overview.verifiedSuperAdmin.emailConfirmedAt)}
                  </span>
                ) : null}
              </div>
            ) : loading ? (
              <div style={{ fontSize: 12, color: "#94A3B8" }}>
                Vérification de l&apos;identité serveur en cours
                {currentUserEmail ? ` (${currentUserEmail})` : ""}...
              </div>
            ) : (
              <div style={{ fontSize: 12, color: "#FCA5A5" }}>
                Identité Super Administrateur non confirmée par le serveur.
              </div>
            )}
          </div>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
          <div
            data-testid="supabase-admin-language-switcher"
            style={{
              display: "inline-flex",
              alignItems: "center",
              borderRadius: 8,
              border: "1px solid rgba(148, 163, 184, 0.3)",
              background: "rgba(2, 6, 23, 0.65)",
              padding: 2,
            }}
          >
            {(["en", "fr"] as const).map((langOption) => {
              const isActive = locale === langOption;
              return (
                <button
                  key={langOption}
                  type="button"
                  data-testid={`supabase-admin-lang-${langOption}`}
                  aria-pressed={isActive}
                  onClick={() => onChangeLocale?.(langOption)}
                  style={{
                    padding: "5px 9px",
                    borderRadius: 6,
                    border: "none",
                    background: isActive ? "rgba(2, 132, 199, 0.35)" : "transparent",
                    color: isActive ? "#F8FAFC" : "#94A3B8",
                    fontSize: 11,
                    fontWeight: 800,
                    cursor: "pointer",
                  }}
                >
                  {langOption === "en" ? tAdmin(locale, "lang.en") : tAdmin(locale, "lang.fr")}
                </button>
              );
            })}
          </div>
          {onSwitchModule ? (
            <button
              type="button"
              data-testid="supabase-admin-switch-module"
              onClick={() => onSwitchModule("isometric")}
              style={{
                padding: "8px 14px",
                borderRadius: 10,
                border: "1px solid rgba(148, 163, 184, 0.3)",
                background: "rgba(15, 23, 42, 0.85)",
                color: "#E2E8F0",
                fontSize: 12,
                fontWeight: 800,
                cursor: "pointer",
              }}
            >
              Ouvrir Éditeur ISO
            </button>
          ) : null}
          <button
            type="button"
            data-testid="supabase-admin-refresh"
            onClick={onRefresh}
            disabled={loading}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "8px 14px",
              borderRadius: 10,
              border: "1px solid rgba(56, 189, 248, 0.45)",
              background: "rgba(2, 132, 199, 0.2)",
              color: "#7DD3FC",
              fontSize: 12,
              fontWeight: 800,
              cursor: loading ? "wait" : "pointer",
              opacity: loading ? 0.7 : 1,
            }}
          >
            <RefreshCw size={14} />
            {loading ? "Actualisation..." : "Actualiser"}
          </button>
        </div>
      </div>

      {/* État de chargement initial */}
      {loading && !overview ? (
        <div
          data-testid="supabase-admin-loading"
          role="status"
          aria-live="polite"
          style={{
            padding: "32px 24px",
            borderRadius: 14,
            background: "rgba(15, 23, 42, 0.9)",
            border: "1px solid rgba(56, 189, 248, 0.28)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            textAlign: "center",
          }}
        >
          <Loader2 size={24} color="#38BDF8" />
          <div style={{ fontSize: 14, fontWeight: 800, color: "#F8FAFC" }}>
            Chargement des données Super Administrateur Supabase...
          </div>
          <div style={{ fontSize: 12, color: "#94A3B8" }}>
            Interrogation sécurisée de GET /api/admin/supabase/overview en cours.
          </div>
        </div>
      ) : null}

      {/* État d'erreur / refus d'accès (fail-closed : zéro donnée administrative affichée) */}
      {error ? (
        <div
          data-testid="supabase-admin-error"
          data-error-kind={error.kind}
          data-error-status={error.status !== null ? String(error.status) : error.kind}
          role="alert"
          style={{
            padding: "20px 22px",
            borderRadius: 14,
            background: "rgba(239, 68, 68, 0.12)",
            border: "1px solid rgba(239, 68, 68, 0.45)",
            color: "#FCA5A5",
          }}
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
            {error.kind === "network" ? (
              <WifiOff size={20} color="#FCA5A5" style={{ flexShrink: 0, marginTop: 2 }} />
            ) : (
              <Lock size={20} color="#FCA5A5" style={{ flexShrink: 0, marginTop: 2 }} />
            )}
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 15, fontWeight: 900, color: "#FEE2E2", marginBottom: 6 }}>
                {error.title}
              </div>
              <div style={{ fontSize: 13, lineHeight: 1.5, color: "#FECACA" }}>
                {error.message}
              </div>
              {error.code ? (
                <div style={{ fontSize: 11, color: "#F87171", marginTop: 8 }}>
                  Code serveur : <code>{error.code}</code>
                </div>
              ) : null}
              <div style={{ marginTop: 14 }}>
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={loading}
                  style={{
                    padding: "7px 14px",
                    borderRadius: 8,
                    border: "1px solid rgba(248, 113, 113, 0.55)",
                    background: "rgba(127, 29, 29, 0.35)",
                    color: "#FEE2E2",
                    fontSize: 12,
                    fontWeight: 800,
                    cursor: loading ? "wait" : "pointer",
                  }}
                >
                  Réessayer
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Données administratives réelles (uniquement après confirmation serveur sans erreur) */}
      {overview && !error ? (
        <div data-testid="supabase-admin-data">
          {/* Navigation complète des 14 sections fonctionnelles Super Admin (SA-01 Section 8) */}
          <nav
            data-testid="supabase-admin-navigation"
            aria-label="Sections Super Administrateur"
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              padding: "12px 14px",
              borderRadius: 14,
              background: "rgba(15, 23, 42, 0.92)",
              border: "1px solid rgba(148, 163, 184, 0.22)",
              marginBottom: 18,
            }}
          >
            {SUPABASE_SUPER_ADMIN_SECTIONS.map((sec) => {
              const isSelected = sec.id === currentSectionDef.id;
              const isSa01 = sec.availability === "operational_sa01";
              const isSa02 = sec.availability === "operational_sa02";
              const isSa03 = sec.availability === "operational_sa03";
              const isSa04 = sec.availability === "operational_sa04";
              const isOperational = isSa01 || isSa02 || isSa03 || isSa04;
              return (
                <button
                  key={sec.id}
                  type="button"
                  data-testid={`supabase-admin-nav-${sec.id}`}
                  data-section-availability={sec.availability}
                  aria-current={isSelected ? "page" : undefined}
                  onClick={() => onSelectSection?.(sec.id)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "7px 11px",
                    borderRadius: 8,
                    border: isSelected
                      ? "1px solid rgba(56, 189, 248, 0.65)"
                      : "1px solid rgba(148, 163, 184, 0.2)",
                    background: isSelected
                      ? "rgba(2, 132, 199, 0.25)"
                      : "rgba(2, 6, 23, 0.55)",
                    color: isSelected ? "#F8FAFC" : "#CBD5E1",
                    fontSize: 11.5,
                    fontWeight: isSelected ? 900 : 700,
                    cursor: "pointer",
                  }}
                >
                  <span>{locale === "fr" ? sec.titleFr : sec.label}</span>
                  <span
                    style={{
                      fontSize: 9.5,
                      fontWeight: 800,
                      padding: "1px 5px",
                      borderRadius: 4,
                      background: isOperational
                        ? "rgba(16, 185, 129, 0.18)"
                        : "rgba(148, 163, 184, 0.16)",
                      color: isOperational ? "#34D399" : "#94A3B8",
                    }}
                  >
                    {isSa01
                      ? tAdmin(locale, "section.sa01Badge")
                      : isSa02
                        ? tAdmin(locale, "section.sa02Badge")
                        : isSa03
                          ? tAdmin(locale, "section.sa03Badge")
                          : isSa04
                            ? tAdmin(locale, "section.sa04Badge")
                            : tAdmin(locale, "section.pendingBadge")}
                  </span>
                </button>
              );
            })}
          </nav>

          {/* Capacités administratives vérifiées par le serveur (SA-01 Section 6) */}
          <section
            data-testid="supabase-admin-capabilities"
            style={{
              padding: "14px 16px",
              borderRadius: 12,
              background: "rgba(15, 23, 42, 0.88)",
              border: "1px solid rgba(56, 189, 248, 0.25)",
              marginBottom: 18,
            }}
          >
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                marginBottom: 10,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 900, color: "#E2E8F0" }}>
                Capacités administratives vérifiées côté serveur ({grantedCapabilities.length}/
                {SUPABASE_ADMIN_CAPABILITY_CATALOG.length})
              </div>
              <div style={{ fontSize: 11, color: "#94A3B8" }}>
                Synchronisation serveur : {formatIsoDateFr(overview.generatedAt)}
              </div>
            </div>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              {SUPABASE_ADMIN_CAPABILITY_CATALOG.map((cap) => {
                const isGranted = grantedCapabilitySet.has(cap.id);
                return (
                  <div
                    key={cap.id}
                    data-testid={`supabase-admin-capability-${cap.id}`}
                    data-capability-granted={isGranted ? "true" : "false"}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "4px 9px",
                      borderRadius: 6,
                      background: isGranted
                        ? "rgba(16, 185, 129, 0.12)"
                        : "rgba(148, 163, 184, 0.1)",
                      border: isGranted
                        ? "1px solid rgba(16, 185, 129, 0.35)"
                        : "1px solid rgba(148, 163, 184, 0.2)",
                      fontSize: 11,
                      color: isGranted ? "#A7F3D0" : "#94A3B8",
                    }}
                  >
                    <CheckCircle2 size={12} color={isGranted ? "#34D399" : "#64748B"} />
                    <strong>{cap.label}</strong>
                    <code style={{ fontSize: 10, color: "#7DD3FC" }}>({cap.id})</code>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Contenu selon la section active */}
          {currentSectionDef.id === "overview" ? (
            <>
              {/* Compteurs réels PostgreSQL Supabase */}
              <div
                data-testid="supabase-admin-counts"
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(185px, 1fr))",
                  gap: 14,
                  marginBottom: 20,
                }}
              >
                {[
                  {
                    key: "profiles",
                    label: "Nombre de profils",
                    value: String(overview.counts.profiles),
                    sub: "Table public.profiles",
                    icon: <Users size={18} color="#38BDF8" />,
                  },
                  {
                    key: "activeProfiles",
                    label: "Profils actifs",
                    value: String(overview.counts.activeProfiles),
                    sub: "Statut active",
                    icon: <UserCheck size={18} color="#34D399" />,
                  },
                  {
                    key: "superAdmins",
                    label: "Super Admin",
                    value: String(overview.counts.superAdmins),
                    sub: "Rôle super_admin actif",
                    icon: <Shield size={18} color="#10B981" />,
                  },
                  {
                    key: "projects",
                    label: "Projets",
                    value: String(overview.counts.projects),
                    sub: "Table public.projects (RLS)",
                    icon: <FolderKanban size={18} color="#60A5FA" />,
                  },
                  {
                    key: "licenseKeys",
                    label: "Clés de licence",
                    value: String(overview.counts.licenseKeys),
                    sub: "Table public.license_keys",
                    icon: <KeyRound size={18} color="#FBBF24" />,
                  },
                  {
                    key: "auditLogs",
                    label: "Journaux d'audit",
                    value: String(overview.counts.auditLogs),
                    sub: "Table public.audit_logs",
                    icon: <FileClock size={18} color="#C084FC" />,
                  },
                ].map((card) => (
                  <div
                    key={card.key}
                    data-testid={`supabase-admin-count-${card.key}`}
                    style={{
                      padding: "16px 18px",
                      borderRadius: 14,
                      background: "rgba(15, 23, 42, 0.9)",
                      border: "1px solid rgba(148, 163, 184, 0.2)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        marginBottom: 8,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 800,
                          color: "#94A3B8",
                          textTransform: "uppercase",
                        }}
                      >
                        {card.label}
                      </span>
                      {card.icon}
                    </div>
                    <div style={{ fontSize: 26, fontWeight: 900, color: "#F8FAFC" }}>
                      {card.value}
                    </div>
                    <div style={{ fontSize: 11.5, color: "#64748B", marginTop: 4 }}>
                      {card.sub}
                    </div>
                  </div>
                ))}
              </div>

              {/* Tables réelles : public.profiles & public.audit_logs */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))",
                  gap: 16,
                }}
              >
                {renderProfilesSection(overview)}
                {renderAuditLogsSection(overview)}
              </div>
            </>
          ) : currentSectionDef.id === "users_accounts" ? (
            <Sa02UsersAccountsSection
              locale={locale}
              canManageAccounts={grantedCapabilitySet.has("admin.accounts.manage")}
              onAccountMutated={onRefresh}
            />
          ) : currentSectionDef.id === "login_journal" ? (
            <Sa02LoginJournalSection locale={locale} />
          ) : currentSectionDef.id === "payments" ? (
            <Sa03PaymentsSection locale={locale} />
          ) : currentSectionDef.id === "subscriptions" ? (
            <Sa03SubscriptionsSection
              locale={locale}
              canManageCommercial={grantedCapabilitySet.has("admin.commercial.manage")}
              onSubscriptionMutated={onRefresh}
            />
          ) : currentSectionDef.id === "license_keys" ? (
            <Sa03LicenseKeysSection
              locale={locale}
              canManageCommercial={grantedCapabilitySet.has("admin.commercial.manage")}
              onLicenseMutated={onRefresh}
            />
          ) : currentSectionDef.id === "commercial_visits" ? (
            <Sa03CommercialVisitsSection locale={locale} />
          ) : currentSectionDef.id === "subscriber_usage" ? (
            <Sa02SubscriberUsageSection locale={locale} />
          ) : currentSectionDef.id === "country_restrictions" ? (
            <Sa04SettingsAndCountriesSection
              mode="country_restrictions"
              locale={locale}
              canManageSettings={grantedCapabilitySet.has("admin.settings.manage")}
              onSettingsSaved={onRefresh}
            />
          ) : currentSectionDef.id === "settings" ? (
            <Sa04SettingsAndCountriesSection
              mode="settings"
              locale={locale}
              canManageSettings={grantedCapabilitySet.has("admin.settings.manage")}
              onSettingsSaved={onRefresh}
              onOpenCountryRestrictions={() =>
                onSelectSection?.("country_restrictions")
              }
            />
          ) : currentSectionDef.id === "feedback" ? (
            <Sa04FeedbackSection
              locale={locale}
              canManageContent={grantedCapabilitySet.has(
                "admin.content_communications.manage"
              )}
              onFeedbackUpdated={onRefresh}
            />
          ) : currentSectionDef.id === "sanity_cms" ? (
            <Sa02SanityCmsSection
              locale={locale}
              canManageContent={grantedCapabilitySet.has("admin.content_communications.manage")}
              onContentMutated={onRefresh}
            />
          ) : currentSectionDef.id === "clarity" ? (
            <Sa04ClaritySection
              locale={locale}
              canManageContent={grantedCapabilitySet.has(
                "admin.content_communications.manage"
              )}
              onClarityActionAudited={onRefresh}
            />
          ) : currentSectionDef.id === "audit_logs" ? (
            <div data-testid="supabase-admin-section-audit_logs">
              {renderAuditLogsSection(overview)}
            </div>
          ) : currentSectionDef.id === "storage" ? (
            <Sa04StorageSection
              locale={locale}
              canReadStorage={grantedCapabilitySet.has("admin.storage.read")}
            />
          ) : (
            /* État explicite « Under development / À développer » pour les modules hors périmètre SA-01/SA-02 */
            <section
              data-testid="supabase-admin-section-pending"
              data-section-id={currentSectionDef.id}
              style={{
                padding: "24px 22px",
                borderRadius: 14,
                background: "rgba(15, 23, 42, 0.92)",
                border: "1px solid rgba(148, 163, 184, 0.28)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 10,
                  marginBottom: 12,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Clock size={18} color="#38BDF8" />
                  <h2 style={{ margin: 0, fontSize: 16, fontWeight: 900, color: "#F8FAFC" }}>
                    {currentSectionDef.label} — {currentSectionDef.titleFr}
                  </h2>
                </div>
                <span
                  data-testid="supabase-admin-pending-badge"
                  style={{
                    fontSize: 11,
                    fontWeight: 900,
                    textTransform: "uppercase",
                    letterSpacing: "0.06em",
                    padding: "4px 10px",
                    borderRadius: 6,
                    background: "rgba(56, 189, 248, 0.14)",
                    border: "1px solid rgba(56, 189, 248, 0.35)",
                    color: "#7DD3FC",
                  }}
                >
                  {tAdmin(locale, "section.pendingBadge")}
                </span>
              </div>
              <p style={{ fontSize: 13, color: "#CBD5E1", lineHeight: 1.6, margin: "0 0 12px" }}>
                {currentSectionDef.description}
              </p>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                  gap: 10,
                  fontSize: 12,
                  color: "#94A3B8",
                }}
              >
                <div
                  style={{
                    padding: "10px 12px",
                    borderRadius: 8,
                    background: "rgba(2, 6, 23, 0.6)",
                    border: "1px solid rgba(148, 163, 184, 0.15)",
                  }}
                >
                  {tAdmin(locale, "section.requiredCapability")} :{" "}
                  <code style={{ color: "#7DD3FC" }}>{currentSectionDef.requiredCapability}</code>
                </div>
                <div
                  style={{
                    padding: "10px 12px",
                    borderRadius: 8,
                    background: "rgba(2, 6, 23, 0.6)",
                    border: "1px solid rgba(148, 163, 184, 0.15)",
                  }}
                >
                  {tAdmin(locale, "section.targetSource")} :{" "}
                  <strong style={{ color: "#E2E8F0" }}>{currentSectionDef.dataSourceLabel}</strong>
                </div>
              </div>
            </section>
          )}
        </div>
      ) : null}
    </div>
  );
};

export const PdiSupabaseSuperAdminPanel: React.FC<PdiSupabaseSuperAdminPanelProps> = ({
  currentUserEmail,
  onSwitchModule,
  fetchOverview = fetchSupabaseSuperAdminOverview,
  initialSection = "overview",
  initialLocale = DEFAULT_SUPER_ADMIN_LOCALE,
}) => {
  const [state, setState] = useState<SupabaseSuperAdminPanelState>({
    loading: true,
    overview: null,
    error: null,
  });
  const [activeSection, setActiveSection] =
    useState<SupabaseSuperAdminSectionId>(initialSection);
  const [locale, setLocale] = useState<SuperAdminLocale>(initialLocale);
  const isMountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadOverview = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setState((prev) => ({
      ...prev,
      loading: true,
      error: null,
    }));

    const nextState = await loadSupabaseSuperAdminPanelState(fetchOverview);
    if (!isMountedRef.current || seq !== requestSeqRef.current) {
      return;
    }
    setState(nextState);
  }, [fetchOverview]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  return (
    <PdiSupabaseSuperAdminPanelView
      state={state}
      currentUserEmail={currentUserEmail}
      onRefresh={() => void loadOverview()}
      onSwitchModule={onSwitchModule}
      activeSection={activeSection}
      onSelectSection={setActiveSection}
      locale={locale}
      onChangeLocale={setLocale}
    />
  );
};
