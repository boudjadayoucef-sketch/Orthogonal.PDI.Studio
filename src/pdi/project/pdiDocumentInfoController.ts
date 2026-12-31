/**
 * LOT P0-1 R3.2 — Contrôleur pur de lecture, fusion non destructive, validation
 * et persistance atomique de `project.documentInfo` pour le projet actif et les
 * projets inactifs (multi-onglets).
 *
 * Aucun appel réseau, aucun Supabase, aucune dépendance UI.
 */
import {
  PDI_DOCUMENT_INFO_SCHEMA_VERSION,
  PDI_DOCUMENT_STATUSES,
  type IsoProjectFileV474,
  type PdiActorRef,
  type PdiDocumentRevision,
  type PdiDocumentStatus,
  type PdiProjectDocumentInfo,
} from "../isometric/types/isoGraphTypes";
import {
  PDI_DOCUMENT_INFO_MAX_LENGTHS,
  appendDocumentRevision,
  cloneProjectDocumentInfo,
  createInitialProjectDocumentInfo,
  isValidActorUserId,
  isValidDocumentIsoDate,
  migrateProjectFileV474,
  normalizeDocumentStatus,
  normalizeProjectDocumentInfo,
  validateProjectDocumentInfo,
  type ActiveDocumentInfoController,
  type DocumentInfoSaveResult,
  type PdiDocumentInfoValidationIssue,
} from "../isometric/engine/IsometrieModuleV48d";
import { buildIsometricAutosaveKeys } from "../isometric/state/isometricIdentityMigration";

export type {
  ActiveDocumentInfoController,
  DocumentInfoSaveResult,
  PdiDocumentInfoValidationIssue,
};

export interface SafeCurrentProfileHint {
  displayName: string;
  company?: string;
}

export interface ProjectDocumentInfoReadSuccess {
  ok: true;
  projectId: string;
  projectName: string;
  projectReference?: string;
  isInactiveTab: boolean;
  hasExistingDocumentInfo: boolean;
  documentInfo: PdiProjectDocumentInfo;
}

export interface ProjectDocumentInfoReadFailure {
  ok: false;
  code: string;
  error: string;
}

export type ProjectDocumentInfoReadResult =
  | ProjectDocumentInfoReadSuccess
  | ProjectDocumentInfoReadFailure;

export interface TabDocumentInfoTarget {
  projectId: string;
  title: string;
  isInactive: boolean;
}

export interface TabContextMenuPosition {
  left: number;
  top: number;
}

const KNOWN_TOP_LEVEL_KEYS = new Set<string>([
  "schemaVersion",
  "projectReference",
  "projectName",
  "description",
  "projectType",
  "clientName",
  "clientCompany",
  "siteName",
  "siteLocation",
  "author",
  "checker",
  "approver",
  "projectManager",
  "createdAt",
  "lastModifiedAt",
  "documentStatus",
  "currentRevision",
  "notes",
  "revisions",
  "id",
]);

const KNOWN_REVISION_KEYS = new Set<string>([
  "revisionId",
  "revisionNumber",
  "date",
  "author",
  "description",
  "status",
  "notes",
]);

const FORBIDDEN_DOC_KEYS_LOWER = new Set<string>([
  "email",
  "useremail",
  "personalemail",
  "contactemail",
  "phone",
  "phonenumber",
  "telephone",
  "mobile",
  "jwt",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "authorization",
  "secret",
  "password",
  "apikey",
  "firebase_uid",
  "firebaseuid",
  "payment_gateway",
  "paymentgateway",
  "billing",
  "billinginfo",
  "invoice",
  "cardlast4",
  "stripe",
  "paddle",
  "currency",
  "login_count",
  "logincount",
  "projects_count",
  "projectscount",
  "storage_used_kb",
  "storageusedkb",
  "last_login_at",
  "lastloginat",
  "systemrole",
  "issuperadmin",
  "super_admin",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isQuotaLikeError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: number; message?: string };
  if (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED") return true;
  if (e.code === 22 || e.code === 1014) return true;
  const msg = String(e.message || "").toLowerCase();
  return msg.includes("quota") || msg.includes("storage full");
}

/**
 * Extrait uniquement les champs de présentation non sensibles du profil courant
 * (aucun email, téléphone, rôle système, facturation, compteur ou firebase_uid).
 */
export function buildSafeCurrentProfileHint(
  rawProfile: unknown
): SafeCurrentProfileHint | undefined {
  if (!isPlainRecord(rawProfile)) return undefined;
  const nameRaw =
    typeof rawProfile.displayName === "string"
      ? rawProfile.displayName
      : typeof rawProfile.name === "string"
        ? rawProfile.name
        : "";
  const displayName = nameRaw.trim().slice(0, PDI_DOCUMENT_INFO_MAX_LENGTHS.displayNameSnapshot);
  if (!displayName) return undefined;
  const companyRaw = typeof rawProfile.company === "string" ? rawProfile.company.trim() : "";
  const company = companyRaw
    ? companyRaw.slice(0, PDI_DOCUMENT_INFO_MAX_LENGTHS.companySnapshot)
    : undefined;
  return company ? { displayName, company } : { displayName };
}

/**
 * Résout la cible d'ouverture de la modale documentaire depuis un onglet
 * sans jamais modifier l'onglet actif.
 */
export function resolveTabDocumentInfoTarget(params: {
  tab: { projectId: string; title: string };
  activeProjectId: string;
}): TabDocumentInfoTarget {
  const targetProjectId = String(params.tab.projectId || "").trim();
  const activeId = String(params.activeProjectId || "").trim();
  return {
    projectId: targetProjectId,
    title: String(params.tab.title || targetProjectId || "Projet sans titre"),
    isInactive: Boolean(targetProjectId) && targetProjectId !== activeId,
  };
}

/**
 * Calcule une position de menu contextuel bornée au viewport.
 */
export function resolveTabContextMenuPosition(params: {
  clientX: number;
  clientY: number;
  viewportWidth: number;
  viewportHeight: number;
  menuWidth?: number;
  menuHeight?: number;
  margin?: number;
}): TabContextMenuPosition {
  const menuW = params.menuWidth ?? 232;
  const menuH = params.menuHeight ?? 132;
  const margin = params.margin ?? 8;
  const vw = Math.max(menuW + margin * 2, params.viewportWidth || 1024);
  const vh = Math.max(menuH + margin * 2, params.viewportHeight || 768);
  const maxLeft = Math.max(margin, vw - menuW - margin);
  const maxTop = Math.max(margin, vh - menuH - margin);
  return {
    left: Math.min(Math.max(margin, Math.round(params.clientX)), maxLeft),
    top: Math.min(Math.max(margin, Math.round(params.clientY)), maxTop),
  };
}

function copyUnknownSafeKeys(
  source: Record<string, unknown>,
  knownKeys: Set<string>,
  target: Record<string, unknown>
): void {
  for (const [k, v] of Object.entries(source)) {
    if (knownKeys.has(k)) continue;
    if (FORBIDDEN_DOC_KEYS_LOWER.has(k.toLowerCase())) continue;
    if (v === undefined) continue;
    try {
      target[k] = structuredClone ? structuredClone(v) : JSON.parse(JSON.stringify(v));
    } catch {
      target[k] = v;
    }
  }
}

/**
 * Vérifie si un brouillon d'acteur est vide (tous champs vides).
 */
export function isEmptyActorDraft(actor: PdiActorRef | undefined | null): boolean {
  if (!actor) return true;
  return (
    !String(actor.displayNameSnapshot || "").trim() &&
    !String(actor.companySnapshot || "").trim() &&
    !String(actor.roleLabel || "").trim() &&
    !String(actor.userId || "").trim()
  );
}

/**
 * Prépare un brouillon de sauvegarde en fusionnant non destructivement :
 * - préserve les champs inconnus non sensibles de `existing` (et `draft`) ;
 * - préserve `createdAt` s'il existait déjà (ne le réinitialise jamais) ;
 * - ne copie jamais `project.id` ;
 * - met à jour `lastModifiedAt` uniquement lors d'une sauvegarde (`nowIso`) ;
 * - préserve les champs inconnus non sensibles de chaque révision existante ;
 * - valide strictement via `validateProjectDocumentInfo`.
 */
export function mergeDocumentInfoPreservingUnknowns(params: {
  existing?: PdiProjectDocumentInfo | null;
  draft: PdiProjectDocumentInfo | Record<string, unknown>;
  nowIso?: string;
}):
  | { ok: true; documentInfo: PdiProjectDocumentInfo }
  | { ok: false; code: string; error: string; validationErrors: PdiDocumentInfoValidationIssue[] } {
  const existingRecord: Record<string, unknown> = isPlainRecord(params.existing)
    ? params.existing
    : {};
  const draftRecord: Record<string, unknown> = isPlainRecord(params.draft) ? params.draft : {};

  // Validate raw draft first so forbidden fields, invalid userId, super_admin,
  // overlong strings, invalid status/dates, duplicate revisionIds are rejected explicitly
  // instead of silently stripped.
  const preCheck = validateProjectDocumentInfo(draftRecord);
  if (!preCheck.ok) {
    return {
      ok: false,
      code: preCheck.errors[0]?.code || "VALIDATION_FAILED",
      error: preCheck.errors[0]?.message || "Informations documentaires invalides.",
      validationErrors: preCheck.errors,
    };
  }

  const nowIso =
    params.nowIso && isValidDocumentIsoDate(params.nowIso)
      ? params.nowIso.trim()
      : new Date().toISOString();

  const merged: Record<string, unknown> = {
    schemaVersion:
      typeof existingRecord.schemaVersion === "string" && existingRecord.schemaVersion.trim()
        ? existingRecord.schemaVersion.trim()
        : typeof draftRecord.schemaVersion === "string" && draftRecord.schemaVersion.trim()
          ? draftRecord.schemaVersion.trim()
          : PDI_DOCUMENT_INFO_SCHEMA_VERSION,
  };

  // Preserve unknown non-sensitive keys from existing first, then draft (never id or forbidden keys)
  copyUnknownSafeKeys(existingRecord, KNOWN_TOP_LEVEL_KEYS, merged);
  copyUnknownSafeKeys(draftRecord, KNOWN_TOP_LEVEL_KEYS, merged);

  // Explicit identification & notes fields from draft (trimmed, empty strings omitted)
  const stringKeys = [
    "projectReference",
    "projectName",
    "description",
    "projectType",
    "clientName",
    "clientCompany",
    "siteName",
    "siteLocation",
    "currentRevision",
    "notes",
  ] as const;

  for (const key of stringKeys) {
    const val = draftRecord[key];
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed) {
        merged[key] = trimmed;
      }
    }
  }

  // Document status (strictly one of the 5 declarative statuses)
  if (draftRecord.documentStatus !== undefined && draftRecord.documentStatus !== null && draftRecord.documentStatus !== "") {
    const normStatus = normalizeDocumentStatus(draftRecord.documentStatus);
    if (!normStatus) {
      return {
        ok: false,
        code: "INVALID_DOCUMENT_STATUS",
        error: `Statut documentaire invalide. Valeurs autorisées : ${PDI_DOCUMENT_STATUSES.join(", ")}.`,
        validationErrors: [
          {
            field: "documentInfo.documentStatus",
            code: "INVALID_DOCUMENT_STATUS",
            message: `Statut documentaire invalide. Valeurs autorisées : ${PDI_DOCUMENT_STATUSES.join(", ")}.`,
          },
        ],
      };
    }
    merged.documentStatus = normStatus;
  }

  // Actors: only persist non-empty actors; never invent userId
  const actorKeys = ["author", "checker", "approver", "projectManager"] as const;
  for (const actorKey of actorKeys) {
    const rawActor = draftRecord[actorKey];
    if (!rawActor) continue;
    if (typeof rawActor === "string") {
      const trimmed = rawActor.trim();
      if (trimmed) merged[actorKey] = { displayNameSnapshot: trimmed };
      continue;
    }
    if (!isPlainRecord(rawActor)) continue;
    const displayName =
      typeof rawActor.displayNameSnapshot === "string"
        ? rawActor.displayNameSnapshot.trim()
        : "";
    const company =
      typeof rawActor.companySnapshot === "string" ? rawActor.companySnapshot.trim() : "";
    const roleLabel =
      typeof rawActor.roleLabel === "string" ? rawActor.roleLabel.trim() : "";
    const userId = typeof rawActor.userId === "string" ? rawActor.userId.trim() : "";

    if (!displayName && !company && !roleLabel && !userId) {
      continue;
    }
    if (!displayName) {
      return {
        ok: false,
        code: "MISSING_ACTOR_DISPLAY_NAME",
        error: `Le nom affiché est requis pour '${actorKey}' si des informations complémentaires sont renseignées.`,
        validationErrors: [
          {
            field: `documentInfo.${actorKey}.displayNameSnapshot`,
            code: "MISSING_ACTOR_DISPLAY_NAME",
            message: "Le nom affiché est requis pour enregistrer ce responsable.",
          },
        ],
      };
    }
    if (userId && !isValidActorUserId(userId)) {
      return {
        ok: false,
        code: "INVALID_ACTOR_USER_ID",
        error: "userId doit être un identifiant UUID valide.",
        validationErrors: [
          {
            field: `documentInfo.${actorKey}.userId`,
            code: "INVALID_ACTOR_USER_ID",
            message: "userId doit être un identifiant UUID valide.",
          },
        ],
      };
    }
    const cleanActor: PdiActorRef = { displayNameSnapshot: displayName };
    if (company) cleanActor.companySnapshot = company;
    if (roleLabel) cleanActor.roleLabel = roleLabel;
    if (userId) cleanActor.userId = userId;
    merged[actorKey] = cleanActor;
  }

  // createdAt: never reset an existing createdAt
  const existingCreatedAt =
    typeof existingRecord.createdAt === "string" && isValidDocumentIsoDate(existingRecord.createdAt)
      ? existingRecord.createdAt.trim()
      : undefined;
  const draftCreatedAt =
    typeof draftRecord.createdAt === "string" && isValidDocumentIsoDate(draftRecord.createdAt)
      ? draftRecord.createdAt.trim()
      : undefined;
  merged.createdAt = existingCreatedAt || draftCreatedAt || nowIso;

  // lastModifiedAt: updated only on save
  merged.lastModifiedAt = nowIso;

  // Revisions: preserve unknown non-sensitive fields from matching existing revisionIds
  const existingRevsById = new Map<string, Record<string, unknown>>();
  if (Array.isArray(existingRecord.revisions)) {
    for (const entry of existingRecord.revisions) {
      if (isPlainRecord(entry) && typeof entry.revisionId === "string" && entry.revisionId.trim()) {
        existingRevsById.set(entry.revisionId.trim(), entry);
      }
    }
  }
  const sourceRevs = Array.isArray(draftRecord.revisions)
    ? draftRecord.revisions
    : Array.isArray(existingRecord.revisions)
      ? existingRecord.revisions
      : undefined;
  if (sourceRevs) {
    merged.revisions = sourceRevs.map((entry) => {
      if (!isPlainRecord(entry)) return entry;
      const revId = typeof entry.revisionId === "string" ? entry.revisionId.trim() : "";
      const prevRev = revId ? existingRevsById.get(revId) : undefined;
      const out: Record<string, unknown> = {};
      if (prevRev) copyUnknownSafeKeys(prevRev, KNOWN_REVISION_KEYS, out);
      copyUnknownSafeKeys(entry, KNOWN_REVISION_KEYS, out);
      for (const k of KNOWN_REVISION_KEYS) {
        if (entry[k] !== undefined) out[k] = entry[k];
      }
      return out;
    });
  }

  const finalCheck = validateProjectDocumentInfo(merged);
  if (!finalCheck.ok || !finalCheck.normalized) {
    return {
      ok: false,
      code: finalCheck.errors[0]?.code || "VALIDATION_FAILED",
      error: finalCheck.errors[0]?.message || "Informations documentaires invalides.",
      validationErrors: finalCheck.errors,
    };
  }

  return { ok: true, documentInfo: finalCheck.normalized };
}

/**
 * Normalise la représentation comparable d'un brouillon pour la détection d'état modifié (dirty),
 * en ignorant `lastModifiedAt` (mis à jour uniquement au moment d'enregistrer).
 */
export function serializeDocumentInfoForDirtyCheck(
  doc: PdiProjectDocumentInfo | undefined | null
): string {
  if (!doc) return "";
  const clone: Record<string, unknown> = { ...(doc as Record<string, unknown>) };
  delete clone.lastModifiedAt;

  // Trim string fields and drop empty actors so typing & clearing restores clean state
  for (const [k, v] of Object.entries(clone)) {
    if (typeof v === "string") {
      const trimmed = v.trim();
      if (!trimmed) delete clone[k];
      else clone[k] = trimmed;
    } else if (
      (k === "author" || k === "checker" || k === "approver" || k === "projectManager") &&
      isPlainRecord(v)
    ) {
      const a = v as unknown as PdiActorRef;
      if (isEmptyActorDraft(a)) {
        delete clone[k];
      } else {
        const clean: Record<string, string> = {};
        if (a.displayNameSnapshot?.trim()) clean.displayNameSnapshot = a.displayNameSnapshot.trim();
        if (a.companySnapshot?.trim()) clean.companySnapshot = a.companySnapshot.trim();
        if (a.roleLabel?.trim()) clean.roleLabel = a.roleLabel.trim();
        if (a.userId?.trim()) clean.userId = a.userId.trim();
        clone[k] = clean;
      }
    }
  }
  const normalized = normalizeProjectDocumentInfo(clone);
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (isPlainRecord(value)) {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(value).sort()) {
        if (value[key] !== undefined) sorted[key] = stable(value[key]);
      }
      return sorted;
    }
    return value;
  };
  return JSON.stringify(stable(normalized ?? clone));
}

export function hasDocumentInfoChanged(
  initial: PdiProjectDocumentInfo | undefined | null,
  draft: PdiProjectDocumentInfo | undefined | null
): boolean {
  return serializeDocumentInfoForDirtyCheck(initial) !== serializeDocumentInfoForDirtyCheck(draft);
}

/**
 * Ajoute une nouvelle révision en passant exclusivement par `appendDocumentRevision`.
 */
export function addRevisionViaDocumentModel(params: {
  current: PdiProjectDocumentInfo | undefined;
  revisionId: string;
  revisionNumber: string;
  date: string;
  author: PdiActorRef;
  description: string;
  status: PdiDocumentStatus;
  notes?: string;
  updateCurrentRevision?: boolean;
}):
  | { ok: true; documentInfo: PdiProjectDocumentInfo; addedRevision: PdiDocumentRevision }
  | { ok: false; code: string; error: string } {
  const entry: Record<string, unknown> = {
    revisionId: String(params.revisionId || "").trim(),
    revisionNumber: String(params.revisionNumber || "").trim(),
    date: String(params.date || "").trim(),
    author: {
      displayNameSnapshot: String(params.author?.displayNameSnapshot || "").trim(),
      ...(params.author?.companySnapshot?.trim()
        ? { companySnapshot: params.author.companySnapshot.trim() }
        : {}),
      ...(params.author?.roleLabel?.trim()
        ? { roleLabel: params.author.roleLabel.trim() }
        : {}),
      ...(params.author?.userId?.trim() ? { userId: params.author.userId.trim() } : {}),
    },
    description: String(params.description || "").trim(),
    status: params.status,
    ...(params.notes?.trim() ? { notes: params.notes.trim() } : {}),
  };

  const res = appendDocumentRevision(params.current, entry, {
    updateCurrentRevision: params.updateCurrentRevision !== false,
  });
  if (res.ok === false) {
    const errRes = res as { ok: false; code: string; error: string };
    return errRes;
  }
  const addedRevision = res.documentInfo.revisions?.[res.documentInfo.revisions.length - 1];
  if (!addedRevision) {
    return {
      ok: false,
      code: "REVISION_APPEND_FAILED",
      error: "La révision n'a pas pu être ajoutée à l'historique.",
    };
  }
  return { ok: true, documentInfo: res.documentInfo, addedRevision };
}

interface AtomicCapturedEntry {
  key: string;
  existed: boolean;
  previousValue: string | null;
}

function captureKey(
  storage: Storage,
  key: string,
  protectedKeys: Set<string>
): { ok: true; entry: AtomicCapturedEntry } | { ok: false; error: string } {
  if (!key) return { ok: false, error: "Clé de stockage cible indisponible." };
  if (protectedKeys.has(key)) {
    return { ok: false, error: `Écriture refusée : clé protégée du projet actif (${key}).` };
  }
  try {
    const previousValue = storage.getItem(key);
    return { ok: true, entry: { key, existed: previousValue !== null, previousValue } };
  } catch (err) {
    return {
      ok: false,
      error: `Impossible de lire ${key} : ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function writeAndVerifyKey(
  storage: Storage,
  key: string,
  value: string,
  protectedKeys: Set<string>
): { ok: true } | { ok: false; error: string; isQuotaError: boolean } {
  if (!key) return { ok: false, error: "Clé de stockage cible indisponible.", isQuotaError: false };
  if (protectedKeys.has(key)) {
    return {
      ok: false,
      error: `Écriture refusée : clé protégée du projet actif (${key}).`,
      isQuotaError: false,
    };
  }
  try {
    storage.setItem(key, value);
    const readBack = storage.getItem(key);
    if (readBack !== value) {
      return {
        ok: false,
        error: `Vérification d'écriture échouée pour ${key} (contenu relu différent).`,
        isQuotaError: false,
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: `Échec d'écriture dans ${key} : ${err instanceof Error ? err.message : String(err)}`,
      isQuotaError: isQuotaLikeError(err),
    };
  }
}

function rollbackEntries(
  storage: Storage,
  entries: AtomicCapturedEntry[],
  protectedKeys: Set<string>
): void {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry || !entry.key || protectedKeys.has(entry.key)) continue;
    try {
      if (entry.existed && entry.previousValue !== null) {
        storage.setItem(entry.key, entry.previousValue);
      } else {
        storage.removeItem(entry.key);
      }
    } catch {
      // Best-effort rollback
    }
  }
}

function extractRawProjectDocumentInfo(rawParsed: unknown): unknown {
  if (!isPlainRecord(rawParsed)) return undefined;
  const project = rawParsed.project;
  if (!isPlainRecord(project)) return undefined;
  return project.documentInfo;
}

/**
 * Lit les informations documentaires d'un projet cible (actif OU inactif) sans aucune écriture.
 * - Projet actif : délègue au contrôleur monté d'`IsometrieModule` (source vivante `documentInfoRef`).
 * - Projet inactif : lit strictement le snapshot `localStorage` scopé par `(ownerUid, targetProjectId)`
 *   et vérifie `ownerUid` et `project.id`.
 */
export function readProjectDocumentInfoSnapshot(params: {
  storage: Storage | null | undefined;
  ownerUid: string | null | undefined;
  targetProjectId: string;
  activeProjectId: string;
  activeController?: ActiveDocumentInfoController | null;
  targetProjectTitle?: string;
}): ProjectDocumentInfoReadResult {
  const ownerUid = String(params.ownerUid || "").trim();
  const targetProjectId = String(params.targetProjectId || "").trim();
  const activeProjectId = String(params.activeProjectId || "").trim();

  if (!ownerUid) {
    return {
      ok: false,
      code: "MISSING_OWNER_UID",
      error: "Identité utilisateur introuvable. Impossible de charger les informations du projet.",
    };
  }
  if (!targetProjectId) {
    return {
      ok: false,
      code: "MISSING_PROJECT_ID",
      error: "Identifiant de projet cible manquant.",
    };
  }

  const isTargetActive = targetProjectId === activeProjectId;

  // Active project: read from live mounted editor controller when available and matching
  if (
    isTargetActive &&
    params.activeController &&
    params.activeController.ownerUid === ownerUid &&
    params.activeController.projectId === targetProjectId
  ) {
    const live = params.activeController.getSnapshot();
    if (live.ownerUid !== ownerUid || live.projectId !== targetProjectId) {
      return {
        ok: false,
        code: "ACTIVE_CONTROLLER_IDENTITY_MISMATCH",
        error: "Incohérence d'identité entre l'éditeur actif et le projet demandé.",
      };
    }
    const existing = live.documentInfo
      ? cloneProjectDocumentInfo(live.documentInfo)
      : undefined;
    const projectName = live.projectName || params.targetProjectTitle || targetProjectId;
    const initial = existing
      ? existing
      : createInitialProjectDocumentInfo({ projectName });
    return {
      ok: true,
      projectId: targetProjectId,
      projectName,
      projectReference: initial.projectReference,
      isInactiveTab: false,
      hasExistingDocumentInfo: Boolean(live.hasExistingDocumentInfo && existing),
      documentInfo: initial,
    };
  }

  // Fallback for active without controller OR inactive tab: read scoped autosave snapshot (READ-ONLY!)
  const storage = params.storage;
  if (!storage) {
    return {
      ok: false,
      code: "STORAGE_UNAVAILABLE",
      error: "Stockage local indisponible.",
    };
  }
  const keys = buildIsometricAutosaveKeys(ownerUid, targetProjectId);
  let rawJson: string | null = null;
  try {
    rawJson = storage.getItem(keys.current);
  } catch (err) {
    return {
      ok: false,
      code: "STORAGE_READ_ERROR",
      error: `Impossible de lire la sauvegarde locale : ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!rawJson) {
    return {
      ok: false,
      code: "PROJECT_SNAPSHOT_NOT_FOUND",
      error: isTargetActive
        ? "Éditeur actif indisponible et aucune sauvegarde locale trouvée pour ce projet."
        : "Aucune sauvegarde locale trouvée pour cet onglet inactif. Ouvrez-le une fois pour l'initialiser avant de modifier ses informations documentaires.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      code: "CORRUPT_PROJECT_SNAPSHOT",
      error: "La sauvegarde locale de ce projet est illisible (JSON corrompu). Aucune modification effectuée.",
    };
  }

  let snapshot: IsoProjectFileV474;
  try {
    snapshot = migrateProjectFileV474(parsed, ownerUid);
  } catch (err) {
    return {
      ok: false,
      code: "INVALID_PROJECT_SNAPSHOT",
      error: `Snapshot projet invalide : ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (snapshot.project.ownerUid !== ownerUid) {
    return {
      ok: false,
      code: "OWNER_UID_MISMATCH",
      error: "Accès refusé : ce projet appartient à un autre compte utilisateur.",
    };
  }
  if (snapshot.project.id !== targetProjectId) {
    return {
      ok: false,
      code: "PROJECT_ID_MISMATCH",
      error: `Incohérence d'identité : le snapshot contient '${snapshot.project.id}' au lieu de '${targetProjectId}'.`,
    };
  }

  const rawDocInfo = extractRawProjectDocumentInfo(parsed);
  const existingDocInfo = snapshot.project.documentInfo
    ? cloneProjectDocumentInfo(snapshot.project.documentInfo)
    : undefined;
  const hasExisting = Boolean(rawDocInfo !== undefined && existingDocInfo);
  const projectName = snapshot.project.name || params.targetProjectTitle || targetProjectId;
  const initial = existingDocInfo
    ? existingDocInfo
    : createInitialProjectDocumentInfo({
        projectName,
        createdAt: isValidDocumentIsoDate(snapshot.project.createdAt)
          ? snapshot.project.createdAt
          : undefined,
      });

  return {
    ok: true,
    projectId: targetProjectId,
    projectName,
    projectReference: initial.projectReference,
    isInactiveTab: !isTargetActive,
    hasExistingDocumentInfo: hasExisting,
    documentInfo: initial,
  };
}

/**
 * Persiste `project.documentInfo` de manière atomique et isolée :
 * - Projet actif : fusionne avec `documentInfo` vivant, puis délègue à `activeController.saveDocumentInfo`
 *   (met à jour `documentInfoRef`, flush synchrone vérifié, rollback mémoire en cas d'échec).
 * - Projet inactif : protège les clés du projet actif, vérifie `ownerUid` & `project.id`,
 *   fusionne non destructivement dans le JSON brut existant (préservant géométrie, `demoOrigin`,
 *   `projectSetup`, `workspace`, et tous les champs inconnus), sauvegarde `.previous`,
 *   écrit et relit `.current` avec rollback en cas d'erreur.
 */
export function saveProjectDocumentInfoAtomically(params: {
  storage: Storage | null | undefined;
  ownerUid: string | null | undefined;
  targetProjectId: string;
  activeProjectId: string;
  activeController?: ActiveDocumentInfoController | null;
  draftDocumentInfo: PdiProjectDocumentInfo | Record<string, unknown>;
  nowIso?: string;
}): DocumentInfoSaveResult {
  const ownerUid = String(params.ownerUid || "").trim();
  const targetProjectId = String(params.targetProjectId || "").trim();
  const activeProjectId = String(params.activeProjectId || "").trim();

  if (!ownerUid) {
    return {
      ok: false,
      code: "MISSING_OWNER_UID",
      error: "Identité utilisateur introuvable. Sauvegarde annulée.",
      blocked: true,
    };
  }
  if (!targetProjectId) {
    return {
      ok: false,
      code: "MISSING_PROJECT_ID",
      error: "Identifiant de projet cible manquant. Sauvegarde annulée.",
      blocked: true,
    };
  }

  const nowIso =
    params.nowIso && isValidDocumentIsoDate(params.nowIso)
      ? params.nowIso.trim()
      : new Date().toISOString();

  const isTargetActive = targetProjectId === activeProjectId;

  // === ACTIVE PROJECT PATH ===
  if (isTargetActive) {
    if (
      !params.activeController ||
      params.activeController.ownerUid !== ownerUid ||
      params.activeController.projectId !== targetProjectId
    ) {
      return {
        ok: false,
        code: "ACTIVE_CONTROLLER_UNAVAILABLE",
        error: "Le contrôleur du projet actif est indisponible ou ne correspond pas à l'onglet ciblé. Sauvegarde annulée.",
        blocked: true,
      };
    }

    const live = params.activeController.getSnapshot();
    if (live.ownerUid !== ownerUid || live.projectId !== targetProjectId) {
      return {
        ok: false,
        code: "ACTIVE_CONTROLLER_IDENTITY_MISMATCH",
        error: "Incohérence d'identité sur le projet actif. Sauvegarde annulée.",
        blocked: true,
      };
    }

    const mergedRes = mergeDocumentInfoPreservingUnknowns({
      existing: live.documentInfo,
      draft: params.draftDocumentInfo,
      nowIso,
    });
    if (mergedRes.ok === false) {
      const errRes = mergedRes as {
        ok: false;
        code: string;
        error: string;
        validationErrors: PdiDocumentInfoValidationIssue[];
      };
      return errRes;
    }

    return params.activeController.saveDocumentInfo({
      expectedOwnerUid: ownerUid,
      expectedProjectId: targetProjectId,
      nextDocumentInfo: mergedRes.documentInfo,
      savedAt: nowIso,
    });
  }

  // === INACTIVE PROJECT PATH (STRICTLY ISOLATED FROM ACTIVE PROJECT KEYS) ===
  const storage = params.storage;
  if (!storage) {
    return {
      ok: false,
      code: "STORAGE_UNAVAILABLE",
      error: "Stockage local indisponible. Sauvegarde annulée.",
    };
  }

  const targetKeys = buildIsometricAutosaveKeys(ownerUid, targetProjectId);
  const protectedActiveKeys = new Set<string>();
  if (activeProjectId) {
    const activeKeys = buildIsometricAutosaveKeys(ownerUid, activeProjectId);
    protectedActiveKeys.add(activeKeys.current);
    protectedActiveKeys.add(activeKeys.previous);
    protectedActiveKeys.add(activeKeys.legacy);
    protectedActiveKeys.add(activeKeys.corrupt);
  }

  if (protectedActiveKeys.has(targetKeys.current) || protectedActiveKeys.has(targetKeys.previous)) {
    return {
      ok: false,
      code: "PROTECTED_ACTIVE_KEY_COLLISION",
      error: "Collision détectée avec les clés du projet actif. Sauvegarde refusée.",
      blocked: true,
    };
  }

  const capCurrent = captureKey(storage, targetKeys.current, protectedActiveKeys);
  if (capCurrent.ok === false) {
    const errRes = capCurrent as { ok: false; error: string };
    return { ok: false, code: "STORAGE_CAPTURE_FAILED", error: errRes.error, blocked: true };
  }
  const rawJson = capCurrent.entry.previousValue;
  if (!rawJson) {
    return {
      ok: false,
      code: "PROJECT_SNAPSHOT_NOT_FOUND",
      error: "Aucune sauvegarde locale trouvée pour ce projet inactif. Sauvegarde annulée.",
    };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      code: "CORRUPT_PROJECT_SNAPSHOT",
      error: "La sauvegarde locale du projet ciblé est corrompue. Écriture refusée.",
    };
  }

  if (!isPlainRecord(parsedRaw) || !isPlainRecord(parsedRaw.project)) {
    return {
      ok: false,
      code: "INVALID_PROJECT_SNAPSHOT",
      error: "Structure de sauvegarde projet invalide. Écriture refusée.",
    };
  }

  let migrated: IsoProjectFileV474;
  try {
    migrated = migrateProjectFileV474(parsedRaw, ownerUid);
  } catch (err) {
    return {
      ok: false,
      code: "INVALID_PROJECT_SNAPSHOT",
      error: `Migration du snapshot impossible : ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (migrated.project.ownerUid !== ownerUid) {
    return {
      ok: false,
      code: "OWNER_UID_MISMATCH",
      error: "Accès refusé : propriétaire du snapshot différent du compte courant.",
      blocked: true,
    };
  }
  if (migrated.project.id !== targetProjectId) {
    return {
      ok: false,
      code: "PROJECT_ID_MISMATCH",
      error: `Incohérence d'identité : le snapshot contient '${migrated.project.id}' au lieu de '${targetProjectId}'.`,
      blocked: true,
    };
  }

  const mergedRes = mergeDocumentInfoPreservingUnknowns({
    existing: migrated.project.documentInfo,
    draft: params.draftDocumentInfo,
    nowIso,
  });
  if (mergedRes.ok === false) {
    const errRes = mergedRes as {
      ok: false;
      code: string;
      error: string;
      validationErrors: PdiDocumentInfoValidationIssue[];
    };
    return errRes;
  }

  // Non-destructive patch: preserve every field of the raw snapshot verbatim,
  // mutating ONLY `project.documentInfo` (never id, ownerUid, updatedAt, demoOrigin,
  // projectSetup, model, workspace, or unknown project/root fields).
  const nextRawSnapshot: Record<string, unknown> = {
    ...parsedRaw,
    project: {
      ...parsedRaw.project,
      documentInfo: mergedRes.documentInfo,
    },
  };

  let serialized: string;
  try {
    serialized = JSON.stringify(nextRawSnapshot);
  } catch (err) {
    return {
      ok: false,
      code: "SERIALIZATION_FAILED",
      error: `Impossible de sérialiser le snapshot : ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const capPrev = captureKey(storage, targetKeys.previous, protectedActiveKeys);
  if (capPrev.ok === false) {
    const errRes = capPrev as { ok: false; error: string };
    return { ok: false, code: "STORAGE_CAPTURE_FAILED", error: errRes.error, blocked: true };
  }

  const touchedEntries: AtomicCapturedEntry[] = [capPrev.entry, capCurrent.entry];

  // Backup previous current snapshot before replacing current
  const backupRes = writeAndVerifyKey(storage, targetKeys.previous, rawJson, protectedActiveKeys);
  if (backupRes.ok === false) {
    const errRes = backupRes as { ok: false; error: string; isQuotaError: boolean };
    rollbackEntries(storage, [capPrev.entry], protectedActiveKeys);
    return {
      ok: false,
      code: errRes.isQuotaError ? "STORAGE_QUOTA_EXCEEDED" : "BACKUP_WRITE_FAILED",
      error: errRes.isQuotaError
        ? "Espace de stockage local saturé : impossible de sauvegarder la copie de sécurité."
        : errRes.error,
      isQuotaError: errRes.isQuotaError,
    };
  }

  const writeRes = writeAndVerifyKey(storage, targetKeys.current, serialized, protectedActiveKeys);
  if (writeRes.ok === false) {
    const errRes = writeRes as { ok: false; error: string; isQuotaError: boolean };
    rollbackEntries(storage, touchedEntries, protectedActiveKeys);
    return {
      ok: false,
      code: errRes.isQuotaError ? "STORAGE_QUOTA_EXCEEDED" : "SNAPSHOT_WRITE_FAILED",
      error: errRes.isQuotaError
        ? "Espace de stockage local saturé : modifications non enregistrées."
        : errRes.error,
      isQuotaError: errRes.isQuotaError,
    };
  }

  // Final read-back parse & validation confirming persisted documentInfo matches
  try {
    const rereadRaw = storage.getItem(targetKeys.current);
    if (rereadRaw !== serialized) {
      throw new Error("Contenu relu différent après sauvegarde.");
    }
    const rereadParsed = JSON.parse(rereadRaw);
    const rereadMigrated = migrateProjectFileV474(rereadParsed, ownerUid);
    if (
      rereadMigrated.project.ownerUid !== ownerUid ||
      rereadMigrated.project.id !== targetProjectId ||
      !rereadMigrated.project.documentInfo
    ) {
      throw new Error("Identité ou documentInfo invalide après relecture.");
    }
  } catch (err) {
    rollbackEntries(storage, touchedEntries, protectedActiveKeys);
    return {
      ok: false,
      code: "POST_WRITE_VERIFY_FAILED",
      error: `Vérification finale échouée, restauration appliquée : ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  return {
    ok: true,
    documentInfo: cloneProjectDocumentInfo(mergedRes.documentInfo) || mergedRes.documentInfo,
    savedAt: nowIso,
  };
}
