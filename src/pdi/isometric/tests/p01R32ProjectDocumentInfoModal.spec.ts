/**
 * ORTHOGONAL PD&I STUDIO — LOT P0-1 R3.2
 * INTERFACE DOCUMENTAIRE DU PROJET (`ProjectDocumentInfoModal` + contrôleur atomique multi-onglets)
 * Suite de tests ciblés : R32-01 à R32-40
 *
 * Environnement Vitest : `node` (sans `jsdom` ni `@testing-library/react`).
 * - Les rendus React sont vérifiés via `renderToStaticMarkup` (`react-dom/server`) sur le vrai composant.
 * - Les comportements métier, isolation, persistance, atomicité, rollback, déduplication et révisions
 *   exécutent directement les fonctions de production.
 * - Les interactions navigateur en direct (clic souris réel, focus DOM vivant, touche Escape clavier)
 *   sont documentées explicitement dans le rapport final comme non simulables sous `environment: "node"`.
 */

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_CAD2D_LAYERS,
  DEFAULT_ENVELOPE_3D,
  DEFAULT_ISO_VIEWPORT,
  DEFAULT_WORKSPACE_VISUAL_STYLE,
  PDI_DOCUMENT_INFO_MAX_LENGTHS,
  buildProjectFileV474FromState,
  buildValidatedDemoProjectImport,
  cloneProjectDocumentInfo,
  cloneProjectSetup,
  computeCanonicalModelFingerprint,
  computeProjectPersistenceFingerprint,
  createInitialProjectDocumentInfo,
  flushProjectSnapshotToStorage,
  migrateProjectFileV474,
  validateProjectDocumentInfo,
  type ActiveDocumentInfoController,
  type IsoPersistableEditorState,
} from "../engine/IsometrieModuleV48d";
import {
  PDI_DOCUMENT_INFO_SCHEMA_VERSION,
  PDI_DOCUMENT_STATUSES,
  type IsoProjectFileV474,
  type IsoSegment,
  type PdiProjectDocumentInfo,
  type PipingLine,
} from "../types/isoGraphTypes";
import { PDI_DEFAULT_PROJECT_SETUP } from "../engine/pdiTagging";
import { makeNode } from "../core/IsoTopologyGraph";
import { buildIsometricAutosaveKeys } from "../state/isometricIdentityMigration";
import {
  orchestrateMultiProjectPreparedProject,
  type PdiWorkspaceTab,
} from "../../app/PdiUnifiedApp";
import { ProjectDocumentInfoModal } from "../../project/ProjectDocumentInfoModal";
import {
  addRevisionViaDocumentModel,
  buildSafeCurrentProfileHint,
  hasDocumentInfoChanged,
  mergeDocumentInfoPreservingUnknowns,
  readProjectDocumentInfoSnapshot,
  resolveTabContextMenuPosition,
  resolveTabDocumentInfoTarget,
  saveProjectDocumentInfoAtomically,
} from "../../project/pdiDocumentInfoController";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  public failNextSetFor: RegExp | null = null;
  public failAllSetsWithQuota = false;
  public corruptReadBackFor: RegExp | null = null;
  public setCalls: Array<{ key: string; value: string }> = [];

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.corruptReadBackFor && this.corruptReadBackFor.test(key)) {
      const val = this.map.get(key);
      return val !== undefined ? `${val}__CORRUPT__` : null;
    }
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.setCalls.push({ key, value });
    if (this.failAllSetsWithQuota) {
      const err = new Error("QuotaExceededError: storage full");
      err.name = "QuotaExceededError";
      throw err;
    }
    if (this.failNextSetFor && this.failNextSetFor.test(key)) {
      this.failNextSetFor = null;
      const err = new Error("Simulated write failure");
      err.name = "QuotaExceededError";
      throw err;
    }
    this.map.set(key, value);
  }
}

const UID_A = "11111111-1111-4111-8111-111111111111";
const UID_B = "22222222-2222-4222-8222-222222222222";
const ACTOR_UUID = "33333333-3333-4333-8333-333333333333";

function makeMinimalState(
  overrides: Partial<IsoPersistableEditorState> = {}
): IsoPersistableEditorState {
  const line: PipingLine = {
    id: "line_default",
    lineNumber: "L-100",
    service: "HC",
    dn: 100,
    nps: '4"',
    material: "A106-B",
    pressureClass: "150#",
    schedule: "40",
    designPressure: 40,
    color: "#0284c7",
  };
  const n1 = makeNode("n1", 0, 0, 0, "entree_poste");
  const n2 = makeNode("n2", 5, 0, 0, "sortie_poste");
  const seg: IsoSegment = {
    id: "s1",
    lineId: line.id,
    fromNodeId: n1.id,
    toNodeId: n2.id,
    fromPortId: n1.ports[0]?.id,
    toPortId: n2.ports[0]?.id,
    dn: 100,
    pn: "PN40",
    material: "A106-B",
    pressureClass: "150#",
    schedule: "40",
    designPressureBar: 40,
    type: "straight",
    length: 5,
    fittings: [],
  };
  return {
    projectId: "proj-a",
    ownerUid: UID_A,
    projectName: "Projet Alpha",
    wilaya: "Alger",
    pressDesign: 40,
    createdAt: "2026-01-10T08:00:00.000Z",
    unitSystem: "metric",
    projectSetup: cloneProjectSetup(PDI_DEFAULT_PROJECT_SETUP),
    lines: [line],
    nodes: [n1, n2],
    segments: [seg],
    dimensions: [],
    supports: [],
    spools: [],
    welds: [],
    weldOverrides: {},
    cad2dLayers: [...DEFAULT_CAD2D_LAYERS],
    cad2dEntities: [],
    envelope: { ...DEFAULT_ENVELOPE_3D },
    showGrid: true,
    showDimensions: true,
    showPipeLabels: true,
    showLabels: true,
    showWelds: true,
    isoSnapStep: 0.25,
    viewport: { ...DEFAULT_ISO_VIEWPORT },
    workspaceVisualStyle: { ...DEFAULT_WORKSPACE_VISUAL_STYLE },
    tagDisplay: false,
    ...overrides,
  };
}

function createFakeActiveController(params: {
  storage: MemoryStorage;
  ownerUid: string;
  projectId: string;
  initialSnapshot: IsoProjectFileV474;
}): ActiveDocumentInfoController & { getLiveSnapshot: () => IsoProjectFileV474 } {
  let liveSnapshot = JSON.parse(JSON.stringify(params.initialSnapshot)) as IsoProjectFileV474;
  let lastFp: string | null = computeProjectPersistenceFingerprint(liveSnapshot);
  const keys = buildIsometricAutosaveKeys(params.ownerUid, params.projectId);

  return {
    projectId: params.projectId,
    ownerUid: params.ownerUid,
    getLiveSnapshot: () => liveSnapshot,
    getSnapshot: () => ({
      projectId: liveSnapshot.project.id,
      ownerUid: liveSnapshot.project.ownerUid,
      projectName: liveSnapshot.project.name,
      hasExistingDocumentInfo: Boolean(liveSnapshot.project.documentInfo),
      documentInfo: liveSnapshot.project.documentInfo
        ? cloneProjectDocumentInfo(liveSnapshot.project.documentInfo)
        : undefined,
    }),
    saveDocumentInfo: ({ expectedOwnerUid, expectedProjectId, nextDocumentInfo, savedAt }) => {
      if (expectedOwnerUid !== params.ownerUid) {
        return { ok: false, code: "OWNER_UID_MISMATCH", error: "Owner mismatch", blocked: true };
      }
      if (expectedProjectId !== liveSnapshot.project.id) {
        return { ok: false, code: "PROJECT_ID_MISMATCH", error: "Project mismatch", blocked: true };
      }
      const prev = liveSnapshot.project.documentInfo
        ? cloneProjectDocumentInfo(liveSnapshot.project.documentInfo)
        : undefined;
      liveSnapshot = {
        ...liveSnapshot,
        project: {
          ...liveSnapshot.project,
          documentInfo: cloneProjectDocumentInfo(nextDocumentInfo),
        },
      };
      const res = flushProjectSnapshotToStorage({
        storage: params.storage,
        snapshot: liveSnapshot,
        currentKey: keys.current,
        previousKey: keys.previous,
        expectedUserUid: params.ownerUid,
        activeProjectKey: params.projectId,
        engineProjectIdRef: liveSnapshot.project.id,
        lastWrittenFingerprint: lastFp,
      });
      if (!res.ok) {
        liveSnapshot = {
          ...liveSnapshot,
          project: {
            ...liveSnapshot.project,
            ...(prev ? { documentInfo: prev } : {}),
          },
        };
        if (!prev) delete (liveSnapshot.project as Record<string, unknown>).documentInfo;
        return {
          ok: false,
          code: res.isQuotaError ? "STORAGE_QUOTA_EXCEEDED" : "SNAPSHOT_WRITE_FAILED",
          error: res.error || "Échec d'écriture.",
          isQuotaError: res.isQuotaError,
          blocked: res.blocked,
        };
      }
      if (!res.skipped) lastFp = res.fingerprint;
      return {
        ok: true,
        documentInfo: cloneProjectDocumentInfo(nextDocumentInfo) || nextDocumentInfo,
        savedAt,
      };
    },
  };
}

let storage: MemoryStorage;
const prevLocalStorage = globalThis.localStorage;

beforeEach(() => {
  storage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: prevLocalStorage,
    configurable: true,
    writable: true,
  });
});

function persistSnapshot(uid: string, projectId: string, snapshot: IsoProjectFileV474) {
  const keys = buildIsometricAutosaveKeys(uid, projectId);
  storage.setItem(keys.current, JSON.stringify(snapshot));
  return keys;
}

describe("P0-1 R3.2 — ProjectDocumentInfoModal & contrôleur multi-onglets", () => {
  it("R32-01 — rendu modale fermé ne produit aucun markup", () => {
    const html = renderToStaticMarkup(
      React.createElement(ProjectDocumentInfoModal, {
        isOpen: false,
        projectId: "proj-a",
        projectTitle: "Projet Alpha",
        isInactiveTab: false,
        loading: false,
        loadError: null,
        initialDocumentInfo: null,
        hasExistingDocumentInfo: false,
        onSave: () => ({ ok: false as const, code: "NOOP", error: "" }),
        onCancel: () => {},
      })
    );
    expect(html).toBe("");
  });

  it("R32-02 — rendu modale ouvert affiche le titre INFORMATIONS DU PROJET, le nom, la référence et les 4 onglets A-D", () => {
    const doc: PdiProjectDocumentInfo = {
      ...createInitialProjectDocumentInfo({ projectName: "Station Compression H2" }),
      projectReference: "PRJ-H2-2026",
    };
    const html = renderToStaticMarkup(
      React.createElement(ProjectDocumentInfoModal, {
        isOpen: true,
        projectId: "proj-h2",
        projectTitle: "Station Compression H2",
        isInactiveTab: false,
        loading: false,
        loadError: null,
        initialDocumentInfo: doc,
        hasExistingDocumentInfo: true,
        onSave: () => ({ ok: true as const, documentInfo: doc, savedAt: "2026-12-31T10:00:00.000Z" }),
        onCancel: () => {},
      })
    );
    expect(html).toContain("INFORMATIONS DU PROJET");
    expect(html).toContain("Station Compression H2");
    expect(html).toContain("PRJ-H2-2026");
    expect(html).toContain("Identification");
    expect(html).toContain("Responsabilités");
    expect(html).toContain("Infos documentaires");
    expect(html).toContain("Révisions");
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
  });

  it("R32-03 — badge explicite 'Onglet en arrière-plan' affiché lorsque la modale cible un projet inactif", () => {
    const doc = createInitialProjectDocumentInfo({ projectName: "Projet A inactif" });
    const html = renderToStaticMarkup(
      React.createElement(ProjectDocumentInfoModal, {
        isOpen: true,
        projectId: "proj-a",
        projectTitle: "Projet A inactif",
        isInactiveTab: true,
        loading: false,
        loadError: null,
        initialDocumentInfo: doc,
        hasExistingDocumentInfo: true,
        onSave: () => ({ ok: true as const, documentInfo: doc, savedAt: "2026-12-31T10:00:00.000Z" }),
        onCancel: () => {},
      })
    );
    expect(html).toContain("Onglet en arrière-plan");
    expect(html).toContain('data-project-id="proj-a"');
  });

  it("R32-04 — état de chargement désactive le bouton Enregistrer et affiche role=status", () => {
    const html = renderToStaticMarkup(
      React.createElement(ProjectDocumentInfoModal, {
        isOpen: true,
        projectId: "proj-a",
        projectTitle: "Projet A",
        isInactiveTab: false,
        loading: true,
        loadError: null,
        initialDocumentInfo: null,
        hasExistingDocumentInfo: false,
        onSave: () => ({ ok: false as const, code: "NOOP", error: "" }),
        onCancel: () => {},
      })
    );
    expect(html).toContain('role="status"');
    expect(html).toContain("Chargement des informations documentaires");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>.*?Enregistrer/s);
  });

  it("R32-05 — état d'erreur de chargement affiche role=alert et bloque la sauvegarde", () => {
    const html = renderToStaticMarkup(
      React.createElement(ProjectDocumentInfoModal, {
        isOpen: true,
        projectId: "proj-corrupt",
        projectTitle: "Projet Corrompu",
        isInactiveTab: true,
        loading: false,
        loadError: "JSON corrompu",
        initialDocumentInfo: null,
        hasExistingDocumentInfo: false,
        onSave: () => ({ ok: false as const, code: "NOOP", error: "" }),
        onCancel: () => {},
      })
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("JSON corrompu");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>.*?Enregistrer/s);
  });

  it("R32-06 — section B (Responsabilités) rend les 4 acteurs PdiActorRef sans exposer de champs sensibles", () => {
    const doc = createInitialProjectDocumentInfo({
      author: { displayNameSnapshot: "Ali Ben", companySnapshot: "Acme DZ", roleLabel: "Lead Piping", userId: ACTOR_UUID },
    });
    const html = renderToStaticMarkup(
      React.createElement(ProjectDocumentInfoModal, {
        isOpen: true,
        projectId: "proj-a",
        projectTitle: "Projet A",
        isInactiveTab: false,
        loading: false,
        loadError: null,
        initialDocumentInfo: doc,
        hasExistingDocumentInfo: true,
        initialSection: "responsibilities",
        currentProfileHint: buildSafeCurrentProfileHint({
          displayName: "Karim",
          company: "Studio",
          email: "secret@example.com",
          phone: "+213555000000",
          role: "super_admin",
          firebase_uid: "fb-secret",
        }),
        onSave: () => ({ ok: true as const, documentInfo: doc, savedAt: "2026-12-31T10:00:00.000Z" }),
        onCancel: () => {},
      })
    );
    expect(html).toContain("Auteur");
    expect(html).toContain("Vérificateur");
    expect(html).toContain("Approbateur");
    expect(html).toContain("Chef de projet");
    expect(html).toContain("Ali Ben");
    expect(html).toContain(ACTOR_UUID);
    expect(html).toContain("Pré-remplir avec mon profil");
    expect(html).not.toContain("secret@example.com");
    expect(html).not.toContain("+213555000000");
    expect(html).not.toContain("fb-secret");
  });

  it("R32-07 — section C (Infos documentaires) expose exactement les 5 statuts PDI_DOCUMENT_STATUSES", () => {
    const doc = createInitialProjectDocumentInfo({ documentStatus: "In Review" });
    const html = renderToStaticMarkup(
      React.createElement(ProjectDocumentInfoModal, {
        isOpen: true,
        projectId: "proj-a",
        projectTitle: "Projet A",
        isInactiveTab: false,
        loading: false,
        loadError: null,
        initialDocumentInfo: doc,
        hasExistingDocumentInfo: true,
        initialSection: "documentary",
        onSave: () => ({ ok: true as const, documentInfo: doc, savedAt: "2026-12-31T10:00:00.000Z" }),
        onCancel: () => {},
      })
    );
    for (const status of PDI_DOCUMENT_STATUSES) {
      expect(html).toContain(`value="${status}"`);
    }
    expect(html).toContain("purement déclaratif");
  });

  it("R32-08 — section D (Historique des révisions) affiche les révisions existantes et le formulaire d'ajout", () => {
    const doc: PdiProjectDocumentInfo = {
      schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
      currentRevision: "B",
      revisions: [
        {
          revisionId: "rev-a",
          revisionNumber: "A",
          date: "2026-06-01",
          author: { displayNameSnapshot: "Nadia" },
          description: "Émission initiale",
          status: "Draft",
          customVendorTag: "preserve-me",
        },
      ],
    };
    const html = renderToStaticMarkup(
      React.createElement(ProjectDocumentInfoModal, {
        isOpen: true,
        projectId: "proj-a",
        projectTitle: "Projet A",
        isInactiveTab: false,
        loading: false,
        loadError: null,
        initialDocumentInfo: doc,
        hasExistingDocumentInfo: true,
        initialSection: "revisions",
        onSave: () => ({ ok: true as const, documentInfo: doc, savedAt: "2026-12-31T10:00:00.000Z" }),
        onCancel: () => {},
      })
    );
    expect(html).toContain("Rév. A");
    expect(html).toContain("Émission initiale");
    expect(html).toContain("Nadia");
    expect(html).toContain("Ajouter une révision");
  });

  it("R32-09 — buildSafeCurrentProfileHint élimine strictement email, téléphone, rôle, uid et compteurs", () => {
    const hint = buildSafeCurrentProfileHint({
      name: "Yacine",
      company: "PDI Corp",
      email: "yacine@corp.dz",
      phone: "0550112233",
      role: "super_admin",
      firebase_uid: "xyz-123",
      login_count: 42,
      billing: { cardLast4: "4242" },
    });
    expect(hint).toEqual({ displayName: "Yacine", company: "PDI Corp" });
    expect(buildSafeCurrentProfileHint({ email: "only@email.dz" })).toBeUndefined();
    expect(buildSafeCurrentProfileHint(null)).toBeUndefined();
  });

  it("R32-10 — resolveTabDocumentInfoTarget distingue correctement onglet actif et inactif sans activer l'onglet", () => {
    const tabA: PdiWorkspaceTab = { id: "tab-a", projectId: "proj-a", title: "Plan A", module: "isometric", createdAt: "2026-12-31T08:00:00.000Z" };
    const tabB: PdiWorkspaceTab = { id: "tab-b", projectId: "proj-b", title: "Plan B", module: "isometric", createdAt: "2026-12-31T08:01:00.000Z" };
    expect(resolveTabDocumentInfoTarget({ tab: tabB, activeProjectId: "proj-b" })).toEqual({
      projectId: "proj-b",
      title: "Plan B",
      isInactive: false,
    });
    expect(resolveTabDocumentInfoTarget({ tab: tabA, activeProjectId: "proj-b" })).toEqual({
      projectId: "proj-a",
      title: "Plan A",
      isInactive: true,
    });
  });

  it("R32-11 — resolveTabContextMenuPosition borne la position du menu contextuel dans le viewport", () => {
    const clamped = resolveTabContextMenuPosition({
      clientX: 1900,
      clientY: 1060,
      viewportWidth: 1280,
      viewportHeight: 720,
      menuWidth: 232,
      menuHeight: 128,
    });
    expect(clamped.left).toBe(1280 - 232 - 8);
    expect(clamped.top).toBe(720 - 128 - 8);

    const clampedNeg = resolveTabContextMenuPosition({
      clientX: -40,
      clientY: -20,
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    expect(clampedNeg.left).toBe(8);
    expect(clampedNeg.top).toBe(8);
  });

  it("R32-12 — ouverture d'un projet historique sans documentInfo ne déclenche AUCUNE écriture", () => {
    const snap = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-legacy", documentInfo: undefined }));
    delete (snap.project as Record<string, unknown>).documentInfo;
    persistSnapshot(UID_A, "proj-legacy", snap);
    storage.setCalls = [];

    const readRes = readProjectDocumentInfoSnapshot({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-legacy",
      activeProjectId: "proj-other",
      targetProjectTitle: "Legacy",
    });

    expect(readRes.ok).toBe(true);
    if (readRes.ok) {
      expect(readRes.hasExistingDocumentInfo).toBe(false);
      expect(readRes.isInactiveTab).toBe(true);
      expect(readRes.documentInfo.schemaVersion).toBe(PDI_DOCUMENT_INFO_SCHEMA_VERSION);
    }
    expect(storage.setCalls.length).toBe(0);
  });

  it("R32-13 — lecture et sauvegarde du projet ACTIF passent par le contrôleur vivant sans écrasement par l'autosave", () => {
    const snap = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-active" }));
    persistSnapshot(UID_A, "proj-active", snap);
    const controller = createFakeActiveController({
      storage,
      ownerUid: UID_A,
      projectId: "proj-active",
      initialSnapshot: snap,
    });

    const saveRes = saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-active",
      activeProjectId: "proj-active",
      activeController: controller,
      draftDocumentInfo: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        projectReference: "REF-ACT-01",
        projectName: "Actif Doc Name",
        documentStatus: "Approved",
        author: { displayNameSnapshot: "Sami" },
      },
      nowIso: "2026-12-31T14:00:00.000Z",
    });

    expect(saveRes.ok).toBe(true);
    expect(controller.getLiveSnapshot().project.documentInfo?.projectReference).toBe("REF-ACT-01");
    expect(controller.getLiveSnapshot().project.documentInfo?.lastModifiedAt).toBe("2026-12-31T14:00:00.000Z");

    const keys = buildIsometricAutosaveKeys(UID_A, "proj-active");
    const persisted = JSON.parse(storage.getItem(keys.current)!) as IsoProjectFileV474;
    expect(persisted.project.documentInfo?.projectReference).toBe("REF-ACT-01");
    expect(persisted.project.id).toBe("proj-active");
    expect(persisted.project.ownerUid).toBe(UID_A);
  });

  it("R32-14 — scénario critique : B actif, modification et sauvegarde de A (inactif) laisse B strictement intact", () => {
    const snapA = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-a", projectName: "Plan A" }));
    const snapB = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-b", projectName: "Plan B" }));
    const keysA = persistSnapshot(UID_A, "proj-a", snapA);
    const keysB = persistSnapshot(UID_A, "proj-b", snapB);
    const rawBBefore = storage.getItem(keysB.current);
    const controllerB = createFakeActiveController({
      storage,
      ownerUid: UID_A,
      projectId: "proj-b",
      initialSnapshot: snapB,
    });

    const saveRes = saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-a",
      activeProjectId: "proj-b",
      activeController: controllerB,
      draftDocumentInfo: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        projectReference: "REF-A-ONLY",
        clientCompany: "Client A",
        documentStatus: "In Review",
      },
      nowIso: "2026-12-31T15:00:00.000Z",
    });

    expect(saveRes.ok).toBe(true);
    const persistedA = JSON.parse(storage.getItem(keysA.current)!) as IsoProjectFileV474;
    expect(persistedA.project.documentInfo?.projectReference).toBe("REF-A-ONLY");
    expect(persistedA.project.documentInfo?.clientCompany).toBe("Client A");

    // B must be byte-for-byte untouched in storage AND memory
    expect(storage.getItem(keysB.current)).toBe(rawBBefore);
    expect(controllerB.getLiveSnapshot().project.documentInfo).toBeUndefined();
    expect(controllerB.getLiveSnapshot().project.id).toBe("proj-b");
  });

  it("R32-15 — sauvegarde multi-projets A/B/C conserve des documentInfo strictement isolés", () => {
    const snapA = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-a" }));
    const snapB = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-b" }));
    const snapC = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-c" }));
    const keysA = persistSnapshot(UID_A, "proj-a", snapA);
    const keysB = persistSnapshot(UID_A, "proj-b", snapB);
    const keysC = persistSnapshot(UID_A, "proj-c", snapC);

    saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-a",
      activeProjectId: "proj-c",
      draftDocumentInfo: { schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION, projectReference: "R-A" },
    });
    saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-b",
      activeProjectId: "proj-c",
      draftDocumentInfo: { schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION, projectReference: "R-B" },
    });

    expect(JSON.parse(storage.getItem(keysA.current)!).project.documentInfo.projectReference).toBe("R-A");
    expect(JSON.parse(storage.getItem(keysB.current)!).project.documentInfo.projectReference).toBe("R-B");
    expect(JSON.parse(storage.getItem(keysC.current)!).project.documentInfo).toBeUndefined();
  });

  it("R32-16 — isolation stricte entre comptes A et B (refus d'accès si ownerUid différent)", () => {
    const snapUserA = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-shared-id", ownerUid: UID_A }));
    persistSnapshot(UID_A, "proj-shared-id", snapUserA);

    // User B tries to read User A's slot — key doesn't exist under B's scope
    const readOther = readProjectDocumentInfoSnapshot({
      storage,
      ownerUid: UID_B,
      targetProjectId: "proj-shared-id",
      activeProjectId: "proj-b",
    });
    expect(readOther.ok).toBe(false);

    // Even if a foreign snapshot is planted inside B's key, ownerUid check blocks both read & save
    const keysB = buildIsometricAutosaveKeys(UID_B, "proj-shared-id");
    storage.setItem(keysB.current, JSON.stringify(snapUserA));
    const readMismatch = readProjectDocumentInfoSnapshot({
      storage,
      ownerUid: UID_B,
      targetProjectId: "proj-shared-id",
      activeProjectId: "proj-b",
    });
    expect(readMismatch.ok).toBe(false);
    expect((readMismatch as { code?: string }).code).toBe("OWNER_UID_MISMATCH");

    const saveMismatch = saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_B,
      targetProjectId: "proj-shared-id",
      activeProjectId: "proj-b",
      draftDocumentInfo: { schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION, projectReference: "HIJACK" },
    });
    expect(saveMismatch.ok).toBe(false);
    expect((saveMismatch as { code?: string }).code).toBe("OWNER_UID_MISMATCH");
  });

  it("R32-17 — refus de sauvegarde si snapshot.project.id ne correspond pas à targetProjectId", () => {
    const wrongSnap = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-wrong", ownerUid: UID_A }));
    const keys = buildIsometricAutosaveKeys(UID_A, "proj-target");
    storage.setItem(keys.current, JSON.stringify(wrongSnap));

    const readRes = readProjectDocumentInfoSnapshot({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-target",
      activeProjectId: "proj-active",
    });
    expect(readRes.ok).toBe(false);
    expect((readRes as { code?: string }).code).toBe("PROJECT_ID_MISMATCH");

    const saveRes = saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-target",
      activeProjectId: "proj-active",
      draftDocumentInfo: { schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION, projectReference: "BAD" },
    });
    expect(saveRes.ok).toBe(false);
    expect((saveRes as { code?: string }).code).toBe("PROJECT_ID_MISMATCH");
  });

  it("R32-18 — préservation intégrale de project.id, ownerUid, projectSetup, demoOrigin, géométrie et workspace", () => {
    const demoImport = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "poste" },
      effectiveUid: UID_A,
    });

    const originalSnap = demoImport.prepared.snapshot;
    const origFp = computeCanonicalModelFingerprint(originalSnap);
    const keys = persistSnapshot(UID_A, originalSnap.project.id, originalSnap);

    const saveRes = saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_A,
      targetProjectId: originalSnap.project.id,
      activeProjectId: "other-active",
      draftDocumentInfo: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        projectReference: "DEMO-REF-99",
        description: "Métadonnées modifiées sur une démo",
        documentStatus: "Released",
      },
      nowIso: "2026-12-31T16:00:00.000Z",
    });

    expect(saveRes.ok).toBe(true);
    const updated = JSON.parse(storage.getItem(keys.current)!) as IsoProjectFileV474;
    expect(updated.project.id).toBe(originalSnap.project.id);
    expect(updated.project.ownerUid).toBe(originalSnap.project.ownerUid);
    expect(updated.project.demoOrigin).toEqual(originalSnap.project.demoOrigin);
    expect(updated.project.projectSetup).toEqual(originalSnap.project.projectSetup);
    expect(updated.workspace).toEqual(originalSnap.workspace);
    expect(computeCanonicalModelFingerprint(updated)).toBe(origFp);
    expect(computeProjectPersistenceFingerprint(updated)).not.toBe(
      computeProjectPersistenceFingerprint(originalSnap)
    );
  });

  it("R32-19 — conservation des champs inconnus non sensibles (top-level et révisions) et des clés root/project", () => {
    const snap = buildProjectFileV474FromState(
      makeMinimalState({
        projectId: "proj-unk",
        documentInfo: {
          schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
          projectReference: "OLD-REF",
          createdAt: "2025-05-01T10:00:00.000Z",
          futureErpCode: "ERP-7788",
          revisions: [
            {
              revisionId: "rev-1",
              revisionNumber: "0",
              date: "2025-05-01",
              author: { displayNameSnapshot: "Alice" },
              description: "Init",
              status: "Draft",
              futureRevisionMeta: { source: "legacy-import" },
            },
          ],
        },
      })
    );
    const rawWithExtra = {
      ...snap,
      futureRootField: "keep-root",
      project: {
        ...snap.project,
        futureProjectField: "keep-project",
      },
    };
    const keys = buildIsometricAutosaveKeys(UID_A, "proj-unk");
    storage.setItem(keys.current, JSON.stringify(rawWithExtra));

    const saveRes = saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-unk",
      activeProjectId: "proj-active",
      draftDocumentInfo: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        projectReference: "NEW-REF",
        revisions: [
          {
            revisionId: "rev-1",
            revisionNumber: "0",
            date: "2025-05-01",
            author: { displayNameSnapshot: "Alice" },
            description: "Init",
            status: "Draft",
          },
        ],
      },
      nowIso: "2026-12-31T17:00:00.000Z",
    });

    expect(saveRes.ok).toBe(true);
    const after = JSON.parse(storage.getItem(keys.current)!);
    expect(after.futureRootField).toBe("keep-root");
    expect(after.project.futureProjectField).toBe("keep-project");
    expect(after.project.documentInfo.futureErpCode).toBe("ERP-7788");
    expect(after.project.documentInfo.revisions[0].futureRevisionMeta).toEqual({
      source: "legacy-import",
    });
    expect(after.project.documentInfo.createdAt).toBe("2025-05-01T10:00:00.000Z");
    expect(after.project.documentInfo.lastModifiedAt).toBe("2026-12-31T17:00:00.000Z");
  });

  it("R32-20 — createdAt existant n'est jamais réinitialisé lors d'une sauvegarde ultérieure", () => {
    const res = mergeDocumentInfoPreservingUnknowns({
      existing: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        createdAt: "2024-03-15T12:00:00.000Z",
        lastModifiedAt: "2024-04-01T12:00:00.000Z",
      },
      draft: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        createdAt: "2026-12-31T00:00:00.000Z",
        projectReference: "UPDATED",
      },
      nowIso: "2026-12-31T18:00:00.000Z",
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.documentInfo.createdAt).toBe("2024-03-15T12:00:00.000Z");
      expect(res.documentInfo.lastModifiedAt).toBe("2026-12-31T18:00:00.000Z");
    }
  });

  it("R32-21 — ne duplique jamais project.id dans documentInfo", () => {
    const res = mergeDocumentInfoPreservingUnknowns({
      draft: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        id: "should-never-appear",
        projectReference: "REF-CLEAN",
      } as unknown as PdiProjectDocumentInfo,
      nowIso: "2026-12-31T18:00:00.000Z",
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect("id" in res.documentInfo).toBe(false);
    }
  });

  it("R32-22 — rejette explicitement les clés sensibles interdites (email, phone, jwt, firebase_uid, billing)", () => {
    for (const forbidden of ["email", "phone", "jwt", "firebase_uid", "billing"]) {
      const res = mergeDocumentInfoPreservingUnknowns({
        draft: {
          schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
          [forbidden]: "bad-value",
        } as unknown as PdiProjectDocumentInfo,
      });
      expect(res.ok).toBe(false);
    }
  });

  it("R32-23 — rejette super_admin comme roleLabel d'acteur", () => {
    const res = mergeDocumentInfoPreservingUnknowns({
      draft: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        author: { displayNameSnapshot: "Admin", roleLabel: "super_admin" },
      },
    });
    expect(res.ok).toBe(false);
    expect((res as { code?: string }).code).toBe("FORBIDDEN_SYSTEM_ROLE");
  });

  it("R32-24 — rejette un userId qui n'est pas un UUID valide (ex: email)", () => {
    const res = mergeDocumentInfoPreservingUnknowns({
      draft: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        author: { displayNameSnapshot: "User", userId: "user@example.com" },
      },
    });
    expect(res.ok).toBe(false);
    expect((res as { code?: string }).code).toBe("INVALID_ACTOR_USER_ID");
  });

  it("R32-25 — rejette une chaîne dépassant PDI_DOCUMENT_INFO_MAX_LENGTHS", () => {
    const res = mergeDocumentInfoPreservingUnknowns({
      draft: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        projectReference: "X".repeat(PDI_DOCUMENT_INFO_MAX_LENGTHS.projectReference + 1),
      },
    });
    expect(res.ok).toBe(false);
    expect((res as { code?: string }).code).toBe("MAX_LENGTH_EXCEEDED");
  });

  it("R32-26 — rejette un documentStatus hors des 5 valeurs autorisées", () => {
    const res = mergeDocumentInfoPreservingUnknowns({
      draft: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        documentStatus: "Published" as unknown as PdiProjectDocumentInfo["documentStatus"],
      },
    });
    expect(res.ok).toBe(false);
    expect((res as { code?: string }).code).toBe("INVALID_DOCUMENT_STATUS");
  });

  it("R32-27 — rejette un acteur avec société ou rôle renseignés mais nom affiché vide", () => {
    const res = mergeDocumentInfoPreservingUnknowns({
      draft: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        checker: { displayNameSnapshot: "   ", companySnapshot: "Acme" },
      },
    });
    expect(res.ok).toBe(false);
  });

  it("R32-28 — ajout de révision via addRevisionViaDocumentModel (appendDocumentRevision) met à jour currentRevision et conserve l'historique", () => {
    const base: PdiProjectDocumentInfo = {
      schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
      currentRevision: "A",
      revisions: [
        {
          revisionId: "rev-a",
          revisionNumber: "A",
          date: "2026-01-10",
          author: { displayNameSnapshot: "Ali" },
          description: "Initial",
          status: "Draft",
        },
      ],
    };
    const res = addRevisionViaDocumentModel({
      current: base,
      revisionId: "rev-b",
      revisionNumber: "B",
      date: "2026-02-15",
      author: { displayNameSnapshot: "Nadia", companySnapshot: "PDI" },
      description: "Mise à jour PN",
      status: "In Review",
      notes: "Revue procédé",
      updateCurrentRevision: true,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.documentInfo.revisions?.length).toBe(2);
      expect(res.documentInfo.currentRevision).toBe("B");
      expect(res.addedRevision.revisionId).toBe("rev-b");
    }
  });

  it("R32-29 — ajout de révision refuse un revisionId dupliqué et conserve l'historique intact", () => {
    const base: PdiProjectDocumentInfo = {
      schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
      revisions: [
        {
          revisionId: "rev-dup",
          revisionNumber: "0",
          date: "2026-01-01",
          author: { displayNameSnapshot: "Ali" },
          description: "Orig",
          status: "Draft",
        },
      ],
    };
    const res = addRevisionViaDocumentModel({
      current: base,
      revisionId: "rev-dup",
      revisionNumber: "1",
      date: "2026-02-01",
      author: { displayNameSnapshot: "Nadia" },
      description: "Dup",
      status: "Draft",
    });
    expect(res.ok).toBe(false);
    expect((res as { code?: string }).code).toBe("DUPLICATE_REVISION_ID");
  });

  it("R32-30 — ajout de révision refuse date invalide et auteur manquant", () => {
    const badDate = addRevisionViaDocumentModel({
      current: undefined,
      revisionId: "r1",
      revisionNumber: "A",
      date: "2026-02-30",
      author: { displayNameSnapshot: "Ali" },
      description: "Test",
      status: "Draft",
    });
    expect(badDate.ok).toBe(false);

    const badAuthor = addRevisionViaDocumentModel({
      current: undefined,
      revisionId: "r2",
      revisionNumber: "A",
      date: "2026-02-10",
      author: { displayNameSnapshot: "   " },
      description: "Test",
      status: "Draft",
    });
    expect(badAuthor.ok).toBe(false);
  });

  it("R32-31 — détection dirty ignore lastModifiedAt et détecte toute vraie modification", () => {
    const a: PdiProjectDocumentInfo = {
      schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
      projectReference: "REF-1",
      lastModifiedAt: "2026-01-01T00:00:00.000Z",
    };
    const b: PdiProjectDocumentInfo = {
      schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
      projectReference: "REF-1",
      lastModifiedAt: "2026-12-31T00:00:00.000Z",
    };
    expect(hasDocumentInfoChanged(a, b)).toBe(false);
    expect(hasDocumentInfoChanged(a, { ...b, projectReference: "REF-2" })).toBe(true);
    expect(hasDocumentInfoChanged(a, { ...b, author: { displayNameSnapshot: "   " } })).toBe(false);
  });

  it("R32-32 — échec d'écriture (quota dépassé) sur projet inactif exécute rollback complet", () => {
    const snapA = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-a" }));
    const keysA = persistSnapshot(UID_A, "proj-a", snapA);
    const originalRaw = storage.getItem(keysA.current);

    storage.failAllSetsWithQuota = true;
    const res = saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-a",
      activeProjectId: "proj-b",
      draftDocumentInfo: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        projectReference: "SHOULD-FAIL",
      },
    });
    storage.failAllSetsWithQuota = false;

    expect(res.ok).toBe(false);
    expect((res as { isQuotaError?: boolean }).isQuotaError).toBe(true);
    expect(storage.getItem(keysA.current)).toBe(originalRaw);
  });

  it("R32-33 — échec lors de l'écriture de .current restaure .current et .previous", () => {
    const snapA = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-a" }));
    const keysA = persistSnapshot(UID_A, "proj-a", snapA);
    const prevValue = JSON.stringify({ marker: "old-backup" });
    storage.setItem(keysA.previous, prevValue);
    const originalCurrent = storage.getItem(keysA.current);

    storage.failNextSetFor = new RegExp(keysA.current.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const res = saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-a",
      activeProjectId: "proj-b",
      draftDocumentInfo: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        projectReference: "FAIL-CURRENT",
      },
    });

    expect(res.ok).toBe(false);
    expect(storage.getItem(keysA.current)).toBe(originalCurrent);
    expect(storage.getItem(keysA.previous)).toBe(prevValue);
  });

  it("R32-34 — divergence à la relecture post-écriture déclenche rollback immédiat", () => {
    const snapA = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-a" }));
    const keysA = persistSnapshot(UID_A, "proj-a", snapA);
    const originalCurrent = storage.getItem(keysA.current);

    storage.corruptReadBackFor = new RegExp(keysA.current.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const res = saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-a",
      activeProjectId: "proj-b",
      draftDocumentInfo: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        projectReference: "CORRUPT-READBACK",
      },
    });
    storage.corruptReadBackFor = null;

    expect(res.ok).toBe(false);
    expect(storage.getItem(keysA.current)).toBe(originalCurrent);
  });

  it("R32-35 — échec de sauvegarde sur le projet ACTIF restaure documentInfoRef en mémoire", () => {
    const snap = buildProjectFileV474FromState(
      makeMinimalState({
        projectId: "proj-act",
        documentInfo: {
          schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
          projectReference: "INITIAL-REF",
        },
      })
    );
    persistSnapshot(UID_A, "proj-act", snap);
    const controller = createFakeActiveController({
      storage,
      ownerUid: UID_A,
      projectId: "proj-act",
      initialSnapshot: snap,
    });

    storage.failAllSetsWithQuota = true;
    const res = saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-act",
      activeProjectId: "proj-act",
      activeController: controller,
      draftDocumentInfo: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        projectReference: "FAILED-REF",
      },
    });
    storage.failAllSetsWithQuota = false;

    expect(res.ok).toBe(false);
    expect(controller.getLiveSnapshot().project.documentInfo?.projectReference).toBe("INITIAL-REF");
  });

  it("R32-36 — projet inactif sans sauvegarde locale retourne PROJECT_SNAPSHOT_NOT_FOUND sans créer de snapshot fantôme", () => {
    const readRes = readProjectDocumentInfoSnapshot({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-missing",
      activeProjectId: "proj-active",
    });
    expect(readRes.ok).toBe(false);
    expect((readRes as { code?: string }).code).toBe("PROJECT_SNAPSHOT_NOT_FOUND");
    expect(storage.length).toBe(0);
  });

  it("R32-37 — JSON corrompu sur un onglet inactif est refusé proprement sans écrasement", () => {
    const keys = buildIsometricAutosaveKeys(UID_A, "proj-bad");
    storage.setItem(keys.current, "{broken json");
    const readRes = readProjectDocumentInfoSnapshot({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-bad",
      activeProjectId: "proj-active",
    });
    expect(readRes.ok).toBe(false);
    expect((readRes as { code?: string }).code).toBe("CORRUPT_PROJECT_SNAPSHOT");
    expect(storage.getItem(keys.current)).toBe("{broken json");
  });

  it("R32-38 — modification de documentInfo sur un Demo ne casse pas la déduplication FIX-02 R2", () => {
    const first = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "poste" },
      effectiveUid: UID_A,
    });

    const orch1 = orchestrateMultiProjectPreparedProject({
      payload: {
        ...first.prepared,
        flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }),
      },
      ownerUid: UID_A,
      workspaceTabs: [] as PdiWorkspaceTab[],
      activeTabId: "",
      activeProjectId: "",
      storage,
    });
    expect(orch1.ok).toBe(true);
    const openedProjectId = orch1.targetProjectId!;

    // Edit documentInfo on the opened demo tab as inactive
    const saveDoc = saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_A,
      targetProjectId: openedProjectId,
      activeProjectId: "some-other-active",
      draftDocumentInfo: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        projectReference: "DEMO-DOC-EDITED",
        notes: "Notes ajoutées",
      },
    });
    expect(saveDoc.ok).toBe(true);

    const second = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "poste" },
      effectiveUid: UID_A,
    });
    const orch2 = orchestrateMultiProjectPreparedProject({
      payload: {
        ...second.prepared,
        flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }),
      },
      ownerUid: UID_A,
      workspaceTabs: orch1.nextTabs,
      activeTabId: orch1.nextActiveTabId,
      activeProjectId: openedProjectId,
      storage,
    });
    expect(orch2.ok).toBe(true);
    expect(orch2.action).toBe("reactivated_existing_tab");
    expect(orch2.nextTabs).toHaveLength(orch1.nextTabs.length);
    expect(orch2.targetProjectId).toBe(openedProjectId);
  });

  it("R32-39 — sauvegarde documentaire d'un projet actif refusée si le contrôleur ne correspond pas à l'ownerUid ou au projectId", () => {
    const snap = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-act" }));
    const controller = createFakeActiveController({
      storage,
      ownerUid: UID_A,
      projectId: "proj-act",
      initialSnapshot: snap,
    });
    const wrongOwner = saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_B,
      targetProjectId: "proj-act",
      activeProjectId: "proj-act",
      activeController: controller,
      draftDocumentInfo: { schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION, projectReference: "X" },
    });
    expect(wrongOwner.ok).toBe(false);
    expect((wrongOwner as { code?: string }).code).toBe("ACTIVE_CONTROLLER_UNAVAILABLE");
  });

  it("R32-40 — sauvegarde puis relecture (round-trip) après migration conserve l'intégralité du documentInfo validé", () => {
    const snap = buildProjectFileV474FromState(makeMinimalState({ projectId: "proj-rt" }));
    const keys = persistSnapshot(UID_A, "proj-rt", snap);
    const saveRes = saveProjectDocumentInfoAtomically({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-rt",
      activeProjectId: "proj-other",
      draftDocumentInfo: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        projectReference: "PRJ-RT-2026",
        projectName: "Round Trip Project",
        description: "Test complet",
        projectType: "Hydrogène",
        clientName: "Direction",
        clientCompany: "ACME",
        siteName: "Site Sud",
        siteLocation: "Algérie",
        author: { displayNameSnapshot: "Auteur 1", companySnapshot: "BE", roleLabel: "Lead" },
        checker: { displayNameSnapshot: "Vérif 1" },
        approver: { displayNameSnapshot: "Approb 1" },
        projectManager: { displayNameSnapshot: "PM 1", userId: ACTOR_UUID },
        documentStatus: "Approved",
        currentRevision: "0",
        notes: "Notes finales",
        revisions: [
          {
            revisionId: "rev-0",
            revisionNumber: "0",
            date: "2026-12-31",
            author: { displayNameSnapshot: "Auteur 1" },
            description: "Bon pour étude",
            status: "Approved",
          },
        ],
      },
      nowIso: "2026-12-31T20:00:00.000Z",
    });
    expect(saveRes.ok).toBe(true);

    const readBack = readProjectDocumentInfoSnapshot({
      storage,
      ownerUid: UID_A,
      targetProjectId: "proj-rt",
      activeProjectId: "proj-other",
    });
    expect(readBack.ok).toBe(true);
    if (readBack.ok) {
      expect(readBack.hasExistingDocumentInfo).toBe(true);
      expect(readBack.documentInfo.projectReference).toBe("PRJ-RT-2026");
      expect(readBack.documentInfo.projectManager?.userId).toBe(ACTOR_UUID);
      expect(readBack.documentInfo.documentStatus).toBe("Approved");
      expect(readBack.documentInfo.revisions?.length).toBe(1);
    }

    const migrated = migrateProjectFileV474(JSON.parse(storage.getItem(keys.current)!), UID_A);
    expect(validateProjectDocumentInfo(migrated.project.documentInfo).ok).toBe(true);
  });
});
