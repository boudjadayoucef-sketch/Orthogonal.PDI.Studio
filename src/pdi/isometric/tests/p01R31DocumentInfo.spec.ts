/**
 * ORTHOGONAL PD&I STUDIO — LOT P0-1 R3.1
 * MODÈLE DOCUMENTAIRE DU PROJET (`project.documentInfo`)
 * Suite de tests ciblés : R31-01 à R31-18
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_CAD2D_LAYERS,
  DEFAULT_ENVELOPE_3D,
  DEFAULT_ISO_VIEWPORT,
  DEFAULT_WORKSPACE_VISUAL_STYLE,
  PDI_DOCUMENT_INFO_MAX_LENGTHS,
  appendDocumentRevision,
  buildProjectFileV474FromState,
  buildValidatedDemoProjectImport,
  cloneProjectSetup,
  computeCanonicalModelFingerprint,
  computeProjectPersistenceFingerprint,
  createInitialProjectDocumentInfo,
  flushProjectSnapshotToStorage,
  hydrateEditorStateFromSnapshot,
  isValidActorUserId,
  isValidDocumentIsoDate,
  migrateProjectFileV474,
  normalizeActorRef,
  normalizeDocumentStatus,
  normalizeProjectDocumentInfo,
  validateAndPrepareJsonProjectImport,
  validateProjectDocumentInfo,
  type IsoPersistableEditorState,
} from "../engine/IsometrieModuleV48d";
import {
  PDI_DOCUMENT_INFO_SCHEMA_VERSION,
  PDI_DOCUMENT_STATUSES,
  type IsoProjectFileV474,
  type IsoSegment,
  type PipingLine,
  type PdiProjectDocumentInfo,
} from "../types/isoGraphTypes";
import { PDI_DEFAULT_PROJECT_SETUP } from "../engine/pdiTagging";
import { makeNode } from "../core/IsoTopologyGraph";
import { buildIsometricAutosaveKeys } from "../state/isometricIdentityMigration";
import {
  orchestrateMultiProjectPreparedProject,
  type PdiWorkspaceTab,
} from "../../app/PdiUnifiedApp";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

const UID_A = "11111111-1111-4111-8111-111111111111";
const UID_B = "22222222-2222-4222-8222-222222222222";
const UID_CHECKER = "33333333-3333-4333-8333-333333333333";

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
    projectId: "proj_r31_a",
    ownerUid: UID_A,
    projectName: "Collecteur Principal A",
    wilaya: "Zone Industrielle Nord",
    pressDesign: 40,
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-01T08:00:00.000Z",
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
    cad2dLayers: DEFAULT_CAD2D_LAYERS.map((l) => ({ ...l })),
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

describe("P0-1 R3.1 — Modèle documentaire du projet (project.documentInfo)", () => {
  let memoryStorage: MemoryStorage;
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    memoryStorage = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it("R31-01 — Création d'un projet sans documentInfo", () => {
    const snap = buildProjectFileV474FromState(makeMinimalState());
    expect(snap.project.documentInfo).toBeUndefined();
    expect(snap.project.id).toBe("proj_r31_a");
    expect(snap.project.ownerUid).toBe(UID_A);
    expect(snap.model.segments).toHaveLength(1);
  });

  it("R31-02 — Initialisation non destructive d'un projet historique sans documentInfo", () => {
    const legacySnap = buildProjectFileV474FromState(makeMinimalState());
    const migrated = migrateProjectFileV474(JSON.parse(JSON.stringify(legacySnap)), UID_A);
    expect(migrated.project.documentInfo).toBeUndefined();

    const initialDocInfo = createInitialProjectDocumentInfo({
      projectName: migrated.project.name,
      siteName: migrated.project.wilaya,
      createdAt: migrated.project.createdAt,
      documentStatus: "Draft",
      currentRevision: "0",
    });

    expect(initialDocInfo.schemaVersion).toBe(PDI_DOCUMENT_INFO_SCHEMA_VERSION);
    expect(initialDocInfo.projectName).toBe(migrated.project.name);
    expect(initialDocInfo.documentStatus).toBe("Draft");
    expect(initialDocInfo.revisions).toEqual([]);
    // project.id n'est jamais dupliqué dans documentInfo
    expect("id" in initialDocInfo).toBe(false);
    // Le modèle métier migré reste intact
    expect(migrated.model.segments).toHaveLength(1);
    expect(migrated.model.nodes).toHaveLength(2);
  });

  it("R31-03 — Normalisation des champs partiels et bornes de longueur", () => {
    const longDesc = "A".repeat(PDI_DOCUMENT_INFO_MAX_LENGTHS.description + 250);
    const normalized = normalizeProjectDocumentInfo({
      projectReference: "  PRJ-2026-042  ",
      clientCompany: "   ",
      description: longDesc,
      id: "should-not-be-copied",
      siteName: "Station H2",
    });

    expect(normalized).toBeDefined();
    expect(normalized?.schemaVersion).toBe(PDI_DOCUMENT_INFO_SCHEMA_VERSION);
    expect(normalized?.projectReference).toBe("PRJ-2026-042");
    expect(normalized?.clientCompany).toBeUndefined();
    expect(normalized?.description?.length).toBe(PDI_DOCUMENT_INFO_MAX_LENGTHS.description);
    expect(normalized?.siteName).toBe("Station H2");
    expect(normalized?.id).toBeUndefined();

    const validation = validateProjectDocumentInfo({ description: longDesc });
    expect(validation.ok).toBe(false);
    expect(validation.errors.some((e) => e.code === "MAX_LENGTH_EXCEEDED")).toBe(true);
  });

  it("R31-04 — Compatibilité des anciennes responsabilités stockées sous forme de chaînes", () => {
    const doc = normalizeProjectDocumentInfo({
      author: "  Amine Benali  ",
      checker: "Nadia K.",
      approver: "Direction Ingénierie",
      projectManager: "Karim Mansouri",
    });

    expect(doc?.author).toEqual({ displayNameSnapshot: "Amine Benali" });
    expect(doc?.checker).toEqual({ displayNameSnapshot: "Nadia K." });
    expect(doc?.approver).toEqual({ displayNameSnapshot: "Direction Ingénierie" });
    expect(doc?.projectManager).toEqual({ displayNameSnapshot: "Karim Mansouri" });
  });

  it("R31-05 — Conservation des userId UUID valides sur PdiActorRef", () => {
    const actor = normalizeActorRef({
      userId: UID_CHECKER,
      displayNameSnapshot: "Nadia K.",
      companySnapshot: "Orthogonal Eng",
      roleLabel: "Ingénieure Vérificatrice",
    });

    expect(actor).toEqual({
      userId: UID_CHECKER,
      displayNameSnapshot: "Nadia K.",
      companySnapshot: "Orthogonal Eng",
      roleLabel: "Ingénieure Vérificatrice",
    });
    expect(isValidActorUserId(UID_CHECKER)).toBe(true);
  });

  it("R31-06 — Aucun userId inventé depuis un displayName ou une valeur non-UUID", () => {
    const fromString = normalizeActorRef("Youcef Boudjada");
    expect(fromString).toEqual({ displayNameSnapshot: "Youcef Boudjada" });
    expect(fromString?.userId).toBeUndefined();

    const fromBadId = normalizeActorRef({
      userId: "user@example.com",
      displayNameSnapshot: "Amine",
    });
    expect(fromBadId?.userId).toBeUndefined();

    const validation = validateProjectDocumentInfo({
      author: {
        userId: "not-a-uuid",
        displayNameSnapshot: "Amine",
      },
    });
    expect(validation.ok).toBe(false);
    expect(validation.errors.some((e) => e.code === "INVALID_ACTOR_USER_ID")).toBe(true);
  });

  it("R31-07 — Validation stricte des statuts documentaires", () => {
    for (const status of PDI_DOCUMENT_STATUSES) {
      expect(normalizeDocumentStatus(status)).toBe(status);
      const res = validateProjectDocumentInfo({ documentStatus: status });
      expect(res.ok).toBe(true);
    }

    expect(normalizeDocumentStatus("Validated")).toBeUndefined();
    expect(normalizeDocumentStatus("signed_legally")).toBeUndefined();
    const invalidRes = validateProjectDocumentInfo({ documentStatus: "Signed" });
    expect(invalidRes.ok).toBe(false);
    expect(invalidRes.errors.some((e) => e.code === "INVALID_DOCUMENT_STATUS")).toBe(true);
    expect(invalidRes.normalized?.documentStatus).toBeUndefined();
  });

  it("R31-08 — Validation stricte des dates ISO (rejet des dates impossibles)", () => {
    expect(isValidDocumentIsoDate("2026-12-31")).toBe(true);
    expect(isValidDocumentIsoDate("2026-12-31T10:15:30.000Z")).toBe(true);
    expect(isValidDocumentIsoDate("2026-12-31T10:15:30+01:00")).toBe(true);
    expect(isValidDocumentIsoDate("2026-02-30")).toBe(false);
    expect(isValidDocumentIsoDate("2026-13-01")).toBe(false);
    expect(isValidDocumentIsoDate("31/12/2026")).toBe(false);
    expect(isValidDocumentIsoDate("demain")).toBe(false);

    const res = validateProjectDocumentInfo({
      createdAt: "2026-02-30",
      lastModifiedAt: "not-a-date",
    });
    expect(res.ok).toBe(false);
    expect(res.errors.filter((e) => e.code === "INVALID_ISO_DATE")).toHaveLength(2);
    expect(res.normalized?.createdAt).toBeUndefined();
    expect(res.normalized?.lastModifiedAt).toBeUndefined();
  });

  it("R31-09 — Ajout et conservation non destructive des révisions", () => {
    const initial = createInitialProjectDocumentInfo({
      projectName: "Ligne H2",
      currentRevision: "0",
      documentStatus: "Draft",
    });

    const add1 = appendDocumentRevision(
      initial,
      {
        revisionId: "rev-000",
        revisionNumber: "0",
        date: "2026-12-10",
        author: { userId: UID_A, displayNameSnapshot: "Auteur Initial" },
        description: "Émission initiale",
        status: "Draft",
      },
      { lastModifiedAt: "2026-12-10T09:00:00.000Z" }
    );
    expect(add1.ok).toBe(true);
    if (!add1.ok) return;

    const add2 = appendDocumentRevision(
      add1.documentInfo,
      {
        revisionId: "rev-001",
        revisionNumber: "A",
        date: "2026-12-12",
        author: "Relecteur Externe",
        description: "Mise à jour pour revue",
        status: "In Review",
        notes: "Vérifier supports MSS SP-58",
      },
      { lastModifiedAt: "2026-12-12T15:00:00.000Z" }
    );
    expect(add2.ok).toBe(true);
    if (!add2.ok) return;

    // L'ancien objet n'a pas été muté
    expect(initial.revisions).toHaveLength(0);
    expect(add1.documentInfo.revisions).toHaveLength(1);
    expect(add2.documentInfo.revisions).toHaveLength(2);
    expect(add2.documentInfo.currentRevision).toBe("A");
    expect(add2.documentInfo.revisions?.[0].revisionId).toBe("rev-000");
    expect(add2.documentInfo.revisions?.[1].author).toEqual({
      displayNameSnapshot: "Relecteur Externe",
    });
  });

  it("R31-10 — Rejet contrôlé à l'ajout et déduplication déterministe à la normalisation des revisionId dupliqués", () => {
    const rev = {
      revisionId: "rev-dup",
      revisionNumber: "0",
      date: "2026-12-10",
      author: { displayNameSnapshot: "Auteur" },
      description: "Première entrée",
      status: "Draft" as const,
    };

    const add1 = appendDocumentRevision(undefined, rev);
    expect(add1.ok).toBe(true);
    if (!add1.ok) return;

    const addDup = appendDocumentRevision(add1.documentInfo, {
      ...rev,
      revisionNumber: "1",
      description: "Tentative doublon",
    });
    expect(addDup.ok).toBe(false);
    if (addDup.ok === false) {
      expect(addDup.code).toBe("DUPLICATE_REVISION_ID");
    }

    const validation = validateProjectDocumentInfo({
      revisions: [rev, { ...rev, revisionNumber: "1" }],
    });
    expect(validation.ok).toBe(false);
    expect(validation.errors.some((e) => e.code === "DUPLICATE_REVISION_ID")).toBe(true);
    const ids = validation.normalized?.revisions?.map((r) => r.revisionId) ?? [];
    expect(new Set(ids).size).toBe(2);
    expect(ids[0]).toBe("rev-dup");
    expect(ids[1]).toBe("rev-dup__dup_2");
  });

  it("R31-11 — Préservation des champs inconnus non sensibles", () => {
    const rawDoc: Record<string, unknown> = {
      schemaVersion: "1.0.0",
      projectReference: "REF-01",
      customClientTag: "EPC-LOT-7",
      futureMeta: { discipline: "PIPING", lotNumber: 4 },
      revisions: [
        {
          revisionId: "r1",
          revisionNumber: "0",
          date: "2026-12-01",
          author: "Ingénieur",
          description: "Test",
          status: "Draft",
          customRevisionTag: "TR-009",
        },
      ],
    };

    const snap = buildProjectFileV474FromState(
      makeMinimalState({ documentInfo: rawDoc as PdiProjectDocumentInfo })
    );
    const migrated = migrateProjectFileV474(JSON.parse(JSON.stringify(snap)), UID_A);

    expect(migrated.project.documentInfo?.customClientTag).toBe("EPC-LOT-7");
    expect(migrated.project.documentInfo?.futureMeta).toEqual({
      discipline: "PIPING",
      lotNumber: 4,
    });
    expect(migrated.project.documentInfo?.revisions?.[0].customRevisionTag).toBe("TR-009");
  });

  it("R31-12 — Isolation stricte entre deux projets distincts", () => {
    const docA = createInitialProjectDocumentInfo({
      projectName: "Projet A",
      author: { userId: UID_A, displayNameSnapshot: "Auteur A" },
    });
    const docB = createInitialProjectDocumentInfo({
      projectName: "Projet B",
      author: { userId: UID_B, displayNameSnapshot: "Auteur B" },
    });

    const snapA = buildProjectFileV474FromState(
      makeMinimalState({ projectId: "proj_a", ownerUid: UID_A, documentInfo: docA })
    );
    const snapB = buildProjectFileV474FromState(
      makeMinimalState({ projectId: "proj_b", ownerUid: UID_B, documentInfo: docB })
    );

    // Muter la source ne mute aucun snapshot
    docA.projectName = "MUTÉ";
    expect(snapA.project.documentInfo?.projectName).toBe("Projet A");
    expect(snapB.project.documentInfo?.projectName).toBe("Projet B");

    const keysA = buildIsometricAutosaveKeys(UID_A, "proj_a");
    const keysB = buildIsometricAutosaveKeys(UID_B, "proj_b");
    expect(
      flushProjectSnapshotToStorage({
        storage: memoryStorage,
        snapshot: snapA,
        expectedUserUid: UID_A,
        activeProjectKey: "proj_a",
        engineProjectIdRef: "proj_a",
        currentKey: keysA.current,
        previousKey: keysA.previous,
      }).ok
    ).toBe(true);
    expect(
      flushProjectSnapshotToStorage({
        storage: memoryStorage,
        snapshot: snapB,
        expectedUserUid: UID_B,
        activeProjectKey: "proj_b",
        engineProjectIdRef: "proj_b",
        currentKey: keysB.current,
        previousKey: keysB.previous,
      }).ok
    ).toBe(true);

    const reloadedA = migrateProjectFileV474(JSON.parse(memoryStorage.getItem(keysA.current)!), UID_A);
    const reloadedB = migrateProjectFileV474(JSON.parse(memoryStorage.getItem(keysB.current)!), UID_B);
    expect(reloadedA.project.documentInfo?.author?.userId).toBe(UID_A);
    expect(reloadedB.project.documentInfo?.author?.userId).toBe(UID_B);
  });

  it("R31-13 — Aucune modification de demoOrigin lors de l'ajout ou normalisation de documentInfo", () => {
    const demoImport = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "poste" },
      effectiveUid: UID_A,
    });
    const originalDemoOrigin = { ...demoImport.prepared.snapshot.project.demoOrigin! };

    const withDocInfo: IsoProjectFileV474 = {
      ...demoImport.prepared.snapshot,
      project: {
        ...demoImport.prepared.snapshot.project,
        documentInfo: createInitialProjectDocumentInfo({
          projectName: "Poste Gaz — Édition documentaire",
          author: "Chef Projet",
          documentStatus: "In Review",
        }),
      },
    };

    const migrated = migrateProjectFileV474(JSON.parse(JSON.stringify(withDocInfo)), UID_A);
    expect(migrated.project.demoOrigin).toEqual(originalDemoOrigin);
    expect(migrated.project.documentInfo?.documentStatus).toBe("In Review");
  });

  it("R31-14 — Aucun impact de documentInfo sur computeCanonicalModelFingerprint (mais pris en compte dans persistenceFingerprint)", () => {
    const baseState = makeMinimalState();
    const base = buildProjectFileV474FromState(baseState);
    const withDoc = buildProjectFileV474FromState({
      ...baseState,
      documentInfo: {
        schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
        projectReference: "DOC-REF-99",
        description: "Modification purement documentaire",
        documentStatus: "Approved",
        currentRevision: "B",
        author: { userId: UID_A, displayNameSnapshot: "Ingénieur A" },
      },
    });

    expect(computeCanonicalModelFingerprint(withDoc)).toBe(computeCanonicalModelFingerprint(base));
    expect(computeProjectPersistenceFingerprint(withDoc)).not.toBe(
      computeProjectPersistenceFingerprint(base)
    );
  });

  it("R31-15 — Aucun impact de documentInfo sur la déduplication multi-onglets des démos", () => {
    const demo1 = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "poste" },
      effectiveUid: UID_A,
    });

    const firstOpen = orchestrateMultiProjectPreparedProject({
      payload: {
        ...demo1.prepared,
        flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }),
      },
      ownerUid: UID_A,
      workspaceTabs: [] as PdiWorkspaceTab[],
      activeTabId: "",
      activeProjectId: "",
      storage: memoryStorage,
    });
    expect(firstOpen.ok).toBe(true);
    const openedProjectId = firstOpen.targetProjectId!;

    // On enrichit documentInfo sur le snapshot persisté du premier onglet démo
    const keys = buildIsometricAutosaveKeys(UID_A, openedProjectId);
    const stored = migrateProjectFileV474(JSON.parse(memoryStorage.getItem(keys.current)!), UID_A);
    stored.project.documentInfo = createInitialProjectDocumentInfo({
      projectName: "Poste Modifié Doc",
      author: "Ingénieur",
      documentStatus: "In Review",
    });
    expect(
      flushProjectSnapshotToStorage({
        storage: memoryStorage,
        snapshot: stored,
        expectedUserUid: UID_A,
        activeProjectKey: openedProjectId,
        engineProjectIdRef: openedProjectId,
        currentKey: keys.current,
        previousKey: keys.previous,
      }).ok
    ).toBe(true);

    // Réouvrir le même Demo doit réactiver l'onglet existant sans créer de doublon
    const demo2 = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "poste" },
      effectiveUid: UID_A,
    });
    const secondOpen = orchestrateMultiProjectPreparedProject({
      payload: {
        ...demo2.prepared,
        flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }),
      },
      ownerUid: UID_A,
      workspaceTabs: firstOpen.nextTabs,
      activeTabId: firstOpen.nextActiveTabId,
      activeProjectId: openedProjectId,
      storage: memoryStorage,
    });

    expect(secondOpen.ok).toBe(true);
    expect(secondOpen.action).toBe("reactivated_existing_tab");
    expect(secondOpen.nextTabs).toHaveLength(firstOpen.nextTabs.length);
    expect(secondOpen.targetProjectId).toBe(openedProjectId);

    const stillStored = migrateProjectFileV474(
      JSON.parse(memoryStorage.getItem(keys.current)!),
      UID_A
    );
    expect(stillStored.project.documentInfo?.projectName).toBe("Poste Modifié Doc");
  });

  it("R31-16 — Import / export JSON avec documentInfo préservé et hydraté", () => {
    const docInfo: PdiProjectDocumentInfo = {
      schemaVersion: PDI_DOCUMENT_INFO_SCHEMA_VERSION,
      projectReference: "ISO-2026-777",
      projectName: "Ligne Gaz HP",
      description: "Transport haute pression",
      projectType: "Oil & Gas",
      clientName: "Direction Travaux",
      clientCompany: "ACME Energy",
      siteName: "Site Sud",
      siteLocation: "Parcelle B12",
      author: {
        userId: UID_A,
        displayNameSnapshot: "Ingénieur A",
        companySnapshot: "Orthogonal Eng",
        roleLabel: "Projeteur Tuyauterie",
      },
      checker: { displayNameSnapshot: "Vérificateur B" },
      documentStatus: "Approved",
      currentRevision: "1",
      createdAt: "2026-12-01T10:00:00.000Z",
      lastModifiedAt: "2026-12-20T14:30:00.000Z",
      notes: "Statut déclaratif interne uniquement.",
      revisions: [
        {
          revisionId: "rev-init",
          revisionNumber: "0",
          date: "2026-12-01",
          author: { userId: UID_A, displayNameSnapshot: "Ingénieur A" },
          description: "Création",
          status: "Draft",
        },
        {
          revisionId: "rev-1",
          revisionNumber: "1",
          date: "2026-12-20",
          author: { userId: UID_CHECKER, displayNameSnapshot: "Vérificateur B" },
          description: "Revue terminée",
          status: "Approved",
        },
      ],
    };

    const exported = buildProjectFileV474FromState(makeMinimalState({ documentInfo: docInfo }));
    const rawJson = JSON.stringify(exported, null, 2);

    const prepared = validateAndPrepareJsonProjectImport({
      rawContent: rawJson,
      fileName: "ligne_gaz_hp.json",
      effectiveUid: UID_A,
    });
    expect(prepared.snapshot.project.documentInfo).toEqual(docInfo);

    const hydrated = hydrateEditorStateFromSnapshot(prepared.snapshot, { ownerUid: UID_A });
    expect(hydrated.editorState.documentInfo).toEqual(docInfo);
  });

  it("R31-17 — Compatibilité des anciens snapshots v4.7.4 sans documentInfo", () => {
    const legacyRaw = buildProjectFileV474FromState(makeMinimalState());
    delete (legacyRaw.project as Record<string, unknown>).documentInfo;
    delete (legacyRaw.project as Record<string, unknown>).demoOrigin;

    const prepared = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(legacyRaw),
      fileName: "legacy.json",
      effectiveUid: UID_A,
    });
    expect(prepared.snapshot.project.documentInfo).toBeUndefined();
    expect(prepared.snapshot.project.name).toBe("Collecteur Principal A");

    const hydrated = hydrateEditorStateFromSnapshot(prepared.snapshot, { ownerUid: UID_A });
    expect(hydrated.restored.documentInfo).toBeNull();
    expect(hydrated.editorState.documentInfo).toBeUndefined();
  });

  it("R31-18 — Rejet et suppression des données sensibles de profil et du rôle système super_admin", () => {
    const polluted: Record<string, unknown> = {
      schemaVersion: "1.0.0",
      projectReference: "PRJ-SAFE",
      email: "private@example.com",
      phone: "+33600000000",
      jwt: "eyJhbGciOiJIUzI1NiJ9.fake.sig",
      firebase_uid: "fb_legacy_123",
      payment_gateway: "paddle",
      billingInfo: { cardLast4: "4242" },
      login_count: 99,
      projects_count: 12,
      storage_used_kb: 50000,
      isSuperAdmin: true,
      author: {
        userId: UID_A,
        displayNameSnapshot: "Ingénieur",
        email: "author@example.com",
        phone: "0612345678",
        token: "secret-token",
        roleLabel: "super_admin",
      },
      revisions: [
        {
          revisionId: "r-sec",
          revisionNumber: "0",
          date: "2026-12-15",
          author: {
            displayNameSnapshot: "Ingénieur",
            firebaseUid: "fb_999",
          },
          description: "Test sécurité",
          status: "Draft",
          accessToken: "should-strip",
        },
      ],
    };

    const validation = validateProjectDocumentInfo(polluted);
    expect(validation.ok).toBe(false);
    expect(validation.errors.some((e) => e.code === "FORBIDDEN_SENSITIVE_FIELD")).toBe(true);
    expect(validation.errors.some((e) => e.code === "FORBIDDEN_SYSTEM_ROLE")).toBe(true);

    const cleaned = validation.normalized!;
    expect(cleaned.projectReference).toBe("PRJ-SAFE");
    expect("email" in cleaned).toBe(false);
    expect("phone" in cleaned).toBe(false);
    expect("jwt" in cleaned).toBe(false);
    expect("firebase_uid" in cleaned).toBe(false);
    expect("payment_gateway" in cleaned).toBe(false);
    expect("billingInfo" in cleaned).toBe(false);
    expect("login_count" in cleaned).toBe(false);
    expect("projects_count" in cleaned).toBe(false);
    expect("storage_used_kb" in cleaned).toBe(false);
    expect("isSuperAdmin" in cleaned).toBe(false);
    expect("email" in (cleaned.author as object)).toBe(false);
    expect("phone" in (cleaned.author as object)).toBe(false);
    expect("token" in (cleaned.author as object)).toBe(false);
    expect(cleaned.author?.roleLabel).toBeUndefined();
    expect("accessToken" in (cleaned.revisions?.[0] as object)).toBe(false);
    expect("firebaseUid" in (cleaned.revisions?.[0].author as object)).toBe(false);
  });
});
