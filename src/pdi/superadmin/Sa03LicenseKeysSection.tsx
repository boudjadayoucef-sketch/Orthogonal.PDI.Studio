import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, KeyRound, Loader2, RefreshCw, Search } from "lucide-react";
import {
  createSa03LicenseKey,
  fetchSa03LicenseKeys,
  mutateSa03LicenseKey,
  type Sa03ClientLicenseKeysListResponse,
  type Sa03ClientLicenseKeySummary,
} from "../../lib/supabaseSuperAdminSa03Api";
import { PdiSupabaseAuthError } from "../../lib/supabaseAuth";
import {
  SA03_LICENSE_KEY_STATUSES,
  SA03_SUBSCRIPTION_PLANS,
  type Sa03SubscriptionPlan,
} from "./supabaseSuperAdminFoundation";
import {
  DEFAULT_SUPER_ADMIN_LOCALE,
  formatAdminDate,
  tAdmin,
  type SuperAdminLocale,
} from "./i18n";

export interface Sa03LicenseKeysSectionProps {
  readonly locale?: SuperAdminLocale;
  readonly canManageCommercial?: boolean;
  readonly listLicenseKeys?: (params: {
    search?: string;
    status?: string;
    plan?: string;
    sortDir?: "asc" | "desc";
    page?: number;
    pageSize?: number;
  }) => Promise<Sa03ClientLicenseKeysListResponse>;
  readonly generateLicenseKey?: (payload: {
    plan: Sa03SubscriptionPlan;
    type: string;
    expiresAt: string;
    maxUsers?: number;
    assignedToEmail?: string;
    reason?: string;
  }) => Promise<{
    readonly licenseKey: Sa03ClientLicenseKeySummary;
    readonly issuedCode: string;
    readonly auditRecorded: boolean;
  }>;
  readonly performLicenseAction?: (
    licenseId: string,
    payload: {
      action: "assign" | "revoke" | "expire";
      assignedToEmail?: string;
      reason?: string;
    }
  ) => Promise<{
    readonly licenseKey: Sa03ClientLicenseKeySummary;
    readonly auditRecorded: boolean;
  }>;
  readonly onLicenseMutated?: () => void;
  readonly initialData?: Sa03ClientLicenseKeysListResponse | null;
  readonly initialError?: string | null;
  readonly initialLoading?: boolean;
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof PdiSupabaseAuthError) {
    return `${err.message} (${err.code})`;
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return "Unexpected error";
}

function defaultFutureDateInputValue(): string {
  const dt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  return dt.toISOString().slice(0, 10);
}

export const Sa03LicenseKeysSection: React.FC<Sa03LicenseKeysSectionProps> = ({
  locale = DEFAULT_SUPER_ADMIN_LOCALE,
  canManageCommercial = true,
  listLicenseKeys = fetchSa03LicenseKeys,
  generateLicenseKey = createSa03LicenseKey,
  performLicenseAction = mutateSa03LicenseKey,
  onLicenseMutated,
  initialData = null,
  initialError = null,
  initialLoading,
}) => {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [planFilter, setPlanFilter] = useState("all");
  const [page, setPage] = useState(1);

  const [data, setData] = useState<Sa03ClientLicenseKeysListResponse | null>(
    initialData
  );
  const [loading, setLoading] = useState<boolean>(
    initialLoading !== undefined
      ? initialLoading
      : initialData === null && initialError === null
  );
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState(false);
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);
  const [issuedOnceCode, setIssuedOnceCode] = useState<string | null>(null);

  const [newPlan, setNewPlan] = useState<Sa03SubscriptionPlan>("pro");
  const [newType, setNewType] = useState("PRO_YEAR");
  const [newExpiresDate, setNewExpiresDate] = useState<string>(
    defaultFutureDateInputValue
  );
  const [newMaxUsers, setNewMaxUsers] = useState<number>(1);
  const [newAssignedEmail, setNewAssignedEmail] = useState("");
  const [assignEmailById, setAssignEmailById] = useState<Record<string, string>>(
    {}
  );

  const loadKeys = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listLicenseKeys({
          search: search.trim() || undefined,
          status: statusFilter !== "all" ? statusFilter : undefined,
          plan: planFilter !== "all" ? planFilter : undefined,
          sortDir: "desc",
          page: targetPage,
          pageSize: 20,
        });
        setData(res);
      } catch (err) {
        setError(extractErrorMessage(err));
        setData(null);
      } finally {
        setLoading(false);
      }
    },
    [listLicenseKeys, page, planFilter, search, statusFilter]
  );

  useEffect(() => {
    if (
      initialData !== null ||
      initialError !== null ||
      initialLoading !== undefined
    ) {
      return;
    }
    void loadKeys(page);
  }, [initialData, initialError, initialLoading, loadKeys, page]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageCommercial) return;
    setBusy(true);
    setError(null);
    setFeedbackBanner(null);
    setIssuedOnceCode(null);
    try {
      const isoExpires = new Date(`${newExpiresDate}T23:59:59.000Z`).toISOString();
      const created = await generateLicenseKey({
        plan: newPlan,
        type: newType.trim(),
        expiresAt: isoExpires,
        maxUsers: Number(newMaxUsers) || 1,
        assignedToEmail: newAssignedEmail.trim() || undefined,
      });
      setIssuedOnceCode(created.issuedCode);
      setFeedbackBanner(tAdmin(locale, "licenses.mutationSuccess"));
      setNewAssignedEmail("");
      await loadKeys(1);
      setPage(1);
      onLicenseMutated?.();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAction = async (
    row: Sa03ClientLicenseKeySummary,
    action: "assign" | "revoke" | "expire"
  ) => {
    if (!canManageCommercial) return;
    setBusy(true);
    setError(null);
    setFeedbackBanner(null);
    try {
      await performLicenseAction(row.id, {
        action,
        assignedToEmail:
          action === "assign" ? (assignEmailById[row.id] ?? "").trim() : undefined,
      });
      setFeedbackBanner(tAdmin(locale, "licenses.mutationSuccess"));
      await loadKeys(page);
      onLicenseMutated?.();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const items = data?.items ?? [];
  const hasRealData = Boolean(data && data.hasData && items.length > 0);

  return (
    <section
      data-testid="supabase-admin-section-license_keys"
      style={{
        padding: 18,
        borderRadius: 14,
        background: "rgba(15, 23, 42, 0.92)",
        border: "1px solid rgba(148, 163, 184, 0.24)",
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          marginBottom: 12,
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 900, color: "#F8FAFC" }}>
            {tAdmin(locale, "licenses.title")}
          </h2>
          <p style={{ margin: "4px 0 0", fontSize: 12, color: "#94A3B8" }}>
            {tAdmin(locale, "licenses.subtitle")}
          </p>
        </div>
        <button
          type="button"
          data-testid="sa03-licenses-refresh"
          onClick={() => void loadKeys(page)}
          disabled={loading}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "7px 12px",
            borderRadius: 8,
            border: "1px solid rgba(56, 189, 248, 0.45)",
            background: "rgba(2, 132, 199, 0.2)",
            color: "#7DD3FC",
            fontSize: 12,
            fontWeight: 800,
            cursor: loading ? "wait" : "pointer",
          }}
        >
          <RefreshCw size={13} />
          {loading
            ? tAdmin(locale, "common.refreshing")
            : tAdmin(locale, "common.refresh")}
        </button>
      </div>

      <div
        data-testid="sa03-licenses-schema-notice"
        style={{
          padding: "8px 12px",
          borderRadius: 8,
          background: "rgba(56, 189, 248, 0.08)",
          border: "1px solid rgba(56, 189, 248, 0.25)",
          color: "#93C5FD",
          fontSize: 11.5,
          marginBottom: 14,
        }}
      >
        {tAdmin(locale, "licenses.schemaNotice")}
      </div>

      {canManageCommercial ? (
        <form
          onSubmit={handleCreate}
          data-testid="sa03-licenses-create-form"
          style={{
            padding: 14,
            borderRadius: 10,
            background: "rgba(2, 6, 23, 0.65)",
            border: "1px solid rgba(148, 163, 184, 0.22)",
            marginBottom: 14,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12.5,
              fontWeight: 900,
              color: "#E2E8F0",
              marginBottom: 10,
            }}
          >
            <KeyRound size={14} color="#FBBF24" />
            <span>{tAdmin(locale, "licenses.createTitle")}</span>
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
              gap: 8,
              alignItems: "end",
            }}
          >
            <label style={{ fontSize: 11, color: "#94A3B8" }}>
              {tAdmin(locale, "licenses.createPlan")}
              <select
                value={newPlan}
                onChange={(e) =>
                  setNewPlan(e.target.value as Sa03SubscriptionPlan)
                }
                style={{
                  display: "block",
                  width: "100%",
                  marginTop: 4,
                  padding: "7px 8px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.28)",
                  background: "rgba(15, 23, 42, 0.9)",
                  color: "#F8FAFC",
                  fontSize: 12,
                }}
              >
                {SA03_SUBSCRIPTION_PLANS.map((pl) => (
                  <option key={pl} value={pl}>
                    {pl}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ fontSize: 11, color: "#94A3B8" }}>
              {tAdmin(locale, "licenses.createType")}
              <input
                type="text"
                value={newType}
                onChange={(e) => setNewType(e.target.value)}
                style={{
                  display: "block",
                  width: "100%",
                  marginTop: 4,
                  padding: "7px 8px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.28)",
                  background: "rgba(15, 23, 42, 0.9)",
                  color: "#F8FAFC",
                  fontSize: 12,
                  boxSizing: "border-box",
                }}
              />
            </label>

            <label style={{ fontSize: 11, color: "#94A3B8" }}>
              {tAdmin(locale, "licenses.createExpiresAt")}
              <input
                type="date"
                value={newExpiresDate}
                onChange={(e) => setNewExpiresDate(e.target.value)}
                style={{
                  display: "block",
                  width: "100%",
                  marginTop: 4,
                  padding: "7px 8px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.28)",
                  background: "rgba(15, 23, 42, 0.9)",
                  color: "#F8FAFC",
                  fontSize: 12,
                  boxSizing: "border-box",
                }}
              />
            </label>

            <label style={{ fontSize: 11, color: "#94A3B8" }}>
              {tAdmin(locale, "licenses.createMaxUsers")}
              <input
                type="number"
                min={1}
                max={1000}
                value={newMaxUsers}
                onChange={(e) => setNewMaxUsers(Number(e.target.value))}
                style={{
                  display: "block",
                  width: "100%",
                  marginTop: 4,
                  padding: "7px 8px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.28)",
                  background: "rgba(15, 23, 42, 0.9)",
                  color: "#F8FAFC",
                  fontSize: 12,
                  boxSizing: "border-box",
                }}
              />
            </label>

            <label style={{ fontSize: 11, color: "#94A3B8" }}>
              {tAdmin(locale, "licenses.createEmail")}
              <input
                type="email"
                value={newAssignedEmail}
                onChange={(e) => setNewAssignedEmail(e.target.value)}
                placeholder="client@company.com"
                style={{
                  display: "block",
                  width: "100%",
                  marginTop: 4,
                  padding: "7px 8px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.28)",
                  background: "rgba(15, 23, 42, 0.9)",
                  color: "#F8FAFC",
                  fontSize: 12,
                  boxSizing: "border-box",
                }}
              />
            </label>

            <button
              type="submit"
              disabled={busy}
              data-testid="sa03-licenses-create-submit"
              style={{
                padding: "8px 14px",
                borderRadius: 8,
                border: "1px solid rgba(16, 185, 129, 0.5)",
                background: "rgba(16, 185, 129, 0.2)",
                color: "#6EE7B7",
                fontSize: 12,
                fontWeight: 800,
                cursor: busy ? "wait" : "pointer",
              }}
            >
              {tAdmin(locale, "licenses.createSubmit")}
            </button>
          </div>
        </form>
      ) : null}

      {issuedOnceCode ? (
        <div
          data-testid="sa03-licenses-issued-once"
          style={{
            padding: "10px 12px",
            borderRadius: 8,
            background: "rgba(245, 158, 11, 0.14)",
            border: "1px solid rgba(245, 158, 11, 0.4)",
            color: "#FDE68A",
            fontSize: 12,
            marginBottom: 12,
          }}
        >
          <span>{tAdmin(locale, "licenses.issuedOnceBanner")} </span>
          <code style={{ fontWeight: 900, color: "#FEF3C7" }}>{issuedOnceCode}</code>
        </div>
      ) : null}

      {feedbackBanner ? (
        <div
          data-testid="sa03-licenses-success"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "9px 12px",
            borderRadius: 8,
            background: "rgba(16, 185, 129, 0.14)",
            border: "1px solid rgba(16, 185, 129, 0.4)",
            color: "#A7F3D0",
            fontSize: 12,
            marginBottom: 12,
          }}
        >
          <CheckCircle2 size={15} />
          <span>{feedbackBanner}</span>
        </div>
      ) : null}

      {/* Filters */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
          gap: 10,
          marginBottom: 14,
        }}
      >
        <div style={{ position: "relative" }}>
          <Search
            size={14}
            color="#94A3B8"
            style={{
              position: "absolute",
              left: 10,
              top: 10,
              pointerEvents: "none",
            }}
          />
          <input
            type="text"
            data-testid="sa03-licenses-search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={tAdmin(locale, "licenses.searchPlaceholder")}
            style={{
              width: "100%",
              padding: "8px 10px 8px 30px",
              borderRadius: 8,
              border: "1px solid rgba(148, 163, 184, 0.28)",
              background: "rgba(2, 6, 23, 0.7)",
              color: "#F8FAFC",
              fontSize: 12,
              boxSizing: "border-box",
            }}
          />
        </div>

        <select
          data-testid="sa03-licenses-status-filter"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.7)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        >
          <option value="all">
            {tAdmin(locale, "licenses.filterStatus")}: {tAdmin(locale, "common.all")}
          </option>
          {SA03_LICENSE_KEY_STATUSES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>

        <select
          data-testid="sa03-licenses-plan-filter"
          value={planFilter}
          onChange={(e) => {
            setPlanFilter(e.target.value);
            setPage(1);
          }}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.7)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        >
          <option value="all">
            {tAdmin(locale, "licenses.filterPlan")}: {tAdmin(locale, "common.all")}
          </option>
          {SA03_SUBSCRIPTION_PLANS.map((pl) => (
            <option key={pl} value={pl}>
              {pl}
            </option>
          ))}
        </select>
      </div>

      {loading ? (
        <div
          data-testid="sa03-licenses-loading"
          style={{
            padding: 24,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            color: "#94A3B8",
            fontSize: 13,
          }}
        >
          <Loader2 size={18} />
          <span>{tAdmin(locale, "licenses.loading")}</span>
        </div>
      ) : null}

      {!loading && error ? (
        <div
          data-testid="sa03-licenses-error"
          role="alert"
          style={{
            padding: 16,
            borderRadius: 10,
            background: "rgba(239, 68, 68, 0.14)",
            border: "1px solid rgba(239, 68, 68, 0.45)",
            color: "#FECACA",
            fontSize: 12.5,
            marginBottom: 12,
          }}
        >
          <div style={{ fontWeight: 900, marginBottom: 4 }}>
            {tAdmin(locale, "licenses.errorTitle")}
          </div>
          <div>{error}</div>
        </div>
      ) : null}

      {!loading && !error && !hasRealData ? (
        <div
          data-testid="sa03-licenses-empty"
          style={{
            padding: 24,
            borderRadius: 10,
            background: "rgba(2, 6, 23, 0.55)",
            border: "1px solid rgba(148, 163, 184, 0.2)",
            color: "#94A3B8",
            fontSize: 13,
            textAlign: "center",
          }}
        >
          {tAdmin(locale, "licenses.empty")}
        </div>
      ) : null}

      {!loading && !error && hasRealData ? (
        <>
          <div style={{ overflowX: "auto" }}>
            <table
              data-testid="sa03-licenses-table"
              style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}
            >
              <thead>
                <tr
                  style={{
                    textAlign: "left",
                    color: "#94A3B8",
                    borderBottom: "1px solid rgba(148, 163, 184, 0.22)",
                  }}
                >
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "licenses.colCode")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "licenses.colPlanType")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "licenses.colStatus")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "licenses.colAssigned")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "licenses.colActivated")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "licenses.colExpires")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "licenses.colActions")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => {
                  const isTerminal =
                    row.status === "revoked" || row.status === "expired";
                  return (
                    <tr
                      key={row.id}
                      data-testid={`sa03-license-row-${row.id}`}
                      style={{
                        borderBottom: "1px solid rgba(148, 163, 184, 0.12)",
                      }}
                    >
                      <td style={{ padding: "8px 6px", color: "#F8FAFC" }}>
                        <code style={{ fontWeight: 800 }}>{row.codeMasked}</code>
                        <div style={{ fontSize: 10, color: "#64748B" }}>
                          sha256:{row.codeHashPrefix}
                        </div>
                      </td>
                      <td style={{ padding: "8px 6px", color: "#CBD5E1" }}>
                        <strong>{row.plan}</strong> · {row.type}
                        <div style={{ fontSize: 10.5, color: "#64748B" }}>
                          max_users={row.maxUsers}
                        </div>
                      </td>
                      <td style={{ padding: "8px 6px" }}>
                        <span
                          style={{
                            padding: "2px 7px",
                            borderRadius: 6,
                            background:
                              row.status === "active"
                                ? "rgba(16, 185, 129, 0.16)"
                                : row.status === "revoked" ||
                                    row.status === "expired"
                                  ? "rgba(239, 68, 68, 0.16)"
                                  : "rgba(56, 189, 248, 0.16)",
                            color:
                              row.status === "active"
                                ? "#6EE7B7"
                                : row.status === "revoked" ||
                                    row.status === "expired"
                                  ? "#FCA5A5"
                                  : "#7DD3FC",
                            fontWeight: 800,
                            fontSize: 10.5,
                          }}
                        >
                          {row.status}
                        </span>
                      </td>
                      <td style={{ padding: "8px 6px", color: "#CBD5E1" }}>
                        {row.assignedToEmail || tAdmin(locale, "common.none")}
                      </td>
                      <td style={{ padding: "8px 6px", color: "#94A3B8" }}>
                        <div>
                          {row.activatedByEmail || tAdmin(locale, "common.none")}
                        </div>
                        {row.activatedAt ? (
                          <div style={{ fontSize: 10.5 }}>
                            {formatAdminDate(row.activatedAt, locale)}
                          </div>
                        ) : null}
                      </td>
                      <td style={{ padding: "8px 6px", color: "#94A3B8" }}>
                        {formatAdminDate(row.expiresAt, locale)}
                      </td>
                      <td style={{ padding: "8px 6px" }}>
                        {canManageCommercial && !isTerminal ? (
                          <div
                            style={{
                              display: "flex",
                              flexWrap: "wrap",
                              gap: 5,
                              alignItems: "center",
                            }}
                          >
                            {row.status === "generated" && !row.isExpiredAtNow ? (
                              <>
                                <input
                                  type="email"
                                  placeholder={tAdmin(
                                    locale,
                                    "licenses.assignEmailPrompt"
                                  )}
                                  value={assignEmailById[row.id] ?? ""}
                                  onChange={(e) =>
                                    setAssignEmailById((prev) => ({
                                      ...prev,
                                      [row.id]: e.target.value,
                                    }))
                                  }
                                  style={{
                                    padding: "3px 6px",
                                    borderRadius: 6,
                                    border: "1px solid rgba(148, 163, 184, 0.28)",
                                    background: "rgba(2, 6, 23, 0.7)",
                                    color: "#F8FAFC",
                                    fontSize: 10.5,
                                    width: 135,
                                  }}
                                />
                                <button
                                  type="button"
                                  disabled={busy}
                                  data-testid={`sa03-license-assign-${row.id}`}
                                  onClick={() => void handleAction(row, "assign")}
                                  style={{
                                    padding: "3px 8px",
                                    borderRadius: 6,
                                    border: "1px solid rgba(56, 189, 248, 0.45)",
                                    background: "rgba(2, 132, 199, 0.2)",
                                    color: "#7DD3FC",
                                    fontSize: 10.5,
                                    fontWeight: 700,
                                    cursor: "pointer",
                                  }}
                                >
                                  {tAdmin(locale, "licenses.assign")}
                                </button>
                              </>
                            ) : null}
                            <button
                              type="button"
                              disabled={busy}
                              data-testid={`sa03-license-expire-${row.id}`}
                              onClick={() => void handleAction(row, "expire")}
                              style={{
                                padding: "3px 8px",
                                borderRadius: 6,
                                border: "1px solid rgba(245, 158, 11, 0.45)",
                                background: "rgba(245, 158, 11, 0.16)",
                                color: "#FCD34D",
                                fontSize: 10.5,
                                fontWeight: 700,
                                cursor: "pointer",
                              }}
                            >
                              {tAdmin(locale, "licenses.expire")}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              data-testid={`sa03-license-revoke-${row.id}`}
                              onClick={() => void handleAction(row, "revoke")}
                              style={{
                                padding: "3px 8px",
                                borderRadius: 6,
                                border: "1px solid rgba(239, 68, 68, 0.45)",
                                background: "rgba(239, 68, 68, 0.16)",
                                color: "#FCA5A5",
                                fontSize: 10.5,
                                fontWeight: 700,
                                cursor: "pointer",
                              }}
                            >
                              {tAdmin(locale, "licenses.revoke")}
                            </button>
                          </div>
                        ) : (
                          <span style={{ fontSize: 11, color: "#64748B" }}>
                            {tAdmin(locale, "common.none")}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginTop: 12,
              fontSize: 11.5,
              color: "#94A3B8",
            }}
          >
            <span>
              {tAdmin(locale, "common.totalResults", { total: data!.total })} ·{" "}
              {tAdmin(locale, "common.pageOf", {
                page: data!.page,
                totalPages: data!.totalPages,
              })}
            </span>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                style={{
                  padding: "5px 10px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.25)",
                  background: "rgba(2, 6, 23, 0.65)",
                  color: "#E2E8F0",
                  cursor: page <= 1 ? "not-allowed" : "pointer",
                  opacity: page <= 1 ? 0.45 : 1,
                }}
              >
                {tAdmin(locale, "common.previous")}
              </button>
              <button
                type="button"
                disabled={page >= data!.totalPages}
                onClick={() => setPage((p) => p + 1)}
                style={{
                  padding: "5px 10px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.25)",
                  background: "rgba(2, 6, 23, 0.65)",
                  color: "#E2E8F0",
                  cursor: page >= data!.totalPages ? "not-allowed" : "pointer",
                  opacity: page >= data!.totalPages ? 0.45 : 1,
                }}
              >
                {tAdmin(locale, "common.next")}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
};
