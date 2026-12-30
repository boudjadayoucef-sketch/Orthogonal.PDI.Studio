/**
 * ORTHOGONAL PD&I STUDIO — LOT P0-1 R2.2 FIX-02 R2
 * IDENTITÉ MÉTIER PERSISTANTE & DÉDUPLICATION DES EXEMPLES ET DÉMOS
 * Suite de tests ciblés : DEDUP-01 à DEDUP-13
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CAD2D_LAYERS,
  DEFAULT_ENVELOPE_3D,
  DEFAULT_ISO_VIEWPORT,
  DEFAULT_WORKSPACE_VISUAL_STYLE,
  PDI_DEMO_SOURCE_VERSION,
  buildProjectFileV474FromState,
  buildScopedProjectSetupKey,
  buildValidatedDemoProjectImport,
  cloneDemoOrigin,
  cloneProjectSetup,
  computeCanonicalModelFingerprint,
  computeProjectPersistenceFingerprint,
  extractEditorStateFromSnapshot,
  flushProjectSnapshotToStorage,
  hydrateEditorStateFromSnapshot,
  migrateProjectFileV474,
  recoverAndAlignSnapshotFromRaw,
  validateAndPrepareJsonProjectImport,
  writeGuardedScopedProjectSetup,
  type DemoPresetKey,
  type IsoPersistableEditorState,
  type SnapshotFlushResult,
} from "../engine/IsometrieModuleV48d";
import { PDI_DEFAULT_PROJECT_SETUP } from "../engine/pdiTagging";
import { makeNode } from "../core/IsoTopologyGraph";
import { PDI_DEMO_PLANS_50 } from "../demo/pdiDemoCatalog50";
import { buildIsometricAutosaveKeys } from "../state/isometricIdentityMigration";
import {
  orchestrateMultiProjectJsonImport,
  orchestrateMultiProjectPreparedProject,
  pdiReadProjectIndex,
  resolveScopedTabsStorageKeys,
  type PdiWorkspaceTab,
} from "../../app/PdiUnifiedApp";
import type { IsoProjectFileV474, IsoSegment, PipingLine } from "../types/isoGraphTypes";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  public failSetForKey: ((key: string, value: string) => boolean) | null = null;
  public failGetForKey: ((key: string) => boolean) | null = null;

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    if (this.failGetForKey && this.failGetForKey(key)) {
      throw new DOMException(`SecurityError simulé sur lecture ${key}`, "SecurityError");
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
    if (this.failSetForKey && this.failSetForKey(key, value)) {
      throw new DOMException(`QuotaExceededError simulé sur ${key}`, "QuotaExceededError");
    }
    this.map.set(key, String(value));
  }

  snapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of this.map.entries()) out[k] = v;
    return out;
  }
}

const PROD_ENV: Record<string, unknown> = { MODE: "production", PROD: true };
const UID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PROJECT_USER_A = "proj_user_a_dedup";

const H2_01_DEMO_ID = "demo_09_h2_comp_350";
const H2_01_TITLE = "[H2-01] Station Compression H2 350 bar";
const PR_02_DEMO_ID = "demo_17_pr_vapeur_hp";

const ALL_PRESET_KEYS: DemoPresetKey[] = [
  "poste",
  "gare",
  "complexe",
  "chambre_technique",
  "skid_filtration",
];

function makeUserProjectState(
  projectId: string,
  ownerUid: string,
  name: string
): IsoPersistableEditorState {
  const n1 = makeNode("Entrée U", 0, 0, 0, "entree_poste");
  const n2 = makeNode("Sortie U", 10, 0, 0, "sortie_poste");
  const lineId = "line-user-dedup";
  const line: PipingLine = {
    id: lineId,
    lineNumber: "150-USER-001",
    service: "Gaz naturel",
    dn: 150,
    nps: '6"',
    material: "Acier API 5L Gr. B",
    pressureClass: "Class 300",
    schedule: "40",
    designPressure: 50,
    color: "#0EA5E9",
  };
  const seg: IsoSegment = {
    id: `seg_${projectId}_1`,
    fromNodeId: n1.id,
    toNodeId: n2.id,
    fromPortId: n1.ports?.[1]?.id,
    toPortId: n2.ports?.[0]?.id,
    lineId,
    dn: 150,
    pn: "Class 300",
    material: "Acier API 5L Gr. B",
    length: 10,
    type: "straight",
    fittings: [],
  };
  return {
    projectId,
    ownerUid,
    projectName: name,
    wilaya: "Site Utilisateur",
    pressDesign: 50,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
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
    isoSnapStep: 0.5,
    viewport: { ...DEFAULT_ISO_VIEWPORT },
    workspaceVisualStyle: { ...DEFAULT_WORKSPACE_VISUAL_STYLE },
    tagDisplay: false,
  };
}

function seedActiveUserProject(
  storage: Storage,
  uid: string,
  projectId: string,
  name: string
): {
  tab: PdiWorkspaceTab;
  snapshot: IsoProjectFileV474;
  flushActiveProject: () => SnapshotFlushResult;
} {
  const state = makeUserProjectState(projectId, uid, name);
  const snapshot = buildProjectFileV474FromState(state);
  const keys = buildIsometricAutosaveKeys(uid, projectId, PROD_ENV);
  const flushRes = flushProjectSnapshotToStorage({
    snapshot,
    currentKey: keys.current,
    previousKey: keys.previous,
    expectedUserUid: uid,
    activeProjectKey: projectId,
    engineProjectIdRef: projectId,
    forceEvenIfEmpty: true,
    storage,
    env: PROD_ENV,
  });
  expect(flushRes.ok).toBe(true);
  const setupRes = writeGuardedScopedProjectSetup({
    userUid: uid,
    activeProjectKey: projectId,
    engineProjectIdRef: projectId,
    snapshotProjectId: projectId,
    setup: state.projectSetup,
    storage,
    env: PROD_ENV,
  });
  expect(setupRes.ok).toBe(true);

  const tab: PdiWorkspaceTab = {
    id: `tab_${projectId}`,
    title: name,
    module: "isometric",
    projectId,
    dirty: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const { tabsKey, activeTabKey } = resolveScopedTabsStorageKeys(uid, PROD_ENV);
  storage.setItem(tabsKey, JSON.stringify([tab]));
  storage.setItem(activeTabKey, tab.id);

  return {
    tab,
    snapshot,
    flushActiveProject: () =>
      flushProjectSnapshotToStorage({
        snapshot,
        currentKey: keys.current,
        previousKey: keys.previous,
        expectedUserUid: uid,
        activeProjectKey: projectId,
        engineProjectIdRef: projectId,
        forceEvenIfEmpty: true,
        storage,
        env: PROD_ENV,
      }),
  };
}

function readStoredSnapshot(storage: Storage, uid: string, projectId: string): IsoProjectFileV474 {
  const keys = buildIsometricAutosaveKeys(uid, projectId, PROD_ENV);
  const raw = storage.getItem(keys.current);
  expect(raw).not.toBeNull();
  return JSON.parse(raw!) as IsoProjectFileV474;
}

/**
 * Exécute le véritable chemin commun de restauration/hydratation utilisé par le composant React
 * IsometrieModule :
 * recoverAndAlignSnapshotFromRaw (tryLoad) -> hydrateEditorStateFromSnapshot (applyProjectSnapshot)
 * -> buildProjectFileV474FromState (buildProjectFileV474) -> flushProjectSnapshotToStorage (autosave).
 */
function simulateEngineHydrateAndFlush(
  storage: Storage,
  uid: string,
  projectId: string,
  overrides?: Partial<IsoPersistableEditorState>
): IsoProjectFileV474 {
  const keys = buildIsometricAutosaveKeys(uid, projectId, PROD_ENV);
  const raw = storage.getItem(keys.current);
  expect(raw).not.toBeNull();
  const recovered = recoverAndAlignSnapshotFromRaw({
    raw: raw!,
    userUid: uid,
    activeProjectKey: projectId,
  });
  expect(recovered).not.toBeNull();
  let appliedRestored: ReturnType<typeof extractEditorStateFromSnapshot> | null = null;
  const { editorState } = hydrateEditorStateFromSnapshot(recovered!, {
    ownerUid: uid,
    onApplyRestored: (restored) => {
      appliedRestored = restored;
    },
  });
  expect(appliedRestored).not.toBeNull();
  const rebuilt = buildProjectFileV474FromState({
    ...editorState,
    updatedAt: "2026-02-15T12:34:56.000Z",
    ...overrides,
  });

  const flushRes = flushProjectSnapshotToStorage({
    snapshot: rebuilt,
    currentKey: keys.current,
    previousKey: keys.previous,
    expectedUserUid: uid,
    activeProjectKey: projectId,
    engineProjectIdRef: projectId,
    forceEvenIfEmpty: true,
    storage,
    env: PROD_ENV,
  });
  expect(flushRes.ok).toBe(true);
  return rebuilt;
}

describe("P0-1 R2.2 FIX-02 R2 — Identité métier et déduplication des Démos (DEDUP-01..13)", () => {
  let memoryStorage: MemoryStorage;

  beforeEach(() => {
    memoryStorage = new MemoryStorage();
    vi.stubGlobal("localStorage", memoryStorage);
    vi.stubGlobal("window", { localStorage: memoryStorage });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("DEDUP-01 — Cycle réel complet (ouverture -> hydratation -> autosave -> réouverture H2-01) : réactivation sans doublon ni réécriture", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");

    const open1 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    // Viewport normalisé à 6 clés dès la construction
    expect(open1.prepared.snapshot.workspace.viewport).toEqual(DEFAULT_ISO_VIEWPORT);

    const r1 = orchestrateMultiProjectPreparedProject({
      payload: { ...open1.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(r1.ok).toBe(true);
    expect(r1.action).toBe("opened_new_tab");
    expect(r1.nextTabs).toHaveLength(2);
    const demoProjectId = r1.targetProjectId!;

    // Simule hydratation réelle + réécriture autosave par le moteur
    const flushed = simulateEngineHydrateAndFlush(memoryStorage, UID_A, demoProjectId);
    const demoKeys = buildIsometricAutosaveKeys(UID_A, demoProjectId, PROD_ENV);
    const rawBeforeReopen = memoryStorage.getItem(demoKeys.current);
    const indexBeforeReopen = pdiReadProjectIndex(PROD_ENV, UID_A);
    expect(flushed.project.demoOrigin?.sourceDemoId).toBe(H2_01_DEMO_ID);

    // Deuxième ouverture du même Demo H2-01
    const open2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r2 = orchestrateMultiProjectPreparedProject({
      payload: { ...open2.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: r1.nextTabs,
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(r2.ok).toBe(true);
    expect(r2.action).toBe("reactivated_existing_tab");
    expect(r2.alreadyModified).toBe(false);
    expect(r2.targetProjectId).toBe(demoProjectId);
    expect(r2.targetTabId).toBe(r1.targetTabId);
    expect(r2.nextTabs).toHaveLength(2);
    expect(r2.nextActiveTabId).toBe(r1.targetTabId);
    // Zéro réécriture du snapshot et zéro nouvelle entrée dans l'index
    expect(memoryStorage.getItem(demoKeys.current)).toBe(rawBeforeReopen);
    expect(pdiReadProjectIndex(PROD_ENV, UID_A)).toEqual(indexBeforeReopen);
  });

  it("DEDUP-02 — Modification complète du viewport (zoom, panX, panY, viewMode, yaw, pitch) : réactivation et viewport préservé", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const open1 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r1 = orchestrateMultiProjectPreparedProject({
      payload: { ...open1.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    const customViewport = {
      zoom: 2.35,
      panX: 142.5,
      panY: -88.25,
      viewMode: "orbit3d",
      yaw: 0.72,
      pitch: 0.41,
    };
    simulateEngineHydrateAndFlush(memoryStorage, UID_A, r1.targetProjectId!, {
      viewport: customViewport,
    });

    const open2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r2 = orchestrateMultiProjectPreparedProject({
      payload: { ...open2.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: r1.nextTabs,
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(r2.ok).toBe(true);
    expect(r2.action).toBe("reactivated_existing_tab");
    expect(r2.alreadyModified).toBe(false);
    expect(r2.nextTabs).toHaveLength(2);
    expect(readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!).workspace.viewport).toEqual(
      customViewport
    );
  });

  it("DEDUP-03 — Modification des préférences d'affichage workspace : réactivation sans doublon et préférences préservées", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const open1 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r1 = orchestrateMultiProjectPreparedProject({
      payload: { ...open1.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    const customVisualStyle = {
      pipeStrokeScale: 1.8,
      cad2dStrokeScale: 0.7,
      defaultPipeColor: "#F97316",
      defaultCadColor: "#94A3B8",
      colorByService: true,
    };
    const beforeSnap = readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!);
    const afterSnap = simulateEngineHydrateAndFlush(memoryStorage, UID_A, r1.targetProjectId!, {
      showGrid: false,
      showDimensions: false,
      showPipeLabels: false,
      showLabels: false,
      showWelds: false,
      isoSnapStep: 1.0,
      workspaceVisualStyle: customVisualStyle,
      tagDisplay: true,
    });

    // Vérifie que computeCanonicalModelFingerprint ignore workspace, contrairement à computeProjectPersistenceFingerprint
    expect(computeCanonicalModelFingerprint(afterSnap)).toBe(
      computeCanonicalModelFingerprint(beforeSnap)
    );
    expect(computeProjectPersistenceFingerprint(afterSnap)).not.toBe(
      computeProjectPersistenceFingerprint(beforeSnap)
    );

    const open2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r2 = orchestrateMultiProjectPreparedProject({
      payload: { ...open2.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: r1.nextTabs,
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(r2.ok).toBe(true);
    expect(r2.action).toBe("reactivated_existing_tab");
    expect(r2.nextTabs).toHaveLength(2);
    const saved = readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!).workspace;
    expect(saved.showGrid).toBe(false);
    expect(saved.showDimensions).toBe(false);
    expect(saved.showPipeLabels).toBe(false);
    expect(saved.showLabels).toBe(false);
    expect(saved.showWelds).toBe(false);
    expect(saved.isoSnapStep).toBe(1.0);
    expect(saved.workspaceVisualStyle).toEqual(customVisualStyle);
    expect(saved.tagDisplay).toBe(true);
  });

  it("DEDUP-04 — Deux Démos différents (H2-01 et PR-02) ouvrent 2 onglets indépendants avec origines distinctes", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const openH2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r1 = orchestrateMultiProjectPreparedProject({
      payload: { ...openH2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    const openPr = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: PR_02_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r2 = orchestrateMultiProjectPreparedProject({
      payload: { ...openPr.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: r1.nextTabs,
      activeTabId: r1.nextActiveTabId,
      activeProjectId: r1.targetProjectId!,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r2.action).toBe("opened_new_tab");
    expect(r2.nextTabs).toHaveLength(3);
    expect(r1.targetProjectId).not.toBe(r2.targetProjectId);
    expect(readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!).project.demoOrigin?.sourceDemoId).toBe(
      H2_01_DEMO_ID
    );
    expect(readStoredSnapshot(memoryStorage, UID_A, r2.targetProjectId!).project.demoOrigin?.sourceDemoId).toBe(
      PR_02_DEMO_ID
    );
  });

  it("DEDUP-05 — Cas B : Demo modifié sur son modèle métier réactive l'onglet existant avec alerte explicite, zéro écrasement et zéro doublon", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const open1 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r1 = orchestrateMultiProjectPreparedProject({
      payload: { ...open1.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    const originalSnap = readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!);
    const modifiedSnap = simulateEngineHydrateAndFlush(memoryStorage, UID_A, r1.targetProjectId!, {
      projectName: "[H2-01] Modifié par ingénieur",
      pressDesign: 420,
    });
    expect(modifiedSnap.project.demoOrigin?.baseModelFingerprint).toBe(
      originalSnap.project.demoOrigin?.baseModelFingerprint
    );
    expect(computeCanonicalModelFingerprint(modifiedSnap)).not.toBe(
      modifiedSnap.project.demoOrigin?.baseModelFingerprint
    );

    const open2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r2 = orchestrateMultiProjectPreparedProject({
      payload: { ...open2.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: r1.nextTabs,
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(r2.ok).toBe(true);
    expect(r2.action).toBe("reactivated_existing_tab");
    expect(r2.alreadyModified).toBe(true);
    expect(r2.reason).toMatch(/modifications utilisateur/i);
    expect(r2.targetProjectId).toBe(r1.targetProjectId);
    expect(r2.nextTabs).toHaveLength(2);
    const preserved = readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!);
    expect(preserved.project.name).toBe("[H2-01] Modifié par ingénieur");
    expect(preserved.project.pressDesign).toBe(420);
    expect(preserved.project.demoOrigin?.sourceDemoId).toBe(H2_01_DEMO_ID);
  });

  it("DEDUP-06 — Projet utilisateur portant le même nom que H2-01 (sans demoOrigin) : jamais confondu avec H2-01", () => {
    const seededSameName = seedActiveUserProject(memoryStorage, UID_A, "proj_user_same_name", H2_01_TITLE);
    const openH2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r = orchestrateMultiProjectPreparedProject({
      payload: { ...openH2.prepared, flushActiveProject: seededSameName.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededSameName.tab],
      activeTabId: seededSameName.tab.id,
      activeProjectId: "proj_user_same_name",
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(r.ok).toBe(true);
    expect(r.action).toBe("opened_new_tab");
    expect(r.nextTabs).toHaveLength(2);
    expect(r.targetProjectId).not.toBe("proj_user_same_name");
    expect(readStoredSnapshot(memoryStorage, UID_A, "proj_user_same_name").project.demoOrigin).toBeUndefined();
    expect(readStoredSnapshot(memoryStorage, UID_A, r.targetProjectId!).project.demoOrigin?.sourceDemoId).toBe(
      H2_01_DEMO_ID
    );
  });

  it("DEDUP-07 — Provenance PdiDemoOrigin persistée et survivant à migration/hydratation/sérialisation pour les 5 présets et les 50 plans", () => {
    for (const presetKey of ALL_PRESET_KEYS) {
      const built = buildValidatedDemoProjectImport({
        request: { kind: "preset", presetKey },
        effectiveUid: UID_A,
      });
      const origin = built.prepared.snapshot.project.demoOrigin;
      expect(origin).toBeDefined();
      expect(origin?.sourceType).toBe("demo_preset");
      expect(origin?.sourceDemoId).toBe(presetKey);
      expect(origin?.sourceVersion).toBe(PDI_DEMO_SOURCE_VERSION);
      expect(origin?.canonicalProjectId).toBe(built.prepared.snapshot.project.id);
      expect(origin?.baseModelFingerprint).toBe(
        computeCanonicalModelFingerprint(built.prepared.snapshot)
      );

      const migrated = migrateProjectFileV474(
        JSON.parse(JSON.stringify(built.prepared.snapshot)),
        UID_A
      );
      expect(cloneDemoOrigin(migrated.project.demoOrigin)).toEqual(origin);
    }

    for (const plan of PDI_DEMO_PLANS_50) {
      const built = buildValidatedDemoProjectImport({
        request: { kind: "catalog", demoId: plan.id },
        effectiveUid: UID_A,
      });
      const origin = built.prepared.snapshot.project.demoOrigin;
      expect(origin).toBeDefined();
      expect(origin?.sourceType).toBe("demo_catalog");
      expect(origin?.sourceDemoId).toBe(plan.id);
      expect(origin?.baseModelFingerprint).toBe(
        computeCanonicalModelFingerprint(built.prepared.snapshot)
      );
    }
  });

  it("DEDUP-08 — Compatibilité historique contrôlée : onglet pré-R2 sans demoOrigin reconnu si unique et modèle strictement identique ; rejet si ambigu", () => {
    const builtH2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const { demoOrigin: _strip, ...projectWithoutOrigin } = builtH2.prepared.snapshot.project;
    const legacyId = "proj_legacy_h2_001";
    const legacySnapshot: IsoProjectFileV474 = {
      ...builtH2.prepared.snapshot,
      project: {
        ...projectWithoutOrigin,
        id: legacyId,
        ownerUid: UID_A,
      },
      workspace: {
        ...builtH2.prepared.snapshot.workspace,
        viewport: { zoom: 1.75, panX: 40, panY: -20 },
      },
    };
    const legacyKeys = buildIsometricAutosaveKeys(UID_A, legacyId, PROD_ENV);
    memoryStorage.setItem(legacyKeys.current, JSON.stringify(legacySnapshot));
    const legacyTab: PdiWorkspaceTab = {
      id: "tab_legacy_1",
      title: "Nom arbitraire ancien",
      module: "isometric",
      projectId: legacyId,
      dirty: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const rSingle = orchestrateMultiProjectPreparedProject({
      payload: { ...builtH2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab, legacyTab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rSingle.ok).toBe(true);
    expect(rSingle.action).toBe("reactivated_existing_tab");
    expect(rSingle.targetProjectId).toBe(legacyId);
    expect(rSingle.targetTabId).toBe(legacyTab.id);
    expect(rSingle.nextTabs).toHaveLength(2);
    // Zéro réécriture ou suppression du snapshot historique
    expect(memoryStorage.getItem(legacyKeys.current)).toBe(JSON.stringify(legacySnapshot));

    // Cas ambigu : deux onglets historiques identiques sans demoOrigin -> aucune fusion ni suppression auto
    const legacyId2 = "proj_legacy_h2_002";
    const legacyKeys2 = buildIsometricAutosaveKeys(UID_A, legacyId2, PROD_ENV);
    memoryStorage.setItem(
      legacyKeys2.current,
      JSON.stringify({ ...legacySnapshot, project: { ...legacySnapshot.project, id: legacyId2 } })
    );
    const legacyTab2: PdiWorkspaceTab = {
      id: "tab_legacy_2",
      title: "Doublon historique",
      module: "isometric",
      projectId: legacyId2,
      dirty: false,
      createdAt: "2026-01-02T00:00:00.000Z",
    };
    const rAmbiguous = orchestrateMultiProjectPreparedProject({
      payload: { ...builtH2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab, legacyTab, legacyTab2],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rAmbiguous.ok).toBe(false);
    expect(rAmbiguous.action).toBe("rejected");
    expect(rAmbiguous.reason).toMatch(/historiques identiques/i);
    expect(rAmbiguous.nextTabs).toHaveLength(3);
  });

  it("DEDUP-09 — Import JSON standard sans demoOrigin (même nom ou même géométrie) : jamais dédupliqué contre un Demo", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const openH2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const rDemo = orchestrateMultiProjectPreparedProject({
      payload: { ...openH2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rDemo.ok).toBe(true);

    // JSON externe identique géométriquement & même nom, mais avec ID propre et SANS demoOrigin
    const { demoOrigin: _omit, ...rawProjNoOrigin } = openH2.prepared.snapshot.project;
    const jsonExternal: IsoProjectFileV474 = {
      ...openH2.prepared.snapshot,
      project: {
        ...rawProjNoOrigin,
        id: "proj_json_clone_of_h2",
      },
    };
    const jsonPrepared = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(jsonExternal),
      fileName: "h2_export_externe.json",
      effectiveUid: UID_A,
    });
    expect(jsonPrepared.snapshot.project.demoOrigin).toBeUndefined();

    const rJson = orchestrateMultiProjectJsonImport({
      payload: { ...jsonPrepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: rDemo.nextTabs,
      activeTabId: rDemo.nextActiveTabId,
      activeProjectId: rDemo.targetProjectId!,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(rJson.ok).toBe(true);
    expect(rJson.action).toBe("opened_new_tab");
    expect(rJson.targetProjectId).toBe("proj_json_clone_of_h2");
    expect(rJson.nextTabs).toHaveLength(3);
  });

  it("DEDUP-10 — Emplacement existant mais illisible / owner_mismatch / erreur stockage : jamais considéré libre ni écrasé", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const openH2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const canonicalId = openH2.prepared.snapshot.project.id;
    const canonicalKeys = buildIsometricAutosaveKeys(UID_A, canonicalId, PROD_ENV);

    // 1. JSON corrompu sur un emplacement fermé -> copie sur nouvel ID sans écraser
    memoryStorage.setItem(canonicalKeys.current, "{corrupted-json");
    const rCorruptClosed = orchestrateMultiProjectPreparedProject({
      payload: { ...openH2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rCorruptClosed.ok).toBe(true);
    expect(rCorruptClosed.action).toBe("opened_copy_new_id");
    expect(rCorruptClosed.targetProjectId).not.toBe(canonicalId);
    expect(memoryStorage.getItem(canonicalKeys.current)).toBe("{corrupted-json");

    // 2. owner_mismatch sur onglet ouvert -> rejet explicite sans écrasement
    const foreignSnap = {
      ...openH2.prepared.snapshot,
      project: { ...openH2.prepared.snapshot.project, ownerUid: UID_B },
    };
    memoryStorage.setItem(canonicalKeys.current, JSON.stringify(foreignSnap));
    const tabSameId: PdiWorkspaceTab = {
      id: "tab_foreign",
      title: H2_01_TITLE,
      module: "isometric",
      projectId: canonicalId,
      dirty: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const rMismatch = orchestrateMultiProjectPreparedProject({
      payload: { ...openH2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab, tabSameId],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rMismatch.ok).toBe(false);
    expect(rMismatch.action).toBe("rejected");
    expect(JSON.parse(memoryStorage.getItem(canonicalKeys.current)!).project.ownerUid).toBe(UID_B);

    // 3. Erreur de lecture stockage sur onglet ouvert -> rejet explicite
    memoryStorage.failGetForKey = (k) => k === canonicalKeys.current;
    const rReadErr = orchestrateMultiProjectPreparedProject({
      payload: { ...openH2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab, tabSameId],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    memoryStorage.failGetForKey = null;
    expect(rReadErr.ok).toBe(false);
    expect(rReadErr.action).toBe("rejected");
  });

  it("DEDUP-11 — Isolation multi-utilisateurs : UID_A et UID_B ouvrent chacun H2-01 dans des espaces totalement séparés", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const openA = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const rA = orchestrateMultiProjectPreparedProject({
      payload: { ...openA.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    const openB = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_B,
    });
    const rB = orchestrateMultiProjectPreparedProject({
      payload: { ...openB.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_B,
      workspaceTabs: [],
      activeTabId: null,
      activeProjectId: "default",
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(rA.ok).toBe(true);
    expect(rB.ok).toBe(true);
    expect(rB.action).toBe("opened_new_tab");
    expect(buildIsometricAutosaveKeys(UID_A, rA.targetProjectId!, PROD_ENV).current).not.toBe(
      buildIsometricAutosaveKeys(UID_B, rB.targetProjectId!, PROD_ENV).current
    );
    expect(pdiReadProjectIndex(PROD_ENV, UID_A).some((e) => e.projectId === rA.targetProjectId)).toBe(true);
    expect(pdiReadProjectIndex(PROD_ENV, UID_B).some((e) => e.projectId === rB.targetProjectId)).toBe(true);
    expect(pdiReadProjectIndex(PROD_ENV, UID_B).some((e) => e.projectId === PROJECT_USER_A)).toBe(false);
  });

  it("DEDUP-12 — Préférences globales localStorage (workspaceVisualStyle / tagDisplay / pipeStrokeScale) isolées de applyProjectSnapshot et de la réactivation Démo", () => {
    const engineSrc = fs.readFileSync(
      path.resolve("src/pdi/isometric/engine/IsometrieModuleV48d.tsx"),
      "utf8"
    );

    // Aucun useEffect ne doit réécrire aveuglément ces clés globales au montage / lors de applyProjectSnapshot
    expect(engineSrc).not.toMatch(
      /useEffect\(\(\)\s*=>\s*\{\s*try\s*\{\s*window\.localStorage\.setItem\("pdi\.workspaceVisualStyle\.v1"/
    );
    expect(engineSrc).not.toMatch(
      /useEffect\(\(\)\s*=>\s*\{\s*try\s*\{\s*window\.localStorage\.setItem\("pdi\.tagDisplay\.v1"/
    );
    expect(engineSrc).not.toMatch(
      /useEffect\(\(\)\s*=>\s*\{\s*try\s*\{\s*window\.localStorage\.setItem\("pdi\.pipeStrokeScale\.v1"/
    );
    // Persistance globale conservée uniquement sur actions utilisateur explicites
    expect(engineSrc).toContain("const updateUserWorkspaceVisualStyle =");
    expect(engineSrc).toContain("const updateUserTagDisplay =");
    // Et applyProjectSnapshot met bien à jour l'état local + demoOriginRef
    expect(engineSrc).toContain("demoOriginRef.current = restored.demoOrigin || null;");
    expect(engineSrc).toContain("demoOrigin: demoOriginRef.current || undefined,");
  });

  it("DEDUP-13 — Atomicité FIX-01 lors de la réactivation et de l'ouverture Démo : rollback complet si échec d'écriture des index", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const { tabsKey, activeTabKey } = resolveScopedTabsStorageKeys(UID_A, PROD_ENV);

    // 1. Échec sur activeTabKey lors de l'ouverture initiale d'un Démo -> rollback complet
    const beforeOpen = memoryStorage.snapshot();
    const open1 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    memoryStorage.failSetForKey = (k) => k === activeTabKey;
    const rFailOpen = orchestrateMultiProjectPreparedProject({
      payload: { ...open1.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    memoryStorage.failSetForKey = null;
    expect(rFailOpen.ok).toBe(false);
    expect(rFailOpen.rollbackOk).toBe(true);
    expect(memoryStorage.snapshot()).toEqual(beforeOpen);

    // 2. Ouverture nominale puis échec sur activeTabKey lors de la réactivation -> rollback complet
    const rOk = orchestrateMultiProjectPreparedProject({
      payload: { ...open1.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rOk.ok).toBe(true);
    const tabsBeforeFailReact = memoryStorage.getItem(tabsKey);
    const activeBeforeFailReact = memoryStorage.getItem(activeTabKey);
    memoryStorage.failSetForKey = (k) => k === activeTabKey;
    const rFailReact = orchestrateMultiProjectPreparedProject({
      payload: { ...open1.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: rOk.nextTabs,
      activeTabId: rOk.nextActiveTabId,
      activeProjectId: rOk.targetProjectId!,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    memoryStorage.failSetForKey = null;
    expect(rFailReact.ok).toBe(false);
    expect(rFailReact.rollbackOk).toBe(true);
    expect(memoryStorage.getItem(tabsKey)).toBe(tabsBeforeFailReact);
    expect(memoryStorage.getItem(activeTabKey)).toBe(activeBeforeFailReact);
  });
});

describe("P0-1 R2.2 FIX-02 R2 — Validation ciblée et sécurisation (VAL-01..10)", () => {
  let memoryStorage: MemoryStorage;

  beforeEach(() => {
    memoryStorage = new MemoryStorage();
    vi.stubGlobal("localStorage", memoryStorage);
    vi.stubGlobal("window", { localStorage: memoryStorage });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("VAL-01 — Hydratation réelle partagée : recoverAndAlignSnapshotFromRaw -> hydrateEditorStateFromSnapshot -> buildProjectFileV474FromState -> autosave -> réouverture", () => {
    const engineSrc = fs.readFileSync(
      path.resolve("src/pdi/isometric/engine/IsometrieModuleV48d.tsx"),
      "utf8"
    );
    expect(engineSrc).toContain("hydrateEditorStateFromSnapshot(snapshot,");
    expect(engineSrc).toContain("recoverAndAlignSnapshotFromRaw({");

    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const open1 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r1 = orchestrateMultiProjectPreparedProject({
      payload: { ...open1.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(r1.ok).toBe(true);
    const demoId = r1.targetProjectId!;

    // Passe par le véritable chemin partagé de récupération + hydratation + sérialisation + autosave
    const flushed = simulateEngineHydrateAndFlush(memoryStorage, UID_A, demoId);
    expect(flushed.project.demoOrigin?.sourceDemoId).toBe(H2_01_DEMO_ID);
    expect(flushed.workspace.viewport).toEqual(DEFAULT_ISO_VIEWPORT);

    const open2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r2 = orchestrateMultiProjectPreparedProject({
      payload: { ...open2.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: r1.nextTabs,
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(r2.ok).toBe(true);
    expect(r2.action).toBe("reactivated_existing_tab");
    expect(r2.alreadyModified).toBe(false);
    expect(r2.nextTabs).toHaveLength(2);
    expect(r2.targetProjectId).toBe(demoId);
  });

  it("VAL-02 — Modification viewport (zoom, panX, panY, yaw, pitch) via le chemin commun de restauration puis réouverture sans doublon", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const open1 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r1 = orchestrateMultiProjectPreparedProject({
      payload: { ...open1.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    const movedViewport = {
      zoom: 1.92,
      panX: -64,
      panY: 118,
      viewMode: "orbit3d",
      yaw: 1.15,
      pitch: 0.33,
    };
    simulateEngineHydrateAndFlush(memoryStorage, UID_A, r1.targetProjectId!, {
      viewport: movedViewport,
    });

    const open2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r2 = orchestrateMultiProjectPreparedProject({
      payload: { ...open2.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: r1.nextTabs,
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(r2.ok).toBe(true);
    expect(r2.action).toBe("reactivated_existing_tab");
    expect(r2.nextTabs).toHaveLength(2);
    expect(readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!).workspace.viewport).toEqual(
      movedViewport
    );
  });

  it("VAL-03 — Conservation des modifications métier utilisateur sur un Demo authentique avec demoOrigin", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const open1 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r1 = orchestrateMultiProjectPreparedProject({
      payload: { ...open1.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    const snapBefore = readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!);
    const modifiedSegments = snapBefore.model.segments.map((s, idx) =>
      idx === 0 ? { ...s, dn: 250 } : s
    );
    simulateEngineHydrateAndFlush(memoryStorage, UID_A, r1.targetProjectId!, {
      projectName: "[H2-01] Révision ingénieur",
      pressDesign: 410,
      segments: modifiedSegments,
    });

    const open2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r2 = orchestrateMultiProjectPreparedProject({
      payload: { ...open2.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: r1.nextTabs,
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(r2.ok).toBe(true);
    expect(r2.action).toBe("reactivated_existing_tab");
    expect(r2.alreadyModified).toBe(true);
    expect(r2.nextTabs).toHaveLength(2);
    const preserved = readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!);
    expect(preserved.project.name).toBe("[H2-01] Révision ingénieur");
    expect(preserved.project.pressDesign).toBe(410);
    expect(preserved.model.segments[0].dn).toBe(250);
    expect(preserved.project.demoOrigin?.sourceDemoId).toBe(H2_01_DEMO_ID);
  });

  it("VAL-04 — Ancien onglet portant le même canonicalProjectId sans demoOrigin et empreinte strictement identique : reconnu sans écraser ni attribuer demoOrigin", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const openH2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const canonicalId = openH2.prepared.snapshot.project.id;
    const { demoOrigin: _strip, ...projectWithoutOrigin } = openH2.prepared.snapshot.project;
    const historicalSameIdSnap: IsoProjectFileV474 = {
      ...openH2.prepared.snapshot,
      project: {
        ...projectWithoutOrigin,
        id: canonicalId,
        ownerUid: UID_A,
        updatedAt: "2025-12-01T08:00:00.000Z",
      },
      workspace: {
        ...openH2.prepared.snapshot.workspace,
        viewport: { zoom: 1.4, panX: 25, panY: -10 },
      },
    };
    const keys = buildIsometricAutosaveKeys(UID_A, canonicalId, PROD_ENV);
    const rawBefore = JSON.stringify(historicalSameIdSnap);
    memoryStorage.setItem(keys.current, rawBefore);
    const historicalTab: PdiWorkspaceTab = {
      id: "tab_hist_canonical",
      title: "Ancien titre quelconque",
      module: "isometric",
      projectId: canonicalId,
      dirty: false,
      createdAt: "2025-12-01T08:00:00.000Z",
    };

    const r = orchestrateMultiProjectPreparedProject({
      payload: { ...openH2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab, historicalTab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(r.ok).toBe(true);
    expect(r.action).toBe("reactivated_existing_tab");
    expect(r.alreadyModified).toBe(false);
    expect(r.targetProjectId).toBe(canonicalId);
    expect(r.targetTabId).toBe(historicalTab.id);
    expect(r.nextTabs).toHaveLength(2);
    // Zéro réécriture, zéro attribution arbitraire de demoOrigin dans le snapshot ou l'onglet
    expect(memoryStorage.getItem(keys.current)).toBe(rawBefore);
    expect(JSON.parse(memoryStorage.getItem(keys.current)!).project.demoOrigin).toBeUndefined();
    expect(r.nextTabs.find((t) => t.id === historicalTab.id)?.demoOrigin).toBeUndefined();
  });

  it("VAL-05 — Ancien onglet portant le même canonicalProjectId sans demoOrigin et empreinte différente (même nom) : jamais reconnu comme Demo, zéro attribution d'origine", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const openH2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const canonicalId = openH2.prepared.snapshot.project.id;
    const { demoOrigin: _strip, ...projectWithoutOrigin } = openH2.prepared.snapshot.project;
    const divergedHistoricalSnap: IsoProjectFileV474 = {
      ...openH2.prepared.snapshot,
      project: {
        ...projectWithoutOrigin,
        id: canonicalId,
        ownerUid: UID_A,
        name: H2_01_TITLE, // Même nom exact, ne doit jamais suffire
        pressDesign: 999,
      },
    };
    const keys = buildIsometricAutosaveKeys(UID_A, canonicalId, PROD_ENV);
    const rawBefore = JSON.stringify(divergedHistoricalSnap);
    memoryStorage.setItem(keys.current, rawBefore);
    const divergedTab: PdiWorkspaceTab = {
      id: "tab_hist_diverged",
      title: H2_01_TITLE,
      module: "isometric",
      projectId: canonicalId,
      dirty: false,
      createdAt: "2025-12-01T08:00:00.000Z",
    };

    const r = orchestrateMultiProjectPreparedProject({
      payload: { ...openH2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab, divergedTab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(r.ok).toBe(true);
    expect(r.action).toBe("opened_copy_new_id");
    expect(r.targetProjectId).not.toBe(canonicalId);
    expect(r.nextTabs).toHaveLength(3);
    expect(r.reason).toMatch(/sans origine démo et empreinte métier différente/i);
    // Projet historique existant 100% intact et sans demoOrigin attribué
    expect(memoryStorage.getItem(keys.current)).toBe(rawBefore);
    expect(JSON.parse(memoryStorage.getItem(keys.current)!).project.demoOrigin).toBeUndefined();
    expect(r.nextTabs.find((t) => t.id === divergedTab.id)?.demoOrigin).toBeUndefined();
  });

  it("VAL-06 — Collision d'identifiant entre Demo et projet utilisateur (ouvert ou fermé) : projet utilisateur intact, copie isolée pour la Demo", () => {
    const openH2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const canonicalId = openH2.prepared.snapshot.project.id;

    // 1. Projet utilisateur ouvert portant exactement canonicalId + même nom
    const seededUserCollision = seedActiveUserProject(memoryStorage, UID_A, canonicalId, H2_01_TITLE);
    const keys = buildIsometricAutosaveKeys(UID_A, canonicalId, PROD_ENV);
    const rawUserBefore = memoryStorage.getItem(keys.current);

    const rOpen = orchestrateMultiProjectPreparedProject({
      payload: { ...openH2.prepared, flushActiveProject: seededUserCollision.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededUserCollision.tab],
      activeTabId: seededUserCollision.tab.id,
      activeProjectId: canonicalId,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rOpen.ok).toBe(true);
    expect(rOpen.action).toBe("opened_copy_new_id");
    expect(rOpen.targetProjectId).not.toBe(canonicalId);
    expect(memoryStorage.getItem(keys.current)).toBe(rawUserBefore);
    expect(JSON.parse(memoryStorage.getItem(keys.current)!).project.demoOrigin).toBeUndefined();

    // 2. Projet utilisateur fermé portant canonicalId -> copie isolée sans écrasement
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const rClosed = orchestrateMultiProjectPreparedProject({
      payload: { ...openH2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rClosed.ok).toBe(true);
    expect(rClosed.action).toBe("opened_copy_new_id");
    expect(rClosed.targetProjectId).not.toBe(canonicalId);
    expect(memoryStorage.getItem(keys.current)).toBe(rawUserBefore);
  });

  it("VAL-07 — Erreur de lecture ou JSON corrompu sur un snapshot historique sans demoOrigin : ni écrasement ni attribution d'origine", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const openH2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const canonicalId = openH2.prepared.snapshot.project.id;
    const keys = buildIsometricAutosaveKeys(UID_A, canonicalId, PROD_ENV);
    const histTab: PdiWorkspaceTab = {
      id: "tab_hist_err",
      title: H2_01_TITLE,
      module: "isometric",
      projectId: canonicalId,
      dirty: false,
      createdAt: "2025-12-01T08:00:00.000Z",
    };

    // JSON illisible
    memoryStorage.setItem(keys.current, "{broken-historical-json");
    const rInvalid = orchestrateMultiProjectPreparedProject({
      payload: { ...openH2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab, histTab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rInvalid.ok).toBe(false);
    expect(rInvalid.action).toBe("rejected");
    expect(memoryStorage.getItem(keys.current)).toBe("{broken-historical-json");

    // Erreur de lecture stockage
    memoryStorage.failGetForKey = (k) => k === keys.current;
    const rReadErr = orchestrateMultiProjectPreparedProject({
      payload: { ...openH2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab, histTab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    memoryStorage.failGetForKey = null;
    expect(rReadErr.ok).toBe(false);
    expect(rReadErr.action).toBe("rejected");
    expect(memoryStorage.getItem(keys.current)).toBe("{broken-historical-json");
  });

  it("VAL-08 — Non-régression atomicité FIX-01 : rollback complet sur échec d'écriture index projets, onglets ou onglet actif", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const { tabsKey, activeTabKey } = resolveScopedTabsStorageKeys(UID_A, PROD_ENV);
    const indexKey = `pdi.projects.index.v1.user.${UID_A}`;
    const openH2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });

    for (const failKey of [indexKey, tabsKey, activeTabKey]) {
      const before = memoryStorage.snapshot();
      memoryStorage.failSetForKey = (k) => k === failKey;
      const res = orchestrateMultiProjectPreparedProject({
        payload: { ...openH2.prepared, flushActiveProject: seededA.flushActiveProject },
        ownerUid: UID_A,
        workspaceTabs: [seededA.tab],
        activeTabId: seededA.tab.id,
        activeProjectId: PROJECT_USER_A,
        storage: memoryStorage,
        env: PROD_ENV,
      });
      memoryStorage.failSetForKey = null;
      expect(res.ok).toBe(false);
      expect(res.rollbackOk).toBe(true);
      expect(memoryStorage.snapshot()).toEqual(before);
    }
  });

  it("VAL-09 — Non-régression import JSON R2.2 : un JSON sans demoOrigin conserve l'isolation et ne déduplique jamais contre une Demo", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const openH2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const rDemo = orchestrateMultiProjectPreparedProject({
      payload: { ...openH2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rDemo.ok).toBe(true);

    const { demoOrigin: _omit, ...projNoOrigin } = openH2.prepared.snapshot.project;
    const jsonSnap: IsoProjectFileV474 = {
      ...openH2.prepared.snapshot,
      project: { ...projNoOrigin, id: "proj_json_val09" },
    };
    const jsonPrepared = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(jsonSnap),
      fileName: "json_val09.json",
      effectiveUid: UID_A,
    });
    const rJson = orchestrateMultiProjectJsonImport({
      payload: { ...jsonPrepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: rDemo.nextTabs,
      activeTabId: rDemo.nextActiveTabId,
      activeProjectId: rDemo.targetProjectId!,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rJson.ok).toBe(true);
    expect(rJson.action).toBe("opened_new_tab");
    expect(rJson.targetProjectId).toBe("proj_json_val09");
    expect(rJson.nextTabs).toHaveLength(3);
  });

  it("VAL-10 — Non-régression Demo distincts : H2-01, PR-02 et préset poste ouvrent chacun leur propre onglet isolé", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const h2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: H2_01_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r1 = orchestrateMultiProjectPreparedProject({
      payload: { ...h2.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    const pr = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: PR_02_DEMO_ID },
      effectiveUid: UID_A,
    });
    const r2 = orchestrateMultiProjectPreparedProject({
      payload: { ...pr.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: r1.nextTabs,
      activeTabId: r1.nextActiveTabId,
      activeProjectId: r1.targetProjectId!,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    const poste = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "poste" },
      effectiveUid: UID_A,
    });
    const r3 = orchestrateMultiProjectPreparedProject({
      payload: { ...poste.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: r2.nextTabs,
      activeTabId: r2.nextActiveTabId,
      activeProjectId: r2.targetProjectId!,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(r1.ok && r2.ok && r3.ok).toBe(true);
    expect(r3.nextTabs).toHaveLength(4);
    const ids = new Set([PROJECT_USER_A, r1.targetProjectId, r2.targetProjectId, r3.targetProjectId]);
    expect(ids.size).toBe(4);
  });
});
