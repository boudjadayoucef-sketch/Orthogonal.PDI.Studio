import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Loader2, RefreshCw, Search, ShieldAlert } from "lucide-react";
import {
  fetchSa03Subscriptions,
  mutateSa03Subscription,
  type Sa03ClientSubscriptionSummary,
  type Sa03ClientSubscriptionsListResponse,
} from "../../lib/supabaseSuperAdminSa03Api";
import { PdiSupabaseAuthError } from "../../lib/supabaseAuth";
import {
  SA03_PAYMENT_PROVIDERS,
  SA03_SUBSCRIPTION_PLANS,
  SA03_SUBSCRIPTION_STATUSES,
  type Sa03SubscriptionPlan,
} from "./supabaseSuperAdminFoundation";
import {
  DEFAULT_SUPER_ADMIN_LOCALE,
  formatAdminDate,
  tAdmin,
  type SuperAdminLocale,
} from "./i18n";

export interface Sa03SubscriptionsSectionProps {
  readonly locale?: SuperAdminLocale;
  readonly canManageCommercial?: boolean;
  readonly listSubscriptions?: (params: {
    search?: string;
    status?: string;
    plan?: string;
    provider?: string;
    sortDir?: "asc" | "desc";
    page?: number;
    pageSize?: number;
  }) => Promise<Sa03ClientSubscriptionsListResponse>;
  readonly performSubscriptionAction?: (
    subscriptionId: string,
    payload: {
      action: "suspend" | "reactivate" | "cancel" | "expire" | "renew" | "change_plan";
      plan?: Sa03SubscriptionPlan;
      idempotencyKey?: string;
      reason?: string;
    }
  ) => Promise<{
    readonly subscription: Sa03ClientSubscriptionSummary;
    readonly auditRecorded: boolean;
    readonly idempotentReplay: boolean;
  }>;
  readonly onSubscriptionMutated?: () => void;
  readonly initialData?: Sa03ClientSubscriptionsListResponse | null;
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

function createBrowserIdempotencyKey(subscriptionId: string): string {
  const randomPart =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `renew_${subscriptionId.slice(0, 8)}_${randomPart}`;
}

export const Sa03SubscriptionsSection: React.FC<Sa03SubscriptionsSectionProps> = ({
  locale = DEFAULT_SUPER_ADMIN_LOCALE,
  canManageCommercial = true,
  listSubscriptions = fetchSa03Subscriptions,
  performSubscriptionAction = mutateSa03Subscription,
  onSubscriptionMutated,
  initialData = null,
  initialError = null,
  initialLoading,
}) => {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [planFilter, setPlanFilter] = useState("all");
  const [providerFilter, setProviderFilter] = useState("all");
  const [page, setPage] = useState(1);

  const [data, setData] = useState<Sa03ClientSubscriptionsListResponse | null>(
    initialData
  );
  const [loading, setLoading] = useState<boolean>(
    initialLoading !== undefined
      ? initialLoading
      : initialData === null && initialError === null
  );
  const [error, setError] = useState<string | null>(initialError);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);
  const [reasonNote, setReasonNote] = useState("");
  const [planSelectionById, setPlanSelectionById] = useState<
    Record<string, Sa03SubscriptionPlan>
  >({});

  const loadSubscriptions = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listSubscriptions({
          search: search.trim() || undefined,
          status: statusFilter !== "all" ? statusFilter : undefined,
          plan: planFilter !== "all" ? planFilter : undefined,
          provider: providerFilter !== "all" ? providerFilter : undefined,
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
    [listSubscriptions, page, planFilter, providerFilter, search, statusFilter]
  );

  useEffect(() => {
    if (
      initialData !== null ||
      initialError !== null ||
      initialLoading !== undefined
    ) {
      return;
    }
    void loadSubscriptions(page);
  }, [initialData, initialError, initialLoading, loadSubscriptions, page]);

  const handleAction = async (
    row: Sa03ClientSubscriptionSummary,
    action: "suspend" | "reactivate" | "cancel" | "expire" | "renew" | "change_plan"
  ) => {
    if (!canManageCommercial) return;
    setActionBusyId(row.id);
    setError(null);
    setFeedbackBanner(null);
    try {
      const result = await performSubscriptionAction(row.id, {
        action,
        plan:
          action === "change_plan"
            ? planSelectionById[row.id] ?? (row.plan as Sa03SubscriptionPlan)
            : undefined,
        idempotencyKey:
          action === "renew" ? createBrowserIdempotencyKey(row.id) : undefined,
        reason: reasonNote.trim() || undefined,
      });
      setFeedbackBanner(
        result.idempotentReplay
          ? tAdmin(locale, "subscriptions.idempotentReplay")
          : tAdmin(locale, "subscriptions.mutationSuccess")
      );
      await loadSubscriptions(page);
      onSubscriptionMutated?.();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setActionBusyId(null);
    }
  };

  const items = data?.items ?? [];
  const hasRealData = Boolean(data && data.hasData && items.length > 0);

  return (
    <section
      data-testid="supabase-admin-section-subscriptions"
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
            {tAdmin(locale, "subscriptions.title")}
          </h2>
          <p style={{ margin: "4px 0 0", fontSize: 12, color: "#94A3B8" }}>
            {tAdmin(locale, "subscriptions.subtitle")}
          </p>
        </div>
        <button
          type="button"
          data-testid="sa03-subscriptions-refresh"
          onClick={() => void loadSubscriptions(page)}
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
        data-testid="sa03-subscriptions-guard-notice"
        style={{
          display: "flex",
          alignItems: "flex-start",
          gap: 8,
          padding: "9px 12px",
          borderRadius: 8,
          background: "rgba(56, 189, 248, 0.08)",
          border: "1px solid rgba(56, 189, 248, 0.25)",
          color: "#93C5FD",
          fontSize: 11.5,
          marginBottom: 14,
        }}
      >
        <ShieldAlert size={15} style={{ flexShrink: 0, marginTop: 1 }} />
        <span>{tAdmin(locale, "subscriptions.guardNotice")}</span>
      </div>

      {/* Filters & Reason */}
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
            data-testid="sa03-subscriptions-search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={tAdmin(locale, "subscriptions.searchPlaceholder")}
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
          data-testid="sa03-subscriptions-status-filter"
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
            {tAdmin(locale, "subscriptions.filterStatus")}: {tAdmin(locale, "common.all")}
          </option>
          {SA03_SUBSCRIPTION_STATUSES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>

        <select
          data-testid="sa03-subscriptions-plan-filter"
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
            {tAdmin(locale, "subscriptions.filterPlan")}: {tAdmin(locale, "common.all")}
          </option>
          {SA03_SUBSCRIPTION_PLANS.map((pl) => (
            <option key={pl} value={pl}>
              {pl}
            </option>
          ))}
        </select>

        <select
          data-testid="sa03-subscriptions-provider-filter"
          value={providerFilter}
          onChange={(e) => {
            setProviderFilter(e.target.value);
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
            {tAdmin(locale, "subscriptions.filterProvider")}:{" "}
            {tAdmin(locale, "common.all")}
          </option>
          {[...SA03_PAYMENT_PROVIDERS, "license_key", "manual_admin"].map((prov) => (
            <option key={prov} value={prov}>
              {prov}
            </option>
          ))}
        </select>

        <input
          type="text"
          data-testid="sa03-subscriptions-reason"
          value={reasonNote}
          onChange={(e) => setReasonNote(e.target.value)}
          placeholder={tAdmin(locale, "subscriptions.reasonPlaceholder")}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.7)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        />
      </div>

      {feedbackBanner ? (
        <div
          data-testid="sa03-subscriptions-success"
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

      {loading ? (
        <div
          data-testid="sa03-subscriptions-loading"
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
          <span>{tAdmin(locale, "subscriptions.loading")}</span>
        </div>
      ) : null}

      {!loading && error ? (
        <div
          data-testid="sa03-subscriptions-error"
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
            {tAdmin(locale, "subscriptions.errorTitle")}
          </div>
          <div>{error}</div>
        </div>
      ) : null}

      {!loading && !error && !hasRealData ? (
        <div
          data-testid="sa03-subscriptions-empty"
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
          {tAdmin(locale, "subscriptions.empty")}
        </div>
      ) : null}

      {!loading && !error && hasRealData ? (
        <>
          <div style={{ overflowX: "auto" }}>
            <table
              data-testid="sa03-subscriptions-table"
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
                    {tAdmin(locale, "subscriptions.colSubscriber")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "subscriptions.colPlanCycle")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "subscriptions.colStatus")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "subscriptions.colPeriod")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "subscriptions.colEntitlement")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "subscriptions.colActions")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => {
                  const busy = actionBusyId === row.id;
                  const hasProof =
                    row.hasConfirmedPayment || row.hasActiveLicense;
                  const canReactivate =
                    canManageCommercial &&
                    row.allowedNextStatuses.includes("active") &&
                    !row.isPeriodExpired &&
                    hasProof;
                  const canSuspend =
                    canManageCommercial &&
                    row.allowedNextStatuses.includes("suspended");
                  const canCancel =
                    canManageCommercial &&
                    row.allowedNextStatuses.includes("canceled");
                  const canExpire =
                    canManageCommercial &&
                    row.allowedNextStatuses.includes("expired") &&
                    row.isPeriodExpired;
                  const canRenew =
                    canManageCommercial &&
                    row.billingCycle !== "lifetime" &&
                    ["active", "past_due", "expired"].includes(row.status) &&
                    hasProof;

                  return (
                    <tr
                      key={row.id}
                      data-testid={`sa03-subscription-row-${row.id}`}
                      style={{
                        borderBottom: "1px solid rgba(148, 163, 184, 0.12)",
                      }}
                    >
                      <td style={{ padding: "8px 6px", color: "#F8FAFC" }}>
                        <div style={{ fontWeight: 800 }}>
                          {row.userEmail || row.userId}
                        </div>
                        <div style={{ fontSize: 10.5, color: "#64748B" }}>
                          {row.userName || tAdmin(locale, "common.none")} ·{" "}
                          {row.userRole || "—"}
                        </div>
                      </td>
                      <td style={{ padding: "8px 6px", color: "#CBD5E1" }}>
                        <strong>{row.plan}</strong> · {row.billingCycle}
                        <div style={{ fontSize: 10.5, color: "#64748B" }}>
                          {row.provider || tAdmin(locale, "common.none")}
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
                                  : "rgba(245, 158, 11, 0.16)",
                            color:
                              row.status === "active"
                                ? "#6EE7B7"
                                : row.status === "revoked" ||
                                    row.status === "expired"
                                  ? "#FCA5A5"
                                  : "#FCD34D",
                            fontWeight: 800,
                            fontSize: 10.5,
                          }}
                        >
                          {row.status}
                        </span>
                      </td>
                      <td style={{ padding: "8px 6px", color: "#94A3B8" }}>
                        <div>
                          {formatAdminDate(row.currentPeriodStart, locale)} →{" "}
                          {formatAdminDate(row.currentPeriodEnd, locale)}
                        </div>
                        {row.isPeriodExpired ? (
                          <span style={{ fontSize: 10, color: "#FCA5A5" }}>
                            {tAdmin(locale, "subscriptions.periodExpiredBadge")}
                          </span>
                        ) : null}
                      </td>
                      <td style={{ padding: "8px 6px" }}>
                        <span
                          style={{
                            fontSize: 11,
                            color: hasProof ? "#6EE7B7" : "#FCD34D",
                            fontWeight: 700,
                          }}
                        >
                          {hasProof
                            ? tAdmin(locale, "subscriptions.entitlementConfirmed")
                            : tAdmin(locale, "subscriptions.entitlementMissing")}
                        </span>
                      </td>
                      <td style={{ padding: "8px 6px" }}>
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 5,
                            alignItems: "center",
                          }}
                        >
                          {canReactivate ? (
                            <button
                              type="button"
                              disabled={busy}
                              data-testid={`sa03-sub-reactivate-${row.id}`}
                              onClick={() => void handleAction(row, "reactivate")}
                              style={{
                                padding: "3px 8px",
                                borderRadius: 6,
                                border: "1px solid rgba(16, 185, 129, 0.45)",
                                background: "rgba(16, 185, 129, 0.16)",
                                color: "#6EE7B7",
                                fontSize: 10.5,
                                fontWeight: 700,
                                cursor: "pointer",
                              }}
                            >
                              {tAdmin(locale, "subscriptions.reactivate")}
                            </button>
                          ) : null}
                          {canSuspend ? (
                            <button
                              type="button"
                              disabled={busy}
                              data-testid={`sa03-sub-suspend-${row.id}`}
                              onClick={() => void handleAction(row, "suspend")}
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
                              {tAdmin(locale, "subscriptions.suspend")}
                            </button>
                          ) : null}
                          {canCancel ? (
                            <button
                              type="button"
                              disabled={busy}
                              data-testid={`sa03-sub-cancel-${row.id}`}
                              onClick={() => void handleAction(row, "cancel")}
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
                              {tAdmin(locale, "subscriptions.cancel")}
                            </button>
                          ) : null}
                          {canExpire ? (
                            <button
                              type="button"
                              disabled={busy}
                              data-testid={`sa03-sub-expire-${row.id}`}
                              onClick={() => void handleAction(row, "expire")}
                              style={{
                                padding: "3px 8px",
                                borderRadius: 6,
                                border: "1px solid rgba(148, 163, 184, 0.35)",
                                background: "rgba(148, 163, 184, 0.16)",
                                color: "#CBD5E1",
                                fontSize: 10.5,
                                fontWeight: 700,
                                cursor: "pointer",
                              }}
                            >
                              {tAdmin(locale, "subscriptions.expire")}
                            </button>
                          ) : null}
                          {canRenew ? (
                            <button
                              type="button"
                              disabled={busy}
                              data-testid={`sa03-sub-renew-${row.id}`}
                              onClick={() => void handleAction(row, "renew")}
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
                              {tAdmin(locale, "subscriptions.renew")}
                            </button>
                          ) : null}
                          {canManageCommercial &&
                          row.status !== "revoked" &&
                          row.status !== "expired" ? (
                            <>
                              <select
                                value={
                                  planSelectionById[row.id] ??
                                  (row.plan as Sa03SubscriptionPlan)
                                }
                                onChange={(e) =>
                                  setPlanSelectionById((prev) => ({
                                    ...prev,
                                    [row.id]: e.target.value as Sa03SubscriptionPlan,
                                  }))
                                }
                                style={{
                                  padding: "2px 6px",
                                  borderRadius: 6,
                                  border: "1px solid rgba(148, 163, 184, 0.25)",
                                  background: "rgba(2, 6, 23, 0.7)",
                                  color: "#E2E8F0",
                                  fontSize: 10.5,
                                }}
                              >
                                {SA03_SUBSCRIPTION_PLANS.map((pl) => (
                                  <option key={pl} value={pl}>
                                    {pl}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                disabled={
                                  busy ||
                                  (planSelectionById[row.id] ?? row.plan) === row.plan
                                }
                                onClick={() => void handleAction(row, "change_plan")}
                                style={{
                                  padding: "3px 8px",
                                  borderRadius: 6,
                                  border: "1px solid rgba(168, 85, 247, 0.45)",
                                  background: "rgba(168, 85, 247, 0.16)",
                                  color: "#E9D5FF",
                                  fontSize: 10.5,
                                  fontWeight: 700,
                                  cursor: "pointer",
                                }}
                              >
                                {tAdmin(locale, "subscriptions.changePlan")}
                              </button>
                            </>
                          ) : null}
                        </div>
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
