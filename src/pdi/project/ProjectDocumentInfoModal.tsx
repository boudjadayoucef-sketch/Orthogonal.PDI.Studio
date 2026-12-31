/**
 * LOT P0-1 R3.2 — Modale « INFORMATIONS DU PROJET ».
 *
 * Composant strictement contrôlé :
 * - reçoit explicitement `projectId`, `initialDocumentInfo`, `onSave`, `onCancel` ;
 * - ne lit et n'écrit jamais directement dans `localStorage` ni dans un singleton global ;
 * - zéro `window.alert`, zéro `window.confirm`, zéro appel réseau / Supabase ;
 * - gère les 4 sections A (Identification), B (Responsabilités),
 *   C (Informations documentaires) et D (Historique des révisions).
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileText,
  History,
  Info,
  Loader2,
  Plus,
  Save,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import {
  PDI_DOCUMENT_INFO_SCHEMA_VERSION,
  PDI_DOCUMENT_STATUSES,
  type PdiActorRef,
  type PdiDocumentRevision,
  type PdiDocumentStatus,
  type PdiProjectDocumentInfo,
} from "../isometric/types/isoGraphTypes";
import {
  PDI_DOCUMENT_INFO_MAX_LENGTHS,
  cloneProjectDocumentInfo,
  createInitialProjectDocumentInfo,
  isValidDocumentIsoDate,
  validateProjectDocumentInfo,
} from "../isometric/engine/IsometrieModuleV48d";
import {
  addRevisionViaDocumentModel,
  hasDocumentInfoChanged,
  type DocumentInfoSaveResult,
  type PdiDocumentInfoValidationIssue,
  type SafeCurrentProfileHint,
} from "./pdiDocumentInfoController";

export type DocumentInfoModalSection =
  | "identification"
  | "responsibilities"
  | "documentary"
  | "revisions";

export interface ProjectDocumentInfoModalProps {
  isOpen: boolean;
  projectId: string;
  projectTitle: string;
  isInactiveTab: boolean;
  loading: boolean;
  loadError: string | null;
  initialDocumentInfo: PdiProjectDocumentInfo | null;
  hasExistingDocumentInfo: boolean;
  onSave: (draft: PdiProjectDocumentInfo) => Promise<DocumentInfoSaveResult> | DocumentInfoSaveResult;
  onCancel: () => void;
  currentProfileHint?: SafeCurrentProfileHint;
  triggerElementRef?: React.RefObject<HTMLElement | null>;
  /** Section initiale (utile pour le rendu contrôlé et les tests SSR). */
  initialSection?: DocumentInfoModalSection;
}

const SECTION_TABS: Array<{
  id: DocumentInfoModalSection;
  label: string;
  code: string;
  Icon: React.ComponentType<{ style?: React.CSSProperties; className?: string }>;
}> = [
  { id: "identification", label: "Identification", code: "A", Icon: FileText },
  { id: "responsibilities", label: "Responsabilités", code: "B", Icon: Users },
  { id: "documentary", label: "Infos documentaires", code: "C", Icon: ClipboardList },
  { id: "revisions", label: "Révisions", code: "D", Icon: History },
];

const ACTOR_FIELDS: Array<{
  key: "author" | "checker" | "approver" | "projectManager";
  label: string;
  hint: string;
}> = [
  { key: "author", label: "Auteur", hint: "Concepteur / rédacteur de l'isométrique" },
  { key: "checker", label: "Vérificateur", hint: "Contrôle technique interne" },
  { key: "approver", label: "Approbateur", hint: "Validation finale du document" },
  { key: "projectManager", label: "Chef de projet", hint: "Responsable du pilotage projet" },
];

const STATUS_LABELS: Record<PdiDocumentStatus, string> = {
  Draft: "Draft — Brouillon",
  "In Review": "In Review — En revue",
  Approved: "Approved — Approuvé",
  Released: "Released — Émis / Diffusé",
  Obsolete: "Obsolete — Obsolète",
};

const STATUS_BADGE_COLORS: Record<PdiDocumentStatus, { bg: string; fg: string; border: string }> = {
  Draft: { bg: "rgba(161,161,170,0.14)", fg: "#e4e4e7", border: "rgba(161,161,170,0.3)" },
  "In Review": { bg: "rgba(251,191,36,0.14)", fg: "#fde68a", border: "rgba(251,191,36,0.32)" },
  Approved: { bg: "rgba(56,189,248,0.14)", fg: "#bae6fd", border: "rgba(56,189,248,0.32)" },
  Released: { bg: "rgba(52,211,153,0.14)", fg: "#a7f3d0", border: "rgba(52,211,153,0.32)" },
  Obsolete: { bg: "rgba(248,113,113,0.14)", fg: "#fecaca", border: "rgba(248,113,113,0.32)" },
};

function makeEmptyActor(): PdiActorRef {
  return { displayNameSnapshot: "", companySnapshot: "", roleLabel: "" };
}

function normalizeDraftBase(
  initial: PdiProjectDocumentInfo | null,
  projectTitle: string
): PdiProjectDocumentInfo {
  if (initial) {
    return (
      cloneProjectDocumentInfo(initial) ||
      createInitialProjectDocumentInfo({ projectName: projectTitle })
    );
  }
  return createInitialProjectDocumentInfo({ projectName: projectTitle });
}

function formatDateDisplay(iso: string | undefined): string {
  if (!iso || !isValidDocumentIsoDate(iso)) return "Non renseignée";
  return iso;
}

function buildFieldErrorMap(issues: PdiDocumentInfoValidationIssue[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const issue of issues) {
    if (!map[issue.field]) {
      map[issue.field] = issue.message;
    }
  }
  return map;
}

function generateRevisionIdDraft(existingCount: number, revNumber: string): string {
  const slug = String(revNumber || "rev")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const stamp = Date.now().toString(36);
  return `rev-${slug || "0"}-${existingCount + 1}-${stamp}`;
}

export function ProjectDocumentInfoModal(props: ProjectDocumentInfoModalProps) {
  const {
    isOpen,
    projectId,
    projectTitle,
    isInactiveTab,
    loading,
    loadError,
    initialDocumentInfo,
    hasExistingDocumentInfo,
    onSave,
    onCancel,
    currentProfileHint,
    triggerElementRef,
    initialSection = "identification",
  } = props;

  const [section, setSection] = useState<DocumentInfoModalSection>(initialSection);
  const [baseline, setBaseline] = useState<PdiProjectDocumentInfo>(() =>
    normalizeDraftBase(initialDocumentInfo, projectTitle)
  );
  const [draft, setDraft] = useState<PdiProjectDocumentInfo>(() =>
    normalizeDraftBase(initialDocumentInfo, projectTitle)
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  // D. Revision draft form state
  const [revNumber, setRevNumber] = useState("");
  const [revId, setRevId] = useState("");
  const [revDate, setRevDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [revStatus, setRevStatus] = useState<PdiDocumentStatus>("Draft");
  const [revAuthorName, setRevAuthorName] = useState("");
  const [revAuthorCompany, setRevAuthorCompany] = useState("");
  const [revAuthorRole, setRevAuthorRole] = useState("");
  const [revDescription, setRevDescription] = useState("");
  const [revNotes, setRevNotes] = useState("");
  const [revUpdateCurrent, setRevUpdateCurrent] = useState(true);
  const [revError, setRevError] = useState<string | null>(null);

  const modalRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevOpenRef = useRef(false);

  // Sync baseline/draft when opening or switching target project
  useEffect(() => {
    if (!isOpen) {
      prevOpenRef.current = false;
      return;
    }
    const base = normalizeDraftBase(initialDocumentInfo, projectTitle);
    setBaseline(base);
    setDraft(cloneProjectDocumentInfo(base) || base);
    setSection(initialSection);
    setSaving(false);
    setSaveError(null);
    setSaveSuccess(null);
    setFieldErrors({});
    setConfirmDiscardOpen(false);
    setRevError(null);
    setRevNumber("");
    setRevId("");
    setRevDate(new Date().toISOString().slice(0, 10));
    setRevStatus(base.documentStatus || "Draft");
    setRevAuthorName(base.author?.displayNameSnapshot || currentProfileHint?.displayName || "");
    setRevAuthorCompany(base.author?.companySnapshot || currentProfileHint?.company || "");
    setRevAuthorRole(base.author?.roleLabel || "");
    setRevDescription("");
    setRevNotes("");
    setRevUpdateCurrent(true);
    prevOpenRef.current = true;
  }, [isOpen, projectId, initialDocumentInfo, projectTitle, initialSection, currentProfileHint]);

  // Focus initial control on open and restore focus to trigger on close
  useEffect(() => {
    if (!isOpen) return;
    const focusTimer = setTimeout(() => {
      const firstInput = modalRef.current?.querySelector<HTMLElement>(
        "input:not([disabled]):not([readonly]), select:not([disabled]), textarea:not([disabled])"
      );
      if (firstInput) {
        firstInput.focus();
      } else {
        closeBtnRef.current?.focus();
      }
    }, 0);
    return () => {
      clearTimeout(focusTimer);
      try {
        triggerElementRef?.current?.focus?.();
      } catch {
        // Safe ignore if trigger unmounted
      }
    };
  }, [isOpen, triggerElementRef]);

  const isDirty = useMemo(() => {
    if (loading || Boolean(loadError)) return false;
    return hasDocumentInfoChanged(baseline, draft);
  }, [baseline, draft, loading, loadError]);

  const requestClose = () => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onCancel();
  };

  // Keyboard Escape handler
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (confirmDiscardOpen) {
          setConfirmDiscardOpen(false);
        } else {
          requestClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  if (!isOpen) return null;

  const updateStringField = (
    key:
      | "projectReference"
      | "projectName"
      | "description"
      | "projectType"
      | "clientName"
      | "clientCompany"
      | "siteName"
      | "siteLocation"
      | "currentRevision"
      | "notes",
    value: string
  ) => {
    setSaveSuccess(null);
    setSaveError(null);
    setDraft((prev) => ({
      ...prev,
      schemaVersion: prev.schemaVersion || PDI_DOCUMENT_INFO_SCHEMA_VERSION,
      [key]: value,
    }));
    const errKey = `documentInfo.${key}`;
    if (fieldErrors[errKey]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[errKey];
        return next;
      });
    }
  };

  const updateActorField = (
    actorKey: "author" | "checker" | "approver" | "projectManager",
    field: "displayNameSnapshot" | "companySnapshot" | "roleLabel",
    value: string
  ) => {
    setSaveSuccess(null);
    setSaveError(null);
    setDraft((prev) => {
      const currentActor: PdiActorRef = prev[actorKey]
        ? { ...prev[actorKey]! }
        : makeEmptyActor();
      currentActor[field] = value;
      return {
        ...prev,
        [actorKey]: currentActor,
      };
    });
    const errKey = `documentInfo.${actorKey}.${field}`;
    if (fieldErrors[errKey]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[errKey];
        return next;
      });
    }
  };

  const prefillActorFromProfile = (
    actorKey: "author" | "checker" | "approver" | "projectManager"
  ) => {
    if (!currentProfileHint) return;
    setSaveSuccess(null);
    setSaveError(null);
    setDraft((prev) => {
      const existing = prev[actorKey];
      return {
        ...prev,
        [actorKey]: {
          ...(existing?.userId ? { userId: existing.userId } : {}),
          displayNameSnapshot: currentProfileHint.displayName,
          companySnapshot: currentProfileHint.company || existing?.companySnapshot || "",
          roleLabel: existing?.roleLabel || "",
        },
      };
    });
  };

  const handleAddRevision = () => {
    setRevError(null);
    setSaveSuccess(null);
    const existingCount = Array.isArray(draft.revisions) ? draft.revisions.length : 0;
    const effectiveRevNumber = revNumber.trim();
    if (!effectiveRevNumber) {
      setRevError("Le numéro de révision est obligatoire.");
      return;
    }
    const effectiveRevId = revId.trim() || generateRevisionIdDraft(existingCount, effectiveRevNumber);
    if (!revAuthorName.trim()) {
      setRevError("Le nom de l'auteur de la révision est obligatoire.");
      return;
    }
    if (!revDescription.trim()) {
      setRevError("La description de la révision est obligatoire.");
      return;
    }
    const res = addRevisionViaDocumentModel({
      current: draft,
      revisionId: effectiveRevId,
      revisionNumber: effectiveRevNumber,
      date: revDate.trim(),
      author: {
        displayNameSnapshot: revAuthorName.trim(),
        companySnapshot: revAuthorCompany.trim() || undefined,
        roleLabel: revAuthorRole.trim() || undefined,
      },
      description: revDescription.trim(),
      status: revStatus,
      notes: revNotes.trim() || undefined,
      updateCurrentRevision: revUpdateCurrent,
    });
    if (res.ok === false) {
      const errRes = res as { ok: false; code: string; error: string };
      setRevError(errRes.error);
      return;
    }
    setDraft(res.documentInfo);
    setRevNumber("");
    setRevId("");
    setRevDescription("");
    setRevNotes("");
    setRevError(null);
  };

  const handleSaveClick = async () => {
    if (saving || loading || loadError) return;
    setSaveError(null);
    setSaveSuccess(null);

    // Build payload stripping completely empty actors without losing unknown keys
    const candidate: Record<string, unknown> = { ...(draft as Record<string, unknown>) };
    for (const { key } of ACTOR_FIELDS) {
      const a = draft[key];
      if (!a) {
        delete candidate[key];
        continue;
      }
      const hasName = Boolean(a.displayNameSnapshot?.trim());
      const hasCompany = Boolean(a.companySnapshot?.trim());
      const hasRole = Boolean(a.roleLabel?.trim());
      const hasUid = Boolean(a.userId?.trim());
      if (!hasName && !hasCompany && !hasRole && !hasUid) {
        delete candidate[key];
      } else if (!hasName) {
        setFieldErrors({
          [`documentInfo.${key}.displayNameSnapshot`]:
            "Le nom affiché est requis si vous renseignez un responsable.",
        });
        setSection("responsibilities");
        setSaveError("Veuillez renseigner le nom affiché du responsable concerné.");
        return;
      } else {
        const clean: PdiActorRef = { displayNameSnapshot: a.displayNameSnapshot.trim() };
        if (hasCompany) clean.companySnapshot = a.companySnapshot!.trim();
        if (hasRole) clean.roleLabel = a.roleLabel!.trim();
        if (hasUid) clean.userId = a.userId!.trim();
        candidate[key] = clean;
      }
    }

    const validation = validateProjectDocumentInfo(candidate);
    if (!validation.ok) {
      const errMap = buildFieldErrorMap(validation.errors);
      setFieldErrors(errMap);
      setSaveError(validation.errors[0]?.message || "Certains champs sont invalides.");
      const firstField = validation.errors[0]?.field || "";
      if (firstField.includes(".author") || firstField.includes(".checker") || firstField.includes(".approver") || firstField.includes(".projectManager")) {
        setSection("responsibilities");
      } else if (firstField.includes(".revisions")) {
        setSection("revisions");
      } else if (firstField.includes(".documentStatus") || firstField.includes(".currentRevision") || firstField.includes(".notes") || firstField.includes(".createdAt") || firstField.includes(".lastModifiedAt")) {
        setSection("documentary");
      } else {
        setSection("identification");
      }
      return;
    }

    setFieldErrors({});
    setSaving(true);
    try {
      const result = await onSave(candidate as PdiProjectDocumentInfo);
      if (result.ok) {
        const persisted = cloneProjectDocumentInfo(result.documentInfo) || result.documentInfo;
        setBaseline(persisted);
        setDraft(persisted);
        setConfirmDiscardOpen(false);
        setSaveSuccess("Informations documentaires enregistrées et vérifiées.");
      } else {
        const errRes = result as {
          ok: false;
          code: string;
          error: string;
          validationErrors?: PdiDocumentInfoValidationIssue[];
        };
        if (errRes.validationErrors && errRes.validationErrors.length > 0) {
          setFieldErrors(buildFieldErrorMap(errRes.validationErrors));
        }
        setSaveError(errRes.error || "Échec de la sauvegarde locale.");
      }
    } catch (err) {
      setSaveError(
        `Erreur inattendue pendant l'enregistrement : ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setSaving(false);
    }
  };

  const displayProjectName =
    draft.projectName?.trim() || projectTitle || projectId;
  const displayProjectRef = draft.projectReference?.trim() || "";
  const revisions: PdiDocumentRevision[] = Array.isArray(draft.revisions)
    ? draft.revisions
    : [];

  const inputStyle: React.CSSProperties = {
    width: "100%",
    height: 36,
    background: "#121215",
    border: "1px solid rgba(255,255,255,0.12)",
    borderRadius: 8,
    color: "#f4f4f5",
    fontSize: 13,
    padding: "0 11px",
    outline: "none",
    boxSizing: "border-box",
  };

  const labelStyle: React.CSSProperties = {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "baseline",
    fontSize: 11,
    fontWeight: 700,
    color: "#a1a1aa",
    marginBottom: 5,
    letterSpacing: "0.02em",
    textTransform: "uppercase",
  };

  const renderFieldError = (field: string) =>
    fieldErrors[field] ? (
      <div
        role="alert"
        style={{ marginTop: 4, fontSize: 11, color: "#fca5a5", fontWeight: 600 }}
      >
        {fieldErrors[field]}
      </div>
    ) : null;

  return (
    <div
      className="pdi-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 10060,
        background: "rgba(0, 0, 0, 0.72)",
        backdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pdi-doc-info-title"
        data-project-id={projectId}
        style={{
          width: "min(860px, 96vw)",
          maxHeight: "min(90vh, 820px)",
          background: "#09090b",
          border: "1px solid rgba(255,255,255,0.14)",
          borderRadius: 16,
          boxShadow: "0 30px 90px rgba(0,0,0,0.85)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          color: "#f4f4f5",
          fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 16,
            padding: "16px 20px",
            borderBottom: "1px solid rgba(255,255,255,0.08)",
            background: "#0d0d11",
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Info style={{ width: 16, height: 16, color: "#38bdf8" }} />
              <h2
                id="pdi-doc-info-title"
                style={{
                  margin: 0,
                  fontSize: 15,
                  fontWeight: 900,
                  letterSpacing: "0.06em",
                  color: "#ffffff",
                }}
              >
                INFORMATIONS DU PROJET
              </h2>
              {isInactiveTab && (
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 800,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: "rgba(234,179,8,0.14)",
                    border: "1px solid rgba(234,179,8,0.35)",
                    color: "#fde047",
                    letterSpacing: "0.03em",
                  }}
                >
                  Onglet en arrière-plan
                </span>
              )}
              {isDirty && (
                <span
                  data-testid="doc-info-dirty-badge"
                  style={{
                    fontSize: 10,
                    fontWeight: 800,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: "rgba(251,146,60,0.16)",
                    border: "1px solid rgba(251,146,60,0.38)",
                    color: "#fdba74",
                  }}
                >
                  Modifications non enregistrées
                </span>
              )}
            </div>
            <div
              style={{
                marginTop: 5,
                fontSize: 12.5,
                color: "#a1a1aa",
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <strong style={{ color: "#e4e4e7" }}>{displayProjectName}</strong>
              {displayProjectRef && (
                <span
                  style={{
                    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                    fontSize: 11,
                    color: "#7dd3fc",
                    background: "rgba(56,189,248,0.1)",
                    border: "1px solid rgba(56,189,248,0.22)",
                    padding: "1px 6px",
                    borderRadius: 5,
                  }}
                >
                  {displayProjectRef}
                </span>
              )}
              {!hasExistingDocumentInfo && !loading && !loadError && (
                <span style={{ fontSize: 11, color: "#71717a" }}>
                  Fiche documentaire non initialisée (aucune écriture avant sauvegarde)
                </span>
              )}
            </div>
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            onClick={requestClose}
            disabled={saving}
            aria-label="Fermer la fiche Informations du projet"
            title="Fermer (Échap)"
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              border: "1px solid rgba(255,255,255,0.12)",
              background: "#18181b",
              color: "#d4d4d8",
              cursor: saving ? "not-allowed" : "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <X style={{ width: 15, height: 15 }} />
          </button>
        </div>

        {/* Inline Discard Confirmation (replaces window.confirm) */}
        {confirmDiscardOpen && (
          <div
            role="alertdialog"
            aria-label="Confirmer l'abandon des modifications"
            style={{
              padding: "10px 20px",
              background: "rgba(251,146,60,0.12)",
              borderBottom: "1px solid rgba(251,146,60,0.35)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "#fed7aa", fontWeight: 600 }}>
              <AlertTriangle style={{ width: 15, height: 15, flexShrink: 0 }} />
              <span>Des modifications non enregistrées seront perdues. Quitter sans enregistrer ?</span>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                onClick={() => setConfirmDiscardOpen(false)}
                style={{
                  padding: "6px 12px",
                  borderRadius: 7,
                  border: "1px solid rgba(255,255,255,0.18)",
                  background: "#18181b",
                  color: "#f4f4f5",
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                Continuer l&apos;édition
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDiscardOpen(false);
                  onCancel();
                }}
                style={{
                  padding: "6px 12px",
                  borderRadius: 7,
                  border: "1px solid rgba(248,113,113,0.45)",
                  background: "rgba(220,38,38,0.25)",
                  color: "#fecaca",
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                Abandonner
              </button>
            </div>
          </div>
        )}

        {/* Section Tabs */}
        <div
          role="tablist"
          aria-label="Sections documentaires"
          style={{
            display: "flex",
            gap: 6,
            padding: "10px 20px",
            borderBottom: "1px solid rgba(255,255,255,0.08)",
            background: "#0a0a0d",
            overflowX: "auto",
          }}
        >
          {SECTION_TABS.map(({ id, label, code, Icon }) => {
            const active = section === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`pdi-doc-panel-${id}`}
                onClick={() => setSection(id)}
                disabled={loading || Boolean(loadError)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 7,
                  padding: "7px 12px",
                  borderRadius: 8,
                  border: active
                    ? "1px solid rgba(56,189,248,0.45)"
                    : "1px solid rgba(255,255,255,0.08)",
                  background: active ? "rgba(56,189,248,0.12)" : "#121215",
                  color: active ? "#e0f2fe" : "#a1a1aa",
                  fontSize: 12,
                  fontWeight: active ? 800 : 600,
                  cursor: loading || loadError ? "not-allowed" : "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 900,
                    color: active ? "#38bdf8" : "#71717a",
                  }}
                >
                  {code}
                </span>
                <Icon style={{ width: 13, height: 13 }} />
                <span>{label}</span>
                {id === "revisions" && revisions.length > 0 && (
                  <span
                    style={{
                      fontSize: 10,
                      padding: "0 5px",
                      borderRadius: 999,
                      background: "rgba(255,255,255,0.08)",
                      color: "#e4e4e7",
                    }}
                  >
                    {revisions.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div
          style={{
            flex: 1,
            overflowY: "auto",
            padding: "18px 20px",
          }}
        >
          {loading ? (
            <div
              role="status"
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 10,
                padding: "48px 16px",
                color: "#a1a1aa",
                fontSize: 13,
              }}
            >
              <Loader2 style={{ width: 24, height: 24, color: "#38bdf8" }} />
              <span>Chargement des informations documentaires…</span>
            </div>
          ) : loadError ? (
            <div
              role="alert"
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 10,
                padding: "14px 16px",
                borderRadius: 10,
                background: "rgba(248,113,113,0.1)",
                border: "1px solid rgba(248,113,113,0.35)",
                color: "#fecaca",
                fontSize: 13,
                lineHeight: 1.5,
              }}
            >
              <AlertTriangle style={{ width: 18, height: 18, flexShrink: 0, marginTop: 1 }} />
              <div>
                <div style={{ fontWeight: 800, marginBottom: 4 }}>
                  Impossible d&apos;ouvrir cette fiche documentaire
                </div>
                <div>{loadError}</div>
              </div>
            </div>
          ) : (
            <>
              {/* Status Banners */}
              {saveError && (
                <div
                  role="alert"
                  style={{
                    marginBottom: 14,
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 8,
                    padding: "10px 12px",
                    borderRadius: 9,
                    background: "rgba(248,113,113,0.12)",
                    border: "1px solid rgba(248,113,113,0.35)",
                    color: "#fecaca",
                    fontSize: 12.5,
                  }}
                >
                  <AlertTriangle style={{ width: 15, height: 15, flexShrink: 0, marginTop: 1 }} />
                  <span>{saveError}</span>
                </div>
              )}
              {saveSuccess && (
                <div
                  role="status"
                  style={{
                    marginBottom: 14,
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "10px 12px",
                    borderRadius: 9,
                    background: "rgba(52,211,153,0.12)",
                    border: "1px solid rgba(52,211,153,0.35)",
                    color: "#a7f3d0",
                    fontSize: 12.5,
                    fontWeight: 600,
                  }}
                >
                  <CheckCircle2 style={{ width: 15, height: 15, flexShrink: 0 }} />
                  <span>{saveSuccess}</span>
                </div>
              )}

              {/* SECTION A — IDENTIFICATION */}
              {section === "identification" && (
                <div
                  id="pdi-doc-panel-identification"
                  role="tabpanel"
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                    gap: 14,
                  }}
                >
                  <div>
                    <label htmlFor="pdi-doc-ref" style={labelStyle}>
                      <span>Référence projet</span>
                      <span style={{ color: "#71717a", fontWeight: 500 }}>
                        {(draft.projectReference || "").length}/{PDI_DOCUMENT_INFO_MAX_LENGTHS.projectReference}
                      </span>
                    </label>
                    <input
                      id="pdi-doc-ref"
                      type="text"
                      maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.projectReference}
                      value={draft.projectReference || ""}
                      onChange={(e) => updateStringField("projectReference", e.target.value)}
                      placeholder="ex. PRJ-2026-042"
                      style={inputStyle}
                      disabled={saving}
                    />
                    {renderFieldError("documentInfo.projectReference")}
                  </div>

                  <div>
                    <label htmlFor="pdi-doc-name" style={labelStyle}>
                      <span>Nom documentaire du projet</span>
                      <span style={{ color: "#71717a", fontWeight: 500 }}>
                        {(draft.projectName || "").length}/{PDI_DOCUMENT_INFO_MAX_LENGTHS.projectName}
                      </span>
                    </label>
                    <input
                      id="pdi-doc-name"
                      type="text"
                      maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.projectName}
                      value={draft.projectName || ""}
                      onChange={(e) => updateStringField("projectName", e.target.value)}
                      placeholder="ex. Station Compression H2 350 bar"
                      style={inputStyle}
                      disabled={saving}
                    />
                    {renderFieldError("documentInfo.projectName")}
                  </div>

                  <div style={{ gridColumn: "1 / -1" }}>
                    <label htmlFor="pdi-doc-desc" style={labelStyle}>
                      <span>Description</span>
                      <span style={{ color: "#71717a", fontWeight: 500 }}>
                        {(draft.description || "").length}/{PDI_DOCUMENT_INFO_MAX_LENGTHS.description}
                      </span>
                    </label>
                    <textarea
                      id="pdi-doc-desc"
                      maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.description}
                      rows={3}
                      value={draft.description || ""}
                      onChange={(e) => updateStringField("description", e.target.value)}
                      placeholder="Objet du projet, périmètre tuyauterie, repères principaux…"
                      style={{ ...inputStyle, height: "auto", padding: "9px 11px", resize: "vertical" }}
                      disabled={saving}
                    />
                    {renderFieldError("documentInfo.description")}
                  </div>

                  <div>
                    <label htmlFor="pdi-doc-type" style={labelStyle}>
                      <span>Type de projet</span>
                      <span style={{ color: "#71717a", fontWeight: 500 }}>
                        {(draft.projectType || "").length}/{PDI_DOCUMENT_INFO_MAX_LENGTHS.projectType}
                      </span>
                    </label>
                    <input
                      id="pdi-doc-type"
                      type="text"
                      maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.projectType}
                      value={draft.projectType || ""}
                      onChange={(e) => updateStringField("projectType", e.target.value)}
                      placeholder="ex. Hydrogène, Gaz naturel, Utilités…"
                      style={inputStyle}
                      disabled={saving}
                    />
                    {renderFieldError("documentInfo.projectType")}
                  </div>

                  <div>
                    <label htmlFor="pdi-doc-client-name" style={labelStyle}>
                      <span>Client (nom / contact)</span>
                      <span style={{ color: "#71717a", fontWeight: 500 }}>
                        {(draft.clientName || "").length}/{PDI_DOCUMENT_INFO_MAX_LENGTHS.clientName}
                      </span>
                    </label>
                    <input
                      id="pdi-doc-client-name"
                      type="text"
                      maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.clientName}
                      value={draft.clientName || ""}
                      onChange={(e) => updateStringField("clientName", e.target.value)}
                      placeholder="ex. Direction Technique"
                      style={inputStyle}
                      disabled={saving}
                    />
                    {renderFieldError("documentInfo.clientName")}
                  </div>

                  <div>
                    <label htmlFor="pdi-doc-client-company" style={labelStyle}>
                      <span>Société cliente</span>
                      <span style={{ color: "#71717a", fontWeight: 500 }}>
                        {(draft.clientCompany || "").length}/{PDI_DOCUMENT_INFO_MAX_LENGTHS.clientCompany}
                      </span>
                    </label>
                    <input
                      id="pdi-doc-client-company"
                      type="text"
                      maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.clientCompany}
                      value={draft.clientCompany || ""}
                      onChange={(e) => updateStringField("clientCompany", e.target.value)}
                      placeholder="ex. Société Industrielle"
                      style={inputStyle}
                      disabled={saving}
                    />
                    {renderFieldError("documentInfo.clientCompany")}
                  </div>

                  <div>
                    <label htmlFor="pdi-doc-site-name" style={labelStyle}>
                      <span>Nom du site</span>
                      <span style={{ color: "#71717a", fontWeight: 500 }}>
                        {(draft.siteName || "").length}/{PDI_DOCUMENT_INFO_MAX_LENGTHS.siteName}
                      </span>
                    </label>
                    <input
                      id="pdi-doc-site-name"
                      type="text"
                      maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.siteName}
                      value={draft.siteName || ""}
                      onChange={(e) => updateStringField("siteName", e.target.value)}
                      placeholder="ex. Unité Nord"
                      style={inputStyle}
                      disabled={saving}
                    />
                    {renderFieldError("documentInfo.siteName")}
                  </div>

                  <div style={{ gridColumn: "1 / -1" }}>
                    <label htmlFor="pdi-doc-site-location" style={labelStyle}>
                      <span>Localisation du site</span>
                      <span style={{ color: "#71717a", fontWeight: 500 }}>
                        {(draft.siteLocation || "").length}/{PDI_DOCUMENT_INFO_MAX_LENGTHS.siteLocation}
                      </span>
                    </label>
                    <input
                      id="pdi-doc-site-location"
                      type="text"
                      maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.siteLocation}
                      value={draft.siteLocation || ""}
                      onChange={(e) => updateStringField("siteLocation", e.target.value)}
                      placeholder="ex. Zone industrielle, ville, wilaya…"
                      style={inputStyle}
                      disabled={saving}
                    />
                    {renderFieldError("documentInfo.siteLocation")}
                  </div>
                </div>
              )}

              {/* SECTION B — RESPONSABILITÉS */}
              {section === "responsibilities" && (
                <div
                  id="pdi-doc-panel-responsibilities"
                  role="tabpanel"
                  style={{ display: "flex", flexDirection: "column", gap: 14 }}
                >
                  <div
                    style={{
                      fontSize: 12,
                      color: "#a1a1aa",
                      background: "rgba(255,255,255,0.03)",
                      border: "1px solid rgba(255,255,255,0.08)",
                      borderRadius: 9,
                      padding: "9px 12px",
                    }}
                  >
                    Saisie manuelle locale compatible hors ligne. Aucune donnée sensible (email, téléphone, rôle système, facturation) n&apos;est stockée dans la fiche documentaire.
                  </div>

                  {ACTOR_FIELDS.map(({ key, label, hint }) => {
                    const actor = draft[key] || makeEmptyActor();
                    return (
                      <div
                        key={key}
                        style={{
                          padding: 13,
                          borderRadius: 10,
                          background: "#0f0f13",
                          border: "1px solid rgba(255,255,255,0.09)",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 10,
                            marginBottom: 10,
                            flexWrap: "wrap",
                          }}
                        >
                          <div>
                            <div style={{ fontSize: 12.5, fontWeight: 800, color: "#f4f4f5" }}>
                              {label}
                            </div>
                            <div style={{ fontSize: 11, color: "#71717a" }}>{hint}</div>
                          </div>
                          {currentProfileHint && (
                            <button
                              type="button"
                              onClick={() => prefillActorFromProfile(key)}
                              disabled={saving}
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 5,
                                padding: "4px 9px",
                                borderRadius: 6,
                                border: "1px solid rgba(56,189,248,0.3)",
                                background: "rgba(56,189,248,0.08)",
                                color: "#bae6fd",
                                fontSize: 11,
                                fontWeight: 700,
                                cursor: saving ? "not-allowed" : "pointer",
                              }}
                            >
                              <UserCheck style={{ width: 12, height: 12 }} />
                              <span>Pré-remplir avec mon profil</span>
                            </button>
                          )}
                        </div>

                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                            gap: 10,
                          }}
                        >
                          <div>
                            <label htmlFor={`pdi-actor-${key}-name`} style={labelStyle}>
                              <span>Nom affiché</span>
                            </label>
                            <input
                              id={`pdi-actor-${key}-name`}
                              type="text"
                              maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.displayNameSnapshot}
                              value={actor.displayNameSnapshot || ""}
                              onChange={(e) =>
                                updateActorField(key, "displayNameSnapshot", e.target.value)
                              }
                              placeholder="Nom complet"
                              style={inputStyle}
                              disabled={saving}
                            />
                            {renderFieldError(`documentInfo.${key}.displayNameSnapshot`)}
                          </div>
                          <div>
                            <label htmlFor={`pdi-actor-${key}-company`} style={labelStyle}>
                              <span>Société</span>
                            </label>
                            <input
                              id={`pdi-actor-${key}-company`}
                              type="text"
                              maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.companySnapshot}
                              value={actor.companySnapshot || ""}
                              onChange={(e) =>
                                updateActorField(key, "companySnapshot", e.target.value)
                              }
                              placeholder="Organisation"
                              style={inputStyle}
                              disabled={saving}
                            />
                            {renderFieldError(`documentInfo.${key}.companySnapshot`)}
                          </div>
                          <div>
                            <label htmlFor={`pdi-actor-${key}-role`} style={labelStyle}>
                              <span>Libellé de rôle</span>
                            </label>
                            <input
                              id={`pdi-actor-${key}-role`}
                              type="text"
                              maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.roleLabel}
                              value={actor.roleLabel || ""}
                              onChange={(e) =>
                                updateActorField(key, "roleLabel", e.target.value)
                              }
                              placeholder="ex. Ingénieur Piping"
                              style={inputStyle}
                              disabled={saving}
                            />
                            {renderFieldError(`documentInfo.${key}.roleLabel`)}
                          </div>
                        </div>
                        {actor.userId && (
                          <div style={{ marginTop: 7, fontSize: 10.5, color: "#71717a" }}>
                            Référence UUID existante (lecture seule) :{" "}
                            <span style={{ fontFamily: "ui-monospace, monospace", color: "#a1a1aa" }}>
                              {actor.userId}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* SECTION C — INFORMATIONS DOCUMENTAIRES */}
              {section === "documentary" && (
                <div
                  id="pdi-doc-panel-documentary"
                  role="tabpanel"
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                    gap: 14,
                  }}
                >
                  <div>
                    <label htmlFor="pdi-doc-status" style={labelStyle}>
                      <span>Statut documentaire (déclaratif)</span>
                    </label>
                    <select
                      id="pdi-doc-status"
                      value={draft.documentStatus || "Draft"}
                      onChange={(e) => {
                        setSaveSuccess(null);
                        setSaveError(null);
                        setDraft((prev) => ({
                          ...prev,
                          documentStatus: e.target.value as PdiDocumentStatus,
                        }));
                      }}
                      style={inputStyle}
                      disabled={saving}
                    >
                      {PDI_DOCUMENT_STATUSES.map((st) => (
                        <option key={st} value={st} style={{ background: "#121215", color: "#f4f4f5" }}>
                          {STATUS_LABELS[st]}
                        </option>
                      ))}
                    </select>
                    <div style={{ marginTop: 5, fontSize: 11, color: "#71717a" }}>
                      Statut purement déclaratif : ne déclenche aucun workflow d&apos;approbation ni verrouillage automatique.
                    </div>
                    {renderFieldError("documentInfo.documentStatus")}
                  </div>

                  <div>
                    <label htmlFor="pdi-doc-cur-rev" style={labelStyle}>
                      <span>Révision courante</span>
                      <span style={{ color: "#71717a", fontWeight: 500 }}>
                        {(draft.currentRevision || "").length}/{PDI_DOCUMENT_INFO_MAX_LENGTHS.currentRevision}
                      </span>
                    </label>
                    <input
                      id="pdi-doc-cur-rev"
                      type="text"
                      maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.currentRevision}
                      value={draft.currentRevision || ""}
                      onChange={(e) => updateStringField("currentRevision", e.target.value)}
                      placeholder="ex. A, B, 0, 1…"
                      style={inputStyle}
                      disabled={saving}
                    />
                    {renderFieldError("documentInfo.currentRevision")}
                  </div>

                  <div
                    style={{
                      padding: "10px 12px",
                      borderRadius: 9,
                      background: "#0f0f13",
                      border: "1px solid rgba(255,255,255,0.08)",
                    }}
                  >
                    <div style={{ ...labelStyle, marginBottom: 4 }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                        <Clock style={{ width: 12, height: 12 }} />
                        Création documentaire
                      </span>
                    </div>
                    <div style={{ fontSize: 12, fontFamily: "ui-monospace, monospace", color: "#e4e4e7" }}>
                      {formatDateDisplay(draft.createdAt)}
                    </div>
                    <div style={{ marginTop: 3, fontSize: 10.5, color: "#71717a" }}>
                      Conservée automatiquement (jamais réinitialisée).
                    </div>
                  </div>

                  <div
                    style={{
                      padding: "10px 12px",
                      borderRadius: 9,
                      background: "#0f0f13",
                      border: "1px solid rgba(255,255,255,0.08)",
                    }}
                  >
                    <div style={{ ...labelStyle, marginBottom: 4 }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                        <Clock style={{ width: 12, height: 12 }} />
                        Dernière modification documentaire
                      </span>
                    </div>
                    <div style={{ fontSize: 12, fontFamily: "ui-monospace, monospace", color: "#e4e4e7" }}>
                      {formatDateDisplay(draft.lastModifiedAt)}
                    </div>
                    <div style={{ marginTop: 3, fontSize: 10.5, color: "#71717a" }}>
                      Mise à jour uniquement lors d&apos;une sauvegarde documentaire réussie.
                    </div>
                  </div>

                  <div style={{ gridColumn: "1 / -1" }}>
                    <label htmlFor="pdi-doc-notes" style={labelStyle}>
                      <span>Notes documentaires</span>
                      <span style={{ color: "#71717a", fontWeight: 500 }}>
                        {(draft.notes || "").length}/{PDI_DOCUMENT_INFO_MAX_LENGTHS.notes}
                      </span>
                    </label>
                    <textarea
                      id="pdi-doc-notes"
                      rows={5}
                      maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.notes}
                      value={draft.notes || ""}
                      onChange={(e) => updateStringField("notes", e.target.value)}
                      placeholder="Hypothèses, codes de référence, remarques documentaires…"
                      style={{ ...inputStyle, height: "auto", padding: "9px 11px", resize: "vertical" }}
                      disabled={saving}
                    />
                    {renderFieldError("documentInfo.notes")}
                  </div>
                </div>
              )}

              {/* SECTION D — HISTORIQUE DES RÉVISIONS */}
              {section === "revisions" && (
                <div
                  id="pdi-doc-panel-revisions"
                  role="tabpanel"
                  style={{ display: "flex", flexDirection: "column", gap: 16 }}
                >
                  {/* Existing revisions list */}
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: "#e4e4e7", marginBottom: 8 }}>
                      Historique existant ({revisions.length})
                    </div>
                    {revisions.length === 0 ? (
                      <div
                        style={{
                          padding: "16px",
                          borderRadius: 9,
                          background: "#0f0f13",
                          border: "1px dashed rgba(255,255,255,0.12)",
                          color: "#71717a",
                          fontSize: 12.5,
                          textAlign: "center",
                        }}
                      >
                        Aucune révision enregistrée pour le moment.
                      </div>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {revisions.map((rev) => {
                          const badge = STATUS_BADGE_COLORS[rev.status] || STATUS_BADGE_COLORS.Draft;
                          return (
                            <div
                              key={rev.revisionId}
                              style={{
                                padding: "11px 13px",
                                borderRadius: 9,
                                background: "#0f0f13",
                                border: "1px solid rgba(255,255,255,0.09)",
                              }}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  flexWrap: "wrap",
                                }}
                              >
                                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                  <span
                                    style={{
                                      fontSize: 12,
                                      fontWeight: 900,
                                      color: "#ffffff",
                                      background: "rgba(255,255,255,0.08)",
                                      padding: "2px 8px",
                                      borderRadius: 6,
                                    }}
                                  >
                                    Rév. {rev.revisionNumber}
                                  </span>
                                  <span
                                    style={{
                                      fontSize: 10.5,
                                      fontWeight: 800,
                                      padding: "2px 7px",
                                      borderRadius: 999,
                                      background: badge.bg,
                                      color: badge.fg,
                                      border: `1px solid ${badge.border}`,
                                    }}
                                  >
                                    {rev.status}
                                  </span>
                                  <span
                                    style={{
                                      fontSize: 11,
                                      fontFamily: "ui-monospace, monospace",
                                      color: "#a1a1aa",
                                    }}
                                  >
                                    {rev.date}
                                  </span>
                                </div>
                                <span style={{ fontSize: 11, color: "#71717a", fontFamily: "ui-monospace, monospace" }}>
                                  {rev.revisionId}
                                </span>
                              </div>
                              <div style={{ marginTop: 6, fontSize: 12.5, color: "#e4e4e7" }}>
                                {rev.description}
                              </div>
                              <div style={{ marginTop: 5, fontSize: 11.5, color: "#a1a1aa" }}>
                                Auteur : <strong style={{ color: "#d4d4d8" }}>{rev.author?.displayNameSnapshot}</strong>
                                {rev.author?.companySnapshot ? ` · ${rev.author.companySnapshot}` : ""}
                                {rev.author?.roleLabel ? ` (${rev.author.roleLabel})` : ""}
                              </div>
                              {rev.notes && (
                                <div style={{ marginTop: 4, fontSize: 11.5, color: "#71717a" }}>
                                  Note : {rev.notes}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Append revision form */}
                  <div
                    style={{
                      padding: 14,
                      borderRadius: 10,
                      background: "#0d0d12",
                      border: "1px solid rgba(56,189,248,0.22)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 7,
                        fontSize: 12.5,
                        fontWeight: 800,
                        color: "#e0f2fe",
                        marginBottom: 10,
                      }}
                    >
                      <Plus style={{ width: 14, height: 14, color: "#38bdf8" }} />
                      <span>Ajouter une révision</span>
                    </div>

                    {revError && (
                      <div
                        role="alert"
                        style={{
                          marginBottom: 10,
                          padding: "8px 10px",
                          borderRadius: 7,
                          background: "rgba(248,113,113,0.12)",
                          border: "1px solid rgba(248,113,113,0.35)",
                          color: "#fecaca",
                          fontSize: 12,
                        }}
                      >
                        {revError}
                      </div>
                    )}

                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                        gap: 10,
                      }}
                    >
                      <div>
                        <label htmlFor="pdi-rev-number" style={labelStyle}>
                          <span>N° révision *</span>
                        </label>
                        <input
                          id="pdi-rev-number"
                          type="text"
                          maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.revisionNumber}
                          value={revNumber}
                          onChange={(e) => setRevNumber(e.target.value)}
                          placeholder="ex. A, 0, 1"
                          style={inputStyle}
                          disabled={saving}
                        />
                      </div>
                      <div>
                        <label htmlFor="pdi-rev-id" style={labelStyle}>
                          <span>ID révision</span>
                        </label>
                        <input
                          id="pdi-rev-id"
                          type="text"
                          maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.revisionId}
                          value={revId}
                          onChange={(e) => setRevId(e.target.value)}
                          placeholder="auto si vide"
                          style={inputStyle}
                          disabled={saving}
                        />
                      </div>
                      <div>
                        <label htmlFor="pdi-rev-date" style={labelStyle}>
                          <span>Date ISO *</span>
                        </label>
                        <input
                          id="pdi-rev-date"
                          type="date"
                          value={revDate}
                          onChange={(e) => setRevDate(e.target.value)}
                          style={inputStyle}
                          disabled={saving}
                        />
                      </div>
                      <div>
                        <label htmlFor="pdi-rev-status" style={labelStyle}>
                          <span>Statut *</span>
                        </label>
                        <select
                          id="pdi-rev-status"
                          value={revStatus}
                          onChange={(e) => setRevStatus(e.target.value as PdiDocumentStatus)}
                          style={inputStyle}
                          disabled={saving}
                        >
                          {PDI_DOCUMENT_STATUSES.map((st) => (
                            <option key={st} value={st} style={{ background: "#121215", color: "#f4f4f5" }}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div style={{ gridColumn: "1 / 3" }}>
                        <label htmlFor="pdi-rev-author-name" style={labelStyle}>
                          <span>Auteur *</span>
                        </label>
                        <input
                          id="pdi-rev-author-name"
                          type="text"
                          maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.displayNameSnapshot}
                          value={revAuthorName}
                          onChange={(e) => setRevAuthorName(e.target.value)}
                          placeholder="Nom affiché de l'auteur"
                          style={inputStyle}
                          disabled={saving}
                        />
                      </div>
                      <div>
                        <label htmlFor="pdi-rev-author-company" style={labelStyle}>
                          <span>Société auteur</span>
                        </label>
                        <input
                          id="pdi-rev-author-company"
                          type="text"
                          maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.companySnapshot}
                          value={revAuthorCompany}
                          onChange={(e) => setRevAuthorCompany(e.target.value)}
                          placeholder="Organisation"
                          style={inputStyle}
                          disabled={saving}
                        />
                      </div>
                      <div>
                        <label htmlFor="pdi-rev-author-role" style={labelStyle}>
                          <span>Rôle auteur</span>
                        </label>
                        <input
                          id="pdi-rev-author-role"
                          type="text"
                          maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.roleLabel}
                          value={revAuthorRole}
                          onChange={(e) => setRevAuthorRole(e.target.value)}
                          placeholder="ex. Projeteur"
                          style={inputStyle}
                          disabled={saving}
                        />
                      </div>

                      <div style={{ gridColumn: "1 / -1" }}>
                        <label htmlFor="pdi-rev-desc" style={labelStyle}>
                          <span>Description *</span>
                        </label>
                        <input
                          id="pdi-rev-desc"
                          type="text"
                          maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.revisionDescription}
                          value={revDescription}
                          onChange={(e) => setRevDescription(e.target.value)}
                          placeholder="Objet de la révision"
                          style={inputStyle}
                          disabled={saving}
                        />
                      </div>

                      <div style={{ gridColumn: "1 / -1" }}>
                        <label htmlFor="pdi-rev-notes" style={labelStyle}>
                          <span>Notes de révision</span>
                        </label>
                        <input
                          id="pdi-rev-notes"
                          type="text"
                          maxLength={PDI_DOCUMENT_INFO_MAX_LENGTHS.notes}
                          value={revNotes}
                          onChange={(e) => setRevNotes(e.target.value)}
                          placeholder="Optionnel"
                          style={inputStyle}
                          disabled={saving}
                        />
                      </div>
                    </div>

                    <div
                      style={{
                        marginTop: 11,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        flexWrap: "wrap",
                      }}
                    >
                      <label
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 7,
                          fontSize: 12,
                          color: "#d4d4d8",
                          cursor: "pointer",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={revUpdateCurrent}
                          onChange={(e) => setRevUpdateCurrent(e.target.checked)}
                          disabled={saving}
                        />
                        <span>Mettre à jour la révision courante du projet</span>
                      </label>

                      <button
                        type="button"
                        onClick={handleAddRevision}
                        disabled={saving}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          padding: "7px 13px",
                          borderRadius: 8,
                          border: "1px solid rgba(56,189,248,0.45)",
                          background: "rgba(56,189,248,0.16)",
                          color: "#e0f2fe",
                          fontSize: 12,
                          fontWeight: 800,
                          cursor: saving ? "not-allowed" : "pointer",
                        }}
                      >
                        <Plus style={{ width: 13, height: 13 }} />
                        <span>Ajouter à l&apos;historique</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            padding: "13px 20px",
            borderTop: "1px solid rgba(255,255,255,0.08)",
            background: "#0d0d11",
            flexWrap: "wrap",
          }}
        >
          <div style={{ fontSize: 11, color: "#71717a" }}>
            {isInactiveTab
              ? "Sauvegarde isolée sur l'onglet ciblé sans changer le plan actif."
              : "Sauvegarde locale atomique vérifiée sur le plan actif."}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
            <button
              type="button"
              onClick={requestClose}
              disabled={saving}
              style={{
                padding: "8px 15px",
                borderRadius: 8,
                border: "1px solid rgba(255,255,255,0.14)",
                background: "#18181b",
                color: "#e4e4e7",
                fontSize: 12.5,
                fontWeight: 700,
                cursor: saving ? "not-allowed" : "pointer",
              }}
            >
              Annuler
            </button>

            <button
              type="button"
              onClick={handleSaveClick}
              disabled={saving || loading || Boolean(loadError)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
                padding: "8px 16px",
                borderRadius: 8,
                border: "1px solid rgba(56,189,248,0.55)",
                background:
                  saving || loading || loadError
                    ? "rgba(56,189,248,0.22)"
                    : "rgba(14,165,233,0.92)",
                color: "#082f49",
                fontSize: 12.5,
                fontWeight: 900,
                cursor: saving || loading || loadError ? "not-allowed" : "pointer",
              }}
            >
              {saving ? (
                <>
                  <Loader2 style={{ width: 14, height: 14 }} />
                  <span>Enregistrement…</span>
                </>
              ) : (
                <>
                  <Save style={{ width: 14, height: 14 }} />
                  <span>Enregistrer</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
