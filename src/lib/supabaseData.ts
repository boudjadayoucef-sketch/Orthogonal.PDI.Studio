/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — MIG-06
 * Service de données navigateur 100 % Supabase (PostgreSQL RLS + API `/api/*`)
 * ============================================================================
 *
 * Remplace intégralement tous les appels directs Firestore (`db`, `onSnapshot`,
 * `setDoc`, `addDoc`, `deleteDoc`) dans les composants frontend :
 * - Gestion de projets EPC (`public.projects` via RLS ou `/api/projects`)
 * - Schémas & plans interactifs (`public.interactive_diagrams` via RLS)
 * - Notifications (`public.notifications` via RLS)
 * - Retours utilisateurs (`POST /api/feedback`)
 * - Pays autorisés (`GET /api/public/countries`)
 * - Inscription & activation licence (`POST /api/auth/supabase/register`, `POST /api/licenses/activate`)
 * - Fichiers privés Supabase Storage (`/api/files`)
 *
 * Zéro dépendance Firebase / Firestore.
 */

import { getSupabaseBrowserClient, isSupabaseBrowserConfigured } from "./supabase.ts";
import { ApiError, pdiApiFetch } from "./pdiApiClient.ts";
import { PDI_DEFAULT_COUNTRIES, type PdiCountryConfig } from "../pdi/data/pdiGeoData.ts";
import type { PdiUserFeedback, PdiUserProfile } from "../types/pdiAuthTypes.ts";

export interface WorkspaceProjectRecord {
  id: string;
  name?: string;
  [key: string]: unknown;
}

export interface InteractiveDiagramRecord {
  id: string;
  title: string;
  category?: string;
  [key: string]: unknown;
}

export interface AppNotificationPayload {
  title: string;
  message: string;
  type?: string;
  severity?: "info" | "warning" | "success" | "critical";
  projectId?: string;
  projectName?: string;
  author?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Charge la liste des projets accessibles par l'utilisateur connecté (RLS Supabase).
 */
export async function fetchWorkspaceProjectsFromSupabase(): Promise<WorkspaceProjectRecord[]> {
  if (!isSupabaseBrowserConfigured()) return [];
  try {
    const client = getSupabaseBrowserClient();
    const { data, error } = await client
      .from("projects")
      .select("id, name, description, module, status, data, created_at, updated_at")
      .order("updated_at", { ascending: false });

    if (error || !Array.isArray(data)) {
      return [];
    }

    return data.map((row: Record<string, unknown>) => {
      const jsonData =
        row.data && typeof row.data === "object"
          ? (row.data as Record<string, unknown>)
          : {};
      return {
        ...jsonData,
        id: String(row.id),
        name:
          typeof jsonData.name === "string" && jsonData.name
            ? jsonData.name
            : String(row.name ?? "Projet PD&I"),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
  } catch {
    return [];
  }
}

/**
 * Crée un projet EPC dans `public.projects` (RLS Supabase).
 */
export async function createWorkspaceProjectInSupabase(
  projectData: Record<string, unknown>
): Promise<WorkspaceProjectRecord | null> {
  if (!isSupabaseBrowserConfigured()) return null;
  const client = getSupabaseBrowserClient();
  const { data: sessionData } = await client.auth.getSession();
  const ownerId = sessionData?.session?.user?.id;
  if (!ownerId) return null;

  const name =
    typeof projectData.name === "string" && projectData.name.trim().length > 0
      ? projectData.name.trim()
      : "Projet PD&I";

  const { data, error } = await client
    .from("projects")
    .insert({
      owner_id: ownerId,
      name,
      module: "project_management",
      status: "in_progress",
      data: projectData,
    })
    .select("id, name, data, created_at, updated_at")
    .single();

  if (error || !data) {
    throw new Error(error?.message || "Erreur lors de la création du projet Supabase.");
  }

  return {
    ...(data.data as Record<string, unknown>),
    id: String(data.id),
    name: String(data.name),
  };
}

/**
 * Fusionne (merge) ou met à jour les données JSON d'un projet existant dans `public.projects` (RLS Supabase).
 */
export async function mergeWorkspaceProjectInSupabase(
  projectId: string,
  partialPayload: Record<string, unknown>
): Promise<void> {
  if (!projectId || !isSupabaseBrowserConfigured()) return;
  const client = getSupabaseBrowserClient();

  const { data: existing, error: fetchErr } = await client
    .from("projects")
    .select("id, name, data")
    .eq("id", projectId)
    .maybeSingle();

  if (fetchErr || !existing) {
    throw new Error(fetchErr?.message || `Projet '${projectId}' introuvable ou accès refusé.`);
  }

  const currentData =
    existing.data && typeof existing.data === "object"
      ? (existing.data as Record<string, unknown>)
      : {};
  const mergedData: Record<string, unknown> = {
    ...currentData,
    ...partialPayload,
    updatedAt: new Date().toISOString(),
  };
  delete mergedData.id;

  const nextName =
    typeof mergedData.name === "string" && mergedData.name.trim().length > 0
      ? mergedData.name.trim()
      : String(existing.name ?? "Projet PD&I");

  const { error: updateErr } = await client
    .from("projects")
    .update({
      name: nextName,
      data: mergedData,
      updated_at: new Date().toISOString(),
    })
    .eq("id", projectId);

  if (updateErr) {
    throw new Error(updateErr.message);
  }
}

/**
 * Abonnement léger temps réel aux projets Supabase via Supabase Realtime (`postgres_changes`)
 * avec chargement initial immédiat.
 */
export function subscribeWorkspaceProjectsFromSupabase(
  onProjects: (projects: WorkspaceProjectRecord[]) => void,
  onError?: (err: unknown) => void
): () => void {
  let active = true;

  const refresh = async () => {
    try {
      const items = await fetchWorkspaceProjectsFromSupabase();
      if (active) onProjects(items);
    } catch (err) {
      if (active && onError) onError(err);
    }
  };

  void refresh();

  if (!isSupabaseBrowserConfigured()) {
    return () => {
      active = false;
    };
  }

  const client = getSupabaseBrowserClient();
  const channel = client
    .channel(`pdi-projects-${Math.random().toString(36).slice(2, 8)}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "projects" },
      () => {
        void refresh();
      }
    )
    .subscribe();

  return () => {
    active = false;
    void client.removeChannel(channel);
  };
}

/**
 * Charge la liste des profils accessibles par l'utilisateur connecté via la vue support sécurisée
 * `public.support_profiles_view` (qui n'expose jamais `firebase_uid`, `payment_gateway`, `currency`,
 * `photo_url`, `login_count` ni `storage_used_kb` aux rôles support).
 */
export async function fetchAccessibleProfilesFromSupabase(
  limit = 100,
  clientOverride?: Pick<ReturnType<typeof getSupabaseBrowserClient>, "from">
): Promise<PdiUserProfile[]> {
  if (!clientOverride && !isSupabaseBrowserConfigured()) return [];
  try {
    const client = clientOverride ?? getSupabaseBrowserClient();
    const { data, error } = await client
      .from("support_profiles_view")
      .select(
        "id, email, name, display_name, company, country, country_code, city, role, account_type, subscription_plan, status, created_at, last_login_at, projects_count, updated_at"
      )
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error || !Array.isArray(data)) return [];

    return data.map((row: Record<string, unknown>) => ({
      uid: String(row.id),
      email: String(row.email ?? ""),
      name: String(row.name ?? ""),
      displayName: typeof row.display_name === "string" ? row.display_name : undefined,
      company: typeof row.company === "string" ? row.company : undefined,
      country: typeof row.country === "string" ? row.country : undefined,
      countryCode: typeof row.country_code === "string" ? row.country_code : undefined,
      city: typeof row.city === "string" ? row.city : undefined,
      paymentGateway: undefined,
      currency: undefined,
      role: (row.role as PdiUserProfile["role"]) ?? "client",
      accountType: (row.account_type as PdiUserProfile["accountType"]) ?? "basic",
      subscriptionPlan:
        (row.subscription_plan as PdiUserProfile["subscriptionPlan"]) ?? "monthly",
      status: (row.status as PdiUserProfile["status"]) ?? "active",
      createdAt: String(row.created_at ?? ""),
      lastLoginAt: typeof row.last_login_at === "string" ? row.last_login_at : undefined,
      loginCount: undefined,
      projectsCount: typeof row.projects_count === "number" ? row.projects_count : 0,
      storageUsedKb: undefined,
    }));
  } catch {
    return [];
  }
}

/**
 * Enregistre une notification métier via l'endpoint serveur contrôlé `POST /api/notifications/events`
 * (aucun `INSERT` direct client sur `public.notifications` : le serveur lie `recipient_user_id` et
 * `actor_user_id` à l'utilisateur authentifié et valide l'accès au projet éventuel).
 */
export async function createSupabaseNotification(
  payload: AppNotificationPayload
): Promise<void> {
  if (!isSupabaseBrowserConfigured()) return;
  try {
    const client = getSupabaseBrowserClient();
    const { data: sessionData } = await client.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    const userId = sessionData?.session?.user?.id;
    if (!userId || !accessToken) return;

    await fetch("/api/notifications/events", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        projectId:
          payload.projectId &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            payload.projectId
          )
            ? payload.projectId
            : null,
        title: (payload.title || "Notification PD&I").slice(0, 160),
        message: (payload.message || "").slice(0, 1000),
        projectName: payload.projectName ? String(payload.projectName).slice(0, 160) : undefined,
        author: payload.author ? String(payload.author).slice(0, 120) : undefined,
        metadata: payload.metadata ?? {},
      }),
    });
  } catch {
    // Non-blocking notification event dispatch
  }
}

/**
 * Schémas & plans interactifs (`public.interactive_diagrams` via RLS Supabase).
 */
export async function fetchInteractiveDiagramsFromSupabase(): Promise<
  InteractiveDiagramRecord[]
> {
  if (!isSupabaseBrowserConfigured()) return [];
  try {
    const client = getSupabaseBrowserClient();
    const { data, error } = await client
      .from("interactive_diagrams")
      .select("id, title, category, is_shared, data, updated_at")
      .order("updated_at", { ascending: false });

    if (error || !Array.isArray(data)) return [];
    return data.map((row: Record<string, unknown>) => ({
      ...((row.data && typeof row.data === "object"
        ? row.data
        : {}) as Record<string, unknown>),
      id: String(row.id),
      title: String(row.title ?? ""),
      category: typeof row.category === "string" ? row.category : "general",
    }));
  } catch {
    return [];
  }
}

export async function upsertInteractiveDiagramInSupabase(
  plan: InteractiveDiagramRecord
): Promise<void> {
  if (!isSupabaseBrowserConfigured() || !plan?.id) return;
  const client = getSupabaseBrowserClient();
  const { data: sessionData } = await client.auth.getSession();
  const ownerId = sessionData?.session?.user?.id;
  if (!ownerId) return;

  const projectId =
    typeof plan.projectId === "string" && plan.projectId.trim().length > 0
      ? plan.projectId.trim()
      : null;

  // LOT P0-04 : Les diagrammes sont strictement PRIVÉS par défaut (`is_shared: false`).
  // Tout partage doit passer par une action explicite vérifiée côté serveur (`shareInteractiveDiagramWithSupabase`).
  const { error } = await client.from("interactive_diagrams").upsert(
    {
      id: plan.id,
      owner_id: ownerId,
      project_id: projectId,
      title: (plan.title || plan.id).slice(0, 200),
      category: (typeof plan.category === "string" ? plan.category : "general").slice(
        0,
        80
      ),
      is_shared: false,
      data: plan,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "id" }
  );

  if (error) {
    throw new Error(error.message);
  }
}

/**
 * LOT P0-04 : Action explicite et contrôlée côté serveur pour partager ou rendre privé un diagramme
 * au sein d'un projet dont l'utilisateur est propriétaire ou éditeur autorisé.
 */
export async function shareInteractiveDiagramWithSupabase(
  diagramId: string,
  options: { isShared: boolean; projectId?: string | null }
): Promise<Record<string, unknown>> {
  const res = await pdiApiFetch<{ ok: boolean; diagram: Record<string, unknown> }>(
    `/api/diagrams/${encodeURIComponent(diagramId)}/share`,
    {
      method: "POST",
      body: JSON.stringify({
        isShared: Boolean(options.isShared),
        projectId: options.projectId ?? null,
      }),
    }
  );
  return res.diagram;
}

export async function deleteInteractiveDiagramFromSupabase(
  planId: string
): Promise<void> {
  if (!isSupabaseBrowserConfigured() || !planId) return;
  const client = getSupabaseBrowserClient();
  const { error } = await client
    .from("interactive_diagrams")
    .delete()
    .eq("id", planId);

  if (error) {
    throw new Error(error.message);
  }
}

/**
 * Pays autorisés (`GET /api/public/countries` avec fallback local `PDI_DEFAULT_COUNTRIES`).
 */
export async function fetchPublicCountryRestrictions(): Promise<PdiCountryConfig[]> {
  try {
    const res = await fetch("/api/public/countries", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return PDI_DEFAULT_COUNTRIES;
    const json = (await res.json()) as { countries?: PdiCountryConfig[] };
    if (Array.isArray(json.countries) && json.countries.length > 0) {
      return json.countries;
    }
    return PDI_DEFAULT_COUNTRIES;
  } catch {
    return PDI_DEFAULT_COUNTRIES;
  }
}

/**
 * Inscription utilisateur 100 % Supabase via `/api/auth/supabase/register`.
 */
export async function registerAccountWithSupabase(input: {
  email: string;
  password: string;
  name: string;
  company?: string;
  country?: string;
  countryCode?: string;
  city?: string;
  requestedPlan?: string;
  activationKey?: string;
}): Promise<PdiUserProfile> {
  const res = await fetch("/api/auth/supabase/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.profile) {
    throw new Error(
      json?.error || `Échec de la création du compte Supabase (HTTP ${res.status}).`
    );
  }
  const p = json.profile as Record<string, unknown>;
  return {
    uid: String(p.id ?? p.uid ?? ""),
    email: String(p.email ?? input.email),
    name: String(p.name ?? input.name),
    company: typeof p.company === "string" ? p.company : input.company,
    country: typeof p.country === "string" ? p.country : input.country,
    countryCode: typeof p.country_code === "string" ? p.country_code : input.countryCode,
    city: typeof p.city === "string" ? p.city : input.city,
    role: (p.role as PdiUserProfile["role"]) ?? "client",
    accountType: (p.account_type as PdiUserProfile["accountType"]) ?? "basic",
    subscriptionPlan:
      (p.subscription_plan as PdiUserProfile["subscriptionPlan"]) ?? "trial",
    status: (p.status as PdiUserProfile["status"]) ?? "pending_activation",
    createdAt: String(p.created_at ?? new Date().toISOString()),
  };
}

/**
 * Activation d'une clé de licence via `POST /api/licenses/activate` (JWT Supabase requis).
 * LOT P0-02 : Permet à un utilisateur `pending_activation` ayant confirmé son email
 * de s'authentifier auprès de Supabase Auth (si aucune session active n'est en mémoire)
 * pour appeler `/api/licenses/activate` et activer son profil en `active`.
 */
export async function activateLicenseKeyWithSupabase(
  licenseCode: string,
  authOptions?: {
    email?: string;
    password?: string;
    accessToken?: string;
  }
): Promise<PdiUserProfile> {
  let token = authOptions?.accessToken?.trim() || "";

  if (!token && isSupabaseBrowserConfigured()) {
    try {
      const client = getSupabaseBrowserClient();
      const { data: sessionData } = await client.auth.getSession();
      token = sessionData?.session?.access_token ?? "";
    } catch {
      token = "";
    }
  }

  if (!token && authOptions?.email && authOptions?.password && isSupabaseBrowserConfigured()) {
    const client = getSupabaseBrowserClient();
    const { data, error } = await client.auth.signInWithPassword({
      email: authOptions.email.trim(),
      password: authOptions.password,
    });
    if (error || !data?.session?.access_token) {
      throw new Error(
        error?.message ||
          "Identifiants invalides ou adresse email non confirmée. Veuillez confirmer votre email avant d'activer votre licence."
      );
    }
    token = data.session.access_token;
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch("/api/licenses/activate", {
    method: "POST",
    headers,
    body: JSON.stringify({ licenseCode }),
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.profile) {
    throw new Error(
      json?.error || `Échec de l'activation de la licence (HTTP ${res.status}).`
    );
  }

  const p = json.profile as Record<string, unknown>;
  return {
    uid: String(p.id ?? p.uid ?? ""),
    email: String(p.email ?? ""),
    name: String(p.name ?? ""),
    role: (p.role as PdiUserProfile["role"]) ?? "client",
    accountType: (p.account_type as PdiUserProfile["accountType"]) ?? "basic",
    subscriptionPlan:
      (p.subscription_plan as PdiUserProfile["subscriptionPlan"]) ?? "yearly",
    status: (p.status as PdiUserProfile["status"]) ?? "active",
    createdAt: String(p.created_at ?? new Date().toISOString()),
  };
}

/**
 * Envoi d'un retour utilisateur via `POST /api/feedback` (JWT Supabase requis).
 */
export async function submitFeedbackToSupabase(input: {
  userEmail: string;
  userName?: string;
  category: PdiUserFeedback["category"];
  rating: number;
  title: string;
  message: string;
}): Promise<void> {
  await pdiApiFetch("/api/feedback", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/**
 * Limites d'upload côté client :
 * - Phase A (MVP Vercel par défaut) : 3 Mo (3 145 728 octets) pour respecter le plafond Serverless Vercel (4.5 Mo) avec l'encodage JSON/Base64 (~33.3 %).
 * - Phase B (Cible Hostinger KVM 2) : configurable jusqu'à 50 Mo (52 428 800 octets) en transport binaire direct sans surcoût Base64.
 */
export const PDI_CLIENT_VERCEL_MVP_MAX_UPLOAD_BYTES = 3_145_728; // 3 MB
export const PDI_CLIENT_HOSTINGER_MAX_UPLOAD_BYTES = 52_428_800; // 50 MB

export function estimateDecodedByteLengthFromBase64(contentBase64: string): number {
  const clean = String(contentBase64 ?? "")
    .trim()
    .replace(/^data:[^;]+;base64,/i, "");
  if (!clean) return 0;
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

/**
 * Gestion des fichiers privés dans le bucket Supabase Storage `pdi-project-files` via `/api/files`.
 */
export const supabaseStorageFilesApi = {
  maxUploadBytes: PDI_CLIENT_VERCEL_MVP_MAX_UPLOAD_BYTES,

  list: async (projectId?: string) => {
    const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    const res = await pdiApiFetch<{ files: any[] }>(`/api/files${query}`);
    return res.files ?? [];
  },

  upload: async (input: {
    projectId: string;
    fileName: string;
    mimeType: string;
    contentBase64: string;
    maxAllowedBytes?: number;
  }) => {
    const effectiveLimit =
      typeof input.maxAllowedBytes === "number" &&
      input.maxAllowedBytes > 0 &&
      input.maxAllowedBytes <= PDI_CLIENT_HOSTINGER_MAX_UPLOAD_BYTES
        ? Math.floor(input.maxAllowedBytes)
        : PDI_CLIENT_VERCEL_MVP_MAX_UPLOAD_BYTES;
    const byteLength = estimateDecodedByteLengthFromBase64(input.contentBase64);
    if (byteLength <= 0) {
      throw new Error("Le fichier sélectionné est vide (0 octet).");
    }
    if (byteLength > effectiveLimit) {
      const limitMb = Number((effectiveLimit / (1024 * 1024)).toFixed(2));
      const actualMb = Number((byteLength / (1024 * 1024)).toFixed(2));
      throw new Error(
        `Le fichier '${input.fileName}' (${actualMb} Mo) dépasse la taille maximale autorisée de ${limitMb} Mo (${effectiveLimit} octets).`
      );
    }

    const res = await pdiApiFetch<{ file: any }>("/api/files", {
      method: "POST",
      body: JSON.stringify({
        projectId: input.projectId,
        fileName: input.fileName,
        mimeType: input.mimeType,
        contentBase64: input.contentBase64,
      }),
    });
    return res.file;
  },

  /**
   * Phase B (Cible Hostinger KVM 2) :
   * Téléversement binaire direct vers `POST /api/files` sans encodage Base64 inutile.
   */
  uploadBinaryStream: async (input: {
    projectId: string;
    fileName: string;
    mimeType: string;
    binaryBody: Blob | ArrayBuffer | Uint8Array;
    maxAllowedBytes?: number;
  }) => {
    const effectiveLimit =
      typeof input.maxAllowedBytes === "number" &&
      input.maxAllowedBytes > 0 &&
      input.maxAllowedBytes <= PDI_CLIENT_HOSTINGER_MAX_UPLOAD_BYTES
        ? Math.floor(input.maxAllowedBytes)
        : PDI_CLIENT_HOSTINGER_MAX_UPLOAD_BYTES;
    const byteLength =
      input.binaryBody instanceof Blob
        ? input.binaryBody.size
        : input.binaryBody.byteLength;

    if (byteLength <= 0) {
      throw new Error("Le fichier sélectionné est vide (0 octet).");
    }
    if (byteLength > effectiveLimit) {
      const limitMb = Number((effectiveLimit / (1024 * 1024)).toFixed(2));
      const actualMb = Number((byteLength / (1024 * 1024)).toFixed(2));
      throw new Error(
        `Le fichier '${input.fileName}' (${actualMb} Mo) dépasse la taille maximale autorisée de ${limitMb} Mo (${effectiveLimit} octets).`
      );
    }

    const res = await pdiApiFetch<{ file: any }>("/api/files", {
      method: "POST",
      headers: {
        "Content-Type": input.mimeType || "application/octet-stream",
        "X-PDI-Project-Id": input.projectId,
        "X-PDI-File-Name": input.fileName,
        "X-PDI-Mime-Type": input.mimeType || "application/octet-stream",
      },
      body: input.binaryBody as BodyInit,
    });
    return res.file;
  },

  getSignedUrl: async (fileId: string) => {
    return pdiApiFetch<{ signedUrl: string; expiresInSeconds: number; name: string }>(
      `/api/files/${encodeURIComponent(fileId)}/signed-url`
    );
  },

  remove: async (
    fileId: string,
    projectId?: string
  ): Promise<DeleteProjectFileHttpResponse> => {
    const query =
      typeof projectId === "string" && projectId.trim().length > 0
        ? `?projectId=${encodeURIComponent(projectId.trim())}`
        : "";
    const res = await pdiApiFetch<unknown>(
      `/api/files/${encodeURIComponent(fileId)}${query}`,
      { method: "DELETE" }
    );
    return assertValidDeleteProjectFileHttpResponse(res);
  },
};

export type DeleteProjectFileStorageOutcome =
  | "deleted"
  | "already_absent"
  | "no_storage_object";

export type DeleteProjectFileHttpResponse =
  | {
      readonly ok: true;
      readonly found: true;
      readonly deleted: true;
      readonly state: "deleted";
      readonly alreadyDeleted: false;
      readonly physicalDeletionPerformed: boolean;
      readonly storageOutcome: DeleteProjectFileStorageOutcome;
      readonly attempts: number;
    }
  | {
      readonly ok: true;
      readonly found: true;
      readonly deleted: true;
      readonly state: "deleted";
      readonly alreadyDeleted: true;
      readonly physicalDeletionPerformed: false;
      readonly storageOutcome: "already_absent" | "no_storage_object";
      readonly attempts: number;
    };

export type DeleteProjectFileErrorCode =
  | "storage/not-found"
  | "storage/forbidden-file-access"
  | "storage/invalid-storage-path"
  | "storage/deletion-pending-reconciliation"
  | "storage/deletion-lease-conflict"
  | "storage/deletion-reconciliation-error"
  | "storage/deletion-lease-rpc-unavailable"
  | "storage/delete-failed"
  | "storage/invalid-delete-response"
  | "server/supabase-database-unavailable"
  | "server/supabase-unconfigured";

export function assertValidDeleteProjectFileHttpResponse(
  candidate: unknown
): DeleteProjectFileHttpResponse {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new ApiError(
      "Réponse de suppression de fichier invalide.",
      502,
      "storage/invalid-delete-response"
    );
  }
  const obj = candidate as Record<string, unknown>;
  if (
    obj.ok !== true ||
    obj.found !== true ||
    obj.deleted !== true ||
    obj.state !== "deleted" ||
    typeof obj.alreadyDeleted !== "boolean" ||
    typeof obj.physicalDeletionPerformed !== "boolean" ||
    typeof obj.attempts !== "number" ||
    !Number.isInteger(obj.attempts) ||
    obj.attempts < 0
  ) {
    throw new ApiError(
      "Le serveur n'a pas confirmé une suppression complète du fichier.",
      502,
      "storage/invalid-delete-response",
      {
        state: typeof obj.state === "string" ? obj.state : undefined,
        deletionState:
          typeof obj.deletionState === "string" ? obj.deletionState : undefined,
        retryable: typeof obj.retryable === "boolean" ? obj.retryable : undefined,
      }
    );
  }
  const storageOutcome = obj.storageOutcome;
  if (
    storageOutcome !== "deleted" &&
    storageOutcome !== "already_absent" &&
    storageOutcome !== "no_storage_object"
  ) {
    throw new ApiError(
      "Résultat Storage manquant ou invalide dans la réponse de suppression.",
      502,
      "storage/invalid-delete-response"
    );
  }
  if (
    obj.alreadyDeleted &&
    (obj.physicalDeletionPerformed !== false || storageOutcome === "deleted")
  ) {
    throw new ApiError(
      "Incohérence de contrat DELETE : un fichier déjà supprimé ne peut pas déclarer une suppression physique.",
      502,
      "storage/invalid-delete-response"
    );
  }
  if (obj.alreadyDeleted) {
    return {
      ok: true,
      found: true,
      deleted: true,
      state: "deleted",
      alreadyDeleted: true,
      physicalDeletionPerformed: false,
      storageOutcome:
        storageOutcome === "no_storage_object" ? "no_storage_object" : "already_absent",
      attempts: obj.attempts,
    };
  }
  return {
    ok: true,
    found: true,
    deleted: true,
    state: "deleted",
    alreadyDeleted: false,
    physicalDeletionPerformed: obj.physicalDeletionPerformed,
    storageOutcome,
    attempts: obj.attempts,
  };
}
