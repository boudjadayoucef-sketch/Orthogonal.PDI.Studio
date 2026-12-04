import React, { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw, Search, ShieldAlert } from "lucide-react";
import {
  fetchSa03PaymentDetail,
  fetchSa03Payments,
  type Sa03ClientPaymentDetailResponse,
  type Sa03ClientPaymentsListResponse,
} from "../../lib/supabaseSuperAdminSa03Api";
import { PdiSupabaseAuthError } from "../../lib/supabaseAuth";
import {
  SA03_CURRENCIES,
  SA03_PAYMENT_PROVIDERS,
  SA03_PAYMENT_STATUSES,
} from "./supabaseSuperAdminFoundation";
import {
  DEFAULT_SUPER_ADMIN_LOCALE,
  formatAdminDate,
  tAdmin,
  type SuperAdminLocale,
} from "./i18n";

export interface Sa03PaymentsSectionProps {
  readonly locale?: SuperAdminLocale;
  readonly listPayments?: (params: {
    search?: string;
    status?: string;
    provider?: string;
    currency?: string;
    sortDir?: "asc" | "desc";
    page?: number;
    pageSize?: number;
  }) => Promise<Sa03ClientPaymentsListResponse>;
  readonly getPaymentDetail?: (
    paymentId: string
  ) => Promise<Sa03ClientPaymentDetailResponse>;
  readonly initialData?: Sa03ClientPaymentsListResponse | null;
  readonly initialDetail?: Sa03ClientPaymentDetailResponse | null;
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

function paymentStatusStyle(status: string): { bg: string; color: string } {
  switch (status) {
    case "completed":
      return { bg: "rgba(16, 185, 129, 0.16)", color: "#6EE7B7" };
    case "pending":
      return { bg: "rgba(245, 158, 11, 0.16)", color: "#FCD34D" };
    case "failed":
    case "refunded":
      return { bg: "rgba(239, 68, 68, 0.16)", color: "#FCA5A5" };
    default:
      return { bg: "rgba(148, 163, 184, 0.16)", color: "#CBD5E1" };
  }
}

export const Sa03PaymentsSection: React.FC<Sa03PaymentsSectionProps> = ({
  locale = DEFAULT_SUPER_ADMIN_LOCALE,
  listPayments = fetchSa03Payments,
  getPaymentDetail = fetchSa03PaymentDetail,
  initialData = null,
  initialDetail = null,
  initialError = null,
  initialLoading,
}) => {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [providerFilter, setProviderFilter] = useState("all");
  const [currencyFilter, setCurrencyFilter] = useState("all");
  const [page, setPage] = useState(1);

  const [data, setData] = useState<Sa03ClientPaymentsListResponse | null>(
    initialData
  );
  const [loading, setLoading] = useState<boolean>(
    initialLoading !== undefined
      ? initialLoading
      : initialData === null && initialError === null
  );
  const [error, setError] = useState<string | null>(initialError);

  const [detail, setDetail] = useState<Sa03ClientPaymentDetailResponse | null>(
    initialDetail
  );
  const [detailLoading, setDetailLoading] = useState(false);

  const loadPayments = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listPayments({
          search: search.trim() || undefined,
          status: statusFilter !== "all" ? statusFilter : undefined,
          provider: providerFilter !== "all" ? providerFilter : undefined,
          currency: currencyFilter !== "all" ? currencyFilter : undefined,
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
    [currencyFilter, listPayments, page, providerFilter, search, statusFilter]
  );

  useEffect(() => {
    if (
      initialData !== null ||
      initialError !== null ||
      initialLoading !== undefined
    ) {
      return;
    }
    void loadPayments(page);
  }, [initialData, initialError, initialLoading, loadPayments, page]);

  const openPaymentDetail = async (paymentId: string) => {
    setDetailLoading(true);
    try {
      const res = await getPaymentDetail(paymentId);
      setDetail(res);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setDetailLoading(false);
    }
  };

  const items = data?.items ?? [];
  const hasRealData = Boolean(
    data && data.hasData && items.length > 0 && data.aggregations
  );

  return (
    <section
      data-testid="supabase-admin-section-payments"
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
            {tAdmin(locale, "payments.title")}
          </h2>
          <p style={{ margin: "4px 0 0", fontSize: 12, color: "#94A3B8" }}>
            {tAdmin(locale, "payments.subtitle")}
          </p>
        </div>
        <button
          type="button"
          data-testid="sa03-payments-refresh"
          onClick={() => void loadPayments(page)}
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

      {/* Explicit unavailable-operations notice (no fake refund / no manual browser confirm) */}
      <div
        data-testid="sa03-payments-unavailable-notice"
        style={{
          display: "flex",
          alignItems: "flex-start",
          gap: 8,
          padding: "9px 12px",
          borderRadius: 8,
          background: "rgba(245, 158, 11, 0.08)",
          border: "1px solid rgba(245, 158, 11, 0.28)",
          color: "#FDE68A",
          fontSize: 11.5,
          marginBottom: 10,
        }}
      >
        <ShieldAlert size={15} style={{ flexShrink: 0, marginTop: 1 }} />
        <span>{tAdmin(locale, "payments.unavailableNotice")}</span>
      </div>

      <div
        data-testid="sa03-payments-schema-notice"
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
        {tAdmin(locale, "payments.schemaNotice")}
      </div>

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
            data-testid="sa03-payments-search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={tAdmin(locale, "payments.searchPlaceholder")}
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
          data-testid="sa03-payments-status-filter"
          aria-label={tAdmin(locale, "payments.filterStatus")}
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
            {tAdmin(locale, "payments.filterStatus")}: {tAdmin(locale, "common.all")}
          </option>
          {SA03_PAYMENT_STATUSES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>

        <select
          data-testid="sa03-payments-provider-filter"
          aria-label={tAdmin(locale, "payments.filterProvider")}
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
            {tAdmin(locale, "payments.filterProvider")}: {tAdmin(locale, "common.all")}
          </option>
          {SA03_PAYMENT_PROVIDERS.map((prov) => (
            <option key={prov} value={prov}>
              {prov}
            </option>
          ))}
        </select>

        <select
          data-testid="sa03-payments-currency-filter"
          aria-label={tAdmin(locale, "payments.filterCurrency")}
          value={currencyFilter}
          onChange={(e) => {
            setCurrencyFilter(e.target.value);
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
            {tAdmin(locale, "payments.filterCurrency")}: {tAdmin(locale, "common.all")}
          </option>
          {SA03_CURRENCIES.map((cur) => (
            <option key={cur} value={cur}>
              {cur}
            </option>
          ))}
        </select>
      </div>

      {/* Loading */}
      {loading ? (
        <div
          data-testid="sa03-payments-loading"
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
          <span>{tAdmin(locale, "payments.loading")}</span>
        </div>
      ) : null}

      {/* Error */}
      {!loading && error ? (
        <div
          data-testid="sa03-payments-error"
          role="alert"
          style={{
            padding: 16,
            borderRadius: 10,
            background: "rgba(239, 68, 68, 0.14)",
            border: "1px solid rgba(239, 68, 68, 0.45)",
            color: "#FECACA",
            fontSize: 12.5,
          }}
        >
          <div style={{ fontWeight: 900, marginBottom: 4 }}>
            {tAdmin(locale, "payments.errorTitle")}
          </div>
          <div>{error}</div>
        </div>
      ) : null}

      {/* Empty state — zero fake KPIs */}
      {!loading && !error && !hasRealData ? (
        <div
          data-testid="sa03-payments-empty"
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
          {tAdmin(locale, "payments.empty")}
        </div>
      ) : null}

      {/* Real aggregations + table */}
      {!loading && !error && hasRealData && data?.aggregations ? (
        <>
          <div
            data-testid="sa03-payments-kpis"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
              gap: 10,
              marginBottom: 14,
            }}
          >
            {[
              {
                label: tAdmin(locale, "payments.kpiTotal"),
                val: String(data.aggregations.totalPayments),
                color: "#7DD3FC",
              },
              {
                label: tAdmin(locale, "payments.kpiCompleted"),
                val: String(data.aggregations.completedCount),
                color: "#6EE7B7",
              },
              {
                label: tAdmin(locale, "payments.kpiPending"),
                val: String(data.aggregations.pendingCount),
                color: "#FCD34D",
              },
              {
                label: tAdmin(locale, "payments.kpiFailedRefunded"),
                val: String(
                  data.aggregations.failedCount + data.aggregations.refundedCount
                ),
                color: "#FCA5A5",
              },
            ].map((kpi) => (
              <div
                key={kpi.label}
                style={{
                  padding: "10px 12px",
                  borderRadius: 10,
                  background: "rgba(2, 6, 23, 0.65)",
                  border: "1px solid rgba(148, 163, 184, 0.2)",
                }}
              >
                <div style={{ fontSize: 11, color: "#94A3B8", fontWeight: 700 }}>
                  {kpi.label}
                </div>
                <div
                  style={{
                    fontSize: 20,
                    fontWeight: 900,
                    color: kpi.color,
                    marginTop: 2,
                  }}
                >
                  {kpi.val}
                </div>
              </div>
            ))}
          </div>

          {data.aggregations.totalsByCurrency.length > 0 ? (
            <div
              data-testid="sa03-payments-currency-totals"
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 8,
                marginBottom: 14,
              }}
            >
              {data.aggregations.totalsByCurrency.map((bucket) => (
                <div
                  key={bucket.currency}
                  style={{
                    padding: "6px 10px",
                    borderRadius: 8,
                    background: "rgba(2, 6, 23, 0.55)",
                    border: "1px solid rgba(148, 163, 184, 0.2)",
                    fontSize: 11.5,
                    color: "#E2E8F0",
                  }}
                >
                  <strong>{bucket.currency}</strong> · {bucket.completedAmount}{" "}
                  ({tAdmin(locale, "payments.kpiCompleted")}) /{" "}
                  {bucket.pendingAmount} ({tAdmin(locale, "payments.kpiPending")})
                </div>
              ))}
            </div>
          ) : null}

          <div style={{ overflowX: "auto" }}>
            <table
              data-testid="sa03-payments-table"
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
                    {tAdmin(locale, "payments.colOrder")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "payments.colCustomer")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "payments.colPlanAmount")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "payments.colProvider")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "payments.colStatus")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "payments.colAssociation")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "payments.colCreatedAt")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "payments.colActions")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => {
                  const stStyle = paymentStatusStyle(row.status);
                  return (
                    <tr
                      key={row.id}
                      data-testid={`sa03-payment-row-${row.id}`}
                      style={{
                        borderBottom: "1px solid rgba(148, 163, 184, 0.12)",
                      }}
                    >
                      <td style={{ padding: "8px 6px", color: "#E2E8F0" }}>
                        <div style={{ fontWeight: 800 }}>{row.orderId}</div>
                        <div style={{ fontSize: 10.5, color: "#64748B" }}>
                          {row.providerTransactionId || tAdmin(locale, "common.none")}
                        </div>
                      </td>
                      <td style={{ padding: "8px 6px", color: "#CBD5E1" }}>
                        <div style={{ fontWeight: 700 }}>{row.userEmail}</div>
                        <div style={{ fontSize: 10.5, color: "#64748B" }}>
                          {row.userName || row.company || tAdmin(locale, "common.none")}
                        </div>
                      </td>
                      <td style={{ padding: "8px 6px", color: "#F8FAFC" }}>
                        <strong>
                          {row.amount} {row.currency}
                        </strong>
                        <div style={{ fontSize: 10.5, color: "#94A3B8" }}>
                          {row.plan} · {row.billingCycle}
                        </div>
                      </td>
                      <td style={{ padding: "8px 6px", color: "#CBD5E1" }}>
                        {row.provider}
                      </td>
                      <td style={{ padding: "8px 6px" }}>
                        <span
                          style={{
                            padding: "2px 7px",
                            borderRadius: 6,
                            background: stStyle.bg,
                            color: stStyle.color,
                            fontWeight: 800,
                            fontSize: 10.5,
                          }}
                        >
                          {row.status}
                        </span>
                      </td>
                      <td style={{ padding: "8px 6px", color: "#94A3B8" }}>
                        {row.associationStatus}
                      </td>
                      <td style={{ padding: "8px 6px", color: "#94A3B8" }}>
                        {formatAdminDate(row.createdAt, locale)}
                      </td>
                      <td style={{ padding: "8px 6px" }}>
                        <button
                          type="button"
                          data-testid={`sa03-payment-inspect-${row.id}`}
                          onClick={() => void openPaymentDetail(row.id)}
                          disabled={detailLoading}
                          style={{
                            padding: "4px 9px",
                            borderRadius: 6,
                            border: "1px solid rgba(56, 189, 248, 0.35)",
                            background: "rgba(2, 132, 199, 0.16)",
                            color: "#7DD3FC",
                            fontSize: 11,
                            fontWeight: 700,
                            cursor: "pointer",
                          }}
                        >
                          {tAdmin(locale, "payments.inspect")}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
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
              {tAdmin(locale, "common.totalResults", { total: data.total })} ·{" "}
              {tAdmin(locale, "common.pageOf", {
                page: data.page,
                totalPages: data.totalPages,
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
                disabled={page >= data.totalPages}
                onClick={() => setPage((p) => p + 1)}
                style={{
                  padding: "5px 10px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.25)",
                  background: "rgba(2, 6, 23, 0.65)",
                  color: "#E2E8F0",
                  cursor: page >= data.totalPages ? "not-allowed" : "pointer",
                  opacity: page >= data.totalPages ? 0.45 : 1,
                }}
              >
                {tAdmin(locale, "common.next")}
              </button>
            </div>
          </div>
        </>
      ) : null}

      {/* Payment Detail Drawer / Card */}
      {detail ? (
        <div
          data-testid="sa03-payment-detail"
          style={{
            marginTop: 16,
            padding: 16,
            borderRadius: 12,
            background: "rgba(2, 6, 23, 0.8)",
            border: "1px solid rgba(56, 189, 248, 0.35)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 10,
            }}
          >
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 900, color: "#F8FAFC" }}>
              {tAdmin(locale, "payments.detailTitle")} · {detail.payment.orderId}
            </h3>
            <button
              type="button"
              onClick={() => setDetail(null)}
              style={{
                padding: "4px 10px",
                borderRadius: 6,
                border: "1px solid rgba(148, 163, 184, 0.3)",
                background: "transparent",
                color: "#CBD5E1",
                fontSize: 11,
                cursor: "pointer",
              }}
            >
              {tAdmin(locale, "common.close")}
            </button>
          </div>

          {detail.subscription ? (
            <div style={{ fontSize: 12, color: "#CBD5E1", marginBottom: 10 }}>
              <strong>{tAdmin(locale, "payments.detailSubscription")}:</strong>{" "}
              {detail.subscription.plan} / {detail.subscription.billingCycle} (
              {detail.subscription.status})
            </div>
          ) : null}

          <div style={{ fontSize: 12, fontWeight: 800, color: "#7DD3FC", marginBottom: 6 }}>
            {tAdmin(locale, "payments.detailWebhooks")}
          </div>
          {detail.webhookEvents.length === 0 ? (
            <div style={{ fontSize: 11.5, color: "#94A3B8" }}>
              {tAdmin(locale, "payments.detailNoWebhooks")}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {detail.webhookEvents.map((evt) => (
                <div
                  key={evt.documentId}
                  style={{
                    padding: "8px 10px",
                    borderRadius: 8,
                    background: "rgba(15, 23, 42, 0.85)",
                    border: "1px solid rgba(148, 163, 184, 0.2)",
                    fontSize: 11.5,
                    color: "#CBD5E1",
                  }}
                >
                  <strong>{evt.eventType}</strong> ({evt.eventId}) · {evt.status} ·{" "}
                  attempts={evt.attemptCount}
                  {evt.lastErrorCode ? ` · err=${evt.lastErrorCode}` : ""}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
};
