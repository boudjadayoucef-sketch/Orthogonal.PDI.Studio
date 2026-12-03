import React, { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw, Search } from "lucide-react";
import {
  fetchSupabaseAdminConnectionLogs,
  type Sa02ClientConnectionLogsResponse,
  type Sa02ConnectionLogsQueryParams,
} from "../../lib/supabaseSuperAdminSa02Api";
import { PdiSupabaseAuthError } from "../../lib/supabaseAuth";
import { SA02_PROFILE_ROLES } from "./supabaseSuperAdminFoundation";
import {
  DEFAULT_SUPER_ADMIN_LOCALE,
  formatAdminDate,
  tAdmin,
  type SuperAdminLocale,
} from "./i18n";

export interface Sa02LoginJournalSectionProps {
  readonly locale?: SuperAdminLocale;
  readonly listConnectionLogs?: (
    params: Sa02ConnectionLogsQueryParams
  ) => Promise<Sa02ClientConnectionLogsResponse>;
  readonly initialData?: Sa02ClientConnectionLogsResponse | null;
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

export const Sa02LoginJournalSection: React.FC<Sa02LoginJournalSectionProps> = ({
  locale = DEFAULT_SUPER_ADMIN_LOCALE,
  listConnectionLogs = fetchSupabaseAdminConnectionLogs,
  initialData = null,
  initialError = null,
  initialLoading,
}) => {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);

  const [data, setData] = useState<Sa02ClientConnectionLogsResponse | null>(initialData);
  const [loading, setLoading] = useState<boolean>(
    initialLoading !== undefined ? initialLoading : initialData === null && initialError === null
  );
  const [error, setError] = useState<string | null>(initialError);

  const loadLogs = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listConnectionLogs({
          search: search.trim() || undefined,
          status: statusFilter || undefined,
          role: roleFilter || undefined,
          from: fromDate || undefined,
          to: toDate || undefined,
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
    [fromDate, listConnectionLogs, page, roleFilter, search, statusFilter, toDate]
  );

  useEffect(() => {
    if (initialData !== null || initialError !== null || initialLoading !== undefined) {
      return;
    }
    void loadLogs(page);
  }, [initialData, initialError, initialLoading, loadLogs, page]);

  const items = data?.items ?? [];

  return (
    <section
      data-testid="supabase-admin-section-login_journal"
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
            {tAdmin(locale, "loginJournal.title")}
          </h2>
          <p style={{ margin: "4px 0 0", fontSize: 12, color: "#94A3B8" }}>
            {tAdmin(locale, "loginJournal.subtitle")}
          </p>
        </div>
        <button
          type="button"
          data-testid="sa02-login-journal-refresh"
          onClick={() => void loadLogs(page)}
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
          {loading ? tAdmin(locale, "common.refreshing") : tAdmin(locale, "common.refresh")}
        </button>
      </div>

      <div
        data-testid="sa02-login-journal-schema-notice"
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
        {tAdmin(locale, "loginJournal.schemaNotice")}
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
            style={{ position: "absolute", left: 10, top: 10, pointerEvents: "none" }}
          />
          <input
            type="text"
            data-testid="sa02-login-journal-search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={tAdmin(locale, "loginJournal.searchPlaceholder")}
            style={{
              width: "100%",
              padding: "8px 10px 8px 30px",
              borderRadius: 8,
              border: "1px solid rgba(148, 163, 184, 0.28)",
              background: "rgba(2, 6, 23, 0.72)",
              color: "#F8FAFC",
              fontSize: 12,
            }}
          />
        </div>

        <select
          aria-label={tAdmin(locale, "loginJournal.filterStatus")}
          data-testid="sa02-login-journal-status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.72)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        >
          <option value="">
            {tAdmin(locale, "loginJournal.filterStatus")}: {tAdmin(locale, "common.all")}
          </option>
          <option value="success">{tAdmin(locale, "loginJournal.statusSuccess")}</option>
          <option value="failed">{tAdmin(locale, "loginJournal.statusFailed")}</option>
        </select>

        <select
          aria-label={tAdmin(locale, "loginJournal.filterRole")}
          data-testid="sa02-login-journal-role"
          value={roleFilter}
          onChange={(e) => {
            setRoleFilter(e.target.value);
            setPage(1);
          }}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.72)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        >
          <option value="">
            {tAdmin(locale, "loginJournal.filterRole")}: {tAdmin(locale, "common.all")}
          </option>
          {SA02_PROFILE_ROLES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>

        <input
          type="date"
          aria-label={tAdmin(locale, "loginJournal.filterFrom")}
          data-testid="sa02-login-journal-from"
          value={fromDate}
          onChange={(e) => {
            setFromDate(e.target.value);
            setPage(1);
          }}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.72)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        />

        <input
          type="date"
          aria-label={tAdmin(locale, "loginJournal.filterTo")}
          data-testid="sa02-login-journal-to"
          value={toDate}
          onChange={(e) => {
            setToDate(e.target.value);
            setPage(1);
          }}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.72)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        />
      </div>

      {loading ? (
        <div
          data-testid="sa02-login-journal-loading"
          role="status"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "24px 16px",
            color: "#94A3B8",
            fontSize: 13,
          }}
        >
          <Loader2 size={18} color="#38BDF8" />
          <span>{tAdmin(locale, "loginJournal.loading")}</span>
        </div>
      ) : error ? (
        <div
          data-testid="sa02-login-journal-error"
          role="alert"
          style={{
            padding: "16px 18px",
            borderRadius: 10,
            background: "rgba(239, 68, 68, 0.12)",
            border: "1px solid rgba(239, 68, 68, 0.4)",
            color: "#FCA5A5",
          }}
        >
          <div style={{ fontWeight: 900, fontSize: 13, marginBottom: 4 }}>
            {tAdmin(locale, "loginJournal.errorTitle")}
          </div>
          <div style={{ fontSize: 12, marginBottom: 10 }}>{error}</div>
          <button
            type="button"
            onClick={() => void loadLogs(page)}
            style={{
              padding: "6px 12px",
              borderRadius: 6,
              border: "1px solid rgba(248, 113, 113, 0.55)",
              background: "rgba(127, 29, 29, 0.35)",
              color: "#FEE2E2",
              fontSize: 12,
              fontWeight: 800,
              cursor: "pointer",
            }}
          >
            {tAdmin(locale, "common.retry")}
          </button>
        </div>
      ) : items.length === 0 ? (
        <div
          data-testid="sa02-login-journal-empty"
          style={{
            padding: "24px 16px",
            borderRadius: 10,
            background: "rgba(2, 6, 23, 0.55)",
            border: "1px solid rgba(148, 163, 184, 0.18)",
            color: "#94A3B8",
            fontSize: 13,
          }}
        >
          {tAdmin(locale, "loginJournal.empty")}
        </div>
      ) : (
        <>
          <div style={{ overflowX: "auto" }}>
            <table
              data-testid="sa02-login-journal-table"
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
                    {tAdmin(locale, "loginJournal.colOccurredAt")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "loginJournal.colUser")}</th>
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "loginJournal.colRole")}</th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "loginJournal.colStatus")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "loginJournal.colIp")}</th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "loginJournal.colDevice")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((log) => (
                  <tr
                    key={log.id}
                    style={{ borderBottom: "1px solid rgba(148, 163, 184, 0.12)" }}
                  >
                    <td style={{ padding: "9px 6px", color: "#CBD5E1" }}>
                      {formatAdminDate(log.occurredAt, locale)}
                    </td>
                    <td style={{ padding: "9px 6px", color: "#F8FAFC" }}>
                      <div style={{ fontWeight: 700 }}>{log.userEmail}</div>
                      {log.userName ? (
                        <div style={{ fontSize: 11, color: "#94A3B8" }}>{log.userName}</div>
                      ) : null}
                    </td>
                    <td style={{ padding: "9px 6px", color: "#CBD5E1" }}>
                      {log.userRole ?? tAdmin(locale, "common.none")} ·{" "}
                      {log.accountType ?? tAdmin(locale, "common.none")}
                    </td>
                    <td style={{ padding: "9px 6px" }}>
                      <span
                        style={{
                          padding: "2px 8px",
                          borderRadius: 6,
                          fontSize: 11,
                          fontWeight: 800,
                          color: log.status === "success" ? "#86EFAC" : "#FCA5A5",
                          background:
                            log.status === "success"
                              ? "rgba(16, 185, 129, 0.14)"
                              : "rgba(239, 68, 68, 0.14)",
                          border:
                            log.status === "success"
                              ? "1px solid rgba(16, 185, 129, 0.35)"
                              : "1px solid rgba(239, 68, 68, 0.35)",
                        }}
                      >
                        {log.status === "success"
                          ? tAdmin(locale, "loginJournal.statusSuccess")
                          : tAdmin(locale, "loginJournal.statusFailed")}
                      </span>
                    </td>
                    <td style={{ padding: "9px 6px", color: "#94A3B8" }}>
                      {log.ipAddress ?? tAdmin(locale, "common.none")}
                    </td>
                    <td style={{ padding: "9px 6px", color: "#94A3B8", maxWidth: 280 }}>
                      <div>{log.device ?? tAdmin(locale, "common.none")}</div>
                      {log.userAgent ? (
                        <div style={{ fontSize: 10.5, color: "#64748B" }}>{log.userAgent}</div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div
            data-testid="sa02-login-journal-pagination"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 10,
              marginTop: 14,
              fontSize: 12,
              color: "#94A3B8",
            }}
          >
            <span>
              {tAdmin(locale, "common.totalResults", { total: data?.total ?? items.length })} ·{" "}
              {tAdmin(locale, "common.pageOf", {
                page: data?.page ?? page,
                totalPages: Math.max(1, data?.totalPages ?? 1),
              })}
            </span>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                disabled={(data?.page ?? page) <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                style={{
                  padding: "5px 10px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.3)",
                  background: "rgba(2, 6, 23, 0.65)",
                  color: "#E2E8F0",
                  fontSize: 11.5,
                  cursor: (data?.page ?? page) <= 1 ? "not-allowed" : "pointer",
                  opacity: (data?.page ?? page) <= 1 ? 0.5 : 1,
                }}
              >
                {tAdmin(locale, "common.previous")}
              </button>
              <button
                type="button"
                disabled={(data?.page ?? page) >= (data?.totalPages ?? 1)}
                onClick={() => setPage((p) => p + 1)}
                style={{
                  padding: "5px 10px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.3)",
                  background: "rgba(2, 6, 23, 0.65)",
                  color: "#E2E8F0",
                  fontSize: 11.5,
                  cursor:
                    (data?.page ?? page) >= (data?.totalPages ?? 1)
                      ? "not-allowed"
                      : "pointer",
                  opacity: (data?.page ?? page) >= (data?.totalPages ?? 1) ? 0.5 : 1,
                }}
              >
                {tAdmin(locale, "common.next")}
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
};
