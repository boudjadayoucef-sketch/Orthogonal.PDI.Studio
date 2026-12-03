import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Shield,
} from "lucide-react";
import {
  fetchSupabaseAdminUserDetail,
  fetchSupabaseAdminUsers,
  updateSupabaseAdminUserRole,
  updateSupabaseAdminUserStatus,
  type Sa02ClientUserAccount,
  type Sa02ClientUserDetailResponse,
  type Sa02ClientUsersListResponse,
  type Sa02UsersQueryParams,
} from "../../lib/supabaseSuperAdminSa02Api";
import { PdiSupabaseAuthError } from "../../lib/supabaseAuth";
import {
  SA02_MUTABLE_PROFILE_ROLES,
  SA02_PROFILE_ROLES,
  SA02_PROFILE_STATUSES,
  type Sa02MutableProfileRole,
  type Sa02ProfileStatus,
} from "./supabaseSuperAdminFoundation";
import {
  DEFAULT_SUPER_ADMIN_LOCALE,
  formatAdminDate,
  tAdmin,
  type SuperAdminLocale,
} from "./i18n";

export interface Sa02UsersSectionApi {
  readonly listUsers: (
    params: Sa02UsersQueryParams
  ) => Promise<Sa02ClientUsersListResponse>;
  readonly getUserDetail: (userId: string) => Promise<Sa02ClientUserDetailResponse>;
  readonly updateUserStatus: (
    userId: string,
    payload: { readonly status: Sa02ProfileStatus; readonly reason?: string }
  ) => Promise<{ readonly user: Sa02ClientUserAccount }>;
  readonly updateUserRole: (
    userId: string,
    payload: { readonly role: Sa02MutableProfileRole; readonly reason?: string }
  ) => Promise<{ readonly user: Sa02ClientUserAccount }>;
}

const DEFAULT_API: Sa02UsersSectionApi = {
  listUsers: (params) => fetchSupabaseAdminUsers(params),
  getUserDetail: (userId) => fetchSupabaseAdminUserDetail(userId),
  updateUserStatus: (userId, payload) => updateSupabaseAdminUserStatus(userId, payload),
  updateUserRole: (userId, payload) => updateSupabaseAdminUserRole(userId, payload),
};

export interface Sa02UsersAccountsSectionProps {
  readonly locale?: SuperAdminLocale;
  readonly canManageAccounts?: boolean;
  readonly api?: Sa02UsersSectionApi;
  readonly initialData?: Sa02ClientUsersListResponse | null;
  readonly initialError?: string | null;
  readonly initialLoading?: boolean;
  readonly initialDetail?: Sa02ClientUserDetailResponse | null;
  readonly onAccountMutated?: () => void;
}

type PendingMutationAction =
  | {
      readonly kind: "status";
      readonly user: Sa02ClientUserAccount;
      readonly nextStatus: Sa02ProfileStatus;
    }
  | {
      readonly kind: "role";
      readonly user: Sa02ClientUserAccount;
      readonly nextRole: Sa02MutableProfileRole;
    };

function extractErrorMessage(err: unknown): string {
  if (err instanceof PdiSupabaseAuthError) {
    return `${err.message} (${err.code})`;
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return "Unexpected error";
}

function getStatusBadgeStyle(status: Sa02ProfileStatus): React.CSSProperties {
  switch (status) {
    case "active":
      return {
        color: "#86EFAC",
        background: "rgba(16, 185, 129, 0.14)",
        border: "1px solid rgba(16, 185, 129, 0.35)",
      };
    case "suspended":
      return {
        color: "#FDE68A",
        background: "rgba(245, 158, 11, 0.14)",
        border: "1px solid rgba(245, 158, 11, 0.35)",
      };
    case "pending_activation":
      return {
        color: "#7DD3FC",
        background: "rgba(56, 189, 248, 0.14)",
        border: "1px solid rgba(56, 189, 248, 0.35)",
      };
    case "disabled":
    case "revoked":
      return {
        color: "#FCA5A5",
        background: "rgba(239, 68, 68, 0.14)",
        border: "1px solid rgba(239, 68, 68, 0.35)",
      };
  }
}

export const Sa02UsersAccountsSection: React.FC<Sa02UsersAccountsSectionProps> = ({
  locale = DEFAULT_SUPER_ADMIN_LOCALE,
  canManageAccounts = false,
  api = DEFAULT_API,
  initialData = null,
  initialError = null,
  initialLoading,
  initialDetail = null,
  onAccountMutated,
}) => {
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [sortBy, setSortBy] = useState("created_at");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);

  const [data, setData] = useState<Sa02ClientUsersListResponse | null>(initialData);
  const [loading, setLoading] = useState<boolean>(
    initialLoading !== undefined ? initialLoading : initialData === null && initialError === null
  );
  const [error, setError] = useState<string | null>(initialError);

  const [detail, setDetail] = useState<Sa02ClientUserDetailResponse | null>(initialDetail);
  const [detailLoading, setDetailLoading] = useState(false);

  const [pendingAction, setPendingAction] = useState<PendingMutationAction | null>(null);
  const [reason, setReason] = useState("");
  const [mutating, setMutating] = useState(false);
  const [mutationBanner, setMutationBanner] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [roleDrafts, setRoleDrafts] = useState<Record<string, Sa02MutableProfileRole>>({});

  const loadUsers = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.listUsers({
          search: search.trim() || undefined,
          role: roleFilter || undefined,
          status: statusFilter || undefined,
          sortBy,
          sortDir,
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
    [api, page, roleFilter, search, sortBy, sortDir, statusFilter]
  );

  useEffect(() => {
    if (initialData !== null || initialError !== null || initialLoading !== undefined) {
      return;
    }
    void loadUsers(page);
  }, [initialData, initialError, initialLoading, loadUsers, page]);

  const handleOpenDetail = async (userId: string) => {
    setDetailLoading(true);
    setMutationError(null);
    try {
      const res = await api.getUserDetail(userId);
      setDetail(res);
    } catch (err) {
      setMutationError(extractErrorMessage(err));
    } finally {
      setDetailLoading(false);
    }
  };

  const handleConfirmMutation = async () => {
    if (!pendingAction) return;
    setMutating(true);
    setMutationError(null);
    setMutationBanner(null);
    try {
      if (pendingAction.kind === "status") {
        await api.updateUserStatus(pendingAction.user.id, {
          status: pendingAction.nextStatus,
          reason: reason.trim() || undefined,
        });
      } else {
        await api.updateUserRole(pendingAction.user.id, {
          role: pendingAction.nextRole,
          reason: reason.trim() || undefined,
        });
      }
      setMutationBanner(tAdmin(locale, "users.mutationSuccess"));
      setPendingAction(null);
      setReason("");
      await loadUsers(page);
      if (detail && detail.user.id === pendingAction.user.id) {
        await handleOpenDetail(pendingAction.user.id);
      }
      onAccountMutated?.();
    } catch (err) {
      setMutationError(extractErrorMessage(err));
    } finally {
      setMutating(false);
    }
  };

  const items = data?.items ?? [];

  return (
    <section
      data-testid="supabase-admin-section-users_accounts"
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
          marginBottom: 14,
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 900, color: "#F8FAFC" }}>
            {tAdmin(locale, "users.title")}
          </h2>
          <p style={{ margin: "4px 0 0", fontSize: 12, color: "#94A3B8" }}>
            {tAdmin(locale, "users.subtitle")}
          </p>
        </div>
        <button
          type="button"
          data-testid="sa02-users-refresh"
          onClick={() => void loadUsers(page)}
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

      {/* Filters & Sorting */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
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
            data-testid="sa02-users-search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={tAdmin(locale, "users.searchPlaceholder")}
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
          aria-label={tAdmin(locale, "users.filterRole")}
          data-testid="sa02-users-filter-role"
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
            {tAdmin(locale, "users.filterRole")}: {tAdmin(locale, "common.all")}
          </option>
          {SA02_PROFILE_ROLES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>

        <select
          aria-label={tAdmin(locale, "users.filterStatus")}
          data-testid="sa02-users-filter-status"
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
            {tAdmin(locale, "users.filterStatus")}: {tAdmin(locale, "common.all")}
          </option>
          {SA02_PROFILE_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        <select
          aria-label={tAdmin(locale, "users.sortBy")}
          data-testid="sa02-users-sort-by"
          value={sortBy}
          onChange={(e) => {
            setSortBy(e.target.value);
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
          <option value="created_at">{tAdmin(locale, "users.sortCreatedAt")}</option>
          <option value="last_login_at">{tAdmin(locale, "users.sortLastLogin")}</option>
          <option value="email">{tAdmin(locale, "users.sortEmail")}</option>
          <option value="name">{tAdmin(locale, "users.sortName")}</option>
        </select>

        <select
          aria-label="Sort direction"
          data-testid="sa02-users-sort-dir"
          value={sortDir}
          onChange={(e) => {
            setSortDir(e.target.value === "asc" ? "asc" : "desc");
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
          <option value="desc">{tAdmin(locale, "users.sortDirDesc")}</option>
          <option value="asc">{tAdmin(locale, "users.sortDirAsc")}</option>
        </select>
      </div>

      {/* Feedback banners */}
      {mutationBanner ? (
        <div
          data-testid="sa02-users-mutation-success"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "10px 12px",
            borderRadius: 8,
            background: "rgba(16, 185, 129, 0.14)",
            border: "1px solid rgba(16, 185, 129, 0.4)",
            color: "#A7F3D0",
            fontSize: 12,
            marginBottom: 12,
          }}
        >
          <CheckCircle2 size={15} />
          <span>{mutationBanner}</span>
        </div>
      ) : null}

      {mutationError ? (
        <div
          data-testid="sa02-users-mutation-error"
          role="alert"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "10px 12px",
            borderRadius: 8,
            background: "rgba(239, 68, 68, 0.14)",
            border: "1px solid rgba(239, 68, 68, 0.4)",
            color: "#FCA5A5",
            fontSize: 12,
            marginBottom: 12,
          }}
        >
          <AlertTriangle size={15} />
          <span>{mutationError}</span>
        </div>
      ) : null}

      {/* Confirmation prompt */}
      {pendingAction ? (
        <div
          data-testid="sa02-users-confirm-dialog"
          style={{
            padding: "14px 16px",
            borderRadius: 10,
            background: "rgba(245, 158, 11, 0.12)",
            border: "1px solid rgba(245, 158, 11, 0.45)",
            marginBottom: 14,
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 900, color: "#FDE68A", marginBottom: 8 }}>
            {pendingAction.kind === "status"
              ? tAdmin(locale, "users.confirmStatusTitle", {
                  status: pendingAction.nextStatus,
                  email: pendingAction.user.email,
                })
              : tAdmin(locale, "users.confirmRoleTitle", {
                  role: pendingAction.nextRole,
                  email: pendingAction.user.email,
                })}
          </div>
          <label
            style={{
              display: "block",
              fontSize: 11.5,
              color: "#CBD5E1",
              marginBottom: 6,
            }}
          >
            {tAdmin(locale, "users.reasonLabel")}
            <input
              type="text"
              data-testid="sa02-users-reason-input"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={tAdmin(locale, "users.reasonPlaceholder")}
              style={{
                display: "block",
                width: "100%",
                marginTop: 4,
                padding: "7px 10px",
                borderRadius: 6,
                border: "1px solid rgba(148, 163, 184, 0.35)",
                background: "rgba(2, 6, 23, 0.78)",
                color: "#F8FAFC",
                fontSize: 12,
              }}
            />
          </label>
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button
              type="button"
              data-testid="sa02-users-confirm-submit"
              onClick={() => void handleConfirmMutation()}
              disabled={mutating}
              style={{
                padding: "6px 12px",
                borderRadius: 6,
                border: "1px solid rgba(245, 158, 11, 0.6)",
                background: "rgba(217, 119, 6, 0.3)",
                color: "#FEF3C7",
                fontSize: 12,
                fontWeight: 800,
                cursor: mutating ? "wait" : "pointer",
              }}
            >
              {tAdmin(locale, "common.confirm")}
            </button>
            <button
              type="button"
              data-testid="sa02-users-confirm-cancel"
              onClick={() => {
                setPendingAction(null);
                setReason("");
              }}
              disabled={mutating}
              style={{
                padding: "6px 12px",
                borderRadius: 6,
                border: "1px solid rgba(148, 163, 184, 0.3)",
                background: "rgba(15, 23, 42, 0.8)",
                color: "#CBD5E1",
                fontSize: 12,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              {tAdmin(locale, "common.cancel")}
            </button>
          </div>
        </div>
      ) : null}

      {/* Loading / Error / Empty / Data states */}
      {loading ? (
        <div
          data-testid="sa02-users-loading"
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
          <span>{tAdmin(locale, "users.loading")}</span>
        </div>
      ) : error ? (
        <div
          data-testid="sa02-users-error"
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
            {tAdmin(locale, "users.errorTitle")}
          </div>
          <div style={{ fontSize: 12, marginBottom: 10 }}>{error}</div>
          <button
            type="button"
            onClick={() => void loadUsers(page)}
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
          data-testid="sa02-users-empty"
          style={{
            padding: "24px 16px",
            borderRadius: 10,
            background: "rgba(2, 6, 23, 0.55)",
            border: "1px solid rgba(148, 163, 184, 0.18)",
            color: "#94A3B8",
            fontSize: 13,
          }}
        >
          {tAdmin(locale, "users.empty")}
        </div>
      ) : (
        <>
          <div style={{ overflowX: "auto" }}>
            <table
              data-testid="sa02-users-table"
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
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "users.colUser")}</th>
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "users.colRole")}</th>
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "users.colStatus")}</th>
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "users.colPlan")}</th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "users.colSubscription")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "users.colLastLogin")}</th>
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "users.colActions")}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((u) => {
                  const selectedRoleDraft =
                    roleDrafts[u.id] ??
                    (u.role !== "super_admin"
                      ? (u.role as Sa02MutableProfileRole)
                      : "client");
                  return (
                    <tr
                      key={u.id}
                      data-testid={`sa02-user-row-${u.id}`}
                      style={{ borderBottom: "1px solid rgba(148, 163, 184, 0.12)" }}
                    >
                      <td style={{ padding: "10px 6px", color: "#F8FAFC" }}>
                        <div style={{ fontWeight: 800 }}>{u.email}</div>
                        <div style={{ fontSize: 11, color: "#94A3B8" }}>
                          {u.name}
                          {u.company ? ` · ${u.company}` : ""}
                        </div>
                        {u.isProtectedSuperAdmin ? (
                          <span
                            data-testid={`sa02-user-protected-${u.id}`}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              marginTop: 4,
                              padding: "2px 6px",
                              borderRadius: 4,
                              fontSize: 10,
                              fontWeight: 800,
                              color: "#34D399",
                              background: "rgba(16, 185, 129, 0.14)",
                              border: "1px solid rgba(16, 185, 129, 0.35)",
                            }}
                          >
                            <Shield size={10} />
                            {tAdmin(locale, "users.protectedBadge")}
                          </span>
                        ) : null}
                      </td>
                      <td style={{ padding: "10px 6px", fontWeight: 800, color: "#E2E8F0" }}>
                        {u.role}
                      </td>
                      <td style={{ padding: "10px 6px" }}>
                        <span
                          style={{
                            ...getStatusBadgeStyle(u.status),
                            padding: "2px 8px",
                            borderRadius: 6,
                            fontSize: 11,
                            fontWeight: 800,
                          }}
                        >
                          {u.status}
                        </span>
                      </td>
                      <td style={{ padding: "10px 6px", color: "#CBD5E1" }}>
                        {u.accountType} / {u.subscriptionPlan}
                      </td>
                      <td style={{ padding: "10px 6px", color: "#94A3B8" }}>
                        {u.subscription ? (
                          <div>
                            <div style={{ color: "#E2E8F0", fontWeight: 700 }}>
                              {u.subscription.plan} · {u.subscription.status}
                            </div>
                            <div style={{ fontSize: 10.5 }}>
                              {u.subscription.provider ?? tAdmin(locale, "common.none")}
                            </div>
                          </div>
                        ) : (
                          tAdmin(locale, "users.noSubscription")
                        )}
                      </td>
                      <td style={{ padding: "10px 6px", color: "#94A3B8" }}>
                        {formatAdminDate(u.lastLoginAt, locale)}
                      </td>
                      <td style={{ padding: "10px 6px" }}>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                          <button
                            type="button"
                            data-testid={`sa02-user-detail-btn-${u.id}`}
                            onClick={() => void handleOpenDetail(u.id)}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              padding: "4px 8px",
                              borderRadius: 6,
                              border: "1px solid rgba(148, 163, 184, 0.35)",
                              background: "rgba(15, 23, 42, 0.8)",
                              color: "#E2E8F0",
                              fontSize: 11,
                              fontWeight: 700,
                              cursor: "pointer",
                            }}
                          >
                            <Eye size={12} />
                            {tAdmin(locale, "users.inspect")}
                          </button>

                          {u.isProtectedSuperAdmin ? (
                            <span
                              data-testid={`sa02-user-locked-${u.id}`}
                              title={tAdmin(locale, "users.protectedNotice")}
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                padding: "4px 8px",
                                borderRadius: 6,
                                border: "1px solid rgba(16, 185, 129, 0.25)",
                                color: "#6EE7B7",
                                fontSize: 10.5,
                              }}
                            >
                              <Lock size={11} />
                              {tAdmin(locale, "users.protectedBadge")}
                            </span>
                          ) : canManageAccounts ? (
                            <>
                              {u.allowedStatusTransitions.includes("suspended") ? (
                                <button
                                  type="button"
                                  data-testid={`sa02-user-suspend-${u.id}`}
                                  onClick={() =>
                                    setPendingAction({
                                      kind: "status",
                                      user: u,
                                      nextStatus: "suspended",
                                    })
                                  }
                                  style={{
                                    padding: "4px 8px",
                                    borderRadius: 6,
                                    border: "1px solid rgba(245, 158, 11, 0.45)",
                                    background: "rgba(245, 158, 11, 0.16)",
                                    color: "#FDE68A",
                                    fontSize: 11,
                                    fontWeight: 700,
                                    cursor: "pointer",
                                  }}
                                >
                                  {tAdmin(locale, "users.suspend")}
                                </button>
                              ) : null}

                              {u.allowedStatusTransitions.includes("active") ? (
                                <button
                                  type="button"
                                  data-testid={`sa02-user-reactivate-${u.id}`}
                                  onClick={() =>
                                    setPendingAction({
                                      kind: "status",
                                      user: u,
                                      nextStatus: "active",
                                    })
                                  }
                                  style={{
                                    padding: "4px 8px",
                                    borderRadius: 6,
                                    border: "1px solid rgba(16, 185, 129, 0.45)",
                                    background: "rgba(16, 185, 129, 0.16)",
                                    color: "#A7F3D0",
                                    fontSize: 11,
                                    fontWeight: 700,
                                    cursor: "pointer",
                                  }}
                                >
                                  {tAdmin(locale, "users.reactivate")}
                                </button>
                              ) : null}

                              {u.allowedStatusTransitions.includes("disabled") ? (
                                <button
                                  type="button"
                                  data-testid={`sa02-user-disable-${u.id}`}
                                  onClick={() =>
                                    setPendingAction({
                                      kind: "status",
                                      user: u,
                                      nextStatus: "disabled",
                                    })
                                  }
                                  style={{
                                    padding: "4px 8px",
                                    borderRadius: 6,
                                    border: "1px solid rgba(248, 113, 113, 0.45)",
                                    background: "rgba(239, 68, 68, 0.14)",
                                    color: "#FCA5A5",
                                    fontSize: 11,
                                    fontWeight: 700,
                                    cursor: "pointer",
                                  }}
                                >
                                  {tAdmin(locale, "users.disable")}
                                </button>
                              ) : null}

                              {u.allowedStatusTransitions.includes("revoked") ? (
                                <button
                                  type="button"
                                  data-testid={`sa02-user-revoke-${u.id}`}
                                  onClick={() =>
                                    setPendingAction({
                                      kind: "status",
                                      user: u,
                                      nextStatus: "revoked",
                                    })
                                  }
                                  style={{
                                    padding: "4px 8px",
                                    borderRadius: 6,
                                    border: "1px solid rgba(239, 68, 68, 0.6)",
                                    background: "rgba(127, 29, 29, 0.35)",
                                    color: "#FEE2E2",
                                    fontSize: 11,
                                    fontWeight: 700,
                                    cursor: "pointer",
                                  }}
                                >
                                  {tAdmin(locale, "users.revoke")}
                                </button>
                              ) : null}

                              <select
                                aria-label={tAdmin(locale, "users.changeRole")}
                                data-testid={`sa02-user-role-select-${u.id}`}
                                value={selectedRoleDraft}
                                onChange={(e) => {
                                  const nextRole = e.target.value as Sa02MutableProfileRole;
                                  setRoleDrafts((prev) => ({ ...prev, [u.id]: nextRole }));
                                  if (nextRole !== u.role) {
                                    setPendingAction({
                                      kind: "role",
                                      user: u,
                                      nextRole,
                                    });
                                  }
                                }}
                                style={{
                                  padding: "3px 6px",
                                  borderRadius: 6,
                                  border: "1px solid rgba(56, 189, 248, 0.35)",
                                  background: "rgba(2, 6, 23, 0.8)",
                                  color: "#7DD3FC",
                                  fontSize: 11,
                                }}
                              >
                                {SA02_MUTABLE_PROFILE_ROLES.map((r) => (
                                  <option key={r} value={r}>
                                    {r}
                                  </option>
                                ))}
                              </select>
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

          {/* Pagination */}
          <div
            data-testid="sa02-users-pagination"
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
                data-testid="sa02-users-prev-page"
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
                data-testid="sa02-users-next-page"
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

      {/* Account Detail Drawer / Card */}
      {detailLoading ? (
        <div style={{ marginTop: 14, fontSize: 12, color: "#94A3B8" }}>
          {tAdmin(locale, "common.loading")}
        </div>
      ) : detail ? (
        <div
          data-testid="sa02-user-detail-panel"
          style={{
            marginTop: 16,
            padding: 16,
            borderRadius: 12,
            background: "rgba(2, 6, 23, 0.72)",
            border: "1px solid rgba(56, 189, 248, 0.32)",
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
              {tAdmin(locale, "users.detailTitle")} — {detail.user.email}
            </h3>
            <button
              type="button"
              data-testid="sa02-user-detail-close"
              onClick={() => setDetail(null)}
              style={{
                padding: "4px 10px",
                borderRadius: 6,
                border: "1px solid rgba(148, 163, 184, 0.3)",
                background: "rgba(15, 23, 42, 0.85)",
                color: "#CBD5E1",
                fontSize: 11,
                cursor: "pointer",
              }}
            >
              {tAdmin(locale, "common.close")}
            </button>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
              gap: 10,
              fontSize: 12,
              marginBottom: 12,
            }}
          >
            <div>
              <span style={{ color: "#94A3B8" }}>{tAdmin(locale, "users.detailCompany")}: </span>
              <strong style={{ color: "#E2E8F0" }}>
                {detail.user.company ?? tAdmin(locale, "common.none")}
              </strong>
            </div>
            <div>
              <span style={{ color: "#94A3B8" }}>
                {tAdmin(locale, "users.detailLocation")}:{" "}
              </span>
              <strong style={{ color: "#E2E8F0" }}>
                {[detail.user.city, detail.user.country].filter(Boolean).join(", ") ||
                  tAdmin(locale, "common.none")}
              </strong>
            </div>
            <div>
              <span style={{ color: "#94A3B8" }}>
                {tAdmin(locale, "users.detailLoginCount")}:{" "}
              </span>
              <strong style={{ color: "#E2E8F0" }}>{detail.user.loginCount}</strong>
            </div>
            <div>
              <span style={{ color: "#94A3B8" }}>
                {tAdmin(locale, "users.detailProjectsCount")}:{" "}
              </span>
              <strong style={{ color: "#E2E8F0" }}>{detail.user.projectsCount}</strong>
            </div>
            <div>
              <span style={{ color: "#94A3B8" }}>
                {tAdmin(locale, "users.detailStorageUsed")}:{" "}
              </span>
              <strong style={{ color: "#E2E8F0" }}>{detail.user.storageUsedKb}</strong>
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
              gap: 12,
              fontSize: 11.5,
            }}
          >
            <div>
              <div style={{ fontWeight: 800, color: "#7DD3FC", marginBottom: 6 }}>
                {tAdmin(locale, "users.detailRecentLogins")} ({detail.connectionLogsTotal})
              </div>
              {detail.recentConnectionLogs.length === 0 ? (
                <div style={{ color: "#64748B" }}>{tAdmin(locale, "common.none")}</div>
              ) : (
                detail.recentConnectionLogs.map((log) => (
                  <div key={log.id} style={{ color: "#CBD5E1", marginBottom: 4 }}>
                    {formatAdminDate(log.occurredAt, locale)} · {log.status} ·{" "}
                    {log.ipAddress ?? tAdmin(locale, "common.none")}
                  </div>
                ))
              )}
            </div>
            <div>
              <div style={{ fontWeight: 800, color: "#34D399", marginBottom: 6 }}>
                {tAdmin(locale, "users.detailRecentUsage")} ({detail.usageEventsTotal})
              </div>
              {detail.recentUsageEvents.length === 0 ? (
                <div style={{ color: "#64748B" }}>{tAdmin(locale, "common.none")}</div>
              ) : (
                detail.recentUsageEvents.map((ev) => (
                  <div key={ev.id} style={{ color: "#CBD5E1", marginBottom: 4 }}>
                    {formatAdminDate(ev.occurredAt, locale)} · {ev.module} · {ev.action}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
};
