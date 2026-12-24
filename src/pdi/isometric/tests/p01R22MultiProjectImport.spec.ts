/**
 * ORTHOGONAL PD&I STUDIO — LOT P0-1 R2.2
 * IMPORT JSON MULTI-PROJECT TABS — SUITE DE TESTS OBLIGATOIRES (MP01 à MP12 + non-régression R1 / R2.1)
 *
 * Vérifie :
 * - MP01 : Import JSON B alors que A est actif -> nouvel onglet B, A conservé.
 * - MP02 : Intégrité stricte du projet A après import de B (.current, .previous, projectSetup, CAD 2D, ISO, locked, supports, weldOverrides).
 * - MP03 : Réimport identique de B (y compris après normalisation/autosave) -> réactivation sans doublon.
 * - MP04 : Réimport du même project.id avec contenu divergent -> copie avec nouvel ID unique, original intact.
 * - MP05 : Import JSON sans project.id ou avec ID invalide/incompatible ("default", "../bad.id", etc.) -> nouvel ID unique.
 * - MP06 : Import JSON invalide / malformé / graphe bloquant -> erreur explicite, zéro mutation, invariant de délégation statique.
 * - MP07 : Échec du flush R2.1 du projet actif A -> ouverture B annulée, zéro écriture B, index et onglets inchangés.
 * - MP08 : Clés autosave strictement distinctes entre A et B et isolation multi-utilisateurs UID_A / UID_B.
 * - MP09 : Bascule B -> A -> B depuis le stockage local (incluant session implicite "default" matérialisée en onglet).
 * - MP10 : Clés projectSetup strictement isolées entre A et B (zéro contamination croisée).
 * - MP11 : Import JSON ancien format compatible (v4.7, model.cad2dEntities, dimension.locked, champs inconnus).
 * - MP12 : Imports multiples consécutifs (C, D, E + réimport identique D + copie divergente C) -> zéro collision ni écrasement.
 * - Non-régression R1 & R2.1 : garde-fous d'identité, flush protégé, projectSetup protégé, fidélité CAD/ISO complète.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CAD2D_LAYERS,
  DEFAULT_ENVELOPE_3D,
  DEFAULT_WORKSPACE_VISUAL_STYLE,
  buildProjectFileV474FromState,
  buildScopedProjectSetupKey,
  cloneProjectSetup,
  computeCanonicalImportContentFingerprint,
  extractEditorStateFromSnapshot,
  flushProjectSnapshotToStorage,
  isValidImportedProjectId,
  migrateProjectFileV474,
  readScopedProjectSetup,
  resolveEngineProjectIdentity,
  validateAndPrepareJsonProjectImport,
  validateAutosaveIdentityGuard,
  writeGuardedScopedProjectSetup,
  writeScopedProjectSetup,
  type IsoPersistableEditorState,
  type SnapshotFlushResult,
} from "../engine/IsometrieModuleV48d";
import { buildIsometricAutosaveKeys } from "../state/isometricIdentityMigration";
import {
  generateUniquePdiProjectId,
  inspectStoredProjectSlot,
  orchestrateMultiProjectJsonImport,
  pdiReadProjectIndex,
  pdiWriteProjectIndex,
  resolveScopedTabsStorageKeys,
  type PdiWorkspaceTab,
} from "../../app/PdiUnifiedApp";
import { makeNode } from "../core/IsoTopologyGraph";
import type {
  Cad2dEntity,
  IsoDimension,
  IsoProjectFileV474,
  IsoSegment,
  PdiProjectSetup,
  PipingLine,
} from "../types/isoGraphTypes";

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
    this.map.set(key, String(value));
  }

  keys(): string[] {
    return Array.from(this.map.keys());
  }
}

const PROD_ENV = { MODE: "production" };
const UID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function makeSetup(overrides: Partial<PdiProjectSetup> = {}): PdiProjectSetup {
  return cloneProjectSetup({
    client: "Sonatrach",
    projectName: "Station Compression",
    projectCode: "PRJ-R22-001",
    ...overrides,
  });
}

function makeLine(id = "LINE-DEFAULT", lineNumber = '4"-NG-101-A1'): PipingLine {
  return {
    id,
    lineNumber,
    service: "GAZ",
    dn: 100,
    nps: '4"',
    material: "ASTM A106 Gr.B",
    pressureClass: "300#",
    schedule: "40",
    designPressure: 40,
    color: "#38BDF8",
  };
}

function makeRect(id: string, length = 3200, width = 1800, offsetX = 0): Cad2dEntity {
  return {
    id,
    type: "rectangle",
    layerId: "axes_tuyauterie",
    points: [
      { x: offsetX, y: 0 },
      { x: offsetX + length, y: 0 },
      { x: offsetX + length, y: width },
      { x: offsetX, y: width },
    ],
    closed: true,
    length,
    width,
    color: "#22D3EE",
    lineWeight: 2,
    visible: true,
    locked: false,
  };
}

function makeLine2d(id: string, x1 = 0, y1 = 0, x2 = 1500, y2 = 0): Cad2dEntity {
  return {
    id,
    type: "line",
    layerId: "axes_tuyauterie",
    points: [
      { x: x1, y: y1 },
      { x: x2, y: y2 },
    ],
    closed: false,
    length: Math.hypot(x2 - x1, y2 - y1),
    color: "#F59E0B",
    lineWeight: 1.5,
    visible: true,
    locked: false,
  };
}

function makeEditorState(overrides: Partial<IsoPersistableEditorState> = {}): IsoPersistableEditorState {
  const n1 = makeNode("N1", 0, 0, 1000);
  const n2 = makeNode("N2", 4000, 0, 1000);
  const seg1: IsoSegment = {
    id: "SEG-1",
    fromNodeId: n1.id,
    toNodeId: n2.id,
    fromPortId: n1.ports?.[1]?.id,
    toPortId: n2.ports?.[0]?.id,
    length: 4000,
    dn: 100,
    pn: "PN40",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    type: "straight",
    lineId: "LINE-DEFAULT",
    fittings: [],
  };
  const dim1: IsoDimension = {
    id: "DIM-1",
    type: "distance",
    a: { kind: "node", nodeId: n1.id },
    b: { kind: "node", nodeId: n2.id },
    unit: "mm",
    label: "4000 mm",
    locked: true,
    offset: { x: 0, y: -250 },
  };
  return {
    projectId: "proj-alpha-01",
    ownerUid: UID_A,
    projectName: "Projet Alpha",
    wilaya: "Alger",
    pressDesign: 42,
    createdAt: "2026-12-24T01:00:00.000Z",
    updatedAt: "2026-12-24T02:00:00.000Z",
    unitSystem: "metric",
    projectSetup: makeSetup({ projectName: "Projet Alpha", projectCode: "CODE-A" }),
    lines: [makeLine()],
    nodes: [n1, n2],
    segments: [seg1],
    dimensions: [dim1],
    supports: [
      {
        id: "SUP-1",
        supportTag: "PS-01",
        type: "pipe_shoe",
        worldPos: { x: 2000, y: 0, z: 1000 },
        dn: 100,
        civilSpec: {
          foundationType: "pedestal",
          widthMm: 400,
          lengthMm: 400,
          heightMm: 600,
          material: "concrete_c30",
        },
        segmentId: "SEG-1",
        tRatio: 0.5,
        anchorElevMm: 1000,
      } as any,
    ],
    spools: [],
    welds: [],
    weldOverrides: { W01: { ndtRequired: "100% RT", wpsNumber: "WPS-ALPHA-01" } },
    cad2dLayers: DEFAULT_CAD2D_LAYERS.map((l) => ({ ...l })),
    cad2dEntities: [makeRect("RECT-ALPHA", 3200, 1800)],
    envelope: { ...DEFAULT_ENVELOPE_3D },
    showGrid: true,
    showDimensions: true,
    showPipeLabels: true,
    showLabels: true,
    showWelds: true,
    isoSnapStep: 0.5,
    viewport: { zoom: 1.2, panX: 10, panY: -20, viewMode: "iso", yaw: -0.785, pitch: 0.523 },
    workspaceVisualStyle: { ...DEFAULT_WORKSPACE_VISUAL_STYLE },
    tagDisplay: true,
    ...overrides,
  };
}

function seedProjectA(storage: MemoryStorage, overrides: Partial<IsoPersistableEditorState> = {}) {
  const projectId = overrides.projectId || "proj-A";
  const ownerUid = overrides.ownerUid || UID_A;
  const setupA = overrides.projectSetup || makeSetup({ projectName: "Projet A Actif", projectCode: "CODE-A", client: "Client Alpha" });
  const keysA = buildIsometricAutosaveKeys(ownerUid, projectId, PROD_ENV);

  const snapA1 = buildProjectFileV474FromState(
    makeEditorState({
      ...overrides,
      projectId,
      ownerUid,
      projectName: overrides.projectName || "Projet A v1",
      projectSetup: setupA,
      cad2dEntities: [makeRect("RECT-A-V1", 1200, 900)],
    })
  );
  const snapA2 = buildProjectFileV474FromState(
    makeEditorState({
      ...overrides,
      projectId,
      ownerUid,
      projectName: overrides.projectName || "Projet A Actif",
      projectSetup: setupA,
      cad2dEntities: overrides.cad2dEntities || [makeRect("RECT-A-ACTIVE", 5000, 2500), makeLine2d("LINE-A-01")],
    })
  );

  expect(
    flushProjectSnapshotToStorage({
      snapshot: snapA1,
      currentKey: keysA.current,
      previousKey: keysA.previous,
      expectedUserUid: ownerUid,
      activeProjectKey: projectId,
      engineProjectIdRef: projectId,
      storage,
      env: PROD_ENV,
    }).ok
  ).toBe(true);

  expect(
    flushProjectSnapshotToStorage({
      snapshot: snapA2,
      currentKey: keysA.current,
      previousKey: keysA.previous,
      expectedUserUid: ownerUid,
      activeProjectKey: projectId,
      engineProjectIdRef: projectId,
      storage,
      env: PROD_ENV,
    }).ok
  ).toBe(true);

  expect(writeScopedProjectSetup(ownerUid, projectId, setupA, storage, PROD_ENV).ok).toBe(true);

  const tabA: PdiWorkspaceTab = {
    id: "tab-A",
    title: snapA2.project.name,
    module: "isometric",
    projectId,
    dirty: false,
    createdAt: "2026-12-24T01:00:00.000Z",
  };

  return { projectId, ownerUid, setupA, keysA, snapA2, tabA };
}

function makeFlushSuccess(
  storage: MemoryStorage,
  snapshot: IsoProjectFileV474,
  ownerUid: string,
  activeProjectKey: string,
  engineProjectIdRef: string = activeProjectKey,
): () => SnapshotFlushResult {
  const keys = buildIsometricAutosaveKeys(ownerUid, activeProjectKey, PROD_ENV);
  return () =>
    flushProjectSnapshotToStorage({
      snapshot,
      currentKey: keys.current,
      previousKey: keys.previous,
      expectedUserUid: ownerUid,
      activeProjectKey,
      engineProjectIdRef,
      storage,
      env: PROD_ENV,
    });
}

describe("P0-1 R2.2 — Import JSON Multi-Project Tabs (MP01 à MP12 + non-régression R1/R2.1)", () => {
  let memoryStorage: MemoryStorage;
  const originalWindow = globalThis.window;
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    memoryStorage = new MemoryStorage();
    const eventTarget = new EventTarget();
    const mockWindow = Object.assign(eventTarget, {
      localStorage: memoryStorage,
      sessionStorage: new MemoryStorage(),
      location: { pathname: "/", search: "", hash: "" },
      CustomEvent: globalThis.CustomEvent,
      Event: globalThis.Event,
    });
    Object.defineProperty(globalThis, "window", {
      value: mockWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  it("MP01 — Import JSON B alors que A est actif : B s'ouvre dans un nouvel onglet, A reste ouvert", () => {
    const a = seedProjectA(memoryStorage);
    const snapB = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-B",
        ownerUid: UID_A,
        projectName: "Projet Beta",
        projectSetup: makeSetup({ projectName: "Projet Beta", projectCode: "CODE-B", client: "Client Beta" }),
        cad2dEntities: [makeRect("RECT-B", 6100, 3200)],
      })
    );

    const preparedB = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(snapB),
      fileName: "beta.json",
      effectiveUid: UID_A,
    });
    expect(preparedB.sourceProjectIdStatus).toBe("valid");
    expect(preparedB.sourceProjectId).toBe("proj-B");

    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...preparedB,
        flushActiveProject: makeFlushSuccess(memoryStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(true);
    expect(res.action).toBe("opened_new_tab");
    expect(res.targetProjectId).toBe("proj-B");
    expect(res.reassignedProjectId).toBe(false);
    expect(res.nextTabs).toHaveLength(2);
    expect(res.nextTabs.map((t) => t.projectId)).toEqual(["proj-A", "proj-B"]);
    expect(res.nextActiveTabId).toBe(res.targetTabId);
    expect(res.nextActiveTabId).not.toBe(a.tabA.id);
    expect(res.nextTabs.find((t) => t.id === res.nextActiveTabId)?.title).toBe("Projet Beta");
  });

  it("MP02 — Intégrité complète du projet A après l'import de B (.current, .previous, projectSetup, entités)", () => {
    const a = seedProjectA(memoryStorage);
    const setupKeyA = buildScopedProjectSetupKey(UID_A, a.projectId, PROD_ENV);
    const beforeCurrentA = memoryStorage.getItem(a.keysA.current);
    const beforePreviousA = memoryStorage.getItem(a.keysA.previous);
    const beforeSetupA = memoryStorage.getItem(setupKeyA);

    const snapB = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-B-isolated",
        ownerUid: UID_A,
        projectName: "Projet B Séparé",
        projectSetup: makeSetup({ projectName: "Projet B Séparé", projectCode: "CODE-B-99" }),
        cad2dEntities: [makeRect("RECT-B-ONLY", 9000, 4500)],
        weldOverrides: { WB1: { ndtRequired: "100% UT", wpsNumber: "WPS-B" } },
      })
    );

    const preparedB = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(snapB),
      fileName: "proj-b.json",
      effectiveUid: UID_A,
    });

    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...preparedB,
        flushActiveProject: makeFlushSuccess(memoryStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(true);
    expect(memoryStorage.getItem(a.keysA.current)).toBe(beforeCurrentA);
    expect(memoryStorage.getItem(a.keysA.previous)).toBe(beforePreviousA);
    expect(memoryStorage.getItem(setupKeyA)).toBe(beforeSetupA);

    const reloadedA = extractEditorStateFromSnapshot(
      migrateProjectFileV474(JSON.parse(memoryStorage.getItem(a.keysA.current)!), UID_A)
    );
    expect(reloadedA.projectId).toBe("proj-A");
    expect(reloadedA.cad2dEntities.map((e) => e.id)).toEqual(["RECT-A-ACTIVE", "LINE-A-01"]);
    expect(reloadedA.nodes).toHaveLength(2);
    expect(reloadedA.segments).toHaveLength(1);
    expect(reloadedA.dimensions[0].locked).toBe(true);
    expect(reloadedA.supports).toHaveLength(1);
    expect(reloadedA.weldOverrides).toEqual({ W01: { ndtRequired: "100% RT", wpsNumber: "WPS-ALPHA-01" } });
    expect(reloadedA.projectSetup).toEqual(a.setupA);
  });

  it("MP03 — Réimport strictement identique de B : réactivation de l'onglet existant sans doublon", () => {
    const a = seedProjectA(memoryStorage);
    const snapB = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-B-dup",
        ownerUid: UID_A,
        projectName: "Projet B Identique",
        projectSetup: makeSetup({ projectName: "Projet B Identique", projectCode: "CODE-B-DUP" }),
        cad2dEntities: [makeRect("RECT-B-DUP", 3000, 1500)],
      })
    );

    const firstPrepared = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(snapB),
      fileName: "b-dup.json",
      effectiveUid: UID_A,
    });
    const firstImport = orchestrateMultiProjectJsonImport({
      payload: {
        ...firstPrepared,
        flushActiveProject: makeFlushSuccess(memoryStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(firstImport.ok).toBe(true);
    expect(firstImport.action).toBe("opened_new_tab");
    expect(firstImport.nextTabs).toHaveLength(2);

    // Simule un horodatage / ownerUid différent dans le fichier réimporté mais contenu métier identique
    const reimportRaw = {
      ...JSON.parse(JSON.stringify(snapB)),
      project: {
        ...snapB.project,
        ownerUid: "another-origin-uid",
        createdAt: "2027-01-01T00:00:00.000Z",
        updatedAt: "2027-01-02T00:00:00.000Z",
      },
    };
    const secondPrepared = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(reimportRaw),
      fileName: "b-dup-renamed.json",
      effectiveUid: UID_A,
    });

    // Depuis l'onglet A actif, réimport de B
    const secondImport = orchestrateMultiProjectJsonImport({
      payload: {
        ...secondPrepared,
        flushActiveProject: makeFlushSuccess(memoryStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: firstImport.nextTabs,
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(secondImport.ok).toBe(true);
    expect(secondImport.action).toBe("reactivated_existing_tab");
    expect(secondImport.targetProjectId).toBe("proj-B-dup");
    expect(secondImport.targetTabId).toBe(firstImport.targetTabId);
    expect(secondImport.reassignedProjectId).toBe(false);
    expect(secondImport.nextTabs).toHaveLength(2);
    expect(secondImport.nextActiveTabId).toBe(firstImport.targetTabId);
  });

  it("MP04 — Même project.id avec contenu divergent : création d'une copie avec nouvel ID unique, original intact", () => {
    const a = seedProjectA(memoryStorage);
    const snapBOrig = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-B-div",
        ownerUid: UID_A,
        projectName: "Projet B Original",
        projectSetup: makeSetup({ projectName: "Projet B Original", projectCode: "CODE-B-ORIG" }),
        cad2dEntities: [makeRect("RECT-B-ORIG", 2000, 1000)],
      })
    );
    const keysBOrig = buildIsometricAutosaveKeys(UID_A, "proj-B-div", PROD_ENV);

    const firstImport = orchestrateMultiProjectJsonImport({
      payload: {
        ...validateAndPrepareJsonProjectImport({
          rawContent: JSON.stringify(snapBOrig),
          fileName: "b-orig.json",
          effectiveUid: UID_A,
        }),
        flushActiveProject: makeFlushSuccess(memoryStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(firstImport.ok).toBe(true);
    const beforeRawBOrig = memoryStorage.getItem(keysBOrig.current);

    // Même project.id mais avec un rectangle supplémentaire
    const snapBDivergent = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-B-div",
        ownerUid: UID_A,
        projectName: "Projet B Original",
        projectSetup: makeSetup({ projectName: "Projet B Original", projectCode: "CODE-B-ORIG" }),
        cad2dEntities: [makeRect("RECT-B-ORIG", 2000, 1000), makeRect("RECT-B-NEW-EXTRA", 4000, 2000, 3000)],
      })
    );

    const secondImport = orchestrateMultiProjectJsonImport({
      payload: {
        ...validateAndPrepareJsonProjectImport({
          rawContent: JSON.stringify(snapBDivergent),
          fileName: "b-modified.json",
          effectiveUid: UID_A,
        }),
        flushActiveProject: makeFlushSuccess(memoryStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: firstImport.nextTabs,
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(secondImport.ok).toBe(true);
    expect(secondImport.action).toBe("opened_copy_new_id");
    expect(secondImport.reassignedProjectId).toBe(true);
    expect(secondImport.targetProjectId).toBeTruthy();
    expect(secondImport.targetProjectId).not.toBe("proj-B-div");
    expect(secondImport.targetProjectId).not.toBe("proj-A");
    expect(secondImport.nextTabs).toHaveLength(3);

    // L'original est 100% intact
    expect(memoryStorage.getItem(keysBOrig.current)).toBe(beforeRawBOrig);

    // La copie est stockée sous son propre nouvel ID avec ses 2 rectangles
    const copyKeys = buildIsometricAutosaveKeys(UID_A, secondImport.targetProjectId!, PROD_ENV);
    const savedCopy = JSON.parse(memoryStorage.getItem(copyKeys.current)!);
    expect(savedCopy.project.id).toBe(secondImport.targetProjectId);
    expect(savedCopy.model.cad2d.entities.map((e: Cad2dEntity) => e.id)).toEqual([
      "RECT-B-ORIG",
      "RECT-B-NEW-EXTRA",
    ]);
  });

  it("MP05 — JSON sans project.id ou avec ID invalide/incompatible ('default', '../bad.id') : nouvel ID unique généré", () => {
    const a = seedProjectA(memoryStorage);
    const defaultKeys = buildIsometricAutosaveKeys(UID_A, "default", PROD_ENV);

    expect(isValidImportedProjectId("default")).toBe(false);
    expect(isValidImportedProjectId("../bad.id")).toBe(false);
    expect(isValidImportedProjectId("proj/slash")).toBe(false);
    expect(isValidImportedProjectId("proj.dot")).toBe(false);
    expect(isValidImportedProjectId("")).toBe(false);
    expect(isValidImportedProjectId(null)).toBe(false);
    expect(isValidImportedProjectId(12345)).toBe(false);
    expect(isValidImportedProjectId("valid_Project-01")).toBe(true);

    const baseState = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "placeholder",
        ownerUid: UID_A,
        projectName: "Plan Sans ID",
        cad2dEntities: [makeRect("RECT-NO-ID", 2800, 1400)],
      })
    );

    // Cas 1 : ID manquant
    const rawMissingId = JSON.parse(JSON.stringify(baseState));
    delete rawMissingId.project.id;
    const preparedMissing = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(rawMissingId),
      fileName: "no-id.json",
      effectiveUid: UID_A,
    });
    expect(preparedMissing.sourceProjectIdStatus).toBe("missing");
    expect(preparedMissing.sourceProjectId).toBeNull();

    const resMissing = orchestrateMultiProjectJsonImport({
      payload: {
        ...preparedMissing,
        flushActiveProject: makeFlushSuccess(memoryStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(resMissing.ok).toBe(true);
    expect(resMissing.reassignedProjectId).toBe(true);
    expect(resMissing.targetProjectId).toMatch(/^project-/);
    expect(resMissing.targetProjectId).not.toBe("default");
    expect(memoryStorage.getItem(defaultKeys.current)).toBeNull();

    // Cas 2 : ID "default" interdit
    const rawDefaultId = JSON.parse(JSON.stringify(baseState));
    rawDefaultId.project.id = "default";
    rawDefaultId.project.name = "Plan Default Interdit";
    const preparedDefault = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(rawDefaultId),
      fileName: "default-id.json",
      effectiveUid: UID_A,
    });
    expect(preparedDefault.sourceProjectIdStatus).toBe("invalid");
    expect(preparedDefault.rawSourceProjectId).toBe("default");

    const resDefault = orchestrateMultiProjectJsonImport({
      payload: {
        ...preparedDefault,
        flushActiveProject: makeFlushSuccess(memoryStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: resMissing.nextTabs,
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(resDefault.ok).toBe(true);
    expect(resDefault.reassignedProjectId).toBe(true);
    expect(resDefault.targetProjectId).not.toBe("default");
    expect(resDefault.targetProjectId).not.toBe(resMissing.targetProjectId);
    expect(memoryStorage.getItem(defaultKeys.current)).toBeNull();

    // Cas 3 : ID avec traversal / caractères interdits
    const rawTraversalId = JSON.parse(JSON.stringify(baseState));
    rawTraversalId.project.id = "../bad.id/evil";
    rawTraversalId.project.name = "Plan Traversal";
    const preparedTraversal = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(rawTraversalId),
      fileName: "bad-id.json",
      effectiveUid: UID_A,
    });
    expect(preparedTraversal.sourceProjectIdStatus).toBe("invalid");
    expect(preparedTraversal.rawSourceProjectId).toBe("../bad.id/evil");

    const resTraversal = orchestrateMultiProjectJsonImport({
      payload: {
        ...preparedTraversal,
        flushActiveProject: makeFlushSuccess(memoryStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: resDefault.nextTabs,
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(resTraversal.ok).toBe(true);
    expect(resTraversal.reassignedProjectId).toBe(true);
    expect(resTraversal.targetProjectId).not.toContain("/");
    expect(resTraversal.targetProjectId).not.toContain(".");
  });

  it("MP06 — Import JSON invalide / malformé / graphe bloquant : erreur explicite, zéro mutation, délégation sans applyProjectSnapshot", () => {
    const a = seedProjectA(memoryStorage);
    const snapshotKeysBefore = memoryStorage.keys().sort();
    const beforeRawA = memoryStorage.getItem(a.keysA.current);

    expect(() =>
      validateAndPrepareJsonProjectImport({ rawContent: "   ", effectiveUid: UID_A })
    ).toThrow(/vide/i);
    expect(() =>
      validateAndPrepareJsonProjectImport({ rawContent: "{BROKEN_JSON", effectiveUid: UID_A })
    ).toThrow(/invalide|malform/i);
    expect(() =>
      validateAndPrepareJsonProjectImport({ rawContent: JSON.stringify([1, 2, 3]), effectiveUid: UID_A })
    ).toThrow(/invalide/i);

    // Graphe bloquant : segment pointant vers un nœud inexistant
    const brokenGraphSnap = buildProjectFileV474FromState(
      makeEditorState({ projectId: "proj-broken", ownerUid: UID_A })
    );
    brokenGraphSnap.model.segments = [
      {
        ...brokenGraphSnap.model.segments[0],
        fromNodeId: "MISSING_NODE_ID",
      },
    ];
    expect(() =>
      validateAndPrepareJsonProjectImport({
        rawContent: JSON.stringify(brokenGraphSnap),
        fileName: "broken-graph.json",
        effectiveUid: UID_A,
      })
    ).toThrow(/bloquante/i);

    // Zéro mutation sur le stockage local
    expect(memoryStorage.keys().sort()).toEqual(snapshotKeysBefore);
    expect(memoryStorage.getItem(a.keysA.current)).toBe(beforeRawA);

    // Invariant statique : importProjectJson dans IsometrieModuleV48d délègue obligatoirement et n'appelle jamais applyProjectSnapshot
    const enginePath = path.resolve(process.cwd(), "src/pdi/isometric/engine/IsometrieModuleV48d.tsx");
    const source = fs.readFileSync(enginePath, "utf8");
    const importFnStart = source.indexOf("const importProjectJson = (file?: File) => {");
    expect(importFnStart).toBeGreaterThan(-1);
    const importFnEnd = source.indexOf("const persistenceFingerprint =", importFnStart);
    expect(importFnEnd).toBeGreaterThan(importFnStart);
    const importFnBody = source.slice(importFnStart, importFnEnd);
    expect(importFnBody).toContain("validateAndPrepareJsonProjectImport");
    expect(importFnBody).toContain("onImportValidatedProject");
    expect(importFnBody).not.toContain("applyProjectSnapshot(");
  });

  it("MP07 — Échec du flush R2.1 du projet actif A : ouverture de B annulée, zéro écriture B", () => {
    const a = seedProjectA(memoryStorage);
    const beforeKeys = memoryStorage.keys().sort();
    const beforeRawA = memoryStorage.getItem(a.keysA.current);
    const keysB = buildIsometricAutosaveKeys(UID_A, "proj-B-cancelled", PROD_ENV);

    const snapB = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-B-cancelled",
        ownerUid: UID_A,
        projectName: "Projet B Ne Doit Pas Être Écrit",
      })
    );
    const preparedB = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(snapB),
      fileName: "b-cancel.json",
      effectiveUid: UID_A,
    });

    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...preparedB,
        flushActiveProject: () => ({
          ok: false,
          blocked: true,
          guardCode: "ENGINE_PROJECT_REF_MISMATCH",
          fingerprint: "",
          error: "Quota dépassé ou identité désynchronisée sur A",
        }),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(false);
    expect(res.action).toBe("cancelled_flush_failed");
    expect(res.nextTabs).toEqual([a.tabA]);
    expect(res.nextActiveTabId).toBe(a.tabA.id);
    expect(memoryStorage.getItem(keysB.current)).toBeNull();
    expect(memoryStorage.keys().sort()).toEqual(beforeKeys);
    expect(memoryStorage.getItem(a.keysA.current)).toBe(beforeRawA);
  });

  it("MP08 — Clés autosave distinctes entre A et B et isolation multi-utilisateurs UID_A / UID_B", () => {
    const a = seedProjectA(memoryStorage, { projectId: "shared-id-check", ownerUid: UID_A });
    const keysUserA_A = buildIsometricAutosaveKeys(UID_A, "shared-id-check", PROD_ENV);
    const keysUserA_B = buildIsometricAutosaveKeys(UID_A, "proj-B-uid", PROD_ENV);
    const keysUserB_A = buildIsometricAutosaveKeys(UID_B, "shared-id-check", PROD_ENV);

    expect(keysUserA_A.current).not.toBe(keysUserA_B.current);
    expect(keysUserA_A.current).not.toBe(keysUserB_A.current);

    const beforeRawUserA = memoryStorage.getItem(keysUserA_A.current);

    // Import sous UID_B avec le même projectId "shared-id-check"
    const snapUserB = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-B-uid",
        ownerUid: UID_B,
        projectName: "Projet Utilisateur B",
      })
    );
    const snapOwnerB_A = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "shared-id-check",
        ownerUid: UID_B,
        projectName: "Projet A de UID_B",
      })
    );
    const preparedForUserB = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(snapUserB),
      fileName: "uid-b.json",
      effectiveUid: UID_B,
    });
    const resUserB = orchestrateMultiProjectJsonImport({
      payload: {
        ...preparedForUserB,
        flushActiveProject: makeFlushSuccess(memoryStorage, snapOwnerB_A, UID_B, "shared-id-check"),
      },
      ownerUid: UID_B,
      workspaceTabs: [],
      activeTabId: null,
      activeProjectId: "shared-id-check",
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(resUserB.ok).toBe(true);
    expect(memoryStorage.getItem(keysUserA_A.current)).toBe(beforeRawUserA);
    expect(JSON.parse(memoryStorage.getItem(keysUserB_A.current)!).project.ownerUid).toBe(UID_B);
    expect(
      JSON.parse(memoryStorage.getItem(buildIsometricAutosaveKeys(UID_B, "proj-B-uid", PROD_ENV).current)!).project.ownerUid
    ).toBe(UID_B);
    expect(a.keysA.current).toBe(keysUserA_A.current);
  });

  it("MP09 — Bascule B -> A -> B depuis localStorage (y compris session implicite 'default' matérialisée en onglet)", () => {
    // Projet A en session implicite "default" sans onglet initial dans workspaceTabs
    const defaultA = seedProjectA(memoryStorage, {
      projectId: "default",
      ownerUid: UID_A,
      projectName: "Session Implicite A",
      cad2dEntities: [makeRect("RECT-IMPLICIT-A", 3333, 1111)],
    });

    const snapB = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-B-switch",
        ownerUid: UID_A,
        projectName: "Projet B Bascule",
        cad2dEntities: [makeRect("RECT-SWITCH-B", 7777, 2222)],
      })
    );
    const preparedB = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(snapB),
      fileName: "switch-b.json",
      effectiveUid: UID_A,
    });

    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...preparedB,
        flushActiveProject: makeFlushSuccess(memoryStorage, defaultA.snapA2, UID_A, "default"),
      },
      ownerUid: UID_A,
      workspaceTabs: [],
      activeTabId: null,
      activeProjectId: "default",
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(true);
    expect(res.nextTabs).toHaveLength(2);
    expect(res.nextTabs[0].projectId).toBe("default");
    expect(res.nextTabs[1].projectId).toBe("proj-B-switch");

    // Rechargement B depuis localStorage + validation d'identité R2.1
    const keysB = buildIsometricAutosaveKeys(UID_A, "proj-B-switch", PROD_ENV);
    const loadedB = migrateProjectFileV474(JSON.parse(memoryStorage.getItem(keysB.current)!), UID_A);
    expect(validateAutosaveIdentityGuard({
      snapshot: loadedB,
      expectedUserUid: UID_A,
      activeProjectKey: resolveEngineProjectIdentity({ providedProjectId: "proj-B-switch" }),
      engineProjectIdRef: "proj-B-switch",
      currentKey: keysB.current,
      env: PROD_ENV,
    }).valid).toBe(true);
    expect(extractEditorStateFromSnapshot(loadedB).cad2dEntities[0].id).toBe("RECT-SWITCH-B");

    // Bascule B -> A puis rechargement A
    const loadedA = migrateProjectFileV474(JSON.parse(memoryStorage.getItem(defaultA.keysA.current)!), UID_A);
    expect(validateAutosaveIdentityGuard({
      snapshot: loadedA,
      expectedUserUid: UID_A,
      activeProjectKey: resolveEngineProjectIdentity({ providedProjectId: "default" }),
      engineProjectIdRef: "default",
      currentKey: defaultA.keysA.current,
      env: PROD_ENV,
    }).valid).toBe(true);
    expect(extractEditorStateFromSnapshot(loadedA).cad2dEntities[0].id).toBe("RECT-IMPLICIT-A");

    // Les onglets persistés permettent le rechargement F5 avec B actif et A disponible
    const { tabsKey, activeTabKey } = resolveScopedTabsStorageKeys(UID_A, PROD_ENV);
    const persistedTabs: PdiWorkspaceTab[] = JSON.parse(memoryStorage.getItem(tabsKey)!);
    expect(persistedTabs).toHaveLength(2);
    expect(memoryStorage.getItem(activeTabKey)).toBe(res.nextActiveTabId);
  });

  it("MP10 — Isolation stricte de projectSetup entre A et B (zéro contamination croisée)", () => {
    const setupA = makeSetup({ projectName: "Station A", projectCode: "STA-A-01", client: "Client A" });
    const setupB = makeSetup({ projectName: "Station B", projectCode: "STA-B-02", client: "Client B" });
    const a = seedProjectA(memoryStorage, { projectSetup: setupA });

    const snapB = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-B-setup",
        ownerUid: UID_A,
        projectName: "Station B",
        projectSetup: setupB,
      })
    );
    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...validateAndPrepareJsonProjectImport({
          rawContent: JSON.stringify(snapB),
          fileName: "station-b.json",
          effectiveUid: UID_A,
        }),
        flushActiveProject: makeFlushSuccess(memoryStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(true);
    const keySetupA = buildScopedProjectSetupKey(UID_A, "proj-A", PROD_ENV);
    const keySetupB = buildScopedProjectSetupKey(UID_A, "proj-B-setup", PROD_ENV);
    expect(keySetupA).not.toBe(keySetupB);
    expect(readScopedProjectSetup(UID_A, "proj-A", memoryStorage, PROD_ENV)).toEqual(setupA);
    expect(readScopedProjectSetup(UID_A, "proj-B-setup", memoryStorage, PROD_ENV)).toEqual(setupB);
  });

  it("MP11 — Import JSON ancien format compatible (v4.7, model.cad2dEntities, dimension.locked, champs inconnus)", () => {
    const a = seedProjectA(memoryStorage);
    const n1 = makeNode("L1", 0, 0, 0);
    const n2 = makeNode("L2", 2500, 0, 0);
    const legacyV47 = {
      schemaVersion: "4.7",
      project: {
        id: "proj-legacy-47",
        name: "Ancien Projet v4.7",
        wilaya: "Oran",
        pressDesign: 32,
        customLegacyField: "KEEP-PROJECT-META",
      },
      model: {
        nodes: [n1, n2],
        segments: [
          {
            id: "SEG-LEG",
            fromNodeId: n1.id,
            toNodeId: n2.id,
            fromPortId: n1.ports?.[1]?.id,
            toPortId: n2.ports?.[0]?.id,
            dn: 100,
            pn: "PN40",
            length: 2500,
            type: "straight",
            lineId: "L-LEG",
            fittings: [],
          },
        ],
        lines: [makeLine("L-LEG", '4"-LEG-01')],
        dimensions: [
          {
            id: "DIM-LEG",
            type: "distance",
            a: { kind: "node", nodeId: n1.id },
            b: { kind: "node", nodeId: n2.id },
            unit: "mm",
            label: "2500 mm",
            locked: true,
          },
        ],
        cad2dEntities: [makeRect("RECT-LEGACY-47", 2500, 1250)],
        customModelMeta: { origin: "export-v4.7" },
      },
      workspace: {
        viewport: { zoom: 1.5, panX: 25, panY: -10 },
        customWorkspaceFlag: "KEEP-WS-FLAG",
      },
    };

    const prepared = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(legacyV47),
      fileName: "legacy-v47.json",
      effectiveUid: UID_A,
    });
    expect(prepared.compatibility.wasLegacySchema).toBe(true);
    expect(prepared.compatibility.sourceSchemaVersion).toBe("4.7");
    expect(prepared.compatibility.migratedToSchemaVersion).toBe("4.7.4");

    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepared,
        flushActiveProject: makeFlushSuccess(memoryStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(true);
    expect(res.targetProjectId).toBe("proj-legacy-47");

    const keysLegacy = buildIsometricAutosaveKeys(UID_A, "proj-legacy-47", PROD_ENV);
    const persisted = JSON.parse(memoryStorage.getItem(keysLegacy.current)!);
    expect(persisted.schemaVersion).toBe("4.7.4");
    expect(persisted.project.customLegacyField).toBe("KEEP-PROJECT-META");
    expect(persisted.model.customModelMeta).toEqual({ origin: "export-v4.7" });
    expect(persisted.workspace.customWorkspaceFlag).toBe("KEEP-WS-FLAG");
    expect(persisted.model.cad2d.entities[0].id).toBe("RECT-LEGACY-47");
    expect(persisted.model.dimensions[0].locked).toBe(true);
  });

  it("MP12 — Imports multiples consécutifs (C, D, E + réimport identique D + copie divergente C)", () => {
    const a = seedProjectA(memoryStorage);
    let tabs: PdiWorkspaceTab[] = [a.tabA];
    let activeTabId: string | null = a.tabA.id;
    let activeProjectId = a.projectId;
    let activeSnap = a.snapA2;

    const makeProj = (id: string, name: string, rectId: string, length = 3000) =>
      buildProjectFileV474FromState(
        makeEditorState({
          projectId: id,
          ownerUid: UID_A,
          projectName: name,
          projectSetup: makeSetup({ projectName: name, projectCode: `CODE-${id}` }),
          cad2dEntities: [makeRect(rectId, length, 1500)],
        })
      );

    const snapC = makeProj("proj-C", "Projet C", "RECT-C", 3000);
    const snapD = makeProj("proj-D", "Projet D", "RECT-D", 4000);
    const snapE = makeProj("proj-E", "Projet E", "RECT-E", 5000);

    // Import C
    const rC = orchestrateMultiProjectJsonImport({
      payload: {
        ...validateAndPrepareJsonProjectImport({ rawContent: JSON.stringify(snapC), fileName: "c.json", effectiveUid: UID_A }),
        flushActiveProject: makeFlushSuccess(memoryStorage, activeSnap, UID_A, activeProjectId),
      },
      ownerUid: UID_A,
      workspaceTabs: tabs,
      activeTabId,
      activeProjectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rC.ok && rC.action === "opened_new_tab").toBe(true);
    tabs = rC.nextTabs;
    activeTabId = rC.nextActiveTabId;
    activeProjectId = rC.targetProjectId!;
    activeSnap = rC.persistedSnapshot!;

    // Import D
    const rD = orchestrateMultiProjectJsonImport({
      payload: {
        ...validateAndPrepareJsonProjectImport({ rawContent: JSON.stringify(snapD), fileName: "d.json", effectiveUid: UID_A }),
        flushActiveProject: makeFlushSuccess(memoryStorage, activeSnap, UID_A, activeProjectId),
      },
      ownerUid: UID_A,
      workspaceTabs: tabs,
      activeTabId,
      activeProjectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rD.ok && rD.action === "opened_new_tab").toBe(true);
    tabs = rD.nextTabs;
    activeTabId = rD.nextActiveTabId;
    activeProjectId = rD.targetProjectId!;
    activeSnap = rD.persistedSnapshot!;

    // Import E
    const rE = orchestrateMultiProjectJsonImport({
      payload: {
        ...validateAndPrepareJsonProjectImport({ rawContent: JSON.stringify(snapE), fileName: "e.json", effectiveUid: UID_A }),
        flushActiveProject: makeFlushSuccess(memoryStorage, activeSnap, UID_A, activeProjectId),
      },
      ownerUid: UID_A,
      workspaceTabs: tabs,
      activeTabId,
      activeProjectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rE.ok && rE.action === "opened_new_tab").toBe(true);
    tabs = rE.nextTabs;
    activeTabId = rE.nextActiveTabId;
    activeProjectId = rE.targetProjectId!;
    activeSnap = rE.persistedSnapshot!;
    expect(tabs).toHaveLength(4);

    // Réimport identique de D -> réactivation sans doublon
    const rDDup = orchestrateMultiProjectJsonImport({
      payload: {
        ...validateAndPrepareJsonProjectImport({ rawContent: JSON.stringify(snapD), fileName: "d-copy.json", effectiveUid: UID_A }),
        flushActiveProject: makeFlushSuccess(memoryStorage, activeSnap, UID_A, activeProjectId),
      },
      ownerUid: UID_A,
      workspaceTabs: tabs,
      activeTabId,
      activeProjectId,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rDDup.ok).toBe(true);
    expect(rDDup.action).toBe("reactivated_existing_tab");
    expect(rDDup.nextTabs).toHaveLength(4);

    // Copie divergente de C -> 5e onglet avec nouvel ID unique
    const snapCDiv = makeProj("proj-C", "Projet C", "RECT-C-MODIFIED", 9999);
    const rCDiv = orchestrateMultiProjectJsonImport({
      payload: {
        ...validateAndPrepareJsonProjectImport({ rawContent: JSON.stringify(snapCDiv), fileName: "c-v2.json", effectiveUid: UID_A }),
        flushActiveProject: makeFlushSuccess(memoryStorage, snapD, UID_A, "proj-D"),
      },
      ownerUid: UID_A,
      workspaceTabs: rDDup.nextTabs,
      activeTabId: rDDup.nextActiveTabId,
      activeProjectId: "proj-D",
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rCDiv.ok).toBe(true);
    expect(rCDiv.action).toBe("opened_copy_new_id");
    expect(rCDiv.nextTabs).toHaveLength(5);

    const uniqueProjectIds = new Set(rCDiv.nextTabs.map((t) => t.projectId));
    const uniqueTabIds = new Set(rCDiv.nextTabs.map((t) => t.id));
    expect(uniqueProjectIds.size).toBe(5);
    expect(uniqueTabIds.size).toBe(5);

    // Index des projets mis à jour sans supprimer les autres entrées
    const indexEntries = pdiReadProjectIndex(PROD_ENV, UID_A);
    expect(indexEntries.map((e) => e.projectId)).toEqual(
      expect.arrayContaining(["proj-C", "proj-D", "proj-E", rCDiv.targetProjectId!])
    );

    // L'original C est resté inchangé
    const origC = JSON.parse(memoryStorage.getItem(buildIsometricAutosaveKeys(UID_A, "proj-C", PROD_ENV).current)!);
    expect(origC.model.cad2d.entities[0].id).toBe("RECT-C");
  });

  it("Non-régression R1 & R2.1 — Empreinte canonique, garde-fou mismatch, writeGuardedScopedProjectSetup, unicité ID", () => {
    const snap1 = buildProjectFileV474FromState(
      makeEditorState({ projectId: "nr-1", ownerUid: UID_A, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" })
    );
    const snap2: IsoProjectFileV474 = {
      ...snap1,
      project: {
        ...snap1.project,
        id: "nr-2",
        ownerUid: UID_B,
        createdAt: "2026-12-31T00:00:00.000Z",
        updatedAt: "2026-12-31T23:59:59.000Z",
      },
    };
    expect(computeCanonicalImportContentFingerprint(snap1)).toBe(computeCanonicalImportContentFingerprint(snap2));

    const snapDiff = buildProjectFileV474FromState(
      makeEditorState({ projectId: "nr-1", ownerUid: UID_A, cad2dEntities: [makeRect("RECT-DIFF", 900, 900)] })
    );
    expect(computeCanonicalImportContentFingerprint(snap1)).not.toBe(computeCanonicalImportContentFingerprint(snapDiff));

    // Garde-fou R2.1 bloque écriture croisée dans le slot d'un autre projet
    const keys1 = buildIsometricAutosaveKeys(UID_A, "nr-1", PROD_ENV);
    const mismatch = flushProjectSnapshotToStorage({
      snapshot: snap2,
      currentKey: keys1.current,
      expectedUserUid: UID_A,
      activeProjectKey: "nr-1",
      engineProjectIdRef: "nr-1",
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.blocked).toBe(true);

    // writeGuardedScopedProjectSetup bloque un snapshotProjectId divergent
    const setupGuard = writeGuardedScopedProjectSetup({
      userUid: UID_A,
      activeProjectKey: "nr-1",
      engineProjectIdRef: "nr-1",
      snapshotProjectId: "nr-2",
      setup: makeSetup(),
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(setupGuard.ok).toBe(false);
    expect(setupGuard.blocked).toBe(true);

    // Unicité generateUniquePdiProjectId dans la même ms
    const batch = new Set<string>();
    for (let i = 0; i < 100; i++) {
      batch.add(generateUniquePdiProjectId(1798109209000));
    }
    expect(batch.size).toBe(100);
  });
});

class FaultyMemoryStorage extends MemoryStorage {
  onGetItem?: (key: string) => void;
  onSetItem?: (key: string, value: string) => void;
  onRemoveItem?: (key: string) => void;

  override getItem(key: string): string | null {
    this.onGetItem?.(key);
    return super.getItem(key);
  }

  override setItem(key: string, value: string): void {
    this.onSetItem?.(key, value);
    super.setItem(key, value);
  }

  override removeItem(key: string): void {
    this.onRemoveItem?.(key);
    super.removeItem(key);
  }
}

describe("P0-1 R2.2 FIX-01 — Atomicité de persistance (FIX01-T01 à FIX01-T13)", () => {
  let faultyStorage: FaultyMemoryStorage;
  const originalWindow = globalThis.window;
  const originalLocalStorage = globalThis.localStorage;
  const INDEX_KEY_A = `pdi.projects.index.v1.user.${UID_A}`;

  beforeEach(() => {
    faultyStorage = new FaultyMemoryStorage();
    const eventTarget = new EventTarget();
    const mockWindow = Object.assign(eventTarget, {
      localStorage: faultyStorage,
      sessionStorage: new MemoryStorage(),
      location: { pathname: "/", search: "", hash: "" },
      CustomEvent: globalThis.CustomEvent,
      Event: globalThis.Event,
    });
    Object.defineProperty(globalThis, "window", {
      value: mockWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: faultyStorage,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  function makePreparedProject(projectId: string, name: string, rectId: string, setupCode = "CODE-B") {
    const snap = buildProjectFileV474FromState(
      makeEditorState({
        projectId,
        ownerUid: UID_A,
        projectName: name,
        projectSetup: makeSetup({ projectName: name, projectCode: setupCode, client: `Client ${name}` }),
        cad2dEntities: [makeRect(rectId, 3400, 1700)],
      })
    );
    return {
      snap,
      prepared: validateAndPrepareJsonProjectImport({
        rawContent: JSON.stringify(snap),
        fileName: `${projectId}.json`,
        effectiveUid: UID_A,
      }),
    };
  }

  function seedInitialIndexes(storage: FaultyMemoryStorage, tabA: PdiWorkspaceTab) {
    const { tabsKey, activeTabKey } = resolveScopedTabsStorageKeys(UID_A, PROD_ENV);
    pdiWriteProjectIndex(
      [{ projectId: tabA.projectId, title: tabA.title, module: "isometric", updatedAt: "2026-12-24T01:00:00.000Z" }],
      PROD_ENV,
      UID_A,
    );
    storage.setItem(tabsKey, JSON.stringify([tabA]));
    storage.setItem(activeTabKey, tabA.id);
    return { tabsKey, activeTabKey };
  }

  it("FIX01-T01 — Échec écriture index projets : rollback snapshot/setup B, A intact, import rejeté", () => {
    const a = seedProjectA(faultyStorage);
    const { tabsKey, activeTabKey } = seedInitialIndexes(faultyStorage, a.tabA);
    const beforeCurrentA = faultyStorage.getItem(a.keysA.current);
    const beforeIndex = faultyStorage.getItem(INDEX_KEY_A);
    const beforeTabs = faultyStorage.getItem(tabsKey);
    const beforeActiveTab = faultyStorage.getItem(activeTabKey);

    const { prepared } = makePreparedProject("proj-fix-t01", "Projet T01", "RECT-T01");
    const keysB = buildIsometricAutosaveKeys(UID_A, "proj-fix-t01", PROD_ENV);
    const setupKeyB = buildScopedProjectSetupKey(UID_A, "proj-fix-t01", PROD_ENV);

    faultyStorage.onSetItem = (key) => {
      if (key === INDEX_KEY_A) {
        throw new Error("QuotaExceededError: index projets");
      }
    };

    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepared,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(false);
    expect(res.action).toBe("rejected");
    expect(res.rollbackOk).toBe(true);
    expect(res.nextTabs).toEqual([a.tabA]);
    expect(res.nextActiveTabId).toBe(a.tabA.id);
    expect(res.reason).toMatch(/index des projets/i);

    // Snapshot B et setup B supprimés par le rollback ; A et index intacts
    expect(faultyStorage.getItem(keysB.current)).toBeNull();
    expect(faultyStorage.getItem(setupKeyB)).toBeNull();
    expect(faultyStorage.getItem(a.keysA.current)).toBe(beforeCurrentA);
    expect(faultyStorage.getItem(INDEX_KEY_A)).toBe(beforeIndex);
    expect(faultyStorage.getItem(tabsKey)).toBe(beforeTabs);
    expect(faultyStorage.getItem(activeTabKey)).toBe(beforeActiveTab);
  });

  it("FIX01-T02 — Échec écriture index onglets : rollback complet (index projets, snapshot B, setup B), import rejeté", () => {
    const a = seedProjectA(faultyStorage);
    const { tabsKey, activeTabKey } = seedInitialIndexes(faultyStorage, a.tabA);
    const beforeCurrentA = faultyStorage.getItem(a.keysA.current);
    const beforeIndex = faultyStorage.getItem(INDEX_KEY_A);
    const beforeTabs = faultyStorage.getItem(tabsKey);
    const beforeActiveTab = faultyStorage.getItem(activeTabKey);

    const { prepared } = makePreparedProject("proj-fix-t02", "Projet T02", "RECT-T02");
    const keysB = buildIsometricAutosaveKeys(UID_A, "proj-fix-t02", PROD_ENV);
    const setupKeyB = buildScopedProjectSetupKey(UID_A, "proj-fix-t02", PROD_ENV);

    faultyStorage.onSetItem = (key) => {
      if (key === tabsKey) {
        throw new Error("QuotaExceededError: index onglets");
      }
    };

    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepared,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(false);
    expect(res.action).toBe("rejected");
    expect(res.rollbackOk).toBe(true);
    expect(res.reason).toMatch(/index des onglets/i);
    expect(faultyStorage.getItem(keysB.current)).toBeNull();
    expect(faultyStorage.getItem(setupKeyB)).toBeNull();
    expect(faultyStorage.getItem(INDEX_KEY_A)).toBe(beforeIndex);
    expect(faultyStorage.getItem(tabsKey)).toBe(beforeTabs);
    expect(faultyStorage.getItem(activeTabKey)).toBe(beforeActiveTab);
    expect(faultyStorage.getItem(a.keysA.current)).toBe(beforeCurrentA);
  });

  it("FIX01-T03 — Échec écriture onglet actif (dernière étape) : rollback de toutes les clés modifiées, import rejeté", () => {
    const a = seedProjectA(faultyStorage);
    const { tabsKey, activeTabKey } = seedInitialIndexes(faultyStorage, a.tabA);
    const beforeCurrentA = faultyStorage.getItem(a.keysA.current);
    const beforeIndex = faultyStorage.getItem(INDEX_KEY_A);
    const beforeTabs = faultyStorage.getItem(tabsKey);
    const beforeActiveTab = faultyStorage.getItem(activeTabKey);

    const { prepared } = makePreparedProject("proj-fix-t03", "Projet T03", "RECT-T03");
    const keysB = buildIsometricAutosaveKeys(UID_A, "proj-fix-t03", PROD_ENV);
    const setupKeyB = buildScopedProjectSetupKey(UID_A, "proj-fix-t03", PROD_ENV);

    faultyStorage.onSetItem = (key) => {
      if (key === activeTabKey) {
        throw new Error("SecurityError: écriture activeTab refusée");
      }
    };

    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepared,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(false);
    expect(res.action).toBe("rejected");
    expect(res.rollbackOk).toBe(true);
    expect(res.nextActiveTabId).toBe(a.tabA.id);
    expect(res.reason).toMatch(/activation/i);
    expect(faultyStorage.getItem(keysB.current)).toBeNull();
    expect(faultyStorage.getItem(setupKeyB)).toBeNull();
    expect(faultyStorage.getItem(INDEX_KEY_A)).toBe(beforeIndex);
    expect(faultyStorage.getItem(tabsKey)).toBe(beforeTabs);
    expect(faultyStorage.getItem(activeTabKey)).toBe(beforeActiveTab);
    expect(faultyStorage.getItem(a.keysA.current)).toBe(beforeCurrentA);
  });

  it("FIX01-T04 — Échec écriture snapshot B : A intact, aucun index modifié, import rejeté", () => {
    const a = seedProjectA(faultyStorage);
    const { tabsKey, activeTabKey } = seedInitialIndexes(faultyStorage, a.tabA);
    const beforeCurrentA = faultyStorage.getItem(a.keysA.current);
    const beforeIndex = faultyStorage.getItem(INDEX_KEY_A);
    const beforeTabs = faultyStorage.getItem(tabsKey);
    const beforeActiveTab = faultyStorage.getItem(activeTabKey);

    const { prepared } = makePreparedProject("proj-fix-t04", "Projet T04", "RECT-T04");
    const keysB = buildIsometricAutosaveKeys(UID_A, "proj-fix-t04", PROD_ENV);
    const setupKeyB = buildScopedProjectSetupKey(UID_A, "proj-fix-t04", PROD_ENV);

    faultyStorage.onSetItem = (key) => {
      if (key === keysB.current) {
        throw new Error("QuotaExceededError: snapshot B");
      }
    };

    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepared,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(false);
    expect(res.action).toBe("rejected");
    expect(faultyStorage.getItem(keysB.current)).toBeNull();
    expect(faultyStorage.getItem(setupKeyB)).toBeNull();
    expect(faultyStorage.getItem(a.keysA.current)).toBe(beforeCurrentA);
    expect(faultyStorage.getItem(INDEX_KEY_A)).toBe(beforeIndex);
    expect(faultyStorage.getItem(tabsKey)).toBe(beforeTabs);
    expect(faultyStorage.getItem(activeTabKey)).toBe(beforeActiveTab);
  });

  it("FIX01-T05 — Échec écriture projectSetup B : rollback snapshot B, A et index intacts", () => {
    const a = seedProjectA(faultyStorage);
    const { tabsKey, activeTabKey } = seedInitialIndexes(faultyStorage, a.tabA);
    const beforeCurrentA = faultyStorage.getItem(a.keysA.current);
    const beforeIndex = faultyStorage.getItem(INDEX_KEY_A);
    const beforeTabs = faultyStorage.getItem(tabsKey);
    const beforeActiveTab = faultyStorage.getItem(activeTabKey);

    const { prepared } = makePreparedProject("proj-fix-t05", "Projet T05", "RECT-T05");
    const keysB = buildIsometricAutosaveKeys(UID_A, "proj-fix-t05", PROD_ENV);
    const setupKeyB = buildScopedProjectSetupKey(UID_A, "proj-fix-t05", PROD_ENV);

    faultyStorage.onSetItem = (key) => {
      if (key === setupKeyB) {
        throw new Error("QuotaExceededError: projectSetup B");
      }
    };

    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepared,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(false);
    expect(res.action).toBe("rejected");
    expect(res.rollbackOk).toBe(true);
    expect(faultyStorage.getItem(keysB.current)).toBeNull();
    expect(faultyStorage.getItem(setupKeyB)).toBeNull();
    expect(faultyStorage.getItem(a.keysA.current)).toBe(beforeCurrentA);
    expect(faultyStorage.getItem(INDEX_KEY_A)).toBe(beforeIndex);
    expect(faultyStorage.getItem(tabsKey)).toBe(beforeTabs);
    expect(faultyStorage.getItem(activeTabKey)).toBe(beforeActiveTab);
  });

  it("FIX01-T06 — Snapshot existant illisible : ID considéré occupé (jamais réutilisé)", () => {
    const a = seedProjectA(faultyStorage);
    const keysOccupied = buildIsometricAutosaveKeys(UID_A, "proj-fix-t06", PROD_ENV);
    const unreadablePayload = JSON.stringify({ schemaVersion: "9.9-unknown", project: null, model: "corrupt" });
    faultyStorage.setItem(keysOccupied.current, unreadablePayload);

    const inspection = inspectStoredProjectSlot(faultyStorage, UID_A, "proj-fix-t06", PROD_ENV);
    expect(inspection.status).toBe("invalid_json");

    const { prepared } = makePreparedProject("proj-fix-t06", "Projet T06", "RECT-T06");
    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepared,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(true);
    expect(res.action).toBe("opened_copy_new_id");
    expect(res.reassignedProjectId).toBe(true);
    expect(res.targetProjectId).not.toBe("proj-fix-t06");
    expect(faultyStorage.getItem(keysOccupied.current)).toBe(unreadablePayload);
  });

  it("FIX01-T07 — JSON stocké invalide : aucun écrasement de l'emplacement existant", () => {
    const a = seedProjectA(faultyStorage);
    const keysCorrupt = buildIsometricAutosaveKeys(UID_A, "proj-fix-t07", PROD_ENV);
    const corruptRaw = "{NOT_VALID_JSON_AT_ALL!!!";
    faultyStorage.setItem(keysCorrupt.current, corruptRaw);

    const { prepared } = makePreparedProject("proj-fix-t07", "Projet T07", "RECT-T07");
    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepared,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
      generateProjectId: () => "project-safe-t07",
    });

    expect(res.ok).toBe(true);
    expect(res.action).toBe("opened_copy_new_id");
    expect(res.targetProjectId).toBe("project-safe-t07");
    expect(faultyStorage.getItem(keysCorrupt.current)).toBe(corruptRaw);

    const safeKeys = buildIsometricAutosaveKeys(UID_A, "project-safe-t07", PROD_ENV);
    expect(JSON.parse(faultyStorage.getItem(safeKeys.current)!).project.id).toBe("project-safe-t07");
  });

  it("FIX01-T08 — Erreur de lecture du stockage : aucun ID réutilisé (refus de réutilisation)", () => {
    const a = seedProjectA(faultyStorage);
    const keysUnreadable = buildIsometricAutosaveKeys(UID_A, "proj-fix-t08", PROD_ENV);
    const safeCandidateKeys = buildIsometricAutosaveKeys(UID_A, "project-safe-t08", PROD_ENV);

    faultyStorage.onGetItem = (key) => {
      if (key === keysUnreadable.current) {
        throw new Error("DOMException: Access denied");
      }
    };

    const inspection = inspectStoredProjectSlot(faultyStorage, UID_A, "proj-fix-t08", PROD_ENV);
    expect(inspection.status).toBe("storage_error");

    const { prepared } = makePreparedProject("proj-fix-t08", "Projet T08", "RECT-T08");
    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepared,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
      generateProjectId: () => "project-safe-t08",
    });

    expect(res.ok).toBe(true);
    expect(res.action).toBe("opened_copy_new_id");
    expect(res.targetProjectId).toBe("project-safe-t08");
    expect(faultyStorage.getItem(safeCandidateKeys.current)).toBeTruthy();

    // Si la lecture échoue sur tous les candidats également -> import annulé sans aucune écriture
    const { prepared: preparedAllFail } = makePreparedProject("proj-fix-t08-all", "Projet T08 All", "RECT-T08-ALL");
    const allFailKeys = buildIsometricAutosaveKeys(UID_A, "proj-fix-t08-all", PROD_ENV);
    const candKeys = buildIsometricAutosaveKeys(UID_A, "project-blocked-t08", PROD_ENV);
    faultyStorage.onGetItem = (key) => {
      if (key === allFailKeys.current || key === candKeys.current) {
        throw new Error("DOMException: Storage unavailable");
      }
    };
    const resCancelled = orchestrateMultiProjectJsonImport({
      payload: {
        ...preparedAllFail,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
      generateProjectId: () => "project-blocked-t08",
      maxIdAllocationAttempts: 4,
    });
    expect(resCancelled.ok).toBe(false);
    expect(resCancelled.action).toBe("rejected");
  });

  it("FIX01-T09 — Épuisement des tentatives d'allocation d'ID : import annulé, aucun fallback aveugle, A et index intacts", () => {
    const a = seedProjectA(faultyStorage);
    const { tabsKey, activeTabKey } = seedInitialIndexes(faultyStorage, a.tabA);
    const beforeCurrentA = faultyStorage.getItem(a.keysA.current);
    const beforeIndex = faultyStorage.getItem(INDEX_KEY_A);
    const beforeTabs = faultyStorage.getItem(tabsKey);
    const beforeActiveTab = faultyStorage.getItem(activeTabKey);

    // Tous les IDs générés sont déjà occupés en stockage
    const occupiedIds = ["project-taken-1", "project-taken-2", "project-taken-3"];
    for (const id of occupiedIds) {
      const k = buildIsometricAutosaveKeys(UID_A, id, PROD_ENV);
      faultyStorage.setItem(k.current, "{corrupt-occupied}");
    }
    let idx = 0;

    // Import sans ID source -> doit épuiser les 3 tentatives et annuler (pas de fallback aléatoire)
    const { snap } = makePreparedProject("placeholder", "Projet T09", "RECT-T09");
    const rawNoId = JSON.parse(JSON.stringify(snap));
    delete rawNoId.project.id;
    const preparedNoId = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(rawNoId),
      fileName: "no-id-exhaust.json",
      effectiveUid: UID_A,
    });

    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...preparedNoId,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
      generateProjectId: () => occupiedIds[idx++ % occupiedIds.length],
      maxIdAllocationAttempts: 3,
    });

    expect(res.ok).toBe(false);
    expect(res.action).toBe("rejected");
    expect(res.reason).toMatch(/3 tentatives/i);
    expect(faultyStorage.getItem(a.keysA.current)).toBe(beforeCurrentA);
    expect(faultyStorage.getItem(INDEX_KEY_A)).toBe(beforeIndex);
    expect(faultyStorage.getItem(tabsKey)).toBe(beforeTabs);
    expect(faultyStorage.getItem(activeTabKey)).toBe(beforeActiveTab);
  });

  it("FIX01-T10 — Échec partiel du rollback : diagnostic explicite avec clés concernées", () => {
    const a = seedProjectA(faultyStorage);
    const { tabsKey, activeTabKey } = seedInitialIndexes(faultyStorage, a.tabA);
    const { prepared } = makePreparedProject("proj-fix-t10", "Projet T10", "RECT-T10");
    const keysB = buildIsometricAutosaveKeys(UID_A, "proj-fix-t10", PROD_ENV);
    const setupKeyB = buildScopedProjectSetupKey(UID_A, "proj-fix-t10", PROD_ENV);

    faultyStorage.onSetItem = (key) => {
      if (key === activeTabKey) {
        throw new Error("QuotaExceededError: activeTab");
      }
      if (key === INDEX_KEY_A && faultyStorage.getItem(INDEX_KEY_A)?.includes("proj-fix-t10")) {
        // Échec pendant la restauration de l'index projets
        throw new Error("SecurityError: restore index refused");
      }
    };
    faultyStorage.onRemoveItem = (key) => {
      if (key === setupKeyB || key === keysB.current) {
        throw new Error("SecurityError: remove blocked");
      }
    };

    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepared,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(false);
    expect(res.action).toBe("rejected");
    expect(res.rollbackOk).toBe(false);
    expect(res.rollbackFailedKeys).toEqual(expect.arrayContaining([INDEX_KEY_A, setupKeyB, keysB.current]));
    expect(res.reason).toMatch(/Échec partiel du rollback/i);
    expect(res.reason).toContain(keysB.current);
    // Vérifie qu'aucune donnée métier du projet n'est divulguée dans le diagnostic
    expect(res.reason).not.toContain("RECT-T10");
  });

  it("FIX01-T11 — Réactivation d'un projet identique avec index/activation impossible à écrire : pas de succès annoncé", () => {
    const a = seedProjectA(faultyStorage);
    const { tabsKey, activeTabKey } = seedInitialIndexes(faultyStorage, a.tabA);
    const { snap, prepared } = makePreparedProject("proj-fix-t11", "Projet T11", "RECT-T11");
    const keysB = buildIsometricAutosaveKeys(UID_A, "proj-fix-t11", PROD_ENV);

    const first = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepared,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
    });
    expect(first.ok).toBe(true);
    const beforeSnapB = faultyStorage.getItem(keysB.current);
    const beforeTabs = faultyStorage.getItem(tabsKey);
    const beforeActiveTab = faultyStorage.getItem(activeTabKey);

    // Cas 1 : écriture de tabsKey échoue lors de la réactivation
    faultyStorage.onSetItem = (key) => {
      if (key === tabsKey) {
        throw new Error("QuotaExceededError: reactivation tabsKey");
      }
    };
    const reactivateFailTabs = orchestrateMultiProjectJsonImport({
      payload: {
        ...validateAndPrepareJsonProjectImport({
          rawContent: JSON.stringify(snap),
          fileName: "proj-fix-t11.json",
          effectiveUid: UID_A,
        }),
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: first.nextTabs,
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
    });
    expect(reactivateFailTabs.ok).toBe(false);
    expect(reactivateFailTabs.action).toBe("rejected");
    expect(faultyStorage.getItem(keysB.current)).toBe(beforeSnapB);

    // Cas 2 : écriture d'activeTabKey échoue lors de la réactivation -> rollback de tabsKey
    faultyStorage.onSetItem = (key) => {
      if (key === activeTabKey) {
        throw new Error("QuotaExceededError: reactivation activeTabKey");
      }
    };
    const reactivateFailActive = orchestrateMultiProjectJsonImport({
      payload: {
        ...validateAndPrepareJsonProjectImport({
          rawContent: JSON.stringify(snap),
          fileName: "proj-fix-t11.json",
          effectiveUid: UID_A,
        }),
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: first.nextTabs,
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
    });
    expect(reactivateFailActive.ok).toBe(false);
    expect(reactivateFailActive.action).toBe("rejected");
    expect(reactivateFailActive.rollbackOk).toBe(true);
    expect(faultyStorage.getItem(tabsKey)).toBe(beforeTabs);
    expect(faultyStorage.getItem(activeTabKey)).toBe(beforeActiveTab);
    expect(faultyStorage.getItem(keysB.current)).toBe(beforeSnapB);
  });

  it("FIX01-T12 — Import réussi : snapshot, projectSetup, index projets, onglets et onglet actif vérifiés et cohérents", () => {
    const a = seedProjectA(faultyStorage);
    const { tabsKey, activeTabKey } = seedInitialIndexes(faultyStorage, a.tabA);
    const { prepared } = makePreparedProject("proj-fix-t12", "Projet T12", "RECT-T12", "CODE-T12");
    const keysB = buildIsometricAutosaveKeys(UID_A, "proj-fix-t12", PROD_ENV);

    const writeOrder: string[] = [];
    faultyStorage.onSetItem = (key) => {
      writeOrder.push(key);
    };

    const res = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepared,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(true);
    expect(res.action).toBe("opened_new_tab");
    expect(res.targetProjectId).toBe("proj-fix-t12");

    // activeTabKey est strictement écrit EN DERNIER
    expect(writeOrder[writeOrder.length - 1]).toBe(activeTabKey);
    expect(writeOrder.indexOf(INDEX_KEY_A)).toBeLessThan(writeOrder.indexOf(tabsKey));
    expect(writeOrder.indexOf(tabsKey)).toBeLessThan(writeOrder.indexOf(activeTabKey));

    // Cohérence complète relue depuis le stockage
    expect(JSON.parse(faultyStorage.getItem(keysB.current)!).project.id).toBe("proj-fix-t12");
    expect(readScopedProjectSetup(UID_A, "proj-fix-t12", faultyStorage, PROD_ENV)?.projectCode).toBe("CODE-T12");
    expect(pdiReadProjectIndex(PROD_ENV, UID_A).map((e) => e.projectId)).toEqual(["proj-A", "proj-fix-t12"]);
    expect(JSON.parse(faultyStorage.getItem(tabsKey)!)).toHaveLength(2);
    expect(faultyStorage.getItem(activeTabKey)).toBe(res.nextActiveTabId);
  });

  it("FIX01-T13 — Régression A/B et projets tiers : un import échoué ou réussi n'altère jamais A ni les autres projets", () => {
    const a = seedProjectA(faultyStorage);
    const otherSetup = makeSetup({ projectName: "Projet Tiers C", projectCode: "CODE-C-TIERS" });
    const otherSnap = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-tiers-C",
        ownerUid: UID_A,
        projectName: "Projet Tiers C",
        projectSetup: otherSetup,
        cad2dEntities: [makeRect("RECT-TIERS-C", 4500, 2000)],
      })
    );
    const keysC = buildIsometricAutosaveKeys(UID_A, "proj-tiers-C", PROD_ENV);
    const setupKeyC = buildScopedProjectSetupKey(UID_A, "proj-tiers-C", PROD_ENV);
    expect(
      flushProjectSnapshotToStorage({
        snapshot: otherSnap,
        currentKey: keysC.current,
        expectedUserUid: UID_A,
        activeProjectKey: "proj-tiers-C",
        engineProjectIdRef: "proj-tiers-C",
        storage: faultyStorage,
        env: PROD_ENV,
      }).ok
    ).toBe(true);
    expect(writeScopedProjectSetup(UID_A, "proj-tiers-C", otherSetup, faultyStorage, PROD_ENV).ok).toBe(true);

    const { tabsKey, activeTabKey } = seedInitialIndexes(faultyStorage, a.tabA);
    const beforeCurrentA = faultyStorage.getItem(a.keysA.current);
    const beforePrevA = faultyStorage.getItem(a.keysA.previous);
    const beforeSetupA = faultyStorage.getItem(buildScopedProjectSetupKey(UID_A, a.projectId, PROD_ENV));
    const beforeCurrentC = faultyStorage.getItem(keysC.current);
    const beforeSetupC = faultyStorage.getItem(setupKeyC);

    // 1. Échec sur import B (index projets bloqué) -> A et C intacts
    faultyStorage.onSetItem = (key) => {
      if (key === INDEX_KEY_A) throw new Error("QuotaExceededError");
    };
    const { prepared: prepFail } = makePreparedProject("proj-B-fail-t13", "B Fail", "RECT-B-FAIL");
    const failRes = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepFail,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
    });
    expect(failRes.ok).toBe(false);
    expect(faultyStorage.getItem(a.keysA.current)).toBe(beforeCurrentA);
    expect(faultyStorage.getItem(a.keysA.previous)).toBe(beforePrevA);
    expect(faultyStorage.getItem(buildScopedProjectSetupKey(UID_A, a.projectId, PROD_ENV))).toBe(beforeSetupA);
    expect(faultyStorage.getItem(keysC.current)).toBe(beforeCurrentC);
    expect(faultyStorage.getItem(setupKeyC)).toBe(beforeSetupC);

    // 2. Import réussi de B -> A et C toujours 100% intacts
    faultyStorage.onSetItem = undefined;
    const { prepared: prepOk } = makePreparedProject("proj-B-ok-t13", "B OK", "RECT-B-OK");
    const okRes = orchestrateMultiProjectJsonImport({
      payload: {
        ...prepOk,
        flushActiveProject: makeFlushSuccess(faultyStorage, a.snapA2, UID_A, a.projectId),
      },
      ownerUid: UID_A,
      workspaceTabs: [a.tabA],
      activeTabId: a.tabA.id,
      activeProjectId: a.projectId,
      storage: faultyStorage,
      env: PROD_ENV,
    });
    expect(okRes.ok).toBe(true);
    expect(faultyStorage.getItem(a.keysA.current)).toBe(beforeCurrentA);
    expect(faultyStorage.getItem(a.keysA.previous)).toBe(beforePrevA);
    expect(faultyStorage.getItem(buildScopedProjectSetupKey(UID_A, a.projectId, PROD_ENV))).toBe(beforeSetupA);
    expect(faultyStorage.getItem(keysC.current)).toBe(beforeCurrentC);
    expect(faultyStorage.getItem(setupKeyC)).toBe(beforeSetupC);
    expect(JSON.parse(faultyStorage.getItem(tabsKey)!)).toHaveLength(2);
    expect(faultyStorage.getItem(activeTabKey)).toBe(okRes.nextActiveTabId);
  });
});

