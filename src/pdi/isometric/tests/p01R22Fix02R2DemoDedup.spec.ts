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
  migrateProjectFileV474,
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
 * Reproduit fidèlement le cycle complet du moteur :
 * extractEditorStateFromSnapshot -> applyProjectSnapshot (incluant viewport 6 clés)
 * -> buildProjectFileV474FromState -> flushProjectSnapshotToStorage.
 */
function simulateEngineHydrateAndFlush(
  storage: Storage,
  uid: string,
  projectId: string,
  overrides?: Partial<IsoPersistableEditorState>
): IsoProjectFileV474 {
  const currentSnap = readStoredSnapshot(storage, uid, projectId);
  const restored = extractEditorStateFromSnapshot(currentSnap);
  const rebuilt = buildProjectFileV474FromState({
    projectId: restored.projectId,
    ownerUid: uid,
    projectName: restored.projectName,
    wilaya: restored.wilaya,
    pressDesign: restored.pressDesign,
    createdAt: restored.createdAt,
    updatedAt: "2026-02-15T12:34:56.000Z",
    unitSystem: restored.unitSystem,
    projectSetup: restored.projectSetup || cloneProjectSetup(PDI_DEFAULT_PROJECT_SETUP),
    demoOrigin: restored.demoOrigin || undefined,
    lines: restored.lines,
    nodes: restored.nodes,
    segments: restored.segments,
    dimensions: restored.dimensions,
    supports: restored.supports,
    spools: currentSnap.model.spools || [],
    welds: currentSnap.model.welds || [],
    weldOverrides: restored.weldOverrides,
    cad2dLayers: restored.cad2dLayers,
    cad2dEntities: restored.cad2dEntities,
    envelope: restored.envelope || { ...DEFAULT_ENVELOPE_3D },
    showGrid: restored.showGrid,
    showDimensions: restored.showDimensions,
    showPipeLabels: restored.showPipeLabels,
    showLabels: restored.showLabels,
    showWelds: restored.showWelds,
    isoSnapStep: restored.isoSnapStep,
    viewport: restored.viewport,
    workspaceVisualStyle: restored.workspaceVisualStyle || { ...DEFAULT_WORKSPACE_VISUAL_STYLE },
    tagDisplay: restored.tagDisplay ?? false,
    ...overrides,
  });

  const keys = buildIsometricAutosaveKeys(uid, projectId, PROD_ENV);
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
