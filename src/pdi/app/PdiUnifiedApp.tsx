// PATCH 012 — license keys and deployment fallback
// PATCH 011 — Super admin shell and landing restore
// PATCH 010 — simulated auth activation
// PATCH 009 — User profile account space
// PATCH 008 — SaaS tabs flow
// PATCH 007e — compact floating props landing restore
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { PDI_PATCH_VERSION } from "../pdiVersion";
import { PDI_DEFAULT_PROJECT_SETUP } from "../isometric/engine/pdiTagging";

// PATCH 017B : filet de securite. Une erreur d execution dans l editeur ISO
// affichait une page totalement vide apres rechargement. On affiche desormais
// un message et un bouton de reinitialisation de l espace de travail.
class PdiModuleErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { failed: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { failed: false, message: "" };
  }

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, message: error instanceof Error ? error.message : String(error) };
  }

  resetWorkspace = () => {
    try {
      const keys = [
        "pdi.activeModule.v1",
        "pdi.tabs.v1",
        "pdi.activeTabId.v1",
        "pdi.commandPromptHidden.v1",
        "pdi.workspaceVisualStyle.v1",
      ];
      keys.forEach(k => window.localStorage.removeItem(k));
      window.localStorage.setItem("pdi.activeModule.v1", "isometric");
    } catch {}
    window.location.reload();
  };

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div style={{ minHeight: "100vh", background: "#070B12", color: "#E5EDF8", display: "grid", placeItems: "center", padding: 24, fontFamily: "Inter, system-ui, sans-serif" }}>
        <div style={{ maxWidth: 620, border: "1px solid rgba(103,232,249,.35)", borderRadius: 20, padding: 24, background: "linear-gradient(180deg,#111C2A,#08111C)" }}>
          <div style={{ fontSize: 11, fontWeight: 900, textTransform: "uppercase", color: "#67E8F9" }}>Espace de travail PD&amp;I</div>
          <h2 style={{ margin: "8px 0 10px", fontSize: 22 }}>Le module n a pas pu s afficher</h2>
          <p style={{ color: "#AFC4DD", fontWeight: 700, lineHeight: 1.6 }}>
            Une erreur est survenue au chargement. Vos plans enregistres ne sont pas perdus :
            seuls les reglages d affichage vont etre reinitialises.
          </p>
          <pre style={{ background: "#050B12", border: "1px solid rgba(103,232,249,.25)", borderRadius: 10, padding: 10, color: "#A7F3D0", fontSize: 11, whiteSpace: "pre-wrap" }}>{this.state.message}</pre>
          <button type="button" onClick={this.resetWorkspace} style={{ marginTop: 12, border: 0, borderRadius: 14, padding: "12px 16px", fontWeight: 900, color: "white", background: "linear-gradient(135deg,#0284C7,#22D3EE)", cursor: "pointer" }}>
            Reinitialiser l espace de travail
          </button>
        </div>
      </div>
    );
  }
}
import PdiBrandMark from "./PdiBrandMark";
import { PdiClientNotificationCenter } from "../notifications/PdiClientNotificationCenter";
import { Folder, FolderOpen, Plus, X, Layers, FileText, Pin, Trash2, LayoutGrid, Search, CheckSquare, Square, Home, Box, HardDrive, PenTool, FileCode, Code2, Printer, PanelLeftClose, PanelLeftOpen, Info } from "lucide-react";
import PdiIsometricEditor from "../isometric/PdiIsometricEditor";
import {
  buildScopedProjectSetupKey,
  cloneDemoOrigin,
  cloneProjectSetup,
  computeCanonicalImportContentFingerprint,
  computeCanonicalModelFingerprint,
  flushProjectSnapshotToStorage,
  hasPersistableProjectContent,
  migrateProjectFileV474,
  writeGuardedScopedProjectSetup,
  type ActiveDocumentInfoController,
  type MultiProjectImportOutcome,
  type ValidatedJsonProjectImportPayload,
} from "../isometric/engine/IsometrieModuleV48d";
import { buildIsometricAutosaveKeys } from "../isometric/state/isometricIdentityMigration";
import type { IsoProjectFileV474, PdiDemoOrigin, PdiProjectDocumentInfo } from "../isometric/types/isoGraphTypes";
import { ProjectDocumentInfoModal } from "../project/ProjectDocumentInfoModal";
import {
  buildSafeCurrentProfileHint,
  readProjectDocumentInfoSnapshot,
  resolveTabContextMenuPosition,
  resolveTabDocumentInfoTarget,
  saveProjectDocumentInfoAtomically,
  type DocumentInfoSaveResult,
} from "../project/pdiDocumentInfoController";
const SketchToIsoModule = React.lazy(() =>
  import("../sketch/SketchToIsoModule").then((m) => ({ default: m.SketchToIsoModule }))
);
// PATCH 004c : modules applicatifs PD&I
import PdiIllustratorHome from "../home/PdiIllustratorHome";
const PdiAuthPage = React.lazy(() => import("../auth/PdiAuthPage"));
import { PdiLoginLoadingOverlay } from "../auth/PdiLoginLoadingOverlay";
const GoogleDriveWorkspace = React.lazy(() =>
  import("../../components/GoogleDriveWorkspace").then((m) => ({ default: m.GoogleDriveWorkspace }))
);
import isoPiping3D from "../../assets/images/pdi_iso_piping_3d_1787006532562.jpg";
import valve3D from "../../assets/images/pdi_valve_3d_1787006543831.jpg";
import plantScan3D from "../../assets/images/pdi_plant_scan_3d_1787006555680.jpg";
import cadSpool3D from "../../assets/images/pdi_cad_spool_3d_1787006567003.jpg";
// PATCH 017K
import { pdiConfirm } from "../ui/PdiConfirm";
// PATCH 017K2
import { pdiAlert } from "../ui/PdiNotice";
// PATCH 017K2
import { PdiCompanyPanel } from "../ui/PdiCompanyPanel";
import { PdiSupabaseSuperAdminPanel } from "../superadmin/PdiSupabaseSuperAdminPanel";
const PdiFeedbackModal = React.lazy(() =>
  import("../feedback/PdiFeedbackModal").then((m) => ({ default: m.PdiFeedbackModal }))
);
import { PdiNewProjectModal } from "../modals/PdiNewProjectModal";
import {
  purgeLocalAuthCaches,
  syncVerifiedUserProfileCache,
} from "../../lib/localAuthCache";
import type {
  WorkspaceSessionResolution,
  PdiUserProfile,
} from "../../types/pdiAuthTypes";
import {
  attachSupabaseAuthMonitor,
  clearPendingSupabaseRecoveryHint,
  clearSensitiveAuthParamsFromUrl,
  inspectSupabaseRecoveryUrlHint,
  logoutSupabase,
  updateSupabaseUserPassword,
  type SupabaseClientAuthUser,
} from "../../lib/supabaseAuth";
import { isRestrictedAdminView, getAuthorizedView } from "../../security/clientAuthorization";
import { projectsApi } from "../../lib/pdiApiClient";
import {
  SANDBOX_BANNER_LINES,
  SANDBOX_STORAGE_PREFIX,
  isStagingSandboxMode,
  resolveScopedStorageKey,
  resetSandboxLocalStorageOnly,
  seedSandboxDefaultProjectIfEmpty,
  getSandboxSyntheticProfile,
  getSandboxSyntheticAuthUser,
} from "../../lib/stagingSandbox";
import { ClarityConsentBanner } from "../../components/ClarityConsentBanner";
import {
  readClarityConsentState,
  saveClarityConsentDecision,
  type ClarityConsentState,
} from "../../lib/clarityConsentStorage";
import {
  getClarityGovernanceState,
  revokeClarityConsent,
} from "../../lib/clarity";
import {
  neutralizeClarityOnLogoutOrExit,
  shouldRenderClarityConsentUi,
  syncClarityLifecycle,
} from "../../lib/clarityLifecycle";

export type PdiModule = "home" | "isometric" | "drive" | "vision" | "sketch" | "cad" | "json" | "pdf" | "projects" | "assistant" | "profile" | "subscription" | "super_admin_console" | "license_keys";
export type PdiWorkspaceTab = {
  id: string;
  title: string;
  module: PdiModule;
  projectId: string;
  dirty?: boolean;
  createdAt: string;
  demoOrigin?: PdiDemoOrigin;
};

// PATCH 004c : cle de session de l'etape publique.
const PDI_STAGE_KEY = "pdi.stage.v4";
const PDI_TABS_KEY = "pdi.tabs.v1";
const PDI_ACTIVE_TAB_KEY = "pdi.activeTabId.v1";
const PDI_AUTH_KEY = "pdi.auth.mode.v1";

export function getStagingSandboxBannerSpec(explicitEnv?: Record<string, unknown>) {
  return {
    visible: isStagingSandboxMode(explicitEnv),
    dismissible: false as const,
    lines: SANDBOX_BANNER_LINES,
  };
}

/**
 * Protection C4 & STAGING-00-B4-E :
 * Bandeau permanent, non masquable, visible sur tous les écrans (accueil, connexion, espace de travail,
 * changement de module) sans aucun bouton de fermeture ni privilège Super Admin.
 */
export function StagingSandboxBanner({
  onResetSandboxTestData,
}: {
  onResetSandboxTestData?: () => void;
}) {
  return (
    <div
      data-testid="pdi-staging-sandbox-banner"
      data-dismissible="false"
      role="region"
      aria-label="Bandeau permanent environnement Sandbox"
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        zIndex: 99999,
        background: "linear-gradient(90deg, #451a03 0%, #78350f 50%, #451a03 100%)",
        borderBottom: "2px solid #f59e0b",
        color: "#fef3c7",
        padding: "4px 14px",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        fontSize: 11,
        fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
        boxShadow: "0 4px 20px rgba(0,0,0,0.65)",
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, fontWeight: 900, letterSpacing: "0.03em" }}>
        <span style={{ background: "#f59e0b", color: "#09090b", padding: "2px 8px", borderRadius: 4, fontWeight: 900 }}>
          {SANDBOX_BANNER_LINES[0]}
        </span>
        <span style={{ color: "#fde68a" }}>•</span>
        <span>{SANDBOX_BANNER_LINES[1]}</span>
        <span style={{ color: "#fde68a" }}>•</span>
        <span style={{ color: "#fca5a5" }}>{SANDBOX_BANNER_LINES[2]}</span>
        <span style={{ color: "#fde68a" }}>•</span>
        <span style={{ color: "#fde68a", fontWeight: 900 }}>{SANDBOX_BANNER_LINES[3]}</span>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span
          data-testid="pdi-sandbox-synthetic-role-badge"
          style={{
            background: "rgba(0,0,0,0.45)",
            border: "1px solid rgba(253, 230, 138, 0.45)",
            color: "#fef3c7",
            borderRadius: 6,
            padding: "2px 8px",
            fontSize: 10,
            fontWeight: 800,
          }}
        >
          Profil local : Client Ingénieur (aucun privilège Super Admin)
        </span>
        {onResetSandboxTestData ? (
          <button
            type="button"
            data-testid="pdi-sandbox-reset-button"
            onClick={onResetSandboxTestData}
            style={{
              background: "#991b1b",
              border: "1px solid #f87171",
              color: "#ffffff",
              borderRadius: 6,
              padding: "2px 10px",
              fontSize: 10,
              fontWeight: 900,
              cursor: "pointer",
            }}
            title="Supprimer exclusivement les clés localStorage pdi.sandbox.staging.v1.*"
          >
            Réinitialiser données Sandbox
          </button>
        ) : null}
      </div>
    </div>
  );
}

// PATCH 017B : modules reellement rendus par la coquille.
// Un module absent de cette liste (ex: "projects" ou une valeur heritee)
// provoquait un espace de travail vide apres rechargement.
const PDI_RENDERABLE_MODULES: PdiModule[] = [
  "home", "isometric", "drive", "vision", "sketch", "cad", "json", "pdf",
  "projects", "assistant", "profile", "subscription",
  "super_admin_console", "license_keys",
];

// PATCH 017F1 : index des projets PD&I de ce poste.
// Un projet survit a la fermeture de son onglet : il reste ouvrable depuis
// l ecran Mes projets, avec sa propre sauvegarde locale.
const PDI_PROJECT_INDEX_KEY = "pdi.projects.index.v1";

/**
 * LOT P0-1.3 — Déclenche un flush synchrone immédiat du projet actif avant tout changement d'onglet,
 * démontage, navigation ou changement de compte afin d'éviter la perte des modifications < 700 ms.
 */
export function pdiFlushActiveProject(): void {
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("pdi:flush-active-project"));
    }
  } catch {}
}

let pdiProjectIdSeq = 0;

/**
 * LOT P0-1 R2.1.4 — Génère un identifiant projet unique et rétrocompatible `project-...`
 * résistant aux collisions même lors de créations successives dans la même milliseconde.
 */
export function generateUniquePdiProjectId(nowMs: number = Date.now()): string {
  pdiProjectIdSeq = (pdiProjectIdSeq + 1) % 1679616;
  const ts = Math.max(0, Math.floor(nowMs)).toString(36);
  const seq = pdiProjectIdSeq.toString(36).padStart(2, "0");
  let entropy = "";
  try {
    if (typeof globalThis !== "undefined" && globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
      entropy = globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    } else if (typeof globalThis !== "undefined" && globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
      const buf = new Uint32Array(2);
      globalThis.crypto.getRandomValues(buf);
      entropy = `${buf[0].toString(36)}${buf[1].toString(36)}`.slice(0, 8);
    }
  } catch {
    // Fallback below
  }
  if (!entropy) {
    entropy = Math.random().toString(36).slice(2, 10).padEnd(6, "0");
  }
  return `project-${ts}-${seq}${entropy}`;
}

let pdiTabIdSeq = 0;

export function generateUniquePdiTabId(nowMs: number = Date.now()): string {
  pdiTabIdSeq = (pdiTabIdSeq + 1) % 1679616;
  const ts = Math.max(0, Math.floor(nowMs)).toString(36);
  const seq = pdiTabIdSeq.toString(36).padStart(2, "0");
  return `tab-${ts}-${seq}`;
}

export interface OrchestratedMultiProjectImportResult extends MultiProjectImportOutcome {
  nextTabs: PdiWorkspaceTab[];
  nextActiveTabId: string | null;
  persistedSnapshot?: IsoProjectFileV474;
  rollbackOk?: boolean;
  rollbackFailedKeys?: string[];
}

export type StoredProjectSlotStatus =
  | "absent"
  | "readable"
  | "invalid_json"
  | "owner_mismatch"
  | "storage_error"
  | "key_unavailable";

export interface StoredProjectSlotInspection {
  status: StoredProjectSlotStatus;
  snapshot?: IsoProjectFileV474;
  reason?: string;
}

interface CapturedStorageEntry {
  key: string;
  existed: boolean;
  previousValue: string | null;
}

interface RollbackReport {
  ok: boolean;
  failedKeys: string[];
  details: string[];
}

const MAX_PROJECT_ID_ALLOCATION_ATTEMPTS = 16;

function deriveImportedTabTitle(snapshot: IsoProjectFileV474, fileName: string): string {
  const fromProject = typeof snapshot.project?.name === "string" ? snapshot.project.name.trim() : "";
  if (fromProject) return fromProject;
  const fromFile = fileName.replace(/\.json$/i, "").trim();
  return fromFile || "Projet importé";
}

function inspectStorageKeyAbsence(
  storage: Storage,
  key: string,
): { absent: boolean; reason?: string } {
  if (!key) {
    return { absent: false, reason: "Clé de stockage indisponible." };
  }
  try {
    const value = storage.getItem(key);
    if (value !== null) {
      return { absent: false, reason: `Emplacement déjà occupé (${key}).` };
    }
    return { absent: true };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { absent: false, reason: `Erreur de lecture du stockage (${key}): ${msg}` };
  }
}

/**
 * LOT P0-1 R2.2 FIX-01.2 — Inspection explicite d'un emplacement projet.
 * Distingue absence confirmée, contenu lisible, JSON invalide, mismatch propriétaire,
 * erreur d'accès stockage et clé indisponible. Seul "absent" est considéré libre.
 */
export function inspectStoredProjectSlot(
  storage: Storage,
  ownerUid: string,
  projectId: string,
  env?: Record<string, unknown>,
): StoredProjectSlotInspection {
  let keys: ReturnType<typeof buildIsometricAutosaveKeys>;
  try {
    keys = buildIsometricAutosaveKeys(ownerUid, projectId, env);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { status: "key_unavailable", reason: `Impossible de calculer la clé projet: ${msg}` };
  }
  if (!keys.current) {
    return { status: "key_unavailable", reason: "Clé autosave indisponible." };
  }

  let raw: string | null;
  try {
    raw = storage.getItem(keys.current);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { status: "storage_error", reason: `Erreur de lecture de l'emplacement (${keys.current}): ${msg}` };
  }

  if (raw === null) {
    return { status: "absent" };
  }

  if (!raw.trim()) {
    return { status: "invalid_json", reason: `Emplacement existant mais vide/invalide (${keys.current}).` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: "invalid_json", reason: `JSON stocké invalide ou illisible (${keys.current}).` };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { status: "invalid_json", reason: `Structure JSON stockée invalide (${keys.current}).` };
  }

  const rawOwnerUid =
    typeof (parsed as { project?: { ownerUid?: unknown } }).project?.ownerUid === "string"
      ? ((parsed as { project: { ownerUid: string } }).project.ownerUid).trim()
      : "";
  if (rawOwnerUid && rawOwnerUid !== ownerUid) {
    return { status: "owner_mismatch", reason: `Emplacement appartenant à un autre utilisateur (${keys.current}).` };
  }

  try {
    const migrated = migrateProjectFileV474(parsed as Record<string, unknown>, ownerUid);
    if (migrated.project.ownerUid !== ownerUid) {
      return { status: "owner_mismatch", reason: `Propriétaire incompatible dans l'emplacement (${keys.current}).` };
    }
    return { status: "readable", snapshot: migrated };
  } catch {
    return { status: "invalid_json", reason: `Snapshot stocké incompatible ou corrompu (${keys.current}).` };
  }
}

function isProjectIdSafeCandidate(candidate: string): boolean {
  if (!candidate || typeof candidate !== "string") return false;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed !== candidate || trimmed.length > 128) return false;
  if (trimmed === "default" || trimmed === "null" || trimmed === "undefined" || trimmed === "NaN") {
    return false;
  }
  return /^[A-Za-z0-9_-]+$/.test(trimmed);
}

interface ProjectIdAllocationResult {
  ok: boolean;
  projectId?: string;
  reason?: string;
}

interface CaptureStorageKeyResult {
  ok: boolean;
  entry?: CapturedStorageEntry;
  reason?: string;
}

interface StorageWriteVerifyResult {
  ok: boolean;
  reason?: string;
}

/**
 * LOT P0-1 R2.2 FIX-01.2 — Allocation stricte d'un nouvel identifiant projet vérifié absent.
 * Aucun fallback non vérifié : si aucun emplacement confirmé absent n'est trouvé après
 * MAX_PROJECT_ID_ALLOCATION_ATTEMPTS tentatives, l'import doit être annulé.
 */
function allocateUnusedProjectId(
  ownerUid: string,
  activeProjectId: string,
  tabs: PdiWorkspaceTab[],
  storage: Storage,
  generator: () => string,
  env?: Record<string, unknown>,
  maxAttempts: number = MAX_PROJECT_ID_ALLOCATION_ATTEMPTS,
): ProjectIdAllocationResult {
  const usedIds = new Set<string>([activeProjectId, ...tabs.map((t) => t.projectId)]);
  let lastReason = "Aucun identifiant libre confirmé dans le stockage.";
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const candidate = generator();
    if (!isProjectIdSafeCandidate(candidate)) {
      lastReason = "Identifiant généré invalide ou réservé.";
      continue;
    }
    if (usedIds.has(candidate)) {
      lastReason = "Collision avec un onglet ou projet déjà ouvert.";
      continue;
    }

    const slot = inspectStoredProjectSlot(storage, ownerUid, candidate, env);
    if (slot.status !== "absent") {
      lastReason = slot.reason || `Emplacement non libre (${slot.status}).`;
      continue;
    }

    let candidateKeys: ReturnType<typeof buildIsometricAutosaveKeys>;
    let candidateSetupKey: string;
    try {
      candidateKeys = buildIsometricAutosaveKeys(ownerUid, candidate, env);
      candidateSetupKey = buildScopedProjectSetupKey(ownerUid, candidate, env);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      lastReason = `Impossible de dériver les clés du nouvel ID: ${msg}`;
      continue;
    }

    const prevCheck = inspectStorageKeyAbsence(storage, candidateKeys.previous);
    if (!prevCheck.absent) {
      lastReason = prevCheck.reason || "Emplacement archive précédente non libre.";
      continue;
    }
    const corruptCheck = inspectStorageKeyAbsence(storage, candidateKeys.corrupt);
    if (!corruptCheck.absent) {
      lastReason = corruptCheck.reason || "Emplacement archive corrompue non libre.";
      continue;
    }
    const setupCheck = inspectStorageKeyAbsence(storage, candidateSetupKey);
    if (!setupCheck.absent) {
      lastReason = setupCheck.reason || "Emplacement fiche projet non libre.";
      continue;
    }

    return { ok: true, projectId: candidate };
  }
  return {
    ok: false,
    reason: `Impossible d'allouer un identifiant projet libre vérifié après ${maxAttempts} tentatives (${lastReason}). Import annulé.`,
  };
}

function captureStorageKeyState(
  storage: Storage,
  key: string,
  protectedKeys: Set<string>,
): CaptureStorageKeyResult {
  if (!key) {
    return { ok: false, reason: "Clé de stockage cible indisponible." };
  }
  if (protectedKeys.has(key)) {
    return { ok: false, reason: `Clé protégée du projet actif A ciblée (${key}) : opération bloquée.` };
  }
  try {
    const previousValue = storage.getItem(key);
    return {
      ok: true,
      entry: {
        key,
        existed: previousValue !== null,
        previousValue,
      },
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `Impossible de lire l'état initial de ${key} : ${msg}` };
  }
}

function writeAndVerifyStorageKey(
  storage: Storage,
  key: string,
  value: string,
  protectedKeys: Set<string>,
): StorageWriteVerifyResult {
  if (!key) {
    return { ok: false, reason: "Clé de stockage cible indisponible." };
  }
  if (protectedKeys.has(key)) {
    return { ok: false, reason: `Écriture bloquée sur une clé protégée du projet actif A (${key}).` };
  }
  try {
    storage.setItem(key, value);
    const readBack = storage.getItem(key);
    if (readBack !== value) {
      return { ok: false, reason: `Vérification d'écriture échouée pour ${key} (contenu relu différent).` };
    }
    return { ok: true };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `Échec d'écriture dans ${key} : ${msg}` };
  }
}

function rollbackCapturedEntries(
  storage: Storage,
  entries: CapturedStorageEntry[],
  protectedKeys: Set<string>,
): RollbackReport {
  const failedKeys: string[] = [];
  const details: string[] = [];

  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry || !entry.key) continue;
    if (protectedKeys.has(entry.key)) {
      failedKeys.push(entry.key);
      details.push(`${entry.key}: ignoré (clé protégée du projet actif A)`);
      continue;
    }
    try {
      if (entry.existed && entry.previousValue !== null) {
        storage.setItem(entry.key, entry.previousValue);
        const restored = storage.getItem(entry.key);
        if (restored !== entry.previousValue) {
          failedKeys.push(entry.key);
          details.push(`${entry.key}: restauration non confirmée après écriture`);
        }
      } else {
        storage.removeItem(entry.key);
        const afterRemove = storage.getItem(entry.key);
        if (afterRemove !== null) {
          failedKeys.push(entry.key);
          details.push(`${entry.key}: suppression non confirmée lors du rollback`);
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      failedKeys.push(entry.key);
      details.push(`${entry.key}: ${msg}`);
    }
  }

  return {
    ok: failedKeys.length === 0,
    failedKeys,
    details,
  };
}

function formatFailureWithRollback(
  baseReason: string,
  rollback: RollbackReport,
): string {
  if (rollback.ok) return baseReason;
  return `${baseReason} | Échec partiel du rollback sur : ${rollback.details.join(" ; ")}`;
}

/**
 * LOT P0-1 R2.2 + FIX-01 — Orchestration centrale, isolée et fonctionnellement atomique
 * d'un import JSON multi-projets :
 * 1. Exécute et vérifie le flush protégé R2.1 du projet actif A avant toute écriture de B.
 * 2. Inspecte strictement l'emplacement cible (seul "absent" est libre ; illisible/invalide/inaccessible = occupé).
 * 3. Capture les anciennes valeurs des clés à modifier sans jamais toucher aux clés protégées de A.
 * 4. Persiste et vérifie snapshot B, projectSetup B, index projets, index onglets puis onglet actif en dernier.
 * 5. En cas d'échec, effectue un rollback contrôlé et retourne ok: false avec diagnostic explicite.
 */
export function orchestrateMultiProjectJsonImport(params: {
  payload: ValidatedJsonProjectImportPayload;
  ownerUid: string | null | undefined;
  workspaceTabs: PdiWorkspaceTab[];
  activeTabId: string | null;
  activeProjectId: string;
  storage?: Storage | null;
  env?: Record<string, unknown>;
  generateProjectId?: () => string;
  generateTabId?: () => string;
  maxIdAllocationAttempts?: number;
}): OrchestratedMultiProjectImportResult {
  const {
    payload,
    workspaceTabs,
    activeTabId,
    activeProjectId,
    env,
  } = params;
  const generateProjectId = params.generateProjectId || generateUniquePdiProjectId;
  const generateTabId = params.generateTabId || generateUniquePdiTabId;
  const storage =
    params.storage !== undefined
      ? params.storage
      : typeof window !== "undefined"
        ? window.localStorage
        : null;

  const normalizedUid = typeof params.ownerUid === "string" ? params.ownerUid.trim() : "";
  const normalizedActiveProjectId =
    typeof activeProjectId === "string" && activeProjectId.trim() ? activeProjectId.trim() : "default";

  if (!normalizedUid || !storage) {
    return {
      ok: false,
      action: "rejected",
      reason: "Utilisateur non identifié ou stockage local indisponible.",
      nextTabs: workspaceTabs,
      nextActiveTabId: activeTabId,
    };
  }

  // R22.3 — Préservation obligatoire du projet actif A avant toute ouverture de B
  const activeKeysA = buildIsometricAutosaveKeys(normalizedUid, normalizedActiveProjectId, env);
  const activeSetupKeyA = buildScopedProjectSetupKey(normalizedUid, normalizedActiveProjectId, env);
  const protectedKeysA = new Set<string>(
    [activeKeysA.current, activeKeysA.previous, activeKeysA.corrupt, activeKeysA.legacy, activeSetupKeyA].filter(Boolean)
  );

  const flushRes = payload.flushActiveProject();
  if (!flushRes || !flushRes.ok) {
    return {
      ok: false,
      action: "cancelled_flush_failed",
      reason:
        flushRes?.error ||
        "Échec de sauvegarde du projet actif : ouverture du fichier importé annulée.",
      nextTabs: workspaceTabs,
      nextActiveTabId: activeTabId,
    };
  }

  // Vérification que l'archive éventuellement écrite pour A correspond toujours à (normalizedUid, normalizedActiveProjectId)
  let storedRawA: string | null = null;
  if (activeKeysA.current) {
    try {
      storedRawA = storage.getItem(activeKeysA.current);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        action: "cancelled_flush_failed",
        reason: `Erreur de lecture de l'archive du projet actif A après flush (${msg}) : ouverture annulée.`,
        nextTabs: workspaceTabs,
        nextActiveTabId: activeTabId,
      };
    }
  }
  if (storedRawA) {
    try {
      const parsedA = JSON.parse(storedRawA);
      if (
        parsedA?.project?.ownerUid !== normalizedUid ||
        parsedA?.project?.id !== normalizedActiveProjectId
      ) {
        return {
          ok: false,
          action: "cancelled_flush_failed",
          reason:
            "Incohérence d'identité détectée dans l'archive du projet actif A : ouverture annulée.",
          nextTabs: workspaceTabs,
          nextActiveTabId: activeTabId,
        };
      }
    } catch {
      return {
        ok: false,
        action: "cancelled_flush_failed",
        reason: "Archive du projet actif A illisible après flush : ouverture annulée.",
        nextTabs: workspaceTabs,
        nextActiveTabId: activeTabId,
      };
    }
  }

  // Assurer que l'onglet du projet actif A reste bien présent dans workspaceTabs si la session était implicite
  const baseTabs: PdiWorkspaceTab[] = [...workspaceTabs];
  if (!baseTabs.some((t) => t.projectId === normalizedActiveProjectId)) {
    let activeTitle = "Projet actif";
    if (storedRawA) {
      try {
        const parsedA = JSON.parse(storedRawA);
        if (typeof parsedA?.project?.name === "string" && parsedA.project.name.trim()) {
          activeTitle = parsedA.project.name.trim();
        }
      } catch {
        // parsedA déjà validé ci-dessus
      }
    }
    baseTabs.push({
      id: activeTabId || generateTabId(),
      title: activeTitle,
      module: "isometric",
      projectId: normalizedActiveProjectId,
      dirty: false,
      createdAt: new Date().toISOString(),
    });
  }

  const { tabsKey, activeTabKey } = resolveScopedTabsStorageKeys(normalizedUid, env);
  const indexStorageKey = resolveProjectIndexStorageKey(env, normalizedUid);

  // R22.4 + FIX-01.2 + FIX-02 R2.4/R2.5 — Résolution d'identité et inspection stricte des emplacements existants
  const incomingDemoOrigin = cloneDemoOrigin(payload.snapshot.project.demoOrigin);
  const incomingModelFingerprint = incomingDemoOrigin
    ? computeCanonicalModelFingerprint(payload.snapshot)
    : null;
  const importedFingerprint = computeCanonicalImportContentFingerprint(payload.snapshot);
  const candidateSourceId =
    payload.sourceProjectIdStatus === "valid" && payload.sourceProjectId
      ? payload.sourceProjectId
      : null;

  const isSameDemoOrigin = (a?: PdiDemoOrigin | null, b?: PdiDemoOrigin | null): boolean =>
    Boolean(a && b && a.sourceType === b.sourceType && a.sourceDemoId === b.sourceDemoId);

  const reactivateExistingTabAtomically = (paramsReactivate: {
    targetTab: PdiWorkspaceTab;
    alreadyModified?: boolean;
    reactivationReason?: string;
  }): OrchestratedMultiProjectImportResult => {
    const capTabs = captureStorageKeyState(storage, tabsKey, protectedKeysA);
    if (!capTabs.ok) {
      return {
        ok: false,
        action: "rejected",
        reason: `Réactivation impossible : ${capTabs.reason}`,
        nextTabs: workspaceTabs,
        nextActiveTabId: activeTabId,
      };
    }
    const capActiveTab = captureStorageKeyState(storage, activeTabKey, protectedKeysA);
    if (!capActiveTab.ok) {
      return {
        ok: false,
        action: "rejected",
        reason: `Réactivation impossible : ${capActiveTab.reason}`,
        nextTabs: workspaceTabs,
        nextActiveTabId: activeTabId,
      };
    }

    const touchedReactivation: CapturedStorageEntry[] = [];
    const writeTabsRes = writeAndVerifyStorageKey(
      storage,
      tabsKey,
      JSON.stringify(baseTabs),
      protectedKeysA,
    );
    if (!writeTabsRes.ok) {
      return {
        ok: false,
        action: "rejected",
        reason: `Échec de persistance de l'index des onglets lors de la réactivation : ${writeTabsRes.reason}`,
        nextTabs: workspaceTabs,
        nextActiveTabId: activeTabId,
      };
    }
    touchedReactivation.push(capTabs.entry);

    const writeActiveTabRes = writeAndVerifyStorageKey(
      storage,
      activeTabKey,
      paramsReactivate.targetTab.id,
      protectedKeysA,
    );
    if (!writeActiveTabRes.ok) {
      const rollback = rollbackCapturedEntries(storage, touchedReactivation, protectedKeysA);
      return {
        ok: false,
        action: "rejected",
        reason: formatFailureWithRollback(
          `Échec d'activation de l'onglet existant : ${writeActiveTabRes.reason}`,
          rollback,
        ),
        nextTabs: workspaceTabs,
        nextActiveTabId: activeTabId,
        rollbackOk: rollback.ok,
        rollbackFailedKeys: rollback.failedKeys.length ? rollback.failedKeys : undefined,
      };
    }

    return {
      ok: true,
      action: "reactivated_existing_tab",
      targetProjectId: paramsReactivate.targetTab.projectId,
      targetTabId: paramsReactivate.targetTab.id,
      reassignedProjectId: false,
      ...(paramsReactivate.alreadyModified !== undefined ? { alreadyModified: paramsReactivate.alreadyModified } : {}),
      ...(paramsReactivate.reactivationReason ? { reason: paramsReactivate.reactivationReason } : {}),
      nextTabs: baseTabs,
      nextActiveTabId: paramsReactivate.targetTab.id,
    };
  };

  let targetProjectId: string;
  let action: "opened_new_tab" | "reactivated_existing_tab" | "opened_copy_new_id";
  let reassignedProjectId = false;
  let alreadyModified: boolean | undefined;
  let shouldPersistProjectData = true;
  let reason: string | undefined;

  if (!candidateSourceId) {
    const allocation = allocateUnusedProjectId(
      normalizedUid,
      normalizedActiveProjectId,
      baseTabs,
      storage,
      generateProjectId,
      env,
      params.maxIdAllocationAttempts,
    );
    if (!allocation.ok) {
      return {
        ok: false,
        action: "rejected",
        reason: allocation.reason,
        nextTabs: workspaceTabs,
        nextActiveTabId: activeTabId,
      };
    }
    targetProjectId = allocation.projectId;
    action = "opened_new_tab";
    reassignedProjectId = true;
    reason =
      payload.sourceProjectIdStatus === "invalid"
        ? `Identifiant source invalide (${payload.rawSourceProjectId || ""}) remplacé par un nouvel ID unique.`
        : "Aucun identifiant source dans le JSON : nouvel ID unique généré.";
  } else if (incomingDemoOrigin && incomingModelFingerprint !== null) {
    // LOT P0-1 R2.2 FIX-02 R2.4 & R2.5 — Déduplication métier dédiée aux Démos & Exemples
    const slotInspection = inspectStoredProjectSlot(storage, normalizedUid, candidateSourceId, env);

    // 1. Recherche prioritaire par canonicalProjectId dans les onglets ouverts du même utilisateur
    let matchedDemoTab: PdiWorkspaceTab | undefined = baseTabs.find(
      (t) => t.projectId === candidateSourceId
    );
    let matchedDemoSlot: StoredProjectSlotInspection | null = matchedDemoTab ? slotInspection : null;

    // 2. Recherche secondaire par provenance persistée (sourceType, sourceDemoId) dans les onglets ouverts
    if (!matchedDemoTab) {
      let metadataFallbackTab: PdiWorkspaceTab | undefined;
      let metadataFallbackSlot: StoredProjectSlotInspection | null = null;
      for (const tab of baseTabs) {
        const tabSlot = inspectStoredProjectSlot(storage, normalizedUid, tab.projectId, env);
        if (
          tabSlot.status === "readable" &&
          tabSlot.snapshot &&
          tabSlot.snapshot.project.id === tab.projectId &&
          tabSlot.snapshot.project.ownerUid === normalizedUid
        ) {
          const tabOrigin = cloneDemoOrigin(tabSlot.snapshot.project.demoOrigin);
          if (isSameDemoOrigin(tabOrigin, incomingDemoOrigin)) {
            matchedDemoTab = tab;
            matchedDemoSlot = tabSlot;
            break;
          }
        } else if (isSameDemoOrigin(cloneDemoOrigin(tab.demoOrigin), incomingDemoOrigin)) {
          metadataFallbackTab = tab;
          metadataFallbackSlot = tabSlot;
        }
      }
      if (!matchedDemoTab && metadataFallbackTab) {
        matchedDemoTab = metadataFallbackTab;
        matchedDemoSlot = metadataFallbackSlot;
      }
    }

    if (matchedDemoTab && matchedDemoSlot) {
      if (
        matchedDemoSlot.status === "readable" &&
        matchedDemoSlot.snapshot &&
        matchedDemoSlot.snapshot.project.id === matchedDemoTab.projectId &&
        matchedDemoSlot.snapshot.project.ownerUid === normalizedUid
      ) {
        const existingOrigin = cloneDemoOrigin(matchedDemoSlot.snapshot.project.demoOrigin);
        if (existingOrigin && !isSameDemoOrigin(existingOrigin, incomingDemoOrigin)) {
          // Conflit d'origine sur le même ID : ne jamais écraser ni réactiver l'autre démo
          const allocation = allocateUnusedProjectId(
            normalizedUid,
            normalizedActiveProjectId,
            baseTabs,
            storage,
            generateProjectId,
            env,
            params.maxIdAllocationAttempts,
          );
          if (!allocation.ok) {
            return {
              ok: false,
              action: "rejected",
              reason: allocation.reason,
              nextTabs: workspaceTabs,
              nextActiveTabId: activeTabId,
            };
          }
          targetProjectId = allocation.projectId;
          action = "opened_copy_new_id";
          reassignedProjectId = true;
          reason =
            "Conflit d'origine démo sur cet identifiant : copie créée avec un nouvel ID unique sans écrasement.";
        } else if (!existingOrigin) {
          // FIX-VAL-02 : onglet historique ou projet utilisateur sans demoOrigin portant le même canonicalProjectId.
          // Reconnaissance autorisée UNIQUEMENT si l'empreinte métier canonique correspond strictement au Demo original,
          // sans jamais écrire ni attribuer demoOrigin ni écraser les données existantes.
          const existingModelFingerprint = computeCanonicalModelFingerprint(matchedDemoSlot.snapshot);
          if (
            hasPersistableProjectContent(payload.snapshot) &&
            existingModelFingerprint === incomingModelFingerprint
          ) {
            return reactivateExistingTabAtomically({
              targetTab: matchedDemoTab,
              alreadyModified: false,
              reactivationReason:
                "Onglet historique sans origine démo reconnu par empreinte métier strictement identique — réactivé sans écrasement ni attribution d'origine.",
            });
          }

          // Contenu divergent ou ambigu : ne jamais traiter ce projet comme une démo modifiée,
          // ne jamais attribuer demoOrigin, ne jamais écraser -> copie isolée avec nouvel ID unique.
          const allocation = allocateUnusedProjectId(
            normalizedUid,
            normalizedActiveProjectId,
            baseTabs,
            storage,
            generateProjectId,
            env,
            params.maxIdAllocationAttempts,
          );
          if (!allocation.ok) {
            return {
              ok: false,
              action: "rejected",
              reason: allocation.reason,
              nextTabs: workspaceTabs,
              nextActiveTabId: activeTabId,
            };
          }
          targetProjectId = allocation.projectId;
          action = "opened_copy_new_id";
          reassignedProjectId = true;
          reason =
            "Collision d'identifiant avec un projet existant sans origine démo et empreinte métier différente : copie créée avec un nouvel ID unique sans écrasement ni attribution d'origine.";
        } else {
          const existingModelFingerprint = computeCanonicalModelFingerprint(matchedDemoSlot.snapshot);
          const isDivergedFromBase =
            Boolean(existingOrigin.baseModelFingerprint) &&
            existingModelFingerprint !== existingOrigin.baseModelFingerprint;
          const isModified =
            existingModelFingerprint !== incomingModelFingerprint || isDivergedFromBase;

          // Cas A (identique) & Cas B (modifié) : réactiver l'onglet existant sans jamais écraser
          return reactivateExistingTabAtomically({
            targetTab: matchedDemoTab,
            alreadyModified: isModified,
            reactivationReason: isModified
              ? "Cette démo est déjà ouverte et contient des modifications utilisateur — onglet réactivé sans écrasement."
              : undefined,
          });
        }
      } else {
        // Emplacement ouvert correspondant à cette démo mais illisible / owner_mismatch / erreur stockage
        return {
          ok: false,
          action: "rejected",
          reason:
            matchedDemoSlot.reason ||
            `Emplacement de la démo existante non réutilisable (${matchedDemoSlot.status}) : aucune réactivation ni écrasement.`,
          nextTabs: workspaceTabs,
          nextActiveTabId: activeTabId,
        };
      }
    } else {
      // 3. Compatibilité historique contrôlée (FIX-02 R2.5) :
      // onglet ouvert sans demoOrigin, lisible, même ownerUid, modèle strictement identique.
      const historicalMatches: PdiWorkspaceTab[] = [];
      if (hasPersistableProjectContent(payload.snapshot)) {
        for (const tab of baseTabs) {
          const tabSlot = inspectStoredProjectSlot(storage, normalizedUid, tab.projectId, env);
          if (
            tabSlot.status !== "readable" ||
            !tabSlot.snapshot ||
            tabSlot.snapshot.project.id !== tab.projectId ||
            tabSlot.snapshot.project.ownerUid !== normalizedUid
          ) {
            continue;
          }
          if (cloneDemoOrigin(tabSlot.snapshot.project.demoOrigin)) {
            continue;
          }
          const existingModelFingerprint = computeCanonicalModelFingerprint(tabSlot.snapshot);
          if (existingModelFingerprint === incomingModelFingerprint) {
            historicalMatches.push(tab);
          }
        }
      }

      if (historicalMatches.length === 1) {
        return reactivateExistingTabAtomically({
          targetTab: historicalMatches[0],
          alreadyModified: false,
          reactivationReason:
            "Onglet démo historique reconnu par empreinte métier identique — réactivé sans créer de doublon.",
        });
      }

      if (historicalMatches.length > 1) {
        return {
          ok: false,
          action: "rejected",
          reason:
            "Plusieurs onglets historiques identiques détectés sans origine démo : aucune fusion ni suppression automatique effectuée.",
          nextTabs: workspaceTabs,
          nextActiveTabId: activeTabId,
        };
      }

      // Aucun onglet ouvert correspondant : vérifier l'emplacement canonique en stockage (fermé / absent / conflit)
      if (slotInspection.status === "absent") {
        const candidateKeys = buildIsometricAutosaveKeys(normalizedUid, candidateSourceId, env);
        const candidateSetupKey = buildScopedProjectSetupKey(normalizedUid, candidateSourceId, env);
        const setupCheck = inspectStorageKeyAbsence(storage, candidateSetupKey);
        const prevCheck = inspectStorageKeyAbsence(storage, candidateKeys.previous);
        if (!setupCheck.absent || !prevCheck.absent) {
          const allocation = allocateUnusedProjectId(
            normalizedUid,
            normalizedActiveProjectId,
            baseTabs,
            storage,
            generateProjectId,
            env,
            params.maxIdAllocationAttempts,
          );
          if (!allocation.ok) {
            return {
              ok: false,
              action: "rejected",
              reason: allocation.reason,
              nextTabs: workspaceTabs,
              nextActiveTabId: activeTabId,
            };
          }
          targetProjectId = allocation.projectId;
          action = "opened_copy_new_id";
          reassignedProjectId = true;
          reason = "Emplacement secondaire déjà occupé ou inaccessible : copie créée avec un nouvel ID unique.";
        } else {
          targetProjectId = candidateSourceId;
          action = "opened_new_tab";
        }
      } else if (slotInspection.status === "readable" && slotInspection.snapshot) {
        const existingOrigin = cloneDemoOrigin(slotInspection.snapshot.project.demoOrigin);
        if (
          slotInspection.snapshot.project.ownerUid === normalizedUid &&
          isSameDemoOrigin(existingOrigin, incomingDemoOrigin)
        ) {
          const existingModelFingerprint = computeCanonicalModelFingerprint(slotInspection.snapshot);
          const isModified =
            existingModelFingerprint !== incomingModelFingerprint ||
            (Boolean(existingOrigin?.baseModelFingerprint) &&
              existingModelFingerprint !== existingOrigin!.baseModelFingerprint);
          targetProjectId = candidateSourceId;
          action = "opened_new_tab";
          shouldPersistProjectData = false;
          if (isModified) {
            alreadyModified = true;
            reason =
              "Projet démo déjà enregistré avec des modifications utilisateur — rouvert sans écrasement.";
          }
        } else {
          const allocation = allocateUnusedProjectId(
            normalizedUid,
            normalizedActiveProjectId,
            baseTabs,
            storage,
            generateProjectId,
            env,
            params.maxIdAllocationAttempts,
          );
          if (!allocation.ok) {
            return {
              ok: false,
              action: "rejected",
              reason: allocation.reason,
              nextTabs: workspaceTabs,
              nextActiveTabId: activeTabId,
            };
          }
          targetProjectId = allocation.projectId;
          action = "opened_copy_new_id";
          reassignedProjectId = true;
          reason =
            "Conflit avec un projet enregistré sur l'identifiant démo : copie créée avec un nouvel ID unique sans écrasement.";
        }
      } else {
        // Emplacement existant mais invalid_json / owner_mismatch / storage_error / key_unavailable -> JAMAIS écraser ni réutiliser
        const allocation = allocateUnusedProjectId(
          normalizedUid,
          normalizedActiveProjectId,
          baseTabs,
          storage,
          generateProjectId,
          env,
          params.maxIdAllocationAttempts,
        );
        if (!allocation.ok) {
          return {
            ok: false,
            action: "rejected",
            reason: `${slotInspection.reason || "Emplacement existant occupé ou inaccessible."} ${allocation.reason}`,
            nextTabs: workspaceTabs,
            nextActiveTabId: activeTabId,
          };
        }
        targetProjectId = allocation.projectId;
        action = "opened_copy_new_id";
        reassignedProjectId = true;
        reason =
          slotInspection.reason ||
          `Emplacement existant non vérifiable (${slotInspection.status}) : copie créée avec un nouvel ID unique sans écrasement.`;
      }
    }
  } else {
    const existingTab = baseTabs.find((t) => t.projectId === candidateSourceId);
    const slotInspection = inspectStoredProjectSlot(storage, normalizedUid, candidateSourceId, env);

    if (existingTab) {
      // FIX-01.4 — Réactivation uniquement si l'onglet existe, le snapshot est lisible, propriétaire valide et contenu identique
      if (
        slotInspection.status === "readable" &&
        slotInspection.snapshot &&
        slotInspection.snapshot.project.id === existingTab.projectId &&
        slotInspection.snapshot.project.ownerUid === normalizedUid
      ) {
        const existingFingerprint = computeCanonicalImportContentFingerprint(slotInspection.snapshot);
        if (existingFingerprint === importedFingerprint) {
          return reactivateExistingTabAtomically({ targetTab: existingTab });
        }
      }

      // Même ID mais contenu divergent, illisible, propriétaire mismatch ou erreur de lecture -> jamais écraser
      const allocation = allocateUnusedProjectId(
        normalizedUid,
        normalizedActiveProjectId,
        baseTabs,
        storage,
        generateProjectId,
        env,
        params.maxIdAllocationAttempts,
      );
      if (!allocation.ok) {
        return {
          ok: false,
          action: "rejected",
          reason: allocation.reason,
          nextTabs: workspaceTabs,
          nextActiveTabId: activeTabId,
        };
      }
      targetProjectId = allocation.projectId;
      action = "opened_copy_new_id";
      reassignedProjectId = true;
      reason =
        slotInspection.status === "readable"
          ? "Même identifiant projet avec contenu divergent : copie créée avec un nouvel ID unique."
          : `Emplacement existant non réutilisable (${slotInspection.status}) : copie créée avec un nouvel ID unique.`;
    } else if (slotInspection.status === "absent") {
      // Seul un emplacement confirmé absent est libre pour une nouvelle création sous cet ID
      const candidateKeys = buildIsometricAutosaveKeys(normalizedUid, candidateSourceId, env);
      const candidateSetupKey = buildScopedProjectSetupKey(normalizedUid, candidateSourceId, env);
      const setupCheck = inspectStorageKeyAbsence(storage, candidateSetupKey);
      const prevCheck = inspectStorageKeyAbsence(storage, candidateKeys.previous);
      if (!setupCheck.absent || !prevCheck.absent) {
        const allocation = allocateUnusedProjectId(
          normalizedUid,
          normalizedActiveProjectId,
          baseTabs,
          storage,
          generateProjectId,
          env,
          params.maxIdAllocationAttempts,
        );
        if (!allocation.ok) {
          return {
            ok: false,
            action: "rejected",
            reason: allocation.reason,
            nextTabs: workspaceTabs,
            nextActiveTabId: activeTabId,
          };
        }
        targetProjectId = allocation.projectId;
        action = "opened_copy_new_id";
        reassignedProjectId = true;
        reason = "Emplacement secondaire déjà occupé ou inaccessible : copie créée avec un nouvel ID unique.";
      } else {
        targetProjectId = candidateSourceId;
        action = "opened_new_tab";
      }
    } else if (slotInspection.status === "readable" && slotInspection.snapshot) {
      // Projet fermé présent en stockage local avec le même ID
      const existingFingerprint = computeCanonicalImportContentFingerprint(slotInspection.snapshot);
      if (existingFingerprint === importedFingerprint) {
        targetProjectId = candidateSourceId;
        action = "opened_new_tab";
        shouldPersistProjectData = false;
      } else {
        const allocation = allocateUnusedProjectId(
          normalizedUid,
          normalizedActiveProjectId,
          baseTabs,
          storage,
          generateProjectId,
          env,
          params.maxIdAllocationAttempts,
        );
        if (!allocation.ok) {
          return {
            ok: false,
            action: "rejected",
            reason: allocation.reason,
            nextTabs: workspaceTabs,
            nextActiveTabId: activeTabId,
          };
        }
        targetProjectId = allocation.projectId;
        action = "opened_copy_new_id";
        reassignedProjectId = true;
        reason =
          "Conflit avec un projet enregistré de même identifiant et contenu différent : copie créée avec un nouvel ID unique.";
      }
    } else {
      // Emplacement existant mais invalid_json / owner_mismatch / storage_error / key_unavailable -> JAMAIS écraser ni réutiliser
      const allocation = allocateUnusedProjectId(
        normalizedUid,
        normalizedActiveProjectId,
        baseTabs,
        storage,
        generateProjectId,
        env,
        params.maxIdAllocationAttempts,
      );
      if (!allocation.ok) {
        return {
          ok: false,
          action: "rejected",
          reason: `${slotInspection.reason || "Emplacement existant occupé ou inaccessible."} ${allocation.reason}`,
          nextTabs: workspaceTabs,
          nextActiveTabId: activeTabId,
        };
      }
      targetProjectId = allocation.projectId;
      action = "opened_copy_new_id";
      reassignedProjectId = true;
      reason =
        slotInspection.reason ||
        `Emplacement existant non vérifiable (${slotInspection.status}) : copie créée avec un nouvel ID unique sans écrasement.`;
    }
  }

  // Sécurité absolue : ne jamais écrire le nouveau projet B dans l'emplacement du projet actif A
  const targetKeys = buildIsometricAutosaveKeys(normalizedUid, targetProjectId, env);
  const targetSetupKey = buildScopedProjectSetupKey(normalizedUid, targetProjectId, env);
  if (
    !targetKeys.current ||
    !targetSetupKey ||
    targetProjectId === normalizedActiveProjectId ||
    protectedKeysA.has(targetKeys.current) ||
    protectedKeysA.has(targetSetupKey)
  ) {
    return {
      ok: false,
      action: "rejected",
      reason: "Collision d'emplacement avec le projet actif A : écriture bloquée.",
      nextTabs: workspaceTabs,
      nextActiveTabId: activeTabId,
    };
  }

  // FIX-01.3 — Étape 1 : Capturer les anciennes valeurs de toutes les clés susceptibles d'être modifiées
  const capIndex = captureStorageKeyState(storage, indexStorageKey, protectedKeysA);
  if (!capIndex.ok) {
    return {
      ok: false,
      action: "rejected",
      reason: `Lecture préalable de l'index des projets échouée : ${capIndex.reason}`,
      nextTabs: workspaceTabs,
      nextActiveTabId: activeTabId,
    };
  }
  const capTabs = captureStorageKeyState(storage, tabsKey, protectedKeysA);
  if (!capTabs.ok) {
    return {
      ok: false,
      action: "rejected",
      reason: `Lecture préalable de l'index des onglets échouée : ${capTabs.reason}`,
      nextTabs: workspaceTabs,
      nextActiveTabId: activeTabId,
    };
  }
  const capActiveTab = captureStorageKeyState(storage, activeTabKey, protectedKeysA);
  if (!capActiveTab.ok) {
    return {
      ok: false,
      action: "rejected",
      reason: `Lecture préalable de l'onglet actif échouée : ${capActiveTab.reason}`,
      nextTabs: workspaceTabs,
      nextActiveTabId: activeTabId,
    };
  }

  let capTargetSnapshot: CapturedStorageEntry | null = null;
  let capTargetPrevious: CapturedStorageEntry | null = null;
  let capTargetSetup: CapturedStorageEntry | null = null;
  if (shouldPersistProjectData) {
    const resSnapCap = captureStorageKeyState(storage, targetKeys.current, protectedKeysA);
    if (!resSnapCap.ok) {
      return {
        ok: false,
        action: "rejected",
        reason: `Lecture préalable de l'emplacement snapshot cible échouée : ${resSnapCap.reason}`,
        nextTabs: workspaceTabs,
        nextActiveTabId: activeTabId,
      };
    }
    if (resSnapCap.entry.existed) {
      return {
        ok: false,
        action: "rejected",
        reason: "Collision détectée avant écriture : l'emplacement cible n'est pas vide.",
        nextTabs: workspaceTabs,
        nextActiveTabId: activeTabId,
      };
    }
    capTargetSnapshot = resSnapCap.entry;

    const resPrevCap = captureStorageKeyState(storage, targetKeys.previous, protectedKeysA);
    if (!resPrevCap.ok) {
      return {
        ok: false,
        action: "rejected",
        reason: `Lecture préalable de l'archive précédente cible échouée : ${resPrevCap.reason}`,
        nextTabs: workspaceTabs,
        nextActiveTabId: activeTabId,
      };
    }
    capTargetPrevious = resPrevCap.entry;

    const resSetupCap = captureStorageKeyState(storage, targetSetupKey, protectedKeysA);
    if (!resSetupCap.ok) {
      return {
        ok: false,
        action: "rejected",
        reason: `Lecture préalable de la fiche projet cible échouée : ${resSetupCap.reason}`,
        nextTabs: workspaceTabs,
        nextActiveTabId: activeTabId,
      };
    }
    capTargetSetup = resSetupCap.entry;
  }

  // Préparer et valider l'index des projets avant toute écriture
  let nextProjectIndexList: PdiProjectIndexEntry[];
  try {
    const rawIdx = capIndex.entry.previousValue;
    const parsedIdx = rawIdx ? JSON.parse(rawIdx) : [];
    if (!Array.isArray(parsedIdx)) {
      return {
        ok: false,
        action: "rejected",
        reason: "Index des projets existant invalide (format non tableau) : import annulé sans écrasement.",
        nextTabs: workspaceTabs,
        nextActiveTabId: activeTabId,
      };
    }
    nextProjectIndexList = parsedIdx.filter((entry) => entry && typeof entry.projectId === "string");
  } catch {
    return {
      ok: false,
      action: "rejected",
      reason: "Index des projets existant illisible (JSON invalide) : import annulé sans écrasement.",
      nextTabs: workspaceTabs,
      nextActiveTabId: activeTabId,
    };
  }

  const finalSnapshot: IsoProjectFileV474 = {
    ...payload.snapshot,
    project: {
      ...payload.snapshot.project,
      id: targetProjectId,
      ownerUid: normalizedUid,
      ...(incomingDemoOrigin ? { demoOrigin: incomingDemoOrigin } : {}),
    },
  };

  const resolvedTitle = deriveImportedTabTitle(finalSnapshot, payload.fileName);
  const nextTabId = generateTabId();
  const nextTab: PdiWorkspaceTab = {
    id: nextTabId,
    title: resolvedTitle,
    module: "isometric",
    projectId: targetProjectId,
    dirty: false,
    createdAt: new Date().toISOString(),
    ...(incomingDemoOrigin ? { demoOrigin: incomingDemoOrigin } : {}),
  };
  const nextTabs = [...baseTabs, nextTab];

  const nowIso = new Date().toISOString();
  const existingEntry = nextProjectIndexList.find((item) => item.projectId === targetProjectId);
  if (existingEntry) {
    existingEntry.title = resolvedTitle;
    existingEntry.module = "isometric";
    existingEntry.updatedAt = nowIso;
    if (incomingDemoOrigin) {
      existingEntry.demoOrigin = incomingDemoOrigin;
    }
  } else {
    nextProjectIndexList.push({
      projectId: targetProjectId,
      title: resolvedTitle,
      module: "isometric",
      updatedAt: nowIso,
      ...(incomingDemoOrigin ? { demoOrigin: incomingDemoOrigin } : {}),
    });
  }

  const touchedEntries: CapturedStorageEntry[] = [];
  const abortWithRollback = (baseReason: string): OrchestratedMultiProjectImportResult => {
    const rollback = rollbackCapturedEntries(storage, touchedEntries, protectedKeysA);
    return {
      ok: false,
      action: "rejected",
      reason: formatFailureWithRollback(baseReason, rollback),
      nextTabs: workspaceTabs,
      nextActiveTabId: activeTabId,
      rollbackOk: rollback.ok,
      rollbackFailedKeys: rollback.failedKeys.length ? rollback.failedKeys : undefined,
    };
  };

  // FIX-01.3 — Étapes 4 & 5 : Persister snapshot B et projectSetup B (avec garde-fous R2.1)
  if (shouldPersistProjectData && capTargetSnapshot && capTargetSetup) {
    const persistSnapshotRes = flushProjectSnapshotToStorage({
      snapshot: finalSnapshot,
      currentKey: targetKeys.current,
      previousKey: targetKeys.previous,
      expectedUserUid: normalizedUid,
      activeProjectKey: targetProjectId,
      engineProjectIdRef: targetProjectId,
      forceEvenIfEmpty: true,
      storage,
      env,
    });

    if (!persistSnapshotRes.ok) {
      // Vérifier si une écriture partielle a malgré tout laissé une trace dans targetKeys.current
      try {
        if (storage.getItem(targetKeys.current) !== null) {
          touchedEntries.push(capTargetSnapshot);
        }
      } catch {
        touchedEntries.push(capTargetSnapshot);
      }
      if (capTargetPrevious && !capTargetPrevious.existed) {
        try {
          if (storage.getItem(targetKeys.previous) !== null) {
            touchedEntries.push(capTargetPrevious);
          }
        } catch {
          touchedEntries.push(capTargetPrevious);
        }
      }
      if (touchedEntries.length > 0) {
        return abortWithRollback(
          persistSnapshotRes.error || "Échec de persistance du snapshot importé.",
        );
      }
      return {
        ok: false,
        action: "rejected",
        reason: persistSnapshotRes.error || "Échec de persistance du snapshot importé.",
        nextTabs: workspaceTabs,
        nextActiveTabId: activeTabId,
      };
    }

    touchedEntries.push(capTargetSnapshot);
    if (capTargetPrevious) {
      try {
        if (storage.getItem(targetKeys.previous) !== capTargetPrevious.previousValue) {
          touchedEntries.push(capTargetPrevious);
        }
      } catch {
        touchedEntries.push(capTargetPrevious);
      }
    }

    // Double vérification de lecture du snapshot B
    try {
      const persistedSnapRaw = storage.getItem(targetKeys.current);
      if (!persistedSnapRaw) {
        return abortWithRollback("Vérification post-écriture du snapshot importé échouée.");
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return abortWithRollback(`Erreur de relecture du snapshot importé : ${msg}`);
    }

    const setupToPersist = finalSnapshot.project.projectSetup
      ? cloneProjectSetup(finalSnapshot.project.projectSetup)
      : cloneProjectSetup(PDI_DEFAULT_PROJECT_SETUP);
    const persistSetupRes = writeGuardedScopedProjectSetup({
      userUid: normalizedUid,
      activeProjectKey: targetProjectId,
      engineProjectIdRef: targetProjectId,
      snapshotProjectId: finalSnapshot.project.id,
      setup: setupToPersist,
      storage,
      env,
    });

    if (!persistSetupRes.ok) {
      try {
        if (storage.getItem(targetSetupKey) !== capTargetSetup.previousValue) {
          touchedEntries.push(capTargetSetup);
        }
      } catch {
        touchedEntries.push(capTargetSetup);
      }
      return abortWithRollback(
        persistSetupRes.error || "Échec de persistance de la fiche projet importée.",
      );
    }
    touchedEntries.push(capTargetSetup);

    try {
      if (!storage.getItem(targetSetupKey)) {
        return abortWithRollback("Vérification post-écriture de la fiche projet importée échouée.");
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return abortWithRollback(`Erreur de relecture de la fiche projet importée : ${msg}`);
    }
  }

  // FIX-01.3 — Étape 6 : Persister et vérifier l'index des projets
  const writeIndexRes = writeAndVerifyStorageKey(
    storage,
    indexStorageKey,
    JSON.stringify(nextProjectIndexList),
    protectedKeysA,
  );
  if (!writeIndexRes.ok) {
    return abortWithRollback(`Échec de persistance de l'index des projets : ${writeIndexRes.reason}`);
  }
  touchedEntries.push(capIndex.entry);

  // Persister et vérifier l'index des onglets
  const writeTabsRes = writeAndVerifyStorageKey(
    storage,
    tabsKey,
    JSON.stringify(nextTabs),
    protectedKeysA,
  );
  if (!writeTabsRes.ok) {
    return abortWithRollback(`Échec de persistance de l'index des onglets : ${writeTabsRes.reason}`);
  }
  touchedEntries.push(capTabs.entry);

  // FIX-01.3 — Étape 7 : Persister et vérifier l'onglet actif EN DERNIER
  const writeActiveTabRes = writeAndVerifyStorageKey(
    storage,
    activeTabKey,
    nextTabId,
    protectedKeysA,
  );
  if (!writeActiveTabRes.ok) {
    return abortWithRollback(`Échec d'activation du nouvel onglet : ${writeActiveTabRes.reason}`);
  }

  // Étape 8 : Confirmer le succès uniquement après vérification complète de toutes les écritures
  return {
    ok: true,
    action,
    targetProjectId,
    targetTabId: nextTabId,
    reassignedProjectId,
    ...(alreadyModified !== undefined ? { alreadyModified } : {}),
    reason,
    nextTabs,
    nextActiveTabId: nextTabId,
    persistedSnapshot: finalSnapshot,
  };
}

/**
 * LOT P0-1 R2.2 FIX-02 R1 — Alias sémantique vers l'orchestrateur unique R2.2 FIX-01
 * partagé entre l'import JSON et l'ouverture multi-onglets des Exemples & Démos.
 */
export const orchestrateMultiProjectPreparedProject = orchestrateMultiProjectJsonImport;

export function resolveScopedTabsStorageKeys(
  ownerUid?: string | null,
  explicitEnv?: Record<string, unknown>
): { tabsKey: string; activeTabKey: string } {
  const normalizedUid = typeof ownerUid === "string" ? ownerUid.trim() : "";
  return {
    tabsKey: resolveScopedStorageKey(
      normalizedUid ? `${PDI_TABS_KEY}.user.${normalizedUid}` : PDI_TABS_KEY,
      explicitEnv
    ),
    activeTabKey: resolveScopedStorageKey(
      normalizedUid ? `${PDI_ACTIVE_TAB_KEY}.user.${normalizedUid}` : PDI_ACTIVE_TAB_KEY,
      explicitEnv
    ),
  };
}

function resolveProjectIndexStorageKey(
  explicitEnv?: Record<string, unknown>,
  ownerUid?: string | null
): string {
  const normalizedUid = typeof ownerUid === "string" ? ownerUid.trim() : "";
  const baseKey = normalizedUid ? `${PDI_PROJECT_INDEX_KEY}.user.${normalizedUid}` : PDI_PROJECT_INDEX_KEY;
  return resolveScopedStorageKey(baseKey, explicitEnv);
}

type PdiProjectIndexEntry = {
  projectId: string;
  title: string;
  module: PdiModule;
  updatedAt: string;
  demoOrigin?: PdiDemoOrigin;
};

export function pdiReadProjectIndex(
  explicitEnv?: Record<string, unknown>,
  ownerUid?: string | null
): PdiProjectIndexEntry[] {
  try {
    const scopedKey = resolveProjectIndexStorageKey(explicitEnv, ownerUid);
    const raw = window.localStorage.getItem(scopedKey);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry) => entry && typeof entry.projectId === "string");
  } catch { return []; }
}

export function pdiWriteProjectIndex(
  entries: PdiProjectIndexEntry[],
  explicitEnv?: Record<string, unknown>,
  ownerUid?: string | null
) {
  try {
    const scopedKey = resolveProjectIndexStorageKey(explicitEnv, ownerUid);
    window.localStorage.setItem(scopedKey, JSON.stringify(entries));
  } catch {}
}

export function pdiUpsertProject(
  entry: { projectId: string; title: string; module: PdiModule },
  explicitEnv?: Record<string, unknown>,
  ownerUid?: string | null
) {
  const list = pdiReadProjectIndex(explicitEnv, ownerUid);
  const now = new Date().toISOString();
  const found = list.find((item) => item.projectId === entry.projectId);
  if (found) { found.title = entry.title; found.module = entry.module; found.updatedAt = now; }
  else list.push({ projectId: entry.projectId, title: entry.title, module: entry.module, updatedAt: now });
  pdiWriteProjectIndex(list, explicitEnv, ownerUid);
}

export function pdiRemoveProject(
  projectId: string,
  explicitEnv?: Record<string, unknown>,
  ownerUid?: string | null
) {
  const inSandbox = isStagingSandboxMode(explicitEnv);
  const normalizedUid = typeof ownerUid === "string" ? ownerUid.trim() : "";
  pdiWriteProjectIndex(
    pdiReadProjectIndex(explicitEnv, ownerUid).filter((item) => item.projectId !== projectId),
    explicitEnv,
    ownerUid
  );
  try {
    const doomed: string[] = [];
    const scopedSetupKey = normalizedUid
      ? resolveScopedStorageKey(`pdi.projectSetup.v2.user.${normalizedUid}.project.${projectId}`, explicitEnv)
      : null;
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (!key) continue;
      if (inSandbox && !key.startsWith(SANDBOX_STORAGE_PREFIX)) continue;
      if (!inSandbox && key.startsWith(SANDBOX_STORAGE_PREFIX)) continue;
      if (normalizedUid) {
        if (
          key.includes(`.user.${normalizedUid}.project.${projectId}.`) ||
          (scopedSetupKey && key === scopedSetupKey)
        ) {
          doomed.push(key);
        }
      } else {
        if (
          key.indexOf(".project." + projectId + ".") !== -1 ||
          key.endsWith(`.project.${projectId}`)
        ) {
          doomed.push(key);
        }
      }
    }
    doomed.forEach((key) => window.localStorage.removeItem(key));
  } catch {}
}

// PATCH 017E & LOT P0-1 : sessions locales autosauvegardees par l editeur ISO/2D.
// Inclut les projets purement 2D (rectangles, formes 2D, annotations, supports, cotes, fiche projet)
// et isole strictement les sessions par ownerUid lorsque renseigne.
export type PdiLocalSession = {
  key: string;
  name: string;
  nodes: number;
  segments: number;
  cad2dEntities: number;
  supports: number;
  dimensions: number;
  ownerUid?: string;
  updatedAt: string;
  // PATCH 017F2 : chaque sauvegarde sait a quel projet elle appartient.
  projectId: string;
  archive: boolean;
};

export function pdiListLocalSessions(
  explicitEnv?: Record<string, unknown>,
  ownerUid?: string | null
): PdiLocalSession[] {
  const out: PdiLocalSession[] = [];
  const inSandbox = isStagingSandboxMode(explicitEnv);
  const normalizedUid = typeof ownerUid === "string" ? ownerUid.trim() : "";
  const expectedPrefix = resolveScopedStorageKey("isometrie.autosave.", explicitEnv);
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (!key || key.indexOf(expectedPrefix) !== 0) continue;
      if (!inSandbox && key.startsWith(SANDBOX_STORAGE_PREFIX)) continue;
      if (normalizedUid && !key.includes(`.user.${normalizedUid}.project.`)) continue;
      // PATCH 017F2 : les archives ".previous" ne sont plus listees. Elles
      // dupliquaient chaque projet et rendaient l ouverture ambigue.
      const isCurrent = key.slice(-8) === ".current";
      if (!isCurrent) continue;
      const isPrevious = false;
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      try {
        const snap = JSON.parse(raw);
        const snapOwnerUid =
          typeof snap?.project?.ownerUid === "string" ? snap.project.ownerUid.trim() : "";
        if (normalizedUid && snapOwnerUid && snapOwnerUid !== normalizedUid) continue;

        const nodes = Array.isArray(snap?.model?.nodes) ? snap.model.nodes.length : 0;
        const segments = Array.isArray(snap?.model?.segments) ? snap.model.segments.length : 0;
        const cad2dEntities = Array.isArray(snap?.model?.cad2d?.entities)
          ? snap.model.cad2d.entities.length
          : Array.isArray(snap?.model?.cad2dEntities)
            ? snap.model.cad2dEntities.length
            : 0;
        const supports = Array.isArray(snap?.model?.supports) ? snap.model.supports.length : 0;
        const dimensions = Array.isArray(snap?.model?.dimensions) ? snap.model.dimensions.length : 0;
        const weldOverridesCount =
          snap?.model?.weldOverrides &&
          typeof snap.model.weldOverrides === "object" &&
          !Array.isArray(snap.model.weldOverrides)
            ? Object.keys(snap.model.weldOverrides).length
            : 0;
        const rawSetup =
          snap?.project?.projectSetup && typeof snap.project.projectSetup === "object"
            ? snap.project.projectSetup
            : null;
        const hasCustomSetup = Boolean(
          rawSetup &&
            (rawSetup.projectName !== PDI_DEFAULT_PROJECT_SETUP.projectName ||
              rawSetup.projectCode !== PDI_DEFAULT_PROJECT_SETUP.projectCode ||
              rawSetup.client !== PDI_DEFAULT_PROJECT_SETUP.client ||
              rawSetup.unit !== PDI_DEFAULT_PROJECT_SETUP.unit ||
              rawSetup.standard !== PDI_DEFAULT_PROJECT_SETUP.standard ||
              rawSetup.tagFormatName !== PDI_DEFAULT_PROJECT_SETUP.tagFormatName)
        );
        if (
          nodes === 0 &&
          segments === 0 &&
          cad2dEntities === 0 &&
          supports === 0 &&
          dimensions === 0 &&
          weldOverridesCount === 0 &&
          !hasCustomSetup
        ) {
          continue;
        }
        // PATCH 017F2 : identification du projet porteur de la sauvegarde.
        const marker = ".project.";
        const at = key.indexOf(marker);
        const projectId = at >= 0 ? key.slice(at + marker.length, key.lastIndexOf(".")) : "default";
        out.push({
          key,
          projectId,
          name: String(snap?.project?.name || "Projet isometrique"),
          nodes,
          segments,
          cad2dEntities,
          supports,
          dimensions,
          ownerUid: snapOwnerUid || undefined,
          updatedAt: String(snap?.project?.updatedAt || "").slice(0, 16).replace("T", " "),
          archive: isPrevious,
        });
      } catch {}
    }
  } catch {}
  // PATCH 017F2 : une seule ligne par projet, la plus recente.
  const sorted = out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  const seen: Record<string, boolean> = {};
  return sorted.filter((session) => {
    if (seen[session.projectId]) return false;
    seen[session.projectId] = true;
    return true;
  });
}

// PATCH 017F2 : une sauvegarde locale sans entree d index (plan dessine avant
// 017F1, ou projet supprime de l index par erreur) devient un projet visible.
export function pdiAdoptOrphanSessions(
  explicitEnv?: Record<string, unknown>,
  ownerUid?: string | null
): number {
  let added = 0;
  try {
    const index = pdiReadProjectIndex(explicitEnv, ownerUid);
    pdiListLocalSessions(explicitEnv, ownerUid).forEach((session) => {
      if (index.some((entry) => entry.projectId === session.projectId)) return;
      pdiUpsertProject(
        {
          projectId: session.projectId,
          title: session.name || "Projet isometrique",
          module: "isometric",
        },
        explicitEnv,
        ownerUid
      );
      added += 1;
    });
  } catch {}
  return added;
}
const pdiSafeModule = (value: unknown, fallback: PdiModule): PdiModule => {
  return PDI_RENDERABLE_MODULES.includes(value as PdiModule) ? (value as PdiModule) : fallback;
};

export type WorkspaceAccessDecision = {
  allowed: boolean;
  targetStage: "landing" | "auth" | "app";
  authPageTab: "login" | "register" | "activation";
  resolvedAuthMode: "guest" | "pending_email" | "client" | "super_admin";
  authorizedModule: PdiModule;
  reason?: string;
};

/**
 * BLOC C1 & BLOC B — Garde central unique d'accès au workspace PD&I.
 * Vérifie simultanément les 5 invariants :
 * 1. session Supabase Auth valide (currentAuthUser.uid présent et cohérent)
 * 2. token et claims vérifiés côté serveur (session.status === "active", session.canAccessWorkspace === true)
 * 3. profil public.profiles existant
 * 4. profile.status === "active"
 * 5. module autorisé selon clientAuthorization.ts
 * Isole strictement les comptes en "pending_activation" vers l'écran d'activation uniquement.
 */
export function evaluateWorkspaceAccessGuard(
  session: WorkspaceSessionResolution | null | undefined,
  requestedModule: string = "home",
  currentAuthUser?: { uid: string; emailVerified?: boolean; email?: string | null } | null
): WorkspaceAccessDecision {
  if (!currentAuthUser || !currentAuthUser.uid) {
    return {
      allowed: false,
      targetStage: "auth",
      authPageTab: "login",
      resolvedAuthMode: "guest",
      authorizedModule: "home",
      reason: "unauthenticated",
    };
  }

  if (
    session &&
    session.status === "pending_activation" &&
    session.canAccessActivation === true &&
    session.profile &&
    session.profile.uid === currentAuthUser.uid &&
    session.profile.status === "pending_activation"
  ) {
    return {
      allowed: false,
      targetStage: "auth",
      authPageTab: "activation",
      resolvedAuthMode: "pending_email",
      authorizedModule: "home",
      reason: "pending_activation",
    };
  }

  if (
    !session ||
    session.status !== "active" ||
    session.canAccessWorkspace !== true ||
    !session.profile ||
    session.profile.uid !== currentAuthUser.uid ||
    session.profile.status !== "active"
  ) {
    return {
      allowed: false,
      targetStage: "auth",
      authPageTab: "login",
      resolvedAuthMode: "guest",
      authorizedModule: "home",
      reason: session?.reason || "unauthorized_session",
    };
  }

  // Un profil revendiquant super_admin sans claim Super Admin vérifié (et emailVerified) est refusé
  if (
    session.profile.role === "super_admin" &&
    (session.isSuperAdmin !== true || currentAuthUser.emailVerified !== true)
  ) {
    return {
      allowed: false,
      targetStage: "auth",
      authPageTab: "login",
      resolvedAuthMode: "guest",
      authorizedModule: "home",
      reason: "invalid_claims",
    };
  }

  const verifiedSuperAdmin =
    session.isSuperAdmin === true &&
    session.authMode === "super_admin" &&
    currentAuthUser.emailVerified === true;

  const candidateModule = pdiSafeModule(requestedModule, "home");
  const authorizedModule = getAuthorizedView(
    candidateModule,
    verifiedSuperAdmin,
    "isometric"
  ) as PdiModule;

  return {
    allowed: true,
    targetStage: "app",
    authPageTab: "login",
    resolvedAuthMode: verifiedSuperAdmin ? "super_admin" : "client",
    authorizedModule,
  };
}

/**
 * BLOC C1 / C2 — Résolveur déterministe des transitions de navigation (#app, ?app, hashchange, pdi:navigate, reload).
 */
export function resolveStageTransition(params: {
  intent: "initial_load" | "hashchange" | "pdi_navigate" | "enter_app" | "open_module" | "logout";
  requestedStage?: "landing" | "auth" | "app";
  requestedModule?: string;
  authReady: boolean;
  session: WorkspaceSessionResolution | null | undefined;
  currentAuthUser?: { uid: string; emailVerified?: boolean; email?: string | null } | null;
}): {
  stage: "landing" | "auth" | "app";
  loadingWorkspace: boolean;
  authPageTab: "login" | "register" | "activation";
  authMode: "guest" | "pending_email" | "client" | "super_admin";
  activeModule: PdiModule;
} {
  const { intent, requestedStage = "landing", requestedModule = "home", authReady, session, currentAuthUser } = params;

  if (intent === "logout") {
    return {
      stage: "auth",
      loadingWorkspace: false,
      authPageTab: "login",
      authMode: "guest",
      activeModule: "home",
    };
  }

  const wantsApp =
    requestedStage === "app" ||
    intent === "enter_app" ||
    intent === "open_module";

  if (wantsApp) {
    if (!authReady) {
      return {
        stage: "app",
        loadingWorkspace: true,
        authPageTab: "login",
        authMode: "guest",
        activeModule: "home",
      };
    }

    const guard = evaluateWorkspaceAccessGuard(session, requestedModule, currentAuthUser);
    return {
      stage: guard.targetStage,
      loadingWorkspace: false,
      authPageTab: guard.authPageTab,
      authMode: guard.resolvedAuthMode,
      activeModule: guard.authorizedModule,
    };
  }

  const isPending =
    Boolean(currentAuthUser?.uid) &&
    session?.status === "pending_activation" &&
    session?.profile?.uid === currentAuthUser?.uid;

  const isActive =
    Boolean(currentAuthUser?.uid) &&
    session?.status === "active" &&
    session?.canAccessWorkspace === true &&
    session?.profile?.uid === currentAuthUser?.uid &&
    session?.profile?.status === "active";

  const activeMode: "guest" | "pending_email" | "client" | "super_admin" = isActive
    ? session?.isSuperAdmin && currentAuthUser?.emailVerified
      ? "super_admin"
      : "client"
    : isPending
    ? "pending_email"
    : "guest";

  if (requestedStage === "auth") {
    return {
      stage: "auth",
      loadingWorkspace: false,
      authPageTab: isPending ? "activation" : "login",
      authMode: activeMode,
      activeModule: "home",
    };
  }

  return {
    stage: "landing",
    loadingWorkspace: false,
    authPageTab: isPending ? "activation" : "login",
    authMode: activeMode,
    activeModule: "home",
  };
}

type LaunchCard = {
  id: PdiModule;
  title: string;
  subtitle: string;
  badge: string;
  icon: string;
  ready?: boolean;
};

const launchCards: LaunchCard[] = [
  { id: "isometric", title: "Dessin isométrique", subtitle: "Créer un projet manuel avec nœuds, tubes, équipements, cotations et alignements.", badge: "V4.8d1", icon: "ISO", ready: true },
  { id: "drive", title: "Google Drive & Cloud SQL", subtitle: "Synchroniser, archiver et exporter vos plans et projets ISO sur Google Drive et PostgreSQL.", badge: "Drive & SQL", icon: "DRV", ready: true },
  { id: "vision", title: "Vision PD&I", subtitle: "Transformer une photo de plant réel en JSON piping puis en ISO après validation.", badge: "Photo → ISO", icon: "VIS" },
  { id: "sketch", title: "Croquis → ISO", subtitle: "Importer un dessin à la main, extraire le réseau, valider le JSON puis générer l’ISO.", badge: "Croquis", icon: "CRQ" },
  { id: "cad", title: "Importer CAO / DXF", subtitle: "Lire un DXF/PDF, extraire calques/lignes/blocs et convertir vers JSON PD&I.", badge: "DXF/PDF", icon: "DX" },
  { id: "json", title: "Ouvrir JSON PD&I", subtitle: "Charger ou vérifier le modèle central : lignes, nœuds, équipements, soudures, cotations.", badge: "JSON", icon: "{}" },
  { id: "pdf", title: "Impression / exports", subtitle: "Préparer PDF, DXF, planches A4/A3/A2/A1, cartouche et nomenclature.", badge: "PDF/DXF", icon: "OUT" },
];

const showcase = [
  {
    title: "Dessin isométrique 3D",
    text: "Moteur vectoriel temps-réel, tubes DN, robinetterie, cotations automatiques et alignements spatiaux.",
    tag: "ISO 3D",
    color: "#0ea5e9",
    image: isoPiping3D,
    caption: "Réseau tuyauterie inox & collecteurs haute fidélité",
  },
  {
    title: "Vision PD&I Réelle",
    text: "Photo d'installation réelle → segmentation 3D → JSON piping → validation industrielle.",
    tag: "VISION 3D",
    color: "#f97316",
    image: plantScan3D,
    caption: "Scan & détection des composants de tuyauterie",
  },
  {
    title: "Croquis & Modèle CAO",
    text: "Reconnaissance de tracés main, génération instantanée du spool 3D et cotations.",
    tag: "CROQUIS 3D",
    color: "#8b5cf6",
    image: cadSpool3D,
    caption: "Spool préfabriqué avec cotes isométriques",
  },
  {
    title: "Organes & Robinets 3D",
    text: "Vannes à passage direct, papillons, brides et by-pass intégrés en bibliothèque standard.",
    tag: "EQUIP 3D",
    color: "#22c55e",
    image: valve3D,
    caption: "Robinetterie industrielle & instrumentation",
  },
  {
    title: "Plans & Cartouches ISO",
    text: "Exportation PDF/DXF normalisée A4/A3/A2/A1 avec nomenclature automatique (BOM).",
    tag: "EXPORT",
    color: "#eab308",
    image: isoPiping3D,
    caption: "Planche d'exécution et dossier de fabrication",
  },
  {
    title: "Jumeau Numérique & IA",
    text: "Agents spécialisés pipeline-design-skill pour l'assistance et la vérification des règles de l'art.",
    tag: "DIGITAL TWIN",
    color: "#06b6d4",
    image: plantScan3D,
    caption: "Modélisation intelligente assistée par IA",
  },
];

// PATCH 017K : pile de navigation et contextes projet.
const PDI_NAV_STACK_017K: string[] = [];
let pdiPrevModule017K: string | null = null;
const PDI_PROJECT_CONTEXT_017K: string[] = ["isometric", "cad", "json", "pdf", "sketch", "drive"];

const PDI_NAV_THEMES: Record<string, { color: string; lightColor: string; bgGlow: string; code: string; label: string }> = {
  home: { color: "#38BDF8", lightColor: "#60A5FA", bgGlow: "rgba(56,189,248,0.18)", code: "⌂", label: "ACCUEIL" },
  isometric: { color: "#06B6D4", lightColor: "#22D3EE", bgGlow: "rgba(6,182,212,0.18)", code: "ISO", label: "ISO" },
  drive: { color: "#F59E0B", lightColor: "#FBBF24", bgGlow: "rgba(245,158,11,0.18)", code: "DRV", label: "DRIVE" },
  sketch: { color: "#A855F7", lightColor: "#C084FC", bgGlow: "rgba(168,85,247,0.18)", code: "CRQ", label: "CROQUIS" },
  cad: { color: "#3B82F6", lightColor: "#60A5FA", bgGlow: "rgba(59,130,246,0.18)", code: "DX", label: "CAO" },
  json: { color: "#F97316", lightColor: "#FB923C", bgGlow: "rgba(249,115,22,0.18)", code: "{}", label: "JSON" },
  pdf: { color: "#F43F5E", lightColor: "#FB7185", bgGlow: "rgba(244,63,94,0.18)", code: "PDF", label: "EXPORT" },
};

const navItems: Array<{ id: PdiModule; label: string; icon: React.ReactNode; code: string; title: string }> = [
  { id: "home", label: "Accueil", code: "⌂", icon: <Home className="h-4 w-4 text-sky-400" />, title: "Accueil PD&I" },
  { id: "isometric", label: "ISO", code: "ISO", icon: <Box className="h-4 w-4 text-cyan-400" />, title: "Dessin isométrique" },
  { id: "drive", label: "Drive", code: "DRV", icon: <HardDrive className="h-4 w-4 text-amber-400" />, title: "Google Drive & Cloud SQL" },
  { id: "sketch", label: "Croquis", code: "CRQ", icon: <PenTool className="h-4 w-4 text-purple-400" />, title: "Croquis vers JSON/ISO" },
  { id: "cad", label: "CAO", code: "DX", icon: <FileCode className="h-4 w-4 text-blue-400" />, title: "Import CAD/DXF/PDF" },
  { id: "json", label: "JSON", code: "{}", icon: <Code2 className="h-4 w-4 text-orange-400" />, title: "Modèle JSON PD&I" },
  { id: "pdf", label: "Export", code: "PDF", icon: <Printer className="h-4 w-4 text-rose-400" />, title: "PDF / DXF / Impression" },
];

function ComingSoonPanel({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="pdi-module-panel"><div className="pdi-panel-kicker">Module préparé</div><h1>{title}</h1><div className="pdi-panel-body">{children}</div></section>;
}

export default function PdiUnifiedApp() {
  const [feedbackModalOpen, setFeedbackModalOpen] = useState(false);
  const sandboxActive = isStagingSandboxMode();

  // BLOC C2 : État de résolution initiale de l'authentification Supabase et du profil serveur public.profiles
  const [authReady, setAuthReady] = useState<boolean>(() => sandboxActive);
  const authReadyRef = React.useRef<boolean>(sandboxActive);
  const [verifiedSession, setVerifiedSession] = useState<WorkspaceSessionResolution | null>(() => {
    if (!sandboxActive) return null;
    seedSandboxDefaultProjectIfEmpty();
    const prof = getSandboxSyntheticProfile();
    return {
      status: "active",
      canAccessWorkspace: true,
      canAccessActivation: false,
      isSuperAdmin: false,
      authMode: "client",
      profile: prof as unknown as PdiUserProfile,
    };
  });
  const verifiedSessionRef = React.useRef<WorkspaceSessionResolution | null>(verifiedSession);
  const [authProvider, setAuthProvider] = useState<"supabase" | "sandbox" | null>(() =>
    sandboxActive ? "sandbox" : null
  );
  const authProviderRef = React.useRef<"supabase" | "sandbox" | null>(
    sandboxActive ? "sandbox" : null
  );
  const supabaseAuthUserRef = React.useRef<SupabaseClientAuthUser | null>(null);

  // BLOC C1 & MIG-04-AUTH-01-FIX-02 : Ne jamais accorder un mode actif ("client", "demo", "admin", "super_admin") depuis localStorage
  // avant que Supabase Auth et le profil serveur public.profiles n'aient été vérifiés (hors Sandbox locale isolée C1/C3).
  const [authMode, setAuthMode] = useState<"guest" | "demo" | "pending_email" | "client" | "admin" | "super_admin">(() => {
    if (sandboxActive) {
      return "client";
    }
    try {
      const saved = window.localStorage.getItem(resolveScopedStorageKey(PDI_AUTH_KEY));
      if (saved === "pending_email") {
        return "pending_email";
      }
      return "guest";
    } catch {
      return "guest";
    }
  });

  // MIG-05-FIX-02 : Mémorise l'intention de restauration d'une vue admin après F5 SANS jamais la rendre
  // avant que le serveur n'ait confirmé `verified.isSuperAdmin === true` (SEC-01-FIX-03 préservé).
  const intendedAdminModuleRef = React.useRef<PdiModule | null>((() => {
    if (sandboxActive) return null;
    try {
      const saved = window.localStorage.getItem(resolveScopedStorageKey("pdi.activeModule.v1")) as PdiModule;
      return isRestrictedAdminView(saved) ? saved : null;
    } catch {
      return null;
    }
  })());

  const [activeModule, setActiveModule] = useState<PdiModule>(() => {
    try {
      const saved = window.localStorage.getItem(resolveScopedStorageKey("pdi.activeModule.v1")) as PdiModule;
      // Règle SEC-01-FIX-03 : Ne jamais restaurer de vue administrative au démarrage sans vérification
      if (isRestrictedAdminView(saved)) {
        return "isometric";
      }
      return pdiSafeModule(saved, "home");
    } catch {
      return "home";
    }
  });
  const activeModuleRef = React.useRef<PdiModule>(activeModule);
  useEffect(() => {
    activeModuleRef.current = activeModule;
  }, [activeModule]);

  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [notificationCenterOpen, setNotificationCenterOpen] = useState(false);
  const [authPanelMode, setAuthPanelMode] = useState<"login" | "register" | "activation">("login");
  const [authDraft, setAuthDraft] = useState({ name: "", email: "", company: "", password: "", plan: "demo" });
  const [activationToken, setActivationToken] = useState<string | null>(() => { try { return window.localStorage.getItem(resolveScopedStorageKey("pdi.activation.pendingToken.v1")); } catch { return null; } });

  const [savedUserProfile, setSavedUserProfile] = useState(() => {
    if (sandboxActive) {
      const prof = getSandboxSyntheticProfile();
      return {
        name: prof.name,
        email: prof.email,
        role: prof.role,
        company: prof.company,
        country: prof.country,
        plan: prof.accountType.toUpperCase(),
        emailStatus: "vérifié (sandbox locale)",
        createdAt: prof.createdAt,
      };
    }
    try {
      const raw = window.localStorage.getItem(resolveScopedStorageKey("pdi.user.profile.v1"));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          return {
            ...parsed,
            role: "client"
          };
        }
      }
    } catch {}
    return {
      name: "Utilisateur PD&I",
      email: "utilisateur@pdi-vision.dz",
      role: "client",
      company: "PD&I Vision DZ",
      country: "Algérie",
      plan: "Basic",
      emailStatus: "non confirmé",
      createdAt: new Date().toISOString()
    };
  });

  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordChangeError, setPasswordChangeError] = useState("");
  const [passwordChangeSuccess, setPasswordChangeSuccess] = useState("");
  const [isSubmittingPasswordChange, setIsSubmittingPasswordChange] = useState(false);

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordChangeError("");
    setPasswordChangeSuccess("");

    if (!oldPassword || !newPassword || !confirmPassword) {
      setPasswordChangeError("Veuillez remplir tous les champs de mot de passe.");
      return;
    }

    if (newPassword !== confirmPassword) {
      setPasswordChangeError("Les nouveaux mots de passe ne correspondent pas.");
      return;
    }

    if (newPassword.length < 6) {
      setPasswordChangeError("Le nouveau mot de passe doit contenir au moins 6 caractères.");
      return;
    }

    try {
      setIsSubmittingPasswordChange(true);
      if (!supabaseAuthUserRef.current || authProviderRef.current !== "supabase") {
        throw new Error(
          "Session Supabase active requise pour modifier le mot de passe."
        );
      }
      await updateSupabaseUserPassword(pdiUserProfile.email, oldPassword, newPassword);
      setPasswordChangeSuccess("Votre mot de passe Supabase a été modifié avec succès !");
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err: any) {
      console.error(err);
      setPasswordChangeError(err.message || "Impossible de changer le mot de passe.");
    } finally {
      setIsSubmittingPasswordChange(false);
    }
  };

  const pdiUserProfile = {
    name: savedUserProfile?.name || "Utilisateur PD&I",
    email: savedUserProfile?.email || "utilisateur@pdi-vision.dz",
    role: authMode,
    company: savedUserProfile?.company || "PD&I Vision DZ",
    country: savedUserProfile?.country || "Algérie",
    plan: authMode === "guest" ? "Guest" : authMode === "demo" ? "Demo" : (savedUserProfile?.plan || "Basic"),
    emailStatus: savedUserProfile?.emailStatus || "non confirmé",
    createdAt: savedUserProfile?.createdAt || new Date().toISOString(),
  };

  const [licenseKeys, setLicenseKeys] = useState<Array<{ id:string; code:string; type:string; plan:string; status:string; email:string; createdAt:string; expiresAt:string }>>(() => {
    try { return JSON.parse(window.localStorage.getItem(resolveScopedStorageKey("pdi.license.keys.v1")) || "[]"); } catch { return []; }
  });
  const [licenseDraft, setLicenseDraft] = useState({ type:"TRIAL_30", plan:"PRO", email:"" });
  const persistLicenseKeys = (keys: typeof licenseKeys) => { setLicenseKeys(keys); try { window.localStorage.setItem(resolveScopedStorageKey("pdi.license.keys.v1"), JSON.stringify(keys)); } catch {} };
  const generateLicenseKey = () => {
    const id = `lic-${Date.now().toString(36)}`;
    const code = `PDI-${licenseDraft.type}-${Math.random().toString(36).slice(2,6).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
    const days = licenseDraft.type.includes("7") ? 7 : licenseDraft.type.includes("30") ? 30 : licenseDraft.type.includes("YEAR") ? 365 : 90;
    const expiresAt = new Date(Date.now()+days*86400000).toISOString().slice(0,10);
    persistLicenseKeys([{ id, code, type:licenseDraft.type, plan:licenseDraft.plan, status:"generated", email:licenseDraft.email, createdAt:new Date().toISOString().slice(0,10), expiresAt }, ...licenseKeys]);
  };
  const revokeLicenseKey = (id:string) => persistLicenseKeys(licenseKeys.map(k=>k.id===id?{...k,status:"revoked"}:k));

  const currentOwnerUid: string | null =
    verifiedSession?.profile?.uid ||
    supabaseAuthUserRef.current?.uid ||
    (sandboxActive ? getSandboxSyntheticProfile().uid : null);
  const currentOwnerUidRef = React.useRef<string | null>(currentOwnerUid);
  currentOwnerUidRef.current = currentOwnerUid;

  const [workspaceTabs, setWorkspaceTabs] = useState<PdiWorkspaceTab[]>(() => {
    if (!currentOwnerUid) return [];
    try {
      const { tabsKey } = resolveScopedTabsStorageKeys(currentOwnerUid);
      return JSON.parse(window.localStorage.getItem(tabsKey) || "[]");
    } catch { return []; }
  });
  const [activeTabId, setActiveTabId] = useState<string | null>(() => {
    if (!currentOwnerUid) return null;
    try {
      const { activeTabKey } = resolveScopedTabsStorageKeys(currentOwnerUid);
      return window.localStorage.getItem(activeTabKey);
    } catch { return null; }
  });
  // PATCH 017E : dock d onglets de l editeur ISO.
  const [isoTabDockOpen, setIsoTabDockOpen] = useState(true);
  // Synchronisation de l'état du rail latéral gauche avec l'éditeur ISO
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => {
    try { return window.localStorage.getItem(resolveScopedStorageKey("pdi.rail.collapsed.v1")) === "1"; }
    catch { return false; }
  });
  useEffect(() => {
    const handleRailToggle = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && typeof detail.collapsed === "boolean") {
        setRailCollapsed(detail.collapsed);
      } else {
        try { setRailCollapsed(window.localStorage.getItem(resolveScopedStorageKey("pdi.rail.collapsed.v1")) === "1"); } catch {}
      }
    };
    window.addEventListener("pdi:rail-toggle", handleRailToggle);
    window.addEventListener("storage", handleRailToggle);
    return () => {
      window.removeEventListener("pdi:rail-toggle", handleRailToggle);
      window.removeEventListener("storage", handleRailToggle);
    };
  }, []);
  // PATCH 017F1 : projet actif de l onglet, renommage en ligne, rafraichissement
  // de l ecran Mes projets.
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [projectsRefresh, setProjectsRefresh] = useState(0);
  const [projectSearchQuery, setProjectSearchQuery] = useState("");
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([]);
  const activeWorkspaceTab = workspaceTabs.find((t) => t.id === activeTabId) || null;
  const activeProjectId = activeWorkspaceTab?.projectId || "default";

  // LOT P0-1 R3.2 : contrôleur documentaire actif + menu contextuel & modale « Informations du projet ».
  const activeDocInfoControllerRef = React.useRef<ActiveDocumentInfoController | null>(null);
  const docInfoTriggerRef = React.useRef<HTMLElement | null>(null);
  const tabContextMenuRef = React.useRef<HTMLDivElement | null>(null);
  const handleRegisterActiveDocInfoController = useCallback(
    (controller: ActiveDocumentInfoController | null) => {
      activeDocInfoControllerRef.current = controller;
    },
    []
  );
  const [tabContextMenu, setTabContextMenu] = useState<{
    x: number;
    y: number;
    tab: PdiWorkspaceTab;
  } | null>(null);
  const [docInfoModal, setDocInfoModal] = useState<{
    isOpen: boolean;
    projectId: string;
    projectTitle: string;
    isInactiveTab: boolean;
    loading: boolean;
    loadError: string | null;
    initialDocumentInfo: PdiProjectDocumentInfo | null;
    hasExistingDocumentInfo: boolean;
  }>({
    isOpen: false,
    projectId: "",
    projectTitle: "",
    isInactiveTab: false,
    loading: false,
    loadError: null,
    initialDocumentInfo: null,
    hasExistingDocumentInfo: false,
  });

  const safeDocInfoProfileHint = useMemo(
    () => buildSafeCurrentProfileHint(verifiedSession?.profile || savedUserProfile),
    [verifiedSession?.profile, savedUserProfile]
  );

  // Fermeture propre du menu contextuel d'onglet (clic extérieur, Escape, fermeture du dock).
  useEffect(() => {
    if (!tabContextMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (tabContextMenuRef.current && tabContextMenuRef.current.contains(e.target as Node)) return;
      setTabContextMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setTabContextMenu(null);
      }
    };
    const onBlur = () => setTabContextMenu(null);
    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [tabContextMenu]);

  useEffect(() => {
    if (!isoTabDockOpen && tabContextMenu) {
      setTabContextMenu(null);
    }
  }, [isoTabDockOpen, tabContextMenu]);

  const openProjectDocumentInfoModal = useCallback(
    (tab: PdiWorkspaceTab, triggerEl?: HTMLElement | null) => {
      docInfoTriggerRef.current = triggerEl || null;
      setTabContextMenu(null);
      const target = resolveTabDocumentInfoTarget({
        tab,
        activeProjectId,
      });
      setDocInfoModal({
        isOpen: true,
        projectId: target.projectId,
        projectTitle: target.title,
        isInactiveTab: target.isInactive,
        loading: true,
        loadError: null,
        initialDocumentInfo: null,
        hasExistingDocumentInfo: false,
      });
      const readRes = readProjectDocumentInfoSnapshot({
        storage: typeof window !== "undefined" ? window.localStorage : null,
        ownerUid: currentOwnerUidRef.current,
        targetProjectId: target.projectId,
        activeProjectId,
        activeController: activeDocInfoControllerRef.current,
        targetProjectTitle: target.title,
      });
      if (readRes.ok === false) {
        const errRes = readRes as { ok: false; code: string; error: string };
        setDocInfoModal({
          isOpen: true,
          projectId: target.projectId,
          projectTitle: target.title,
          isInactiveTab: target.isInactive,
          loading: false,
          loadError: errRes.error,
          initialDocumentInfo: null,
          hasExistingDocumentInfo: false,
        });
        return;
      }
      setDocInfoModal({
        isOpen: true,
        projectId: readRes.projectId,
        projectTitle: readRes.projectName,
        isInactiveTab: readRes.isInactiveTab,
        loading: false,
        loadError: null,
        initialDocumentInfo: readRes.documentInfo,
        hasExistingDocumentInfo: readRes.hasExistingDocumentInfo,
      });
    },
    [activeProjectId]
  );

  const handleSaveDocumentInfoModal = useCallback(
    (draft: PdiProjectDocumentInfo): DocumentInfoSaveResult => {
      const targetProjectId = docInfoModal.projectId;
      const res = saveProjectDocumentInfoAtomically({
        storage: typeof window !== "undefined" ? window.localStorage : null,
        ownerUid: currentOwnerUidRef.current,
        targetProjectId,
        activeProjectId,
        activeController: activeDocInfoControllerRef.current,
        draftDocumentInfo: draft,
      });
      if (res.ok) {
        setDocInfoModal((prev) => ({
          ...prev,
          hasExistingDocumentInfo: true,
          initialDocumentInfo: res.documentInfo,
        }));
      }
      return res;
    },
    [docInfoModal.projectId, activeProjectId]
  );

  const handleCancelDocumentInfoModal = useCallback(() => {
    setDocInfoModal((prev) => ({
      ...prev,
      isOpen: false,
      loading: false,
      loadError: null,
    }));
  }, []);

  // LOT P0-1.5 : Isolation stricte entre comptes A et B en mémoire (sans supprimer les données stockées du compte sortant).
  const lastScopedOwnerUidRef = React.useRef<string | null>(currentOwnerUid);
  useEffect(() => {
    if (lastScopedOwnerUidRef.current === currentOwnerUid) return;
    lastScopedOwnerUidRef.current = currentOwnerUid;
    setSelectedProjectIds([]);
    setProjectSearchQuery("");
    setRenamingTabId(null);
    setRenameDraft("");
    setTabContextMenu(null);
    setDocInfoModal((prev) => ({ ...prev, isOpen: false, loadError: null, initialDocumentInfo: null }));
    if (!currentOwnerUid) {
      setWorkspaceTabs([]);
      setActiveTabId(null);
      return;
    }
    try {
      const { tabsKey, activeTabKey } = resolveScopedTabsStorageKeys(currentOwnerUid);
      const rawTabs = window.localStorage.getItem(tabsKey);
      const parsedTabs = rawTabs ? JSON.parse(rawTabs) : [];
      const validTabs: PdiWorkspaceTab[] = Array.isArray(parsedTabs) ? parsedTabs : [];
      const savedActiveId = window.localStorage.getItem(activeTabKey);
      const validActiveId =
        savedActiveId && validTabs.some((t) => t.id === savedActiveId)
          ? savedActiveId
          : validTabs[validTabs.length - 1]?.id || null;
      setWorkspaceTabs(validTabs);
      setActiveTabId(validActiveId);
      // Adopte les sessions locales légitimes appartenant exclusivement à cet utilisateur
      pdiAdoptOrphanSessions(undefined, currentOwnerUid);
      setProjectsRefresh((v) => v + 1);
    } catch {
      setWorkspaceTabs([]);
      setActiveTabId(null);
    }
  }, [currentOwnerUid]);

  const beginRenameTab = (tab: PdiWorkspaceTab) => { setRenamingTabId(tab.id); setRenameDraft(tab.title); };
  const commitRenameTab = (id: string) => {
    const cleaned = renameDraft.trim();
    setRenamingTabId(null);
    if (!cleaned) return;
    const tabs = workspaceTabs.map((t) => (t.id === id ? { ...t, title: cleaned } : t));
    setWorkspaceTabs(tabs);
    persistTabs(tabs, activeTabId);
    const target = tabs.find((t) => t.id === id);
    if (target) {
      pdiUpsertProject(
        { projectId: target.projectId, title: cleaned, module: target.module },
        undefined,
        currentOwnerUidRef.current
      );
    }
    setProjectsRefresh((v) => v + 1);
  };
  // PATCH 017F1B : supprimer un projet doit aussi fermer ses onglets, sinon le
  // nom reste affiche dans la barre alors que le projet n existe plus.
  const closeTabsForProject = (projectId: string) => {
    const tabs = workspaceTabs.filter((t) => t.projectId !== projectId);
    if (tabs.length === workspaceTabs.length) return;
    if (activeWorkspaceTab?.projectId !== projectId) {
      pdiFlushActiveProject();
    }
    const next = tabs[tabs.length - 1] || null;
    setWorkspaceTabs(tabs);
    setActiveTabId(next?.id || null);
    persistTabs(tabs, next?.id || null);
    if (!next) setActiveModule("projects");
    else if (renamingTabId && !tabs.some((t) => t.id === renamingTabId)) setRenamingTabId(null);
  };

  // MIG-05-FIX-02 : Détecte un retour de lien de récupération Supabase (route /auth/reset-password, type=recovery, token_hash, code ou erreur OTP)
  const initialRecoveryCallbackDetected = useMemo(() => {
    if (sandboxActive) return false;
    try {
      const hint = inspectSupabaseRecoveryUrlHint(window.location);
      return Boolean(hint.hasRecoveryParam || hint.hasError || hint.hasTokenHash);
    } catch {
      return false;
    }
  }, [sandboxActive]);

  // Rechargement : conserve dans le module ISO ou Accueil dans l'application uniquement si session résolue
  const [stage, setStage] = useState<"landing" | "auth" | "app">((): "landing" | "auth" | "app" => {
    if (sandboxActive) {
      return "app";
    }
    try {
      const recoveryHint = inspectSupabaseRecoveryUrlHint(window.location);
      if (recoveryHint.hasRecoveryParam || recoveryHint.hasError || recoveryHint.hasTokenHash) {
        return "auth";
      }
      const pathname = window.location.pathname.toLowerCase();
      const hash = window.location.hash.toLowerCase();
      const search = window.location.search.toLowerCase();
      if (
        pathname.includes("/auth/reset-password") ||
        pathname.includes("/reset-password") ||
        hash.includes("reset-password")
      ) {
        return "auth";
      }
      if (hash.includes("landing") || search.includes("landing") || search.includes("commercial")) {
        return "landing";
      }
      if (hash.includes("app") || search.includes("app") || window.sessionStorage.getItem(resolveScopedStorageKey(PDI_STAGE_KEY)) === "app") {
        return "app";
      }
    } catch {}
    return "auth";
  });
  const stageRef = React.useRef<"landing" | "auth" | "app">(stage);
  useEffect(() => {
    stageRef.current = stage;
  }, [stage]);

  const [authPageTab, setAuthPageTab] = useState<"login" | "register" | "activation">("login");
  // MIG-04-AUTH-02 & MIG-05-FIX-02 : État dédié à la récupération de mot de passe Supabase (uniquement sur session validée)
  const [passwordRecoveryActive, setPasswordRecoveryActive] = useState(false);
  const [passwordRecoveryEmail, setPasswordRecoveryEmail] = useState<string | null>(null);
  const [passwordRecoveryError, setPasswordRecoveryError] = useState<string | null>(null);
  const passwordRecoveryActiveRef = React.useRef(false);
  useEffect(() => {
    passwordRecoveryActiveRef.current = passwordRecoveryActive;
  }, [passwordRecoveryActive]);

  const getEffectiveAuthUser = React.useCallback(() => {
    if (isStagingSandboxMode()) {
      return getSandboxSyntheticAuthUser();
    }
    return supabaseAuthUserRef.current;
  }, []);

  // SA-04 / CLARITY 04-C.1 : État versionné du consentement et raccordement strict du cycle de vie
  const [clarityConsentState, setClarityConsentState] = useState<ClarityConsentState>(() =>
    readClarityConsentState()
  );
  const [clarityLocationKey, setClarityLocationKey] = useState<string>(() => {
    try {
      return typeof window !== "undefined"
        ? `${window.location.pathname}|${window.location.search}|${window.location.hash}`
        : "";
    } catch {
      return "";
    }
  });

  useEffect(() => {
    const syncLocationKey = () => {
      try {
        setClarityLocationKey(
          `${window.location.pathname}|${window.location.search}|${window.location.hash}`
        );
      } catch {}
    };
    window.addEventListener("hashchange", syncLocationKey);
    window.addEventListener("popstate", syncLocationKey);
    return () => {
      window.removeEventListener("hashchange", syncLocationKey);
      window.removeEventListener("popstate", syncLocationKey);
    };
  }, []);

  const hasClarityAuthUser = Boolean(
    supabaseAuthUserRef.current?.uid ||
      (sandboxActive ? getEffectiveAuthUser()?.uid : false)
  );

  const clarityContextInput = useMemo(
    () => ({
      authReady,
      stage,
      activeModule,
      authMode,
      hasVerifiedSession: Boolean(verifiedSession),
      hasAuthUser: hasClarityAuthUser,
      sandboxActive,
    }),
    [
      authReady,
      stage,
      activeModule,
      authMode,
      verifiedSession,
      hasClarityAuthUser,
      sandboxActive,
    ]
  );

  useEffect(() => {
    syncClarityLifecycle({
      ...clarityContextInput,
      consent: clarityConsentState,
    });
  }, [clarityContextInput, clarityConsentState, clarityLocationKey]);

  const handleAcceptClarityConsent = React.useCallback(() => {
    const saved = saveClarityConsentDecision("granted");
    setClarityConsentState(saved.state);
  }, []);

  const handleRejectClarityConsent = React.useCallback(() => {
    if (getClarityGovernanceState().initialized) {
      revokeClarityConsent();
    }
    const saved = saveClarityConsentDecision("denied");
    setClarityConsentState(saved.state);
  }, []);

  const handleRevokeClarityConsent = React.useCallback(() => {
    revokeClarityConsent();
    const saved = saveClarityConsentDecision("revoked");
    setClarityConsentState(saved.state);
  }, []);

  // BLOC C1 : Fonction centrale unique d'entrée et de navigation dans le workspace
  const tryEnterWorkspace = React.useCallback(
    (targetModule?: string, explicitSession?: WorkspaceSessionResolution | null): boolean => {
      const currentSession = explicitSession !== undefined ? explicitSession : verifiedSessionRef.current;

      // Tant que l'état initial n'est pas résolu, on place stage="app" (qui affiche l'overlay de chargement)
      if (!authReadyRef.current && explicitSession === undefined) {
        setStage("app");
        if (targetModule) {
          setActiveModule(pdiSafeModule(targetModule, "home"));
        }
        return false;
      }

      const decision = evaluateWorkspaceAccessGuard(
        currentSession,
        targetModule || activeModuleRef.current || "home",
        getEffectiveAuthUser()
      );

      if (!decision.allowed) {
        setAuthMode(decision.resolvedAuthMode);
        setAuthPageTab(decision.authPageTab);
        setStage(decision.targetStage);
        setActiveModule("home");
        try {
          window.sessionStorage.removeItem(resolveScopedStorageKey(PDI_STAGE_KEY));
          window.localStorage.removeItem(resolveScopedStorageKey("pdi.force.app.v1"));
          window.location.hash = decision.targetStage;
        } catch {}
        return false;
      }

      setAuthMode(decision.resolvedAuthMode);
      setStage("app");
      setActiveModule(decision.authorizedModule);
      try {
        window.sessionStorage.setItem(resolveScopedStorageKey(PDI_STAGE_KEY), "app");
        window.localStorage.setItem(resolveScopedStorageKey("pdi.force.app.v1"), "1");
        window.localStorage.setItem(resolveScopedStorageKey(PDI_AUTH_KEY), decision.resolvedAuthMode);
        window.localStorage.setItem(resolveScopedStorageKey("pdi.activeModule.v1"), decision.authorizedModule);
        window.location.hash = "app";
      } catch {}
      return true;
    },
    [getEffectiveAuthUser]
  );

  // BLOC C1 : Aucune ouverture de session simulée sans authentification Supabase et profil actif
  const startDemoSession = () => {
    tryEnterWorkspace("isometric");
  };
  const submitRegisterSimulated = () => {
    if (!authDraft.email || !authDraft.name || authDraft.password.length < 6) { setAuthPanelMode("register"); return; }
    const token = `pdi-act-${Date.now().toString(36)}`;
    setActivationToken(token);
    setAuthMode("pending_email");
    try { window.localStorage.setItem(resolveScopedStorageKey("pdi.activation.pendingToken.v1"), token); window.localStorage.setItem(resolveScopedStorageKey("pdi.auth.pendingUser.v1"), JSON.stringify({ ...authDraft, password: undefined, status:"pending_email" })); } catch {}
    setAuthPanelMode("activation");
  };
  const activateSimulatedAccount = () => {
    tryEnterWorkspace("isometric");
  };

  const openProjectInTab = (entry: { projectId: string; title: string; module: PdiModule }) => {
    pdiFlushActiveProject();
    const existing = workspaceTabs.find((t) => t.projectId === entry.projectId);
    if (existing) { switchTab(existing.id); return; }
    openModuleInTab(entry.module || "isometric", entry.title, entry.projectId);
  };
  const persistTabs = (tabs: PdiWorkspaceTab[], id: string | null, explicitOwnerUid?: string | null) => {
    try {
      const owner = explicitOwnerUid !== undefined ? explicitOwnerUid : currentOwnerUidRef.current;
      if (!owner) return;
      const { tabsKey, activeTabKey } = resolveScopedTabsStorageKeys(owner);
      window.localStorage.setItem(tabsKey, JSON.stringify(tabs));
      if (id) window.localStorage.setItem(activeTabKey, id);
      else window.localStorage.removeItem(activeTabKey);
    } catch {}
  };

  const openModuleInTab = (module: PdiModule, title?: string, projectId?: string) => {
    pdiFlushActiveProject();
    if (!tryEnterWorkspace(module)) {
      return;
    }
    const decision = evaluateWorkspaceAccessGuard(verifiedSessionRef.current, module, getEffectiveAuthUser());
    if (!decision.allowed) return;
    const safeModule = decision.authorizedModule;
    if (safeModule === "home") { setActiveModule("home"); return; }
    const id = generateUniquePdiTabId();
    // PATCH 017F1 : un onglet = un projet identifie, reutilisable et renommable.
    const resolvedTitle = title || navItems.find(x=>x.id===safeModule)?.title || "Projet PD&I";
    const resolvedProjectId = projectId || generateUniquePdiProjectId();
    const next: PdiWorkspaceTab = { id, title: resolvedTitle, module: safeModule, projectId: resolvedProjectId, dirty: false, createdAt: new Date().toISOString() };
    const tabs = [...workspaceTabs, next]; setWorkspaceTabs(tabs); setActiveTabId(id); setActiveModule(safeModule); persistTabs(tabs,id);
    pdiUpsertProject(
      { projectId: resolvedProjectId, title: resolvedTitle, module: safeModule },
      undefined,
      currentOwnerUidRef.current
    );
    setProjectsRefresh((v) => v + 1);
  };
  const switchTab = (id: string) => {
    const tab = workspaceTabs.find(t=>t.id===id);
    if(!tab) return;
    pdiFlushActiveProject();
    if (!tryEnterWorkspace(tab.module)) return;
    const safeModule = getAuthorizedView(tab.module, authMode === "super_admin", "isometric") as PdiModule;
    setActiveTabId(id);
    setActiveModule(safeModule);
    persistTabs(workspaceTabs,id);
  };
  const closeTab = (id: string) => {
    pdiFlushActiveProject();
    const tabs = workspaceTabs.filter(t=>t.id!==id);
    const next = tabs[tabs.length-1] || null;
    const safeModule = getAuthorizedView(next?.module || "home", authMode === "super_admin", "isometric") as PdiModule;
    setWorkspaceTabs(tabs);
    setActiveTabId(next?.id || null);
    setActiveModule(safeModule);
    persistTabs(tabs,next?.id || null);
  };

  // LOT P0-1 R2.2 FIX-02 R1 : chemin unique partagé entre l'import JSON et l'ouverture des Démo/Exemples multi-onglets.
  const openPreparedIsoProjectInTab = (
    payload: ValidatedJsonProjectImportPayload
  ): MultiProjectImportOutcome => {
    const ownerUid = currentOwnerUidRef.current || payload.snapshot.project.ownerUid;
    const currentActiveTab = workspaceTabs.find((t) => t.id === activeTabId) || workspaceTabs[0] || null;
    const currentActiveProjectId = currentActiveTab?.projectId || "default";
    const result = orchestrateMultiProjectPreparedProject({
      payload,
      ownerUid,
      workspaceTabs,
      activeTabId,
      activeProjectId: currentActiveProjectId,
    });
    if (!result.ok) {
      return {
        ok: false,
        action: result.action,
        reason: result.reason,
      };
    }
    setWorkspaceTabs(result.nextTabs);
    setActiveTabId(result.nextActiveTabId);
    setActiveModule("isometric");
    setProjectsRefresh((v) => v + 1);
    return {
      ok: true,
      action: result.action,
      targetProjectId: result.targetProjectId,
      targetTabId: result.targetTabId,
      reassignedProjectId: result.reassignedProjectId,
      ...(result.alreadyModified !== undefined ? { alreadyModified: result.alreadyModified } : {}),
      reason: result.reason,
    };
  };

  // LOT P0-1 R2.2 : réception de l'import JSON validé depuis l'éditeur ISO -> ouverture isolée dans un onglet dédié.
  const handleImportValidatedIsoProject = (
    payload: ValidatedJsonProjectImportPayload
  ): MultiProjectImportOutcome => openPreparedIsoProjectInTab(payload);

  // LOT P0-1 R2.2 FIX-02 R1 : réception d'un projet Démo/Exemple préparé -> même orchestrateur multi-onglets R2.2 FIX-01.
  const handleOpenDemoIsoProject = (
    payload: ValidatedJsonProjectImportPayload
  ): MultiProjectImportOutcome => openPreparedIsoProjectInTab(payload);

  // ÉTAPE 5 : Modal Nouveau Projet & Raccordement ISO
  const [newProjectModalOpen, setNewProjectModalOpen] = useState(false);
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const handleOpenNewProject = (params: {
    name: string;
    service: string;
    dn: number;
    pressureClass: string;
    material: string;
    mode: "sketch" | "blank" | "cad";
  }) => {
    const projId = generateUniquePdiProjectId();
    if (params.mode === "sketch") {
      try {
        window.localStorage.setItem(resolveScopedStorageKey("pdi.sketch.projectName"), params.name);
        window.localStorage.setItem(resolveScopedStorageKey("pdi.sketch.service"), params.service);
        window.localStorage.setItem(resolveScopedStorageKey("pdi.sketch.dn"), String(params.dn));
        window.localStorage.setItem(resolveScopedStorageKey("pdi.sketch.pressureClass"), params.pressureClass);
        window.localStorage.setItem(resolveScopedStorageKey("pdi.sketch.material"), params.material);
      } catch {}
      openModuleInTab("sketch", `Croquis · ${params.name}`, projId);
    } else if (params.mode === "blank") {
      openModuleInTab("isometric", params.name, projId);
    } else if (params.mode === "cad") {
      openModuleInTab("cad", `CAD · ${params.name}`, projId);
    }
  };

  // Synchronisation dynamique du stage avec les changements d'ancres URL (#landing, #auth, #app)
  useEffect(() => {
    const handleHashChange = () => {
      try {
        const hash = window.location.hash.toLowerCase();
        if (hash === "#landing" || hash === "#commercial") {
          setStage("landing");
        } else if (hash === "#auth" || hash === "#login" || hash === "#connexion") {
          const effectiveUser = getEffectiveAuthUser();
          const isPending =
            verifiedSessionRef.current?.status === "pending_activation" &&
            verifiedSessionRef.current?.profile?.uid === effectiveUser?.uid;
          setAuthPageTab(isPending ? "activation" : "login");
          setStage("auth");
        } else if (hash === "#app") {
          tryEnterWorkspace(activeModuleRef.current);
        }
      } catch {}
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, [getEffectiveAuthUser, tryEnterWorkspace]);

  const enterApp = React.useCallback((target?: string) => {
    if (tryEnterWorkspace(target)) {
      window.scrollTo(0, 0);
    }
  }, [tryEnterWorkspace]);

  // BLOC A4 & MIG-04-AUTH-01-FIX-02 : Déconnexion exclusive Supabase Auth verrouillant immédiatement le workspace
  const handleLogoutToHome = React.useCallback(async () => {
    // LOT P0-1.3 & P0-1.5 : Flush synchrone du compte sortant avant réinitialisation en mémoire
    pdiFlushActiveProject();
    neutralizeClarityOnLogoutOrExit({ stage: "auth", activeModule: "home" });
    verifiedSessionRef.current = null;
    supabaseAuthUserRef.current = null;
    authProviderRef.current = null;
    setAuthProvider(null);
    setVerifiedSession(null);
    setWorkspaceTabs([]);
    setActiveTabId(null);
    setSelectedProjectIds([]);
    setProjectSearchQuery("");
    setRenamingTabId(null);
    purgeLocalAuthCaches();
    setAuthMode("guest");
    setAuthPageTab("login");
    setStage("auth");
    try { window.location.hash = "auth"; } catch {}
    setActiveModule("home");
    setAccountMenuOpen(false);

    try {
      await logoutSupabase();
    } catch (err: any) {
      console.error("Erreur lors de la déconnexion Supabase :", err?.message || err);
    }
  }, []);

  useEffect(() => {
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<PdiModule | "landing" | "launcher" | "logout" | "landing_home" | string>).detail;
      if (detail === "landing" || detail === "portal" || detail === "commercial" || detail === "landing_home") {
        pdiFlushActiveProject();
        setStage("landing");
        try { window.location.hash = "landing"; } catch {}
        return;
      }
      if (detail === "auth" || detail === "login") {
        pdiFlushActiveProject();
        const effectiveUser = getEffectiveAuthUser();
        const isPending =
          verifiedSessionRef.current?.status === "pending_activation" &&
          verifiedSessionRef.current?.profile?.uid === effectiveUser?.uid;
        setAuthPageTab(isPending ? "activation" : "login");
        setStage("auth");
        try { window.location.hash = "auth"; } catch {}
        return;
      }
      if (detail === "logout") {
        void handleLogoutToHome();
        return;
      }
      pdiFlushActiveProject();
      tryEnterWorkspace(typeof detail === "string" ? detail : "home");
    };
    window.addEventListener("pdi:navigate", onNavigate as EventListener);
    return () => window.removeEventListener("pdi:navigate", onNavigate as EventListener);
  }, [getEffectiveAuthUser, handleLogoutToHome, tryEnterWorkspace]);

  // MIG-04-AUTH-01-FIX-02 : Surveillance exclusive de session Supabase Auth (aucun listener Firebase Auth)
  // En mode Sandbox (STAGING-00-B3), initialise uniquement la session synthétique locale isolée.
  useEffect(() => {
    if (isStagingSandboxMode()) {
      seedSandboxDefaultProjectIfEmpty();
      const prof = getSandboxSyntheticProfile();
      const sandboxRes: WorkspaceSessionResolution = {
        status: "active",
        canAccessWorkspace: true,
        canAccessActivation: false,
        isSuperAdmin: false,
        authMode: "client",
        profile: prof as unknown as PdiUserProfile,
      };
      verifiedSessionRef.current = sandboxRes;
      setVerifiedSession(sandboxRes);
      authReadyRef.current = true;
      setAuthReady(true);
      setAuthMode(sandboxRes.authMode);
      setSavedUserProfile({
        name: prof.name,
        email: prof.email,
        role: sandboxRes.authMode,
        company: prof.company,
        country: prof.country,
        plan: prof.accountType.toUpperCase(),
        emailStatus: "vérifié (sandbox locale)",
        createdAt: prof.createdAt,
      });
      return () => {};
    }

    const clearToGuestUnauthenticated = (alertMessage?: string) => {
      pdiFlushActiveProject();
      supabaseAuthUserRef.current = null;
      authProviderRef.current = null;
      setAuthProvider(null);
      verifiedSessionRef.current = null;
      setVerifiedSession(null);
      setWorkspaceTabs([]);
      setActiveTabId(null);
      setSelectedProjectIds([]);
      setProjectSearchQuery("");
      setRenamingTabId(null);
      authReadyRef.current = true;
      setAuthReady(true);
      purgeLocalAuthCaches();
      setAuthMode("guest");
      setAuthPageTab("login");
      setActiveModule("home");

      if (stageRef.current === "app") {
        setStage("auth");
        try {
          window.sessionStorage.removeItem(resolveScopedStorageKey(PDI_STAGE_KEY));
          window.location.hash = "auth";
        } catch {}
        if (alertMessage) {
          void pdiAlert(alertMessage);
        }
      }
    };

    return attachSupabaseAuthMonitor({
      onPasswordRecovery: (recoveryCtx) => {
        passwordRecoveryActiveRef.current = true;
        setPasswordRecoveryActive(true);
        setPasswordRecoveryEmail(recoveryCtx.email || null);
        setPasswordRecoveryError(null);
        authReadyRef.current = true;
        setAuthReady(true);
        setAuthPageTab("login");
        setStage("auth");
        clearSensitiveAuthParamsFromUrl();
      },
      onPasswordRecoveryInvalid: (reason) => {
        passwordRecoveryActiveRef.current = false;
        setPasswordRecoveryActive(false);
        setPasswordRecoveryEmail(null);
        setPasswordRecoveryError(reason.message);
        authReadyRef.current = true;
        setAuthReady(true);
        setAuthPageTab("login");
        setStage("auth");
        clearSensitiveAuthParamsFromUrl();
      },
      onSessionVerified: (verified, event) => {
        if (passwordRecoveryActiveRef.current) {
          return;
        }
        if (
          verifiedSessionRef.current?.profile?.uid &&
          verifiedSessionRef.current.profile.uid !== verified.profile.uid
        ) {
          pdiFlushActiveProject();
        }
        authProviderRef.current = "supabase";
        setAuthProvider("supabase");
        supabaseAuthUserRef.current = verified.authUser;
        verifiedSessionRef.current = verified.sessionResolution;
        setVerifiedSession(verified.sessionResolution);
        authReadyRef.current = true;
        setAuthReady(true);

        const nextMode = verified.sessionResolution.authMode;
        setAuthMode(nextMode);
        setSavedUserProfile({
          name: verified.profile.name,
          email: verified.profile.email,
          role: nextMode,
          company: verified.profile.company || "Orthogonal PD&I",
          country: verified.profile.country || "—",
          plan: verified.profile.accountType.toUpperCase(),
          emailStatus: verified.emailConfirmed ? "vérifié (Supabase)" : "non confirmé",
          createdAt: verified.profile.createdAt,
        });
        syncVerifiedUserProfileCache({
          ...verified.profile,
          role: verified.isSuperAdmin ? "super_admin" : verified.profile.role,
        });

        const intendedAdminModule = intendedAdminModuleRef.current;
        intendedAdminModuleRef.current = null;

        if (verified.isSuperAdmin && intendedAdminModule) {
          setActiveModule(intendedAdminModule);
        } else {
          setActiveModule((prev) =>
            getAuthorizedView(prev, verified.isSuperAdmin, "isometric") as PdiModule
          );
        }

        // MIG-05-FIX-02 : Si l'utilisateur recharge sur #auth avec une session Supabase déjà valide et vérifiée
        // (hors flux de récupération de mot de passe), rouvrir directement son espace SaaS autorisé.
        if (
          event === "INITIAL_SESSION" &&
          stageRef.current === "auth" &&
          !passwordRecoveryActiveRef.current &&
          verified.sessionResolution.canAccessWorkspace
        ) {
          const targetMod = verified.isSuperAdmin
            ? intendedAdminModule || "super_admin_console"
            : "home";
          tryEnterWorkspace(targetMod, verified.sessionResolution);
        }
      },
      onNoInitialSession: () => {
        intendedAdminModuleRef.current = null;
        clearToGuestUnauthenticated();
      },
      onSessionRevokedOrSignedOut: (reason) => {
        if (passwordRecoveryActiveRef.current && reason.event === "SIGNED_OUT") {
          // Conserve l'écran de confirmation jusqu'au clic de retour vers la connexion normale
          return;
        }
        intendedAdminModuleRef.current = null;
        clearToGuestUnauthenticated(
          reason.event === "SERVER_DENIED" ? reason.message : undefined
        );
      },
    });
  }, [tryEnterWorkspace]);

  // Règle SEC-01-FIX-03 : Gardien permanent des vues administratives restreintes
  useEffect(() => {
    if (isRestrictedAdminView(activeModule) && authMode !== "super_admin") {
      setActiveModule("isometric");
      try {
        window.localStorage.setItem(resolveScopedStorageKey("pdi.activeModule.v1"), "isometric");
      } catch {}
    }
  }, [activeModule, authMode]);

  useEffect(() => { try { window.localStorage.setItem(resolveScopedStorageKey(PDI_AUTH_KEY), authMode); } catch {} }, [authMode]);

  // -------------------------------------------------------------
  // PD&I 018S : Inactivity Session Timeout and Verification Logic
  // -------------------------------------------------------------
  useEffect(() => {
    if (stage !== "app") return;

    // We define an inactivity limit of 30 minutes (1800000 ms)
    const INACTIVITY_LIMIT_MS = 30 * 60 * 1000;
    let lastActivityTime = Date.now();

    const updateActivity = () => {
      lastActivityTime = Date.now();
    };

    window.addEventListener("mousemove", updateActivity);
    window.addEventListener("keydown", updateActivity);
    window.addEventListener("click", updateActivity);
    window.addEventListener("scroll", updateActivity);

    const intervalId = setInterval(() => {
      const timeSinceLastActivity = Date.now() - lastActivityTime;
      if (timeSinceLastActivity >= INACTIVITY_LIMIT_MS) {
        console.warn("Session inactivity timeout reached.");
        void handleLogoutToHome();
        void pdiAlert("Votre session a expiré en raison de votre inactivité (30 minutes). Veuillez vous reconnecter pour sécuriser vos données.");
      }
    }, 15000); // Check every 15 seconds

    return () => {
      window.removeEventListener("mousemove", updateActivity);
      window.removeEventListener("keydown", updateActivity);
      window.removeEventListener("click", updateActivity);
      window.removeEventListener("scroll", updateActivity);
      clearInterval(intervalId);
    };
  }, [stage, handleLogoutToHome]);
  useEffect(() => {
    try {
      // MIG-05-FIX-02 : Ne pas écraser pdi.activeModule.v1 avant la vérification initiale de session
      // afin de préserver la restauration du module Super Admin lors d'un rechargement F5.
      if (authReady) {
        window.localStorage.setItem(resolveScopedStorageKey("pdi.activeModule.v1"), activeModule);
      }
      window.dispatchEvent(
        new CustomEvent("pdi:active-module-changed", {
          detail: { activeModule },
        })
      );
    } catch {}
  }, [activeModule, authMode, authReady, pdiUserProfile.email]);
  useEffect(() => { const tab = workspaceTabs.find(t=>t.id===activeTabId); if(tab && activeModule === "home") setActiveModule(tab.module); }, []);

  // PATCH 017K : retour reel, alimente par la pile de navigation.
  useEffect(() => {
    if (pdiPrevModule017K && pdiPrevModule017K !== activeModule) PDI_NAV_STACK_017K.push(pdiPrevModule017K);
    pdiPrevModule017K = activeModule;
  }, [activeModule]);
  const pdiGoBack017K = () => {
    pdiFlushActiveProject();
    const prev = PDI_NAV_STACK_017K.pop();
    setActiveModule((prev && prev !== activeModule ? prev : "home") as PdiModule);
  };
  const moduleTitle = useMemo(() => navItems.find((x) => x.id === activeModule)?.title || "PD&I", [activeModule]);

  const handleAuthSuccess = React.useCallback((
    profile: PdiUserProfile,
    isSuper: boolean,
    meta?: { provider: "supabase"; emailVerified: boolean; authUser: SupabaseClientAuthUser }
  ) => {
    if (
      verifiedSessionRef.current?.profile?.uid &&
      verifiedSessionRef.current.profile.uid !== profile.uid
    ) {
      pdiFlushActiveProject();
    }
    if (!isStagingSandboxMode()) {
      if (meta?.provider !== "supabase") {
        setAuthMode("guest");
        setAuthPageTab("login");
        setStage("auth");
        return;
      }
      authProviderRef.current = "supabase";
      setAuthProvider("supabase");
      supabaseAuthUserRef.current = meta.authUser ?? {
        uid: profile.uid,
        email: profile.email,
        emailVerified: meta.emailVerified === true,
        provider: "supabase",
      };
    }

    const currentAuth = getEffectiveAuthUser();
    if (!profile || profile.status !== "active" || !currentAuth || currentAuth.uid !== profile.uid) {
      setAuthMode("guest");
      setAuthPageTab("login");
      setStage("auth");
      return;
    }

    // Règle SEC-01-FIX-03 & MIG-04-AUTH-01 : L'autorité Super Admin vient UNIQUEMENT de la vérification serveur + emailVerified
    const verifiedSuper = isSuper === true && currentAuth.emailVerified === true;
    const role: "super_admin" | "client" = verifiedSuper ? "super_admin" : "client";
    const resolvedSession: WorkspaceSessionResolution = {
      status: "active",
      profile,
      isSuperAdmin: verifiedSuper,
      authMode: role,
      canAccessWorkspace: true,
      canAccessActivation: false,
    };

    verifiedSessionRef.current = resolvedSession;
    setVerifiedSession(resolvedSession);
    authReadyRef.current = true;
    setAuthReady(true);
    setSavedUserProfile({
      name: profile.name,
      email: profile.email,
      role,
      company: profile.company || "Orthogonal PD&I",
      country: profile.country || "—",
      plan: profile.accountType.toUpperCase(),
      emailStatus: currentAuth.emailVerified ? (meta?.provider === "supabase" ? "vérifié (Supabase)" : "vérifié") : "non confirmé",
      createdAt: profile.createdAt,
    });
    syncVerifiedUserProfileCache({ ...profile, role });

    if (!isStagingSandboxMode()) {
      // Asynchronously sync user to PostgreSQL Cloud SQL in the background
      void projectsApi.syncUser(profile.name, (profile as any).photoUrl || (profile as any).photoURL).catch((err) => {
        console.warn("Background user sync to Cloud SQL non-blocking error:", err);
      });
    }

    tryEnterWorkspace(verifiedSuper ? "super_admin_console" : "home", resolvedSession);
  }, [getEffectiveAuthUser, tryEnterWorkspace]);

  const handleResetSandboxTestData = React.useCallback(() => {
    const removedKeys = resetSandboxLocalStorageOnly();
    seedSandboxDefaultProjectIfEmpty();
    setWorkspaceTabs([]);
    setActiveTabId(null);
    setProjectsRefresh((v) => v + 1);
    void pdiAlert(
      `Données de test Sandbox réinitialisées (${removedKeys.length} clé(s) '${SANDBOX_STORAGE_PREFIX}*' purgée(s)). Les clés historiques hors Sandbox sont intégralement préservées.`
    );
  }, []);

  // Protection C4 & STAGING-00-B4-E : Bandeau permanent non masquable en mode Sandbox
  const sandboxBannerNode = sandboxActive ? (
    <StagingSandboxBanner onResetSandboxTestData={handleResetSandboxTestData} />
  ) : null;

  // SA-04 / CLARITY LOT04 FIX-01 : Raccordement strict de l'UI de consentement
  // exclusivement lorsque shouldRenderClarityConsentUi(clarityContextInput) l'autorise
  // (landing publique non authentifiée, hors Sandbox, hors Auth, hors Super Admin et zones sensibles).
  const showClarityConsentUi = shouldRenderClarityConsentUi(clarityContextInput);
  const clarityConsentBannerNode = showClarityConsentUi ? (
    <ClarityConsentBanner
      consentState={clarityConsentState}
      sessionRevoked={getClarityGovernanceState().revoked}
      onAccept={handleAcceptClarityConsent}
      onReject={handleRejectClarityConsent}
      onRevoke={handleRevokeClarityConsent}
    />
  ) : null;



  const handleExitPasswordRecovery = () => {
    passwordRecoveryActiveRef.current = false;
    clearPendingSupabaseRecoveryHint();
    setPasswordRecoveryActive(false);
    setPasswordRecoveryEmail(null);
    setPasswordRecoveryError(null);
    setAuthPageTab("login");
    setStage("auth");
    clearSensitiveAuthParamsFromUrl(undefined, { resetToAuthRoot: true });
    void logoutSupabase().catch(() => {});
  };

  // STAGE 2 : PAGE CONNEXION / AUTHENTIFICATION
  if (stage === "auth") {
    if (initialRecoveryCallbackDetected && !authReady && !passwordRecoveryActive && !passwordRecoveryError) {
      return (
        <>
          {sandboxBannerNode}
          <PdiLoginLoadingOverlay message="Vérification sécurisée du lien de récupération Supabase..." />
        </>
      );
    }
    return (
      <>
        {sandboxBannerNode}
        <React.Suspense
          fallback={
            <div className="min-h-screen bg-[#070B12] flex items-center justify-center text-cyan-400 font-bold text-xs">
              Chargement de l&apos;interface de connexion...
            </div>
          }
        >
          <PdiAuthPage
            initialTab={authPageTab}
            passwordRecoveryMode={passwordRecoveryActive}
            passwordRecoveryEmail={passwordRecoveryEmail}
            passwordRecoveryError={passwordRecoveryError}
            onExitPasswordRecovery={handleExitPasswordRecovery}
            onBackToLanding={() => {
              if (passwordRecoveryActive) {
                handleExitPasswordRecovery();
              }
              try {
                window.location.href = "https://orthogonal-pdi-marketing.vercel.app/";
              } catch {
                window.open("https://orthogonal-pdi-marketing.vercel.app/", "_blank");
              }
            }}
            onSuccess={handleAuthSuccess}
          />
        </React.Suspense>
      </>
    );
  }

  // BLOC C2 : Tant que la session Supabase n'est pas résolue, afficher l'écran de chargement
  if (!authReady) {
    return (
      <>
        {sandboxBannerNode}
        <PdiLoginLoadingOverlay message="Vérification de la session et du profil PD&I..." />
      </>
    );
  }

  // BLOC C1 : Garde de rendu final (aucun rendu du workspace sans les 5 invariants validés)
  const renderGuard = evaluateWorkspaceAccessGuard(verifiedSession, activeModule, getEffectiveAuthUser());
  if (!renderGuard.allowed) {
    return (
      <>
        {sandboxBannerNode}
        {clarityConsentBannerNode}
        <React.Suspense
          fallback={
            <div className="min-h-screen bg-[#070B12] flex items-center justify-center text-cyan-400 font-bold text-xs">
              Chargement de l&apos;interface de connexion...
            </div>
          }
        >
          <PdiAuthPage
            initialTab={renderGuard.authPageTab}
            passwordRecoveryMode={passwordRecoveryActive}
            passwordRecoveryEmail={passwordRecoveryEmail}
            passwordRecoveryError={passwordRecoveryError}
            onExitPasswordRecovery={handleExitPasswordRecovery}
            onBackToLanding={() => {
              if (passwordRecoveryActive) {
                handleExitPasswordRecovery();
              }
              try {
                window.location.href = "https://orthogonal-pdi-marketing.vercel.app/";
              } catch {
                window.open("https://orthogonal-pdi-marketing.vercel.app/", "_blank");
              }
            }}
            onSuccess={handleAuthSuccess}
          />
        </React.Suspense>
      </>
    );
  }

  // PATCH 017B : editeur ISO protege par un filet de securite.
  if (activeModule === "isometric") return (
    <PdiModuleErrorBoundary>
      {sandboxBannerNode}
      {/* Vertical Dropup List exactly like the first photo but in dark PDI theme */}
      {isoTabDockOpen && (
        <div
          className="pdi-tab-dropup transition-all duration-200"
          style={{
            position: "fixed",
            left: railCollapsed ? 60 : 168,
            bottom: 86,
            zIndex: 10041,
            width: 320,
            maxHeight: 400,
            background: "#09090b", // PDI dark theme
            border: "1px solid rgba(255, 255, 255, 0.14)",
            borderRadius: 14,
            boxShadow: "0 15px 40px rgba(0, 0, 0, 0.9)",
            display: "flex",
            flexDirection: "column",
            fontFamily: "sans-serif",
            overflow: "hidden",
          }}
        >
          {/* Header section (Épinglé style) */}
          <div style={{ padding: "12px 16px 6px", borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
            <span style={{ fontSize: 10, fontWeight: 800, color: "#71717a", letterSpacing: "0.08em", textTransform: "uppercase" }}>
              Plans Ouverts ({workspaceTabs.length})
            </span>
          </div>

          {/* List Area (Scrollable) */}
          <div style={{ flex: 1, overflowY: "auto", padding: "6px 8px" }} className="pdi-custom-scroll">
            {workspaceTabs.length === 0 ? (
              <div style={{ padding: "16px", textAlign: "center", color: "#52525b", fontSize: 11, fontWeight: 600 }}>
                Aucun plan ouvert
              </div>
            ) : (
              workspaceTabs.map((tab) => {
                const isActive = activeTabId === tab.id;
                return (
                  <div
                    key={tab.id}
                    title={`${tab.title} (Double-clic pour renommer · Clic droit pour les options)`}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "between",
                      padding: "8px 10px 8px 12px",
                      borderRadius: 8,
                      background: isActive ? "rgba(255, 255, 255, 0.05)" : "transparent",
                      border: isActive ? "1px solid rgba(255, 255, 255, 0.08)" : "1px solid transparent",
                      cursor: "pointer",
                      marginBottom: 2,
                      transition: "all 0.15s ease",
                    }}
                    onClick={() => switchTab(tab.id)}
                    onDoubleClick={() => beginRenameTab(tab)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      docInfoTriggerRef.current = e.currentTarget;
                      setTabContextMenu({ x: e.clientX, y: e.clientY, tab });
                    }}
                    className="group"
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 0 }}>
                      {/* Interactive beautiful folder icons from the photo */}
                      {isActive ? (
                        <FolderOpen className="shrink-0" style={{ width: 16, height: 16, color: "#38bdf8", fill: "rgba(56, 189, 248, 0.15)" }} />
                      ) : (
                        <Folder className="shrink-0" style={{ width: 16, height: 16, color: "#eab308", fill: "rgba(234, 179, 8, 0.1)" }} />
                      )}

                      {renamingTabId === tab.id ? (
                        <input
                          autoFocus
                          defaultValue={tab.title}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onBlur={() => commitRenameTab(tab.id)}
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitRenameTab(tab.id);
                            if (e.key === "Escape") setRenamingTabId(null);
                          }}
                          style={{
                            flex: 1,
                            height: 20,
                            background: "#18181b",
                            border: "1px solid #71717a",
                            borderRadius: 4,
                            color: "white",
                            fontSize: 12,
                            padding: "0 6px",
                            outline: "none",
                          }}
                        />
                      ) : (
                        <span
                          style={{
                            fontSize: 12.5,
                            fontWeight: isActive ? 700 : 500,
                            color: isActive ? "#ffffff" : "#a1a1aa",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {tab.title}
                        </span>
                      )}
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 4,
                        marginLeft: 6,
                      }}
                    >
                      {/* Discrete info button — opens Informations du projet without switching active tab */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openProjectDocumentInfoModal(tab, e.currentTarget);
                        }}
                        style={{
                          background: "none",
                          border: "none",
                          padding: 4,
                          borderRadius: 4,
                          cursor: "pointer",
                          color: "#71717a",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          transition: "all 0.15s ease",
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.color = "#38bdf8")}
                        onMouseLeave={(e) => (e.currentTarget.style.color = "#71717a")}
                        onFocus={(e) => (e.currentTarget.style.color = "#38bdf8")}
                        onBlur={(e) => (e.currentTarget.style.color = "#71717a")}
                        title="Informations du projet"
                        aria-label={`Informations du projet ${tab.title}`}
                      >
                        <Info style={{ width: 13, height: 13 }} />
                      </button>

                      {/* Close button */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          closeTab(tab.id);
                        }}
                        style={{
                          background: "none",
                          border: "none",
                          padding: 4,
                          borderRadius: 4,
                          cursor: "pointer",
                          color: "#71717a",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          transition: "all 0.15s ease",
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.color = "#f87171")}
                        onMouseLeave={(e) => (e.currentTarget.style.color = "#71717a")}
                        title="Fermer ce plan"
                      >
                        <X style={{ width: 12, height: 12 }} />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Separator line */}
          <div style={{ height: 1, background: "rgba(255, 255, 255, 0.05)", margin: "4px 0" }} />

          {/* Bottom Actions section (Fréquents & Explorateur style) */}
          <div style={{ padding: "4px 8px 8px" }}>
            {/* Nouveau Plan */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "8px 12px",
                borderRadius: 8,
                color: "#e4e4e7",
                cursor: "pointer",
                transition: "all 0.15s ease",
              }}
              onClick={() => {
                setNewProjectModalOpen(true);
                setIsoTabDockOpen(false);
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(255,255,255,0.04)")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            >
              <Plus style={{ width: 16, height: 16, color: "#10b981" }} />
              <span style={{ fontSize: 12, fontWeight: 600 }}>Nouveau plan ISO</span>
            </div>

            {/* Explorateur de projets */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "8px 12px",
                borderRadius: 8,
                color: "#e4e4e7",
                cursor: "pointer",
                transition: "all 0.15s ease",
              }}
              onClick={() => {
                pdiFlushActiveProject();
                setActiveModule("projects");
                setIsoTabDockOpen(false);
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(255,255,255,0.04)")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            >
              <LayoutGrid style={{ width: 16, height: 16, color: "#67e8f9" }} />
              <span style={{ fontSize: 12, fontWeight: 600 }}>Explorateur de projets</span>
            </div>

            {/* Fermer tous les plans */}
            {workspaceTabs.length > 0 && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "8px 12px",
                  borderRadius: 8,
                  color: "#f87171",
                  cursor: "pointer",
                  transition: "all 0.15s ease",
                }}
                onClick={() => {
                  if (window.confirm("Fermer tous les plans ouverts ?")) {
                    pdiFlushActiveProject();
                    setWorkspaceTabs([]);
                    setActiveTabId(null);
                    setActiveModule("home");
                    persistTabs([], null);
                  }
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(248,113,113,0.08)")}
                onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
              >
                <Trash2 style={{ width: 16, height: 16, color: "#ef4444" }} />
                <span style={{ fontSize: 12, fontWeight: 600 }}>Fermer tous les plans</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Compact bottom Trigger Bar */}
      <div
        className="pdi-tab-dock-iso transition-all duration-200"
        style={{
          position: "fixed",
          left: railCollapsed ? 60 : 168,
          bottom: 54,
          zIndex: 10040,
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "5px 10px",
          borderRadius: 12,
          border: "1px solid rgba(255,255,255,.14)",
          background: "rgba(9,9,11,.96)",
          boxShadow: "0 10px 35px rgba(0,0,0,.7)",
        }}
      >
        <button
          type="button"
          onClick={() => setIsoTabDockOpen((v) => !v)}
          title="Afficher la liste des plans ouverts"
          style={{
            border: "1px solid rgba(255,255,255,.18)",
            background: "#18181B",
            color: "white",
            borderRadius: 8,
            height: 24,
            padding: "0 10px",
            fontSize: 10,
            fontWeight: 900,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <span>{isoTabDockOpen ? "▾" : "▲"} PLANS</span>
          <span
            style={{
              background: "rgba(255,255,255,.15)",
              padding: "1px 5px",
              borderRadius: 6,
              fontSize: 9,
              fontWeight: 1000,
            }}
          >
            {workspaceTabs.length}
          </span>
        </button>

        {activeWorkspaceTab && (
          <div
            style={{
              border: "1px solid rgba(255,255,255,.08)",
              background: "rgba(255,255,255,.02)",
              color: "#a1a1aa",
              borderRadius: 8,
              height: 24,
              padding: "0 10px",
              fontSize: 10.5,
              fontWeight: 700,
              display: "flex",
              alignItems: "center",
              gap: 6,
              cursor: "pointer",
            }}
            onClick={() => setIsoTabDockOpen((v) => !v)}
          >
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#10b981" }} />
            <span>Plan : <strong style={{ color: "white" }}>{activeWorkspaceTab.title}</strong></span>
          </div>
        )}

        <button
          type="button"
          onClick={() => setNewProjectModalOpen(true)}
          title="Nouveau plan / Projet"
          style={{
            border: "1px solid rgba(255,255,255,.1)",
            background: "#18181B",
            color: "#FFFFFF",
            borderRadius: 8,
            height: 24,
            width: 24,
            fontSize: 12,
            fontWeight: 900,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          +
        </button>
      </div>
      {/* LOT P0-1 R3.2 : menu contextuel d'onglet dans PLANS OUVERTS (sans activation de l'onglet cliqué) */}
      {tabContextMenu && (() => {
        const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
        const vh = typeof window !== "undefined" ? window.innerHeight : 720;
        const pos = resolveTabContextMenuPosition({
          clientX: tabContextMenu.x,
          clientY: tabContextMenu.y,
          viewportWidth: vw,
          viewportHeight: vh,
          menuWidth: 232,
          menuHeight: 128,
        });
        const targetTab = tabContextMenu.tab;
        return (
          <div
            ref={tabContextMenuRef}
            role="menu"
            aria-label={`Actions pour ${targetTab.title}`}
            style={{
              position: "fixed",
              left: pos.left,
              top: pos.top,
              width: 232,
              zIndex: 10055,
              background: "#121215",
              border: "1px solid rgba(255,255,255,0.14)",
              borderRadius: 10,
              boxShadow: "0 18px 48px rgba(0,0,0,0.82)",
              padding: 6,
              display: "flex",
              flexDirection: "column",
              gap: 2,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              role="menuitem"
              autoFocus
              onClick={() => openProjectDocumentInfoModal(targetTab, docInfoTriggerRef.current)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 9,
                width: "100%",
                padding: "8px 10px",
                borderRadius: 7,
                border: "none",
                background: "transparent",
                color: "#e0f2fe",
                fontSize: 12.5,
                fontWeight: 700,
                cursor: "pointer",
                textAlign: "left",
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(56,189,248,0.12)")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            >
              <Info style={{ width: 14, height: 14, color: "#38bdf8", flexShrink: 0 }} />
              <span>Informations du projet</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setTabContextMenu(null);
                beginRenameTab(targetTab);
              }}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 9,
                width: "100%",
                padding: "8px 10px",
                borderRadius: 7,
                border: "none",
                background: "transparent",
                color: "#e4e4e7",
                fontSize: 12.5,
                fontWeight: 500,
                cursor: "pointer",
                textAlign: "left",
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(255,255,255,0.06)")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            >
              <FileText style={{ width: 14, height: 14, color: "#a1a1aa", flexShrink: 0 }} />
              <span>Renommer l&apos;onglet</span>
            </button>
            <div style={{ height: 1, background: "rgba(255,255,255,0.08)", margin: "2px 4px" }} />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setTabContextMenu(null);
                closeTab(targetTab.id);
              }}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 9,
                width: "100%",
                padding: "8px 10px",
                borderRadius: 7,
                border: "none",
                background: "transparent",
                color: "#fca5a5",
                fontSize: 12.5,
                fontWeight: 500,
                cursor: "pointer",
                textAlign: "left",
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(248,113,113,0.1)")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            >
              <X style={{ width: 14, height: 14, color: "#f87171", flexShrink: 0 }} />
              <span>Fermer ce plan</span>
            </button>
          </div>
        );
      })()}

      {/* LOT P0-1 R3.2 : Modale documentaire contrôlée (actif ou inactif, sans changement d'onglet actif) */}
      <ProjectDocumentInfoModal
        isOpen={docInfoModal.isOpen}
        projectId={docInfoModal.projectId}
        projectTitle={docInfoModal.projectTitle}
        isInactiveTab={docInfoModal.isInactiveTab}
        loading={docInfoModal.loading}
        loadError={docInfoModal.loadError}
        initialDocumentInfo={docInfoModal.initialDocumentInfo}
        hasExistingDocumentInfo={docInfoModal.hasExistingDocumentInfo}
        onSave={handleSaveDocumentInfoModal}
        onCancel={handleCancelDocumentInfoModal}
        currentProfileHint={safeDocInfoProfileHint}
        triggerElementRef={docInfoTriggerRef}
      />

      {/* PATCH 017F1, LOT P0-1.5, R2.2, FIX-02 R1 & R3.2 : remontage propre du moteur + import JSON, démos & contrôleur documentaire. */}
      <div key={`${currentOwnerUid || "anon"}::${activeProjectId}`} style={{ width: "100%", height: "100%" }}>
        <PdiIsometricEditor
          projectId={activeProjectId}
          onImportValidatedProject={handleImportValidatedIsoProject}
          onOpenDemoProject={handleOpenDemoIsoProject}
          onRegisterActiveDocumentInfoController={handleRegisterActiveDocInfoController}
        />
      </div>
    </PdiModuleErrorBoundary>
  );

  return (
    <div className={`pdi-unified-root ${activeModule === "home" ? "is-home-module" : ""} ${sidebarHidden ? "is-sidebar-hidden" : ""}`} style={sandboxActive ? { paddingTop: 32 } : undefined}>
      {sandboxBannerNode}
      <style>{`
        body:has(.pdi-modal-backdrop) .pdi-tab-dock-iso { display: none !important; }
        .pdi-unified-root{height:100vh;width:100vw;overflow:hidden;background:#000000;color:#F4F4F5;font-family:Inter,ui-sans-serif,system-ui,sans-serif;display:grid;grid-template-columns:96px 1fr;grid-template-rows:72px 40px 1fr}
        .pdi-unified-root.is-home-module{grid-template-columns:1fr;grid-template-rows:72px 1fr}
        .pdi-unified-root.is-home-module .pdi-content{grid-column:1/-1;grid-row:2/3;padding:0;background:#000000}
        .pdi-unified-root.is-sidebar-hidden{grid-template-columns:1fr !important;grid-template-rows:72px 40px 1fr !important}
        .pdi-unified-root.is-sidebar-hidden .pdi-main-nav{display:none !important}
        .pdi-unified-root.is-sidebar-hidden .pdi-breadcrumb-bar{grid-column:1/-1 !important;grid-row:2/3 !important}
        .pdi-unified-root.is-sidebar-hidden .pdi-content{grid-column:1/-1 !important;grid-row:3/4 !important}
        .pdi-unified-topbar{grid-column:1/-1;grid-row:1/2;display:flex;align-items:center;gap:18px;padding:8px 16px;background:#08080A;border-bottom:1px solid rgba(255,255,255,.08);box-shadow:0 8px 24px rgba(0,0,0,.45);min-width:0}
        .pdi-breadcrumb-bar{grid-column:2/3;grid-row:2/3;display:flex;flex-direction:row;align-items:center;flex-wrap:nowrap;white-space:nowrap;gap:12px;padding:0 14px;height:40px;min-height:40px;max-height:40px;background:#050507;border-bottom:1px solid rgba(255,255,255,.08);box-sizing:border-box;overflow:hidden;z-index:10}
        .pdi-project-title{min-width:0;border-left:1px solid rgba(255,255,255,.12);padding-left:14px;line-height:1.1}
        .pdi-project-title small{display:block;color:#71717A;font-size:10px;text-transform:uppercase;font-weight:900}
        .pdi-project-title strong{display:block;color:#FFFFFF;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .pdi-top-actions{margin-left:auto;display:flex;align-items:center;gap:8px;color:#A1A1AA;font-size:12px}
        .pdi-search{height:36px;width:min(340px,24vw);border:1px solid rgba(255,255,255,.12);background:#0D0D10;color:#FFFFFF;border-radius:10px;padding:0 12px;font-weight:700}
        .pdi-search::placeholder{color:#71717A}
        .pdi-search:focus{outline:none;border-color:rgba(255,255,255,.3)}
        .pdi-account{height:36px;border:1px solid rgba(255,255,255,.15);background:#121215;color:#FFFFFF;border-radius:10px;padding:0 12px;font-weight:800;cursor:pointer}
        .pdi-account:hover{background:#1C1C20;border-color:rgba(255,255,255,.3)}
        .pdi-main-nav{grid-column:1/2;grid-row:2/4;display:flex;flex-direction:column;gap:10px;padding:14px 10px;background:#050507;border-right:1px solid rgba(255,255,255,.08);overflow:auto;z-index:10}
        .pdi-main-nav button{height:58px;border:1px solid rgba(255,255,255,.08);background:#0E0E11;color:#A1A1AA;border-radius:14px;font-weight:900;font-size:13px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;cursor:pointer;transition:all .15s ease}
        .pdi-main-nav button:hover{background:#18181C;color:#FFFFFF;border-color:rgba(255,255,255,.2)}
        .pdi-main-nav button.active{background:#27272A;color:#FFFFFF;border-color:#52525B;box-shadow:0 0 0 1px rgba(255,255,255,.15),0 8px 24px rgba(0,0,0,.5)}
        .pdi-main-nav small{font-size:8px;letter-spacing:.06em;text-transform:uppercase;opacity:.85}
        .pdi-content{grid-column:2/3;grid-row:3/4;min-width:0;min-height:0;overflow:auto;padding:0;background:#000000;position:relative}
        .pdi-home-hero{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(330px,.8fr);gap:20px;align-items:stretch}
        .pdi-hero-card,.pdi-module-panel,.pdi-launch-card,.pdi-showcase-card{border:1px solid rgba(255,255,255,.08);background:#09090B;border-radius:24px;box-shadow:0 24px 70px rgba(0,0,0,.5)}
        .pdi-hero-card{padding:28px}
        .pdi-hero-card h1,.pdi-module-panel h1{font-size:clamp(28px,4vw,54px);line-height:.98;margin:0;color:#FFFFFF;letter-spacing:-.04em;font-weight:900}
        .pdi-hero-card p{color:#A1A1AA;font-weight:600;font-size:15px;line-height:1.6;max-width:760px;margin-top:14px;margin-bottom:20px}
        .pdi-badge-row{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0}
        .pdi-badge{border:1px solid rgba(255,255,255,.12);background:#141418;color:#E4E4E7;border-radius:999px;padding:6px 12px;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.04em}
        .pdi-start-primary{border:1px solid rgba(255,255,255,.25);background:#FFFFFF;color:#000000;border-radius:14px;padding:13px 22px;font-size:14px;font-weight:900;cursor:pointer;box-shadow:0 8px 30px rgba(255,255,255,.1);transition:all .18s ease}
        .pdi-start-primary:hover{background:#E4E4E7;transform:translateY(-2px);box-shadow:0 12px 36px rgba(255,255,255,.16)}
        .pdi-launch-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:24px}
        .pdi-launch-card{padding:18px;text-align:left;color:#F4F4F5;cursor:pointer;transition:.18s transform,.18s border-color,.18s background;background:#0E0E12;border:1px solid rgba(255,255,255,.08)}
        .pdi-launch-card:hover{transform:translateY(-3px);border-color:rgba(255,255,255,.25);background:#141418}
        .pdi-launch-card .icon{width:50px;height:50px;border-radius:14px;display:grid;place-items:center;background:#18181B;border:1px solid rgba(255,255,255,.12);color:#FFFFFF;font-weight:900;margin-bottom:12px}
        .pdi-launch-card h3{margin:0 0 6px;font-size:16px;font-weight:800;color:#FFFFFF}
        .pdi-launch-card p{margin:0;color:#A1A1AA;font-size:12px;font-weight:600;line-height:1.45}
        .pdi-launch-card .badge{display:inline-block;margin-top:12px;color:#D4D4D8;font-size:10px;font-weight:800;text-transform:uppercase;background:#18181B;border:1px solid rgba(255,255,255,.08);padding:2px 8px;border-radius:6px}
        .pdi-showcase{height:calc(100vh - 132px);overflow:hidden;position:relative;border-radius:24px;border:1px solid rgba(255,255,255,.08);background:#08080A;padding:10px}
        .pdi-showcase:hover .pdi-showcase-track{animation-play-state:paused}
        .pdi-showcase-track{display:flex;flex-direction:column;gap:16px;animation:pdiShowcaseScroll 32s linear infinite}
        .pdi-showcase-card{padding:14px;position:relative;overflow:hidden;background:#0E0E12;border:1px solid rgba(255,255,255,.08);transition:transform .2s ease,border-color .2s ease}
        .pdi-showcase-card:hover{transform:translateY(-3px);border-color:rgba(255,255,255,.3)}
        .pdi-showcase-img-box{position:relative;width:100%;height:140px;border-radius:14px;overflow:hidden;border:1px solid rgba(255,255,255,.1);background:#050507;margin-bottom:12px}
        .pdi-showcase-img{width:100%;height:100%;object-fit:cover;transition:transform .4s cubic-bezier(0.16,1,0.3,1)}
        .pdi-showcase-card:hover .pdi-showcase-img{transform:scale(1.06)}
        .pdi-showcase-img-overlay{position:absolute;inset:0;background:linear-gradient(180deg,transparent 40%,rgba(0,0,0,.85) 100%)}
        .pdi-showcase-img-caption{position:absolute;bottom:6px;left:8px;right:8px;font-size:10px;font-weight:800;color:#F4F4F5;text-shadow:0 1px 3px rgba(0,0,0,.9);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .pdi-showcase-card .tag{display:inline-grid;place-items:center;min-width:64px;padding:0 8px;height:22px;border-radius:6px;background:#18181B;border:1px solid rgba(255,255,255,.15);color:#FFFFFF;font-size:9px;font-weight:900;letter-spacing:.04em;text-transform:uppercase}
        .pdi-showcase-card h3{margin:0 0 6px;font-size:15px;color:#FFFFFF;font-weight:800}
        .pdi-showcase-card p{margin:0;color:#A1A1AA;font-weight:500;font-size:12px;line-height:1.45}
        @keyframes pdiShowcaseScroll{0%{transform:translateY(0)}100%{transform:translateY(-50%)}}
        .pdi-module-panel{padding:28px;min-height:calc(100vh - 128px)}
        .pdi-panel-kicker{color:#A1A1AA;font-size:11px;text-transform:uppercase;font-weight:900;margin-bottom:10px}
        .pdi-panel-body{margin-top:20px;color:#D4D4D8;font-weight:600;line-height:1.75;max-width:980px}
        .pdi-panel-body code{background:#18181B;border:1px solid rgba(255,255,255,.12);border-radius:8px;padding:3px 6px;color:#FAFAFA}
        .pdi-auth-badge{border:1px solid rgba(255,255,255,.15);background:#18181B;color:#FFFFFF;border-radius:999px;padding:6px 10px;font-size:10px;font-weight:900}
        .pdi-account-menu{position:absolute;right:12px;top:58px;z-index:80;width:200px;background:#0D0D10;border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:7px;box-shadow:0 24px 60px rgba(0,0,0,.7)}
        .pdi-account-menu button{display:block;width:100%;height:34px;text-align:left;border:0;background:transparent;color:#D4D4D8;border-radius:8px;padding:0 10px;font-weight:700;font-size:12px;cursor:pointer}
        .pdi-account-menu button:hover{background:#18181C;color:#FFFFFF}
        .pdi-tabsbar{grid-column:2;grid-row:2;align-self:stretch;z-index:8;display:flex;align-items:center;gap:6px;padding:4px 12px;background:#050507;border-bottom:1px solid rgba(255,255,255,.08);overflow:auto}
        .pdi-tabsbar button{height:30px;border-radius:8px;border:1px solid rgba(255,255,255,.08);background:#111114;color:#A1A1AA;font-size:11px;font-weight:800;padding:0 9px;display:flex;align-items:center;gap:8px;cursor:pointer;transition:all .15s ease}
        .pdi-tabsbar button:hover{background:#18181C;color:#FFFFFF}
        .pdi-tabsbar button.active{background:#27272A;color:#FFFFFF;border-color:#52525B}
        .pdi-tabsbar button span{opacity:.65}
        .pdi-tabsbar .plus{min-width:34px;justify-content:center}
        @keyframes pdiTabIn{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
        .pdi-profile-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
        .pdi-profile-card{border:1px solid rgba(255,255,255,.08);background:#0E0E12;border-radius:18px;padding:18px}
        .pdi-profile-card.wide{grid-column:1/-1}
        .pdi-profile-card h3{margin:0 0 12px;color:#FFFFFF;font-weight:800;font-size:15px}
        .pdi-profile-card p{display:flex;justify-content:space-between;gap:12px;border-bottom:1px solid rgba(255,255,255,.06);padding:8px 0;margin:0;font-size:13px}
        .pdi-profile-card b{color:#71717A}
        .pdi-profile-card span{color:#FFFFFF;font-weight:700}
        .pdi-profile-actions{display:flex;flex-wrap:wrap;gap:8px}
        .pdi-profile-actions button{border:1px solid rgba(255,255,255,.12);background:#18181B;color:#FFFFFF;border-radius:10px;padding:9px 14px;font-weight:800;font-size:12px;cursor:pointer}
        .pdi-profile-actions button:hover{background:#27272A;border-color:rgba(255,255,255,.25)}
        .pdi-auth-gateway{grid-column:1/-1;display:grid;place-items:center;min-height:calc(100vh - 170px);animation:pdiAuthIn .35s ease}
        .pdi-auth-card{width:min(760px,92vw);border:1px solid rgba(255,255,255,.12);background:#09090B;border-radius:26px;padding:28px;box-shadow:0 30px 90px rgba(0,0,0,.6)}
        .pdi-auth-card h1{font-size:clamp(30px,4vw,52px);margin:0 0 10px;color:#FFFFFF}
        .pdi-auth-card p{color:#A1A1AA;font-weight:600}
        .pdi-auth-tabs{display:flex;gap:8px;flex-wrap:wrap;margin:18px 0}
        .pdi-auth-tabs button,.pdi-auth-form button{border:1px solid rgba(255,255,255,.15);background:#18181B;color:#FFFFFF;border-radius:12px;padding:10px 14px;font-weight:800;cursor:pointer}
        .pdi-auth-tabs button.active,.pdi-auth-form button:hover{background:#27272A;border-color:rgba(255,255,255,.3)}
        .pdi-auth-form{display:grid;gap:10px}
        .pdi-auth-form input,.pdi-auth-form select{height:40px;border-radius:12px;background:#0E0E12!important;color:#FFFFFF!important;border:1px solid rgba(255,255,255,.12)!important;padding:0 12px;font-weight:700}
        .pdi-auth-form code{display:block;background:#050507;border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:10px;color:#E4E4E7}
        .pdi-auth-form button:disabled{opacity:.4;cursor:not-allowed}
        @keyframes pdiAuthIn{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
        .pdi-license-panel{display:grid;grid-template-columns:minmax(260px,.34fr) 1fr;gap:14px}
        .pdi-license-form,.pdi-license-list{border:1px solid rgba(255,255,255,.08);background:#0E0E12;border-radius:18px;padding:18px}
        .pdi-license-form h3,.pdi-license-list h3{margin:0 0 12px;color:#FFFFFF;font-weight:800}
        .pdi-license-form{display:grid;gap:10px}
        .pdi-license-form label{display:grid;gap:4px;color:#71717A;font-size:11px;font-weight:900;text-transform:uppercase}
        .pdi-license-form input,.pdi-license-form select{height:36px;border-radius:10px;background:#050507!important;color:#FFFFFF!important;border:1px solid rgba(255,255,255,.12)!important;padding:0 10px}
        .pdi-license-form button,.pdi-license-row button{border:1px solid rgba(255,255,255,.2);background:#18181B;color:#FFFFFF;border-radius:10px;padding:8px 12px;font-weight:800;cursor:pointer}
        .pdi-license-form button:hover,.pdi-license-row button:hover{background:#27272A}
        .pdi-license-list{display:grid;gap:8px;align-content:start}
        .pdi-license-row{display:grid;grid-template-columns:1.8fr .8fr .7fr 1.2fr .7fr .8fr auto auto;gap:7px;align-items:center;border:1px solid rgba(255,255,255,.08);background:#050507;border-radius:12px;padding:8px 10px;font-size:11px}
        .pdi-license-row code{color:#F4F4F5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        @media(max-width:900px){.pdi-unified-root{grid-template-columns:1fr;grid-template-rows:72px auto 40px 1fr}.pdi-tabsbar{grid-column:1;grid-row:3}.pdi-unified-topbar{grid-column:1}.pdi-project-title,.pdi-search{display:none}.pdi-main-nav{grid-row:2;flex-direction:row;overflow-x:auto;padding:8px}.pdi-main-nav button{min-width:72px;height:54px}.pdi-content{grid-column:1;grid-row:4;padding:12px}.pdi-home-hero{grid-template-columns:1fr}.pdi-launch-grid{grid-template-columns:1fr}.pdi-showcase{height:420px}}
      `}</style>
      <header className="pdi-unified-topbar">
        <div className="pdi-unified-brand"><PdiBrandMark variant="horizontal" size="sm" /></div>
        <div className="pdi-project-title"><small>Projet actif</small><strong>{moduleTitle}</strong></div>
        <div className="pdi-top-actions">
          <input className="pdi-search" placeholder="Rechercher une commande…" />
          <button 
            type="button"
            onClick={() => setFeedbackModalOpen(true)}
            style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 36, padding: "0 12px", borderRadius: 10, border: "1px solid rgba(255,255,255,0.15)", background: "#18181B", color: "#FFFFFF", fontSize: 11, fontWeight: 900, cursor: "pointer" }}
            title="Donner votre retour d'expérience utilisateur"
          >
            ★ Retour Expérience
          </button>
          <span className="pdi-auth-badge">{authMode.toUpperCase()}</span>
          <button type="button" onClick={() => setNotificationCenterOpen(true)} aria-label="Ouvrir le centre de notifications" title="Notifications" style={{ position: "relative", height: 36, padding: "0 12px", borderRadius: 10, border: "1px solid rgba(103,232,249,0.3)", background: "rgba(8,145,178,0.12)", color: "#A5F3FC", fontSize: 15, cursor: "pointer" }}>♢</button>
          <button className="pdi-account" onClick={() => setAccountMenuOpen(v=>!v)} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 10, fontFamily: 'monospace', fontWeight: 900, color: '#6EE7B7', background: 'rgba(16, 185, 129, 0.15)', border: '1px solid rgba(16, 185, 129, 0.4)', borderRadius: 4, padding: '2px 6px', letterSpacing: '0.02em' }}>
              Patch {PDI_PATCH_VERSION}
            </span>
            <span>{pdiUserProfile.name.split(" ")[0]}</span> 
            <span style={{ fontSize: 10, opacity: 0.7 }}>▾</span>
          </button>
          {accountMenuOpen && (
            <div className="pdi-account-menu">
              <div style={{ padding: '6px 10px', borderBottom: '1px solid rgba(255,255,255,0.08)', marginBottom: 4 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontWeight: 900, color: '#FFFFFF' }}>
                  <span>{pdiUserProfile.name}</span>
                  <span style={{ fontSize: 10, fontFamily: 'monospace', fontWeight: 900, color: '#6EE7B7', background: 'rgba(16, 185, 129, 0.15)', border: '1px solid rgba(16, 185, 129, 0.4)', borderRadius: 4, padding: '2px 6px' }}>Patch {PDI_PATCH_VERSION}</span>
                </div>
                <div style={{ color: '#A1A1AA', fontSize: 10, fontFamily: 'monospace', marginTop: 2 }}>{pdiUserProfile.email} • Version active • Tout implémenté</div>
              </div>
              <button onClick={()=>{pdiFlushActiveProject(); setActiveModule("home"); setAccountMenuOpen(false);}}>Accueil Application</button>
              <button onClick={()=>{pdiFlushActiveProject(); setStage("landing"); try { window.location.hash = "landing"; } catch {} setAccountMenuOpen(false);}} style={{ color: "#FB923C", fontWeight: 800 }}>🌐 Page Commerciale (Vitrine)</button>
              {authMode === "super_admin" && (
                <button onClick={()=>{pdiFlushActiveProject(); setActiveModule("super_admin_console"); setAccountMenuOpen(false);}} style={{ color: "#FFFFFF", fontWeight: 900 }}>⚡ Super Admin Console</button>
              )}
              <button onClick={()=>{pdiFlushActiveProject(); setActiveModule("profile"); setAccountMenuOpen(false);}}>Voir profil</button>
              <button onClick={()=>{pdiFlushActiveProject(); setActiveModule("projects"); setAccountMenuOpen(false);}}>Mes projets</button>
              <button onClick={()=>{pdiFlushActiveProject(); setActiveModule("subscription"); setAccountMenuOpen(false);}}>Abonnement</button>
              <button onClick={()=>{setFeedbackModalOpen(true); setAccountMenuOpen(false);}}>★ Retour Expérience</button>
              {authMode === "super_admin" && (
                <button onClick={()=>{pdiFlushActiveProject(); setActiveModule("license_keys"); setAccountMenuOpen(false);}}>Clés SaaS</button>
              )}
              <button className="pdi-menu-logout" onClick={handleLogoutToHome} style={{ color: "#f87171", borderTop: "1px solid rgba(248,113,113,0.2)", marginTop: "4px", paddingTop: "6px" }}>⎋ Déconnexion</button>
            </div>
          )}
          {notificationCenterOpen && <PdiClientNotificationCenter onClose={() => setNotificationCenterOpen(false)} />}
        </div>
      </header>
      {/* PATCH 017K : fil d Ariane et retour, a partir du 2e niveau seulement. */}
      {activeModule !== "home" && (
        <div
          className="pdi-breadcrumb-bar"
          style={{
            display: "flex",
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "nowrap",
            whiteSpace: "nowrap",
            gap: 12,
            padding: "0 14px",
            height: "40px",
            minHeight: "40px",
            maxHeight: "40px",
            background: "#050507",
            borderBottom: "1px solid rgba(255,255,255,.08)",
            boxSizing: "border-box",
            overflow: "hidden"
          }}
        >
          {sidebarHidden && (
            <button
              type="button"
              onClick={() => setSidebarHidden(false)}
              title="Afficher la barre latérale (+)"
              style={{
                display: "inline-flex",
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                whiteSpace: "nowrap",
                flexShrink: 0,
                padding: "4px 8px",
                height: "26px",
                borderRadius: 6,
                border: "1px solid rgba(56,189,248,0.4)",
                background: "rgba(56,189,248,0.12)",
                color: "#38BDF8",
                fontSize: 11,
                fontWeight: 900,
                cursor: "pointer",
                lineHeight: 1
              }}
            >
              (+)
            </button>
          )}

          <button
            type="button"
            onClick={pdiGoBack017K}
            title="Retour au niveau précédent"
            style={{
              display: "inline-flex",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              whiteSpace: "nowrap",
              flexShrink: 0,
              gap: 6,
              padding: "4px 12px",
              height: "26px",
              borderRadius: 6,
              border: "1px solid rgba(255,255,255,.15)",
              background: "#121215",
              color: "#FFFFFF",
              fontSize: 11,
              fontWeight: 800,
              cursor: "pointer",
              lineHeight: 1
            }}
          >
            <span>←</span>
            <span>Retour</span>
          </button>

          <div
            style={{
              display: "inline-flex",
              flexDirection: "row",
              alignItems: "center",
              whiteSpace: "nowrap",
              gap: 8,
              flexShrink: 0
            }}
          >
            <button
              type="button"
              onClick={() => {
                pdiFlushActiveProject();
                setActiveModule("home");
              }}
              style={{
                background: "none",
                border: "none",
                color: "#71717A",
                fontSize: 12,
                fontWeight: 800,
                cursor: "pointer",
                padding: 0,
                whiteSpace: "nowrap"
              }}
            >
              Accueil
            </button>
            <span style={{ color: "#3F3F46", fontSize: 12, fontWeight: 900 }}>/</span>
            <strong style={{ color: "#FFFFFF", fontSize: 12, fontWeight: 800, whiteSpace: "nowrap" }}>
              {moduleTitle}
            </strong>
          </div>
        </div>
      )}
      {activeModule !== "home" && (
        <nav className="pdi-main-nav" aria-label="Navigation PD&I">
          {/* Bouton (-) pour masquer la barre latérale au-dessus d'Accueil */}
          <button
            type="button"
            onClick={() => setSidebarHidden(true)}
            title="Masquer la barre latérale (-)"
            style={{
              height: 26,
              minHeight: 26,
              background: "rgba(255,255,255,0.03)",
              border: "1px solid rgba(255,255,255,0.1)",
              borderRadius: 8,
              color: "#A1A1AA",
              fontWeight: 900,
              fontSize: "12px",
              cursor: "pointer",
              display: "flex",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              marginBottom: 2,
              transition: "all 0.15s ease"
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.color = "#38BDF8";
              e.currentTarget.style.borderColor = "rgba(56,189,248,0.4)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = "#A1A1AA";
              e.currentTarget.style.borderColor = "rgba(255,255,255,0.1)";
            }}
          >
            <span>(-)</span>
          </button>

          {navItems.map((item) => {
            const theme = PDI_NAV_THEMES[item.id] || PDI_NAV_THEMES.home;
            const isActive = activeModule === item.id;
            return (
              <button
                key={item.id}
                className={isActive ? "active" : ""}
                onClick={() => {
                  if (item.id === "home") {
                    pdiFlushActiveProject();
                    setActiveModule("home");
                  } else {
                    openModuleInTab(item.id, item.title);
                  }
                }}
                title={item.title}
                style={{
                  borderColor: isActive ? theme.color : "rgba(255,255,255,0.08)",
                  background: isActive ? theme.bgGlow : "#09090B",
                  boxShadow: isActive ? `0 0 16px ${theme.bgGlow}, 0 4px 20px rgba(0,0,0,0.6)` : "none",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
                  {item.icon}
                </div>
                <small
                  style={{
                    color: isActive ? "#FFFFFF" : "#A1A1AA",
                    fontWeight: isActive ? 900 : 700,
                    fontSize: "9px",
                    letterSpacing: "0.06em",
                    textTransform: "uppercase",
                    marginTop: 2,
                  }}
                >
                  {item.label}
                </small>
              </button>
            );
          })}
        </nav>
      )}
      {/* PATCH 017E : barre d onglets top désactivée au profit du dock vertical de la liste de plans en bas */}
      {/* Le dock vertical de plans en bas offre une ergonomie parfaite et évite l encombrement */}
      <main className="pdi-content">
        {activeModule === "home" && (
          <PdiIllustratorHome
            onNewProject={() => setNewProjectModalOpen(true)}
            onOpenProject={() => openModuleInTab("projects", "Mes Projets")}
            onOpenModule={(m) => openModuleInTab(m as PdiModule)}
          />
        )}
        {activeModule === "drive" && (
          <React.Suspense
            fallback={
              <div className="flex items-center justify-center min-h-[400px] text-cyan-400 font-bold text-xs">
                Chargement de l&apos;espace Google Drive...
              </div>
            }
          >
            <GoogleDriveWorkspace onLoadProjectToEditor={(data, name) => { openModuleInTab("isometric", name); }} />
          </React.Suspense>
        )}
        {activeModule === "vision" && <ComingSoonPanel title="Vision PD&I"><p><b>Vision PD&I</b> préparera le flux <code>photo réelle → analyse agent → scripts Python → JSON PD&I → validation → ISO</code>. Les images restent en cache local temporaire navigateur.</p></ComingSoonPanel>}
        {activeModule === "sketch" && (
          <React.Suspense
            fallback={
              <div className="flex items-center justify-center min-h-[400px] text-cyan-400 font-bold text-xs">
                Chargement du module Croquis...
              </div>
            }
          >
            <SketchToIsoModule
              onLoadProjectToEditor={(data, name) => {
                const targetProjId = generateUniquePdiProjectId();
                const resolvedName = name || "Plan Isométrique";
                openModuleInTab("isometric", resolvedName, targetProjId);
                // Passerelle d'injection instantanée vers l'éditeur ISO (Étape 5)
                setTimeout(() => {
                  window.dispatchEvent(
                    new CustomEvent("pdi:inject-iso-graph", {
                      detail: {
                        data,
                        name: resolvedName,
                        projectId: targetProjId,
                        open3d: true,
                      },
                    })
                  );
                }, 60);
              }}
            />
          </React.Suspense>
        )}
        {activeModule === "cad" && <ComingSoonPanel title="Import CAO / DXF / PDF"><p>Import DXF/PDF, lecture des calques et entités, conversion déterministe Python vers JSON PD&I.</p></ComingSoonPanel>}
        {activeModule === "json" && <ComingSoonPanel title="Modèle JSON PD&I"><p>Le JSON devient la source de vérité : lignes, nœuds, équipements, ports, soudures, cotations, niveaux Z, massifs, dalle, exports.</p></ComingSoonPanel>}
        {activeModule === "pdf" && <ComingSoonPanel title="Impression / Exports"><p>Préparation V4.8e : A4/A3/A2/A1, portrait/paysage, PDF, DXF/CAD, cartouche, nomenclature.</p></ComingSoonPanel>}

        {activeModule === "profile" && <ComingSoonPanel title="Profil utilisateur">
          <div className="pdi-profile-grid text-slate-200">
            <section className="pdi-profile-card"><h3>Identité</h3><p><b>Nom</b><span>{pdiUserProfile.name}</span></p><p><b>Email</b><span>{pdiUserProfile.email}</span></p><p><b>Entreprise</b><span>{pdiUserProfile.company}</span></p><p><b>Pays</b><span>{pdiUserProfile.country}</span></p></section>
            <section className="pdi-profile-card">
              <h3>Compte &amp; Version</h3>
              <p><b>Rôle</b><span>{String(pdiUserProfile.role).toUpperCase()}</span></p>
              <p>
                <b>Version Patch</b>
                <span className="inline-flex items-center gap-1.5 font-mono text-cyan-300 font-black">
                  <span className="px-1.5 py-0.5 rounded bg-cyan-950 border border-cyan-700 text-xs">{PDI_PATCH_VERSION}</span>
                  <span className="text-[10px] text-emerald-400 font-bold uppercase tracking-wider">Étape A Active</span>
                </span>
              </p>
              <p><b>Palier Industriel</b><span className="text-zinc-300 text-xs">Standard International (ASME / API / ISO)</span></p>
              <p><b>Plan</b><span>{pdiUserProfile.plan}</span></p>
              <p><b>Email</b><span>{pdiUserProfile.emailStatus}</span></p>
              <p><b>Créé le</b><span>{pdiUserProfile.createdAt}</span></p>
            </section>

            {/* MODIFICATION DE MOT DE PASSE SECURISEE */}
            <section className="pdi-profile-card wide">
              <h3>Sécurité &amp; Changement de mot de passe</h3>
              <p className="text-xs text-slate-400 mb-4 border-b-0 pb-0">
                Pour modifier votre mot de passe d'accès au portail industriel, veuillez confirmer l'ancien mot de passe de votre profil.
              </p>
              <form onSubmit={handleUpdatePassword} className="space-y-4 max-w-md">
                {passwordChangeError && (
                  <div className="p-3 text-xs font-semibold bg-red-950/80 border border-red-700 text-red-300 rounded-lg">
                    ⚠️ {passwordChangeError}
                  </div>
                )}
                {passwordChangeSuccess && (
                  <div className="p-3 text-xs font-semibold bg-emerald-950/80 border border-emerald-700 text-emerald-300 rounded-lg">
                    ✓ {passwordChangeSuccess}
                  </div>
                )}

                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Ancien mot de passe</label>
                  <input
                    type="password"
                    value={oldPassword}
                    onChange={(e) => setOldPassword(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs focus:outline-none focus:border-cyan-500 text-white"
                    placeholder="Saisissez votre mot de passe actuel"
                    required
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Nouveau mot de passe</label>
                    <input
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs focus:outline-none focus:border-cyan-500 text-white"
                      placeholder="Min. 6 caractères"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Confirmer le mot de passe</label>
                    <input
                      type="password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs focus:outline-none focus:border-cyan-500 text-white"
                      placeholder="Ressaisissez le mot de passe"
                      required
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isSubmittingPasswordChange}
                  className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 disabled:bg-cyan-800 text-slate-950 font-extrabold text-xs rounded-lg transition-all cursor-pointer"
                >
                  {isSubmittingPasswordChange ? "Mise à jour en cours..." : "Enregistrer le nouveau mot de passe"}
                </button>
              </form>
            </section>

            <section className="pdi-profile-card wide"><h3>Actions</h3><div className="pdi-profile-actions"><button onClick={()=>setActiveModule("projects")}>Mes projets</button><button onClick={()=>setActiveModule("subscription")}>Mon abonnement</button><button onClick={handleLogoutToHome} style={{ color: "#f87171", borderColor: "rgba(248,113,113,0.4)" }}>⎋ Déconnexion</button></div></section>
          </div>
          {/* PATCH 017K2 : identite societe editable, remplace toute marque codee en dur. */}
          <PdiCompanyPanel />
        </ComingSoonPanel>}
        {activeModule === "subscription" && <ComingSoonPanel title="Abonnement"><p>Plan actuel : <b>{pdiUserProfile.plan}</b>. Les clés SaaS, paiements et renouvellements seront reliés au Super Admin dans les patchs 011 à 016.</p></ComingSoonPanel>}

        {activeModule === "super_admin_console" && (
          authMode === "super_admin" && authProvider === "supabase" ? (
            <div style={{ minHeight: "calc(100vh - 128px)" }}>
              <PdiSupabaseSuperAdminPanel
                currentUserEmail={pdiUserProfile.email}
                onSwitchModule={(mod) => tryEnterWorkspace(mod)}
              />
            </div>
          ) : (
            <ComingSoonPanel title="Accès non autorisé">
              <p>Cette console est strictement réservée au Super Administrateur Supabase vérifié côté serveur.</p>
            </ComingSoonPanel>
          )
        )}

        {activeModule === "license_keys" && (
          authMode === "super_admin" ? (
            <ComingSoonPanel title="Générateur de clés SaaS">
              <div className="pdi-license-panel">
                <section className="pdi-license-form"><h3>Créer une clé</h3><label>Type<select value={licenseDraft.type} onChange={e=>setLicenseDraft({...licenseDraft,type:e.target.value})}><option>TRIAL_7</option><option>TRIAL_30</option><option>GUEST</option><option>SOLO_MONTHLY</option><option>SOLO_YEARLY</option><option>PRO_MONTHLY</option><option>PRO_YEARLY</option><option>TEAM_MONTHLY</option><option>TEAM_YEARLY</option><option>ENTERPRISE</option><option>ADMIN_INVITE</option><option>SUPER_ADMIN</option></select></label><label>Plan<select value={licenseDraft.plan} onChange={e=>setLicenseDraft({...licenseDraft,plan:e.target.value})}><option>DEMO</option><option>GUEST</option><option>SOLO</option><option>PRO</option><option>TEAM</option><option>ENTERPRISE</option></select></label><label>Email assigné<input value={licenseDraft.email} onChange={e=>setLicenseDraft({...licenseDraft,email:e.target.value})} placeholder="client@email.com" /></label><button onClick={generateLicenseKey}>Générer clé</button><small>Flux futur : demande → paiement → génération compte → email activation unique.</small></section>
                <section className="pdi-license-list"><h3>Clés générées</h3>{licenseKeys.length===0?<p>Aucune clé générée.</p>:licenseKeys.map(k=><div key={k.id} className="pdi-license-row"><code>{k.code}</code><span>{k.type}</span><span>{k.plan}</span><span>{k.email || "non assignée"}</span><span>{k.status}</span><span>exp. {k.expiresAt}</span><button onClick={()=>navigator.clipboard?.writeText(k.code)}>Copier</button><button onClick={()=>revokeLicenseKey(k.id)}>Révoquer</button></div>)}</section>
              </div>
            </ComingSoonPanel>
          ) : (
            <ComingSoonPanel title="Accès non autorisé">
              <p>Ce générateur de licences est strictement réservé au Super Administrateur authentifié.</p>
            </ComingSoonPanel>
          )
        )}

        {/* Écran "Mes projets" avec barre de recherche, sélection multiple & suppression groupée */}
        {activeModule === "projects" && (() => {
          const allProjects = pdiReadProjectIndex(undefined, currentOwnerUid);
          const localSessions = pdiListLocalSessions(undefined, currentOwnerUid);
          const filteredProjects = allProjects.filter((entry) => {
            if (!projectSearchQuery.trim()) return true;
            const q = projectSearchQuery.toLowerCase().trim();
            return (
              entry.title.toLowerCase().includes(q) ||
              entry.projectId.toLowerCase().includes(q)
            );
          });
          const isAllFilteredSelected =
            filteredProjects.length > 0 &&
            filteredProjects.every((p) => selectedProjectIds.includes(p.projectId));

          return (
            <ComingSoonPanel title="Mes projets PD&I">
              <p style={{ marginBottom: 16 }}>
                Projets PD&I de ce poste. Chaque projet possède son propre plan et sa propre sauvegarde locale.
              </p>

              {/* Barre d'outils (Recherche, Sélection Tout, Suppression groupée) */}
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 12,
                  padding: "12px 14px",
                  background: "#0A0A0E",
                  border: "1px solid rgba(255, 255, 255, 0.12)",
                  borderRadius: 14,
                  marginBottom: 16,
                }}
              >
                {/* Input Barre de recherche */}
                <div style={{ position: "relative", flex: "1 1 240px", minWidth: 200, display: "flex", alignItems: "center" }}>
                  <Search style={{ width: 14, height: 14, color: "#71717A", position: "absolute", left: 12, pointerEvents: "none" }} />
                  <input
                    type="text"
                    value={projectSearchQuery}
                    onChange={(e) => setProjectSearchQuery(e.target.value)}
                    placeholder="Rechercher par nom ou identifiant de projet..."
                    style={{
                      width: "100%",
                      background: "#050507",
                      border: "1px solid rgba(255, 255, 255, 0.14)",
                      borderRadius: 10,
                      padding: "8px 32px 8px 34px",
                      fontSize: 12,
                      color: "#FFFFFF",
                      outline: "none",
                    }}
                  />
                  {projectSearchQuery && (
                    <button
                      type="button"
                      onClick={() => setProjectSearchQuery("")}
                      style={{ position: "absolute", right: 10, background: "transparent", border: 0, color: "#71717A", cursor: "pointer", padding: 2 }}
                      title="Effacer la recherche"
                    >
                      <X style={{ width: 14, height: 14 }} />
                    </button>
                  )}
                </div>

                {/* Bouton Tout Sélectionner / Désélectionner */}
                <button
                  type="button"
                  onClick={() => {
                    const filteredIds = filteredProjects.map((p) => p.projectId);
                    if (isAllFilteredSelected) {
                      setSelectedProjectIds((prev) => prev.filter((id) => !filteredIds.includes(id)));
                    } else {
                      setSelectedProjectIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
                    }
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 14px",
                    borderRadius: 10,
                    border: isAllFilteredSelected
                      ? "1px solid #06B6D4"
                      : "1px solid rgba(255, 255, 255, 0.14)",
                    background: isAllFilteredSelected ? "rgba(6, 182, 212, 0.12)" : "#0E0E12",
                    color: isAllFilteredSelected ? "#67E8F9" : "#E4E4E7",
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  {isAllFilteredSelected ? (
                    <CheckSquare style={{ width: 15, height: 15, color: "#22D3EE" }} />
                  ) : (
                    <Square style={{ width: 15, height: 15, color: "#A1A1AA" }} />
                  )}
                  <span>
                    {isAllFilteredSelected ? "Tout désélectionner" : "Tout sélectionner"}
                    {filteredProjects.length > 0 &&
                      ` (${selectedProjectIds.filter((id) => filteredProjects.some((f) => f.projectId === id)).length}/${filteredProjects.length})`}
                  </span>
                </button>

                {/* Bouton Suppression Groupée */}
                {selectedProjectIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const count = selectedProjectIds.length;
                      pdiConfirm({
                        title: `Supprimer ${count} projet(s)`,
                        message: `Les ${count} projet(s) sélectionné(s) ainsi que leurs sauvegardes locales seront définitivement supprimés. Cette action ne peut pas être annulée.`,
                        confirmLabel: `Supprimer (${count})`,
                        destructive: true,
                      }).then((ok) => {
                        if (!ok) return;
                        selectedProjectIds.forEach((id) => {
                          pdiRemoveProject(id, undefined, currentOwnerUid);
                          closeTabsForProject(id);
                        });
                        setSelectedProjectIds([]);
                        setProjectsRefresh((v) => v + 1);
                      });
                    }}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "8px 14px",
                      borderRadius: 10,
                      border: "1px solid #991B1B",
                      background: "linear-gradient(180deg, #7F1D1D, #450A0A)",
                      color: "#FECACA",
                      fontSize: 12,
                      fontWeight: 800,
                      cursor: "pointer",
                      boxShadow: "0 4px 12px rgba(153, 27, 27, 0.3)",
                    }}
                  >
                    <Trash2 style={{ width: 14, height: 14, color: "#FCA5A5" }} />
                    <span>Supprimer la sélection ({selectedProjectIds.length})</span>
                  </button>
                )}
              </div>

              {/* Index des projets filtrés */}
              <div key={projectsRefresh} style={{ display: "grid", gap: 8, marginTop: 12 }}>
                {allProjects.length === 0 && (
                  <span style={{ color: "#71717A", fontWeight: 800 }}>
                    Aucun projet enregistré. Cliquez sur Nouveau plan ISO.
                  </span>
                )}
                {allProjects.length > 0 && filteredProjects.length === 0 && (
                  <span style={{ color: "#71717A", fontWeight: 700, padding: "12px 0" }}>
                    Aucun projet ne correspond à la recherche "{projectSearchQuery}".
                  </span>
                )}

                {filteredProjects.map((entry) => {
                  const isSelected = selectedProjectIds.includes(entry.projectId);
                  return (
                    <div
                      key={entry.projectId}
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: 12,
                        border: isSelected
                          ? "1px solid rgba(34, 211, 238, 0.5)"
                          : "1px solid rgba(255, 255, 255, 0.12)",
                        borderRadius: 14,
                        padding: "10px 14px",
                        background: isSelected ? "rgba(8, 47, 73, 0.4)" : "#0E0E12",
                        transition: "all 0.15s ease",
                      }}
                    >
                      {/* Checkbox de sélection individuelle */}
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={(e) => {
                          e.stopPropagation();
                          if (isSelected) {
                            setSelectedProjectIds((prev) => prev.filter((id) => id !== entry.projectId));
                          } else {
                            setSelectedProjectIds((prev) => [...prev, entry.projectId]);
                          }
                        }}
                        style={{
                          width: 16,
                          height: 16,
                          accentColor: "#06B6D4",
                          cursor: "pointer",
                        }}
                      />

                      <b style={{ color: "#FFFFFF", fontSize: 13 }}>{entry.title}</b>
                      <span style={{ color: "#71717A", fontSize: 10, fontWeight: 800 }}>{entry.projectId}</span>
                      <span style={{ color: "#A1A1AA", fontSize: 11, fontWeight: 800 }}>
                        {String(entry.updatedAt).slice(0, 16).replace("T", " ")}
                      </span>

                      {/* Boutons d'action individuel */}
                      <button
                        type="button"
                        className="pdi-start-primary"
                        style={{ marginLeft: "auto", padding: "8px 14px", fontSize: 12 }}
                        onClick={() => openProjectInTab(entry)}
                      >
                        Ouvrir
                      </button>
                      <button
                        type="button"
                        style={{
                          padding: "8px 12px",
                          borderRadius: 10,
                          border: "1px solid #7F1D1D",
                          background: "#1F0B0B",
                          color: "#FCA5A5",
                          fontSize: 11,
                          fontWeight: 900,
                          cursor: "pointer",
                        }}
                        onClick={() => {
                          pdiConfirm({
                            title: "Supprimer le projet",
                            message: `Le projet "${entry.title}" et sa sauvegarde locale seront définitivement supprimés. Cette action ne peut pas être annulée.`,
                            confirmLabel: "Supprimer le projet",
                            destructive: true,
                          }).then((ok) => {
                            if (!ok) return;
                            pdiRemoveProject(entry.projectId, undefined, currentOwnerUid);
                            closeTabsForProject(entry.projectId);
                            setSelectedProjectIds((prev) => prev.filter((id) => id !== entry.projectId));
                            setProjectsRefresh((v) => v + 1);
                          });
                        }}
                      >
                        Supprimer
                      </button>
                    </div>
                  );
                })}
              </div>

              <p style={{ marginTop: 20 }}>Sauvegardes locales détectées sur ce poste :</p>
              <div style={{ display: "grid", gap: 8, marginTop: 14 }}>
                {localSessions.length === 0 && (
                  <span style={{ color: "#71717A", fontWeight: 800 }}>
                    Aucune session enregistrée pour le moment. Dessinez un élément 2D ou un tronçon dans l'éditeur : la sauvegarde locale est automatique.
                  </span>
                )}
                {localSessions.map((session) => (
                  <div
                    key={session.key}
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 10,
                      border: "1px solid rgba(255,255,255,.08)",
                      borderRadius: 14,
                      padding: "10px 12px",
                      background: "#0E0E12",
                    }}
                  >
                    <b style={{ color: "#FFFFFF" }}>{session.name}</b>
                    <span style={{ color: "#E4E4E7", fontWeight: 900, fontSize: 11 }}>
                      {session.nodes} noeuds · {session.segments} tronçons
                      {session.cad2dEntities > 0 ? ` · ${session.cad2dEntities} entités 2D` : ""}
                      {session.supports > 0 ? ` · ${session.supports} supports` : ""}
                    </span>
                    <span style={{ color: "#A1A1AA", fontSize: 11, fontWeight: 800 }}>{session.updatedAt}</span>
                    <span style={{ color: "#71717A", fontSize: 10, fontWeight: 800, textTransform: "uppercase" }}>
                      {"projet " + session.projectId}
                    </span>
                    <button
                      type="button"
                      className="pdi-start-primary"
                      style={{ marginLeft: "auto", padding: "8px 14px", fontSize: 12 }}
                      onClick={() =>
                        openProjectInTab({
                          projectId: session.projectId,
                          title: session.name || "Projet isometrique",
                          module: "isometric",
                        })
                      }
                    >
                      Ouvrir dans son onglet
                    </button>
                  </div>
                ))}
              </div>
              <div style={{ marginTop: 16, display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="pdi-start-primary" onClick={() => setNewProjectModalOpen(true)}>
                  Nouveau plan ISO
                </button>
                <button
                  type="button"
                  className="pdi-start-primary"
                  onClick={() => {
                    const added = pdiAdoptOrphanSessions(undefined, currentOwnerUid);
                    setProjectsRefresh((v) => v + 1);
                    void pdiAlert(
                      added > 0
                        ? added + " projet(s) récupéré(s) depuis les sauvegardes locales."
                        : "Aucune sauvegarde orpheline à récupérer."
                    );
                  }}
                >
                  Récupérer les sauvegardes orphelines
                </button>
              </div>
            </ComingSoonPanel>
          );
        })()}

        {/* PATCH 017B : plus jamais d ecran vide pour un module sans rendu. */}
        {!PDI_RENDERABLE_MODULES.includes(activeModule) && <ComingSoonPanel title="Espace projets PD&I">
          <p>Ce module n a pas encore d ecran dedie. Reprenez le travail dans l editeur isometrique.</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
            <button type="button" className="pdi-start-primary" onClick={() => setActiveModule("isometric")}>Ouvrir l editeur ISO</button>
            <button type="button" className="pdi-start-primary" onClick={() => setActiveModule("home")}>Retour accueil</button>
          </div>
        </ComingSoonPanel>}
        {activeModule === "assistant" && <ComingSoonPanel title="Assistant et agents spécialisés"><p>PD&I orchestrera le repo <code>pipeline-design-skill</code> : agents Vision, Croquis, CAO, JSON, ISO, QA. Les agents proposent ; Python calcule.</p></ComingSoonPanel>}
      </main>

      {/* Modal Retour Expérience Utilisateur (chargée paresseusement uniquement à l'ouverture) */}
      {feedbackModalOpen && (
        <React.Suspense fallback={null}>
          <PdiFeedbackModal
            isOpen={feedbackModalOpen}
            onClose={() => setFeedbackModalOpen(false)}
            userEmail={pdiUserProfile.email}
            userName={pdiUserProfile.name}
          />
        </React.Suspense>
      )}

      {/* Modal Nouveau Projet & Raccordement ISO Étape 5 */}
      <PdiNewProjectModal
        isOpen={newProjectModalOpen}
        onClose={() => setNewProjectModalOpen(false)}
        onCreateProject={handleOpenNewProject}
      />
    </div>
  );
}
