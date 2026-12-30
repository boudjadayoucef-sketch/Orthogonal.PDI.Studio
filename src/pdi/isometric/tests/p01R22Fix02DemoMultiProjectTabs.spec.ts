/**
 * ORTHOGONAL PD&I STUDIO — LOT P0-1 R2.2 FIX-02 R1
 * RACCORDEMENT DES EXEMPLES & DÉMOS AU MULTI-ONGLETS R2.2 FIX-01
 * Suite de tests ciblés : DEMO-MP-01 à DEMO-MP-14
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CAD2D_LAYERS,
  DEFAULT_ENVELOPE_3D,
  DEFAULT_WORKSPACE_VISUAL_STYLE,
  DEMO_PRESET_PROJECT_IDS,
  buildProjectFileV474FromState,
  buildScopedProjectSetupKey,
  buildValidatedDemoProjectImport,
  cloneProjectSetup,
  computeCanonicalImportContentFingerprint,
  extractEditorStateFromSnapshot,
  flushProjectSnapshotToStorage,
  isValidImportedProjectId,
  readScopedProjectSetup,
  resolveCanonicalDemoProjectId,
  validateAndPrepareJsonProjectImport,
  writeGuardedScopedProjectSetup,
  type DemoPresetKey,
  type IsoPersistableEditorState,
  type SnapshotFlushResult,
} from "../engine/IsometrieModuleV48d";
import { PDI_DEFAULT_PROJECT_SETUP } from "../engine/pdiTagging";
import { DEFAULT_LINE_ID, makeNode } from "../core/IsoTopologyGraph";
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
const UID_A = "11111111-1111-4111-8111-111111111111";
const UID_B = "22222222-2222-4222-8222-222222222222";
const PROJECT_USER_A = "proj_user_a_001";

const PR_DEMO_02 = "demo_17_pr_vapeur_hp";
const PR_DEMO_03 = "demo_18_pr_echangeur";
const PR_DEMO_04 = "demo_19_pr_acide_316l";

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
  const n1 = makeNode("Entrée A", 0, 0, 0, "entree_poste");
  const n2 = makeNode("Sortie A", 8, 0, 0, "sortie_poste");
  const lineId = "line-user-a";
  const line: PipingLine = {
    id: lineId,
    lineNumber: "100-USER-A-150",
    service: "Gaz Utilisateur A",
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
    fromPortId: n1.ports![1].id,
    toPortId: n2.ports![0].id,
    lineId,
    dn: 150,
    pn: "Class 300",
    material: "Acier API 5L Gr. B",
    length: 8,
    type: "straight",
    fittings: [],
  };
  return {
    projectId,
    ownerUid,
    projectName: name,
    wilaya: "Site Utilisateur A",
    pressDesign: 50,
    createdAt: "2026-01-10T08:00:00.000Z",
    updatedAt: "2026-01-10T08:05:00.000Z",
    unitSystem: "metric",
    projectSetup: {
      ...PDI_DEFAULT_PROJECT_SETUP,
      projectCode: "USER-A-CODE",
      client: "CLIENT-A-PRIVÉ",
    },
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
    viewport: { zoom: 1, panX: 0, panY: 0 },
    workspaceVisualStyle: { ...DEFAULT_WORKSPACE_VISUAL_STYLE },
    tagDisplay: false,
  };
}

function seedActiveUserProject(
  storage: MemoryStorage,
  ownerUid: string,
  projectId: string,
  name: string
) {
  const state = makeUserProjectState(projectId, ownerUid, name);
  const snapshot = buildProjectFileV474FromState(state);
  const keys = buildIsometricAutosaveKeys(ownerUid, projectId, PROD_ENV);
  const flushRes = flushProjectSnapshotToStorage({
    snapshot,
    currentKey: keys.current,
    previousKey: keys.previous,
    expectedUserUid: ownerUid,
    activeProjectKey: projectId,
    engineProjectIdRef: projectId,
    storage,
    env: PROD_ENV,
  });
  expect(flushRes.ok).toBe(true);
  const setupRes = writeGuardedScopedProjectSetup({
    userUid: ownerUid,
    activeProjectKey: projectId,
    engineProjectIdRef: projectId,
    setup: state.projectSetup,
    storage,
    env: PROD_ENV,
  });
  expect(setupRes.ok).toBe(true);
  const tab: PdiWorkspaceTab = {
    id: `tab_${projectId}`,
    module: "isometric",
    title: name,
    projectId,
    createdAt: "2026-01-10T08:00:00.000Z",
  };
  return {
    snapshot,
    state,
    tab,
    flushActiveProject: (): SnapshotFlushResult =>
      flushProjectSnapshotToStorage({
        snapshot,
        currentKey: keys.current,
        previousKey: keys.previous,
        expectedUserUid: ownerUid,
        activeProjectKey: projectId,
        engineProjectIdRef: projectId,
        storage,
        env: PROD_ENV,
      }),
  };
}

function readStoredSnapshot(
  storage: MemoryStorage,
  ownerUid: string,
  projectId: string
): IsoProjectFileV474 {
  const keys = buildIsometricAutosaveKeys(ownerUid, projectId, PROD_ENV);
  const raw = storage.getItem(keys.current);
  expect(raw).toBeTruthy();
  return JSON.parse(raw!) as IsoProjectFileV474;
}

describe("P0-1 R2.2 FIX-02 R1 — Raccordement des Exemples & Démos au multi-onglets", () => {
  let memoryStorage: MemoryStorage;

  beforeEach(() => {
    memoryStorage = new MemoryStorage();
    vi.stubGlobal("window", { localStorage: memoryStorage });
    vi.stubGlobal("localStorage", memoryStorage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("DEMO-MP-01 — Ouvrir un premier Demo depuis un projet actif A crée un nouvel onglet et préserve A", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet Utilisateur A");
    const keysA = buildIsometricAutosaveKeys(UID_A, PROJECT_USER_A, PROD_ENV);
    const setupKeyA = buildScopedProjectSetupKey(UID_A, PROJECT_USER_A, PROD_ENV);
    const rawABefore = memoryStorage.getItem(keysA.current);
    const setupABefore = memoryStorage.getItem(setupKeyA);

    const { prepared } = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: PR_DEMO_02 },
      effectiveUid: UID_A,
    });
    const res = orchestrateMultiProjectPreparedProject({
      payload: { ...prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(true);
    expect(res.action).toBe("opened_new_tab");
    expect(res.targetProjectId).toBe(resolveCanonicalDemoProjectId({ kind: "catalog", demoId: PR_DEMO_02 }));
    expect(res.nextTabs).toHaveLength(2);
    expect(res.nextTabs.some((t) => t.projectId === PROJECT_USER_A)).toBe(true);
    expect(res.nextTabs.some((t) => t.projectId === res.targetProjectId)).toBe(true);
    expect(memoryStorage.getItem(keysA.current)).toBe(rawABefore);
    expect(memoryStorage.getItem(setupKeyA)).toBe(setupABefore);
    expect(orchestrateMultiProjectPreparedProject).toBe(orchestrateMultiProjectJsonImport);
  });

  it("DEMO-MP-02 — Ouvrir un second Demo distinct crée un second onglet sans remplacer le premier", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet Utilisateur A");

    const d1 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: PR_DEMO_02 },
      effectiveUid: UID_A,
    });
    const r1 = orchestrateMultiProjectPreparedProject({
      payload: { ...d1.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(r1.ok).toBe(true);
    const snapD1Before = readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!);

    const d2 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: PR_DEMO_03 },
      effectiveUid: UID_A,
    });
    const r2 = orchestrateMultiProjectPreparedProject({
      payload: { ...d2.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: r1.nextTabs,
      activeTabId: r1.nextActiveTabId,
      activeProjectId: r1.targetProjectId!,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(r2.ok).toBe(true);
    expect(r2.action).toBe("opened_new_tab");
    expect(r2.targetProjectId).not.toBe(r1.targetProjectId);
    expect(r2.nextTabs).toHaveLength(3);
    const snapD1After = readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!);
    expect(computeCanonicalImportContentFingerprint(snapD1After)).toBe(
      computeCanonicalImportContentFingerprint(snapD1Before)
    );
  });

  it("DEMO-MP-03 — Les 5 présets historiques ouvrent chacun un onglet dédié distinct sans écraser les autres", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    let tabs: PdiWorkspaceTab[] = [seededA.tab];
    let activeTabId: string | null = seededA.tab.id;
    let activeProjectId = PROJECT_USER_A;
    const seenIds = new Set<string>();

    for (const presetKey of ALL_PRESET_KEYS) {
      const built = buildValidatedDemoProjectImport({
        request: { kind: "preset", presetKey },
        effectiveUid: UID_A,
      });
      const res = orchestrateMultiProjectPreparedProject({
        payload: {
          ...built.prepared,
          flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }),
        },
        ownerUid: UID_A,
        workspaceTabs: tabs,
        activeTabId,
        activeProjectId,
        storage: memoryStorage,
        env: PROD_ENV,
      });
      expect(res.ok).toBe(true);
      expect(res.action).toBe("opened_new_tab");
      expect(res.targetProjectId).toBe(DEMO_PRESET_PROJECT_IDS[presetKey]);
      expect(isValidImportedProjectId(res.targetProjectId)).toBe(true);
      expect(seenIds.has(res.targetProjectId!)).toBe(false);
      seenIds.add(res.targetProjectId!);
      tabs = res.nextTabs;
      activeTabId = res.nextActiveTabId;
      activeProjectId = res.targetProjectId!;
    }
    expect(tabs).toHaveLength(1 + ALL_PRESET_KEYS.length);
  });

  it("DEMO-MP-04 — Ouvrir plusieurs plans du catalogue (PR-02, PR-03, PR-04) maintient des onglets séparés et valides", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    let tabs = [seededA.tab];
    let activeTabId: string | null = seededA.tab.id;
    let activeProjectId = PROJECT_USER_A;
    const ids = [PR_DEMO_02, PR_DEMO_03, PR_DEMO_04];

    for (const demoId of ids) {
      const built = buildValidatedDemoProjectImport({
        request: { kind: "catalog", demoId },
        effectiveUid: UID_A,
      });
      const res = orchestrateMultiProjectPreparedProject({
        payload: { ...built.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
        ownerUid: UID_A,
        workspaceTabs: tabs,
        activeTabId,
        activeProjectId,
        storage: memoryStorage,
        env: PROD_ENV,
      });
      expect(res.ok).toBe(true);
      expect(res.action).toBe("opened_new_tab");
      tabs = res.nextTabs;
      activeTabId = res.nextActiveTabId;
      activeProjectId = res.targetProjectId!;
    }
    expect(tabs).toHaveLength(4);
    for (const demoId of ids) {
      const projectId = resolveCanonicalDemoProjectId({ kind: "catalog", demoId });
      const snap = readStoredSnapshot(memoryStorage, UID_A, projectId);
      expect(snap.project.id).toBe(projectId);
      expect(snap.model.nodes.length).toBeGreaterThan(0);
    }
  });

  it("DEMO-MP-05 — L'intégrité complète des snapshots stockés est préservée lors des bascules entre onglets", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const d1 = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: PR_DEMO_02 },
      effectiveUid: UID_A,
    });
    const r1 = orchestrateMultiProjectPreparedProject({
      payload: { ...d1.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    const d2 = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "complexe" },
      effectiveUid: UID_A,
    });
    const r2 = orchestrateMultiProjectPreparedProject({
      payload: { ...d2.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: r1.nextTabs,
      activeTabId: r1.nextActiveTabId,
      activeProjectId: r1.targetProjectId!,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(r2.ok).toBe(true);
    const stateA = extractEditorStateFromSnapshot(readStoredSnapshot(memoryStorage, UID_A, PROJECT_USER_A));
    const stateD1 = extractEditorStateFromSnapshot(readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!));
    const stateD2 = extractEditorStateFromSnapshot(readStoredSnapshot(memoryStorage, UID_A, r2.targetProjectId!));

    expect(stateA.projectName).toBe("Projet A");
    expect(stateD1.projectId).toBe(r1.targetProjectId);
    expect(stateD2.projectId).toBe(r2.targetProjectId);
    expect(stateD1.segments.length).toBeGreaterThan(0);
    expect(stateD2.segments.length).toBeGreaterThan(0);
  });

  it("DEMO-MP-06 — Déterminisme et déduplication : réouvrir un même Demo (5 présets + 50 catalogue) réactive sans doublon", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");

    // Vérification de déterminisme d'empreinte pour les 5 présets ET les 50 plans du catalogue
    for (const presetKey of ALL_PRESET_KEYS) {
      const a = buildValidatedDemoProjectImport({ request: { kind: "preset", presetKey }, effectiveUid: UID_A });
      const b = buildValidatedDemoProjectImport({ request: { kind: "preset", presetKey }, effectiveUid: UID_A });
      expect(computeCanonicalImportContentFingerprint(a.prepared.snapshot)).toBe(
        computeCanonicalImportContentFingerprint(b.prepared.snapshot)
      );
    }
    for (const plan of PDI_DEMO_PLANS_50) {
      const a = buildValidatedDemoProjectImport({ request: { kind: "catalog", demoId: plan.id }, effectiveUid: UID_A });
      const b = buildValidatedDemoProjectImport({ request: { kind: "catalog", demoId: plan.id }, effectiveUid: UID_A });
      expect(computeCanonicalImportContentFingerprint(a.prepared.snapshot)).toBe(
        computeCanonicalImportContentFingerprint(b.prepared.snapshot)
      );
    }

    // Réouverture réelle d'un préset déjà ouvert -> reactivated_existing_tab
    const first = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "poste" },
      effectiveUid: UID_A,
    });
    const r1 = orchestrateMultiProjectPreparedProject({
      payload: { ...first.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(r1.ok).toBe(true);
    expect(r1.action).toBe("opened_new_tab");

    const reopen = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "poste" },
      effectiveUid: UID_A,
    });
    const r2 = orchestrateMultiProjectPreparedProject({
      payload: { ...reopen.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: r1.nextTabs,
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(r2.ok).toBe(true);
    expect(r2.action).toBe("reactivated_existing_tab");
    expect(r2.nextTabs).toHaveLength(r1.nextTabs.length);
    expect(r2.nextActiveTabId).toBe(r1.targetTabId);
  });

  it("DEMO-MP-07 — Échec du flush R2.1 du projet actif A : ouverture du Demo annulée et zéro écriture parasite", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const beforeStorage = memoryStorage.snapshot();

    const built = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "gare" },
      effectiveUid: UID_A,
    });
    const res = orchestrateMultiProjectPreparedProject({
      payload: {
        ...built.prepared,
        flushActiveProject: () => ({ ok: false, error: "Flush A échoué simulé", fingerprint: "" }),
      },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(false);
    expect(res.action).toBe("cancelled_flush_failed");
    expect(res.nextTabs).toHaveLength(1);
    expect(res.nextActiveTabId).toBe(seededA.tab.id);
    expect(memoryStorage.snapshot()).toEqual(beforeStorage);
  });

  it("DEMO-MP-08 — Échec d'écriture de l'index onglets lors de l'ouverture d'un Demo : rollback atomique complet", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const beforeStorage = memoryStorage.snapshot();
    const { tabsKey } = resolveScopedTabsStorageKeys(UID_A, PROD_ENV);

    memoryStorage.failSetForKey = (k) => k === tabsKey;
    const built = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: PR_DEMO_02 },
      effectiveUid: UID_A,
    });
    const res = orchestrateMultiProjectPreparedProject({
      payload: { ...built.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    memoryStorage.failSetForKey = null;

    expect(res.ok).toBe(false);
    expect(memoryStorage.snapshot()).toEqual(beforeStorage);
  });

  it("DEMO-MP-09 — Isolation stricte de projectSetup entre A et les Démos (zéro fuite de client/code privé)", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const built = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "skid_filtration" },
      effectiveUid: UID_A,
    });
    const res = orchestrateMultiProjectPreparedProject({
      payload: { ...built.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(true);
    const setupA = readScopedProjectSetup(UID_A, PROJECT_USER_A, memoryStorage, PROD_ENV);
    const setupDemo = readScopedProjectSetup(UID_A, res.targetProjectId!, memoryStorage, PROD_ENV);
    expect(setupA.client).toBe("CLIENT-A-PRIVÉ");
    expect(setupA.projectCode).toBe("USER-A-CODE");
    expect(setupDemo.client).toBe(PDI_DEFAULT_PROJECT_SETUP.client);
    expect(setupDemo.projectCode).toBe(PDI_DEFAULT_PROJECT_SETUP.projectCode);
  });

  it("DEMO-MP-10 — Isolation multi-utilisateurs UID_A / UID_B et absence d'écrasement croisé", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const builtA = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "chambre_technique" },
      effectiveUid: UID_A,
    });
    const rA = orchestrateMultiProjectPreparedProject({
      payload: { ...builtA.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    const builtB = buildValidatedDemoProjectImport({
      request: { kind: "preset", presetKey: "chambre_technique" },
      effectiveUid: UID_B,
    });
    const rB = orchestrateMultiProjectPreparedProject({
      payload: { ...builtB.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_B,
      workspaceTabs: [],
      activeTabId: null,
      activeProjectId: "default",
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(rA.ok).toBe(true);
    expect(rB.ok).toBe(true);
    const keysA = buildIsometricAutosaveKeys(UID_A, rA.targetProjectId!, PROD_ENV);
    const keysB = buildIsometricAutosaveKeys(UID_B, rB.targetProjectId!, PROD_ENV);
    expect(keysA.current).not.toBe(keysB.current);
    expect(pdiReadProjectIndex(PROD_ENV, UID_A).some((p) => p.projectId === rA.targetProjectId)).toBe(true);
    expect(pdiReadProjectIndex(PROD_ENV, UID_B).some((p) => p.projectId === rB.targetProjectId)).toBe(true);
    expect(pdiReadProjectIndex(PROD_ENV, UID_B).some((p) => p.projectId === PROJECT_USER_A)).toBe(false);
  });

  it("DEMO-MP-11 — Invariants statiques : tous les handlers Demo délèguent via openDemoProjectInTab sans commitGraph direct, et PdiUnifiedApp remonte par clé", () => {
    const engineSrc = fs.readFileSync(
      path.resolve("src/pdi/isometric/engine/IsometrieModuleV48d.tsx"),
      "utf8"
    );
    const editorSrc = fs.readFileSync(
      path.resolve("src/pdi/isometric/PdiIsometricEditor.tsx"),
      "utf8"
    );
    const workspaceSrc = fs.readFileSync(
      path.resolve("src/pdi/isometric/IsoWorkspace.tsx"),
      "utf8"
    );
    const appSrc = fs.readFileSync(
      path.resolve("src/pdi/app/PdiUnifiedApp.tsx"),
      "utf8"
    );

    const handlerNames = [
      "loadPresetPoste",
      "loadPresetGare",
      "loadPresetDemoComplexe",
      "loadPresetChambreTechnique",
      "loadPresetSkidFiltration",
      "loadDemoPlanFromCatalog",
    ];
    for (const name of handlerNames) {
      const idx = engineSrc.indexOf(`const ${name} =`);
      expect(idx).toBeGreaterThan(-1);
      const snippet = engineSrc.slice(idx, idx + 220);
      expect(snippet).toContain("openDemoProjectInTab(");
      expect(snippet).not.toContain("commitGraph(");
    }

    expect(engineSrc).toContain("historyRef.current = [];");
    expect(engineSrc).toContain("redoRef.current = [];");
    expect(editorSrc).toContain("onOpenDemoProject={props.onOpenDemoProject}");
    expect(workspaceSrc).toContain("onOpenDemoProject={props.onOpenDemoProject}");
    expect(appSrc).toContain("onOpenDemoProject={handleOpenDemoIsoProject}");
    expect(appSrc).toContain('key={`${currentOwnerUid || "anon"}::${activeProjectId}`}');
    expect(appSrc).toContain("export const orchestrateMultiProjectPreparedProject = orchestrateMultiProjectJsonImport;");
  });

  it("DEMO-MP-12 — Cohabitation Import JSON + Ouverture Démos sur le même orchestrateur unique", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const jsonState = makeUserProjectState("proj_json_b_002", UID_A, "Import JSON B");
    const jsonPrepared = validateAndPrepareJsonProjectImport({
      rawContent: JSON.stringify(buildProjectFileV474FromState(jsonState)),
      fileName: "import_b.json",
      effectiveUid: UID_A,
    });
    const rJson = orchestrateMultiProjectJsonImport({
      payload: { ...jsonPrepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(rJson.ok).toBe(true);

    const demoBuilt = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: PR_DEMO_04 },
      effectiveUid: UID_A,
    });
    const rDemo = orchestrateMultiProjectPreparedProject({
      payload: { ...demoBuilt.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
      ownerUid: UID_A,
      workspaceTabs: rJson.nextTabs,
      activeTabId: rJson.nextActiveTabId,
      activeProjectId: rJson.targetProjectId!,
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(rDemo.ok).toBe(true);
    expect(rDemo.nextTabs).toHaveLength(3);
    expect(readStoredSnapshot(memoryStorage, UID_A, PROJECT_USER_A).project.name).toBe("Projet A");
    expect(readStoredSnapshot(memoryStorage, UID_A, rJson.targetProjectId!).project.name).toBe("Import JSON B");
    expect(readStoredSnapshot(memoryStorage, UID_A, rDemo.targetProjectId!).project.id).toBe(rDemo.targetProjectId);
  });

  it("DEMO-MP-13 — Les 50 plans du catalogue et 5 présets passent la validation ; réouvrir un démo modifié réactive l'onglet existant sans écrasement ni doublon (FIX-02 R2 Cas B)", () => {
    for (const presetKey of ALL_PRESET_KEYS) {
      const built = buildValidatedDemoProjectImport({
        request: { kind: "preset", presetKey },
        effectiveUid: UID_A,
      });
      expect(built.prepared.sourceProjectIdStatus).toBe("valid");
      expect(built.prepared.compatibility.nodesCount).toBeGreaterThan(0);
      expect(built.prepared.snapshot.project.demoOrigin?.sourceType).toBe("demo_preset");
    }

    for (const plan of PDI_DEMO_PLANS_50) {
      const built = buildValidatedDemoProjectImport({
        request: { kind: "catalog", demoId: plan.id },
        effectiveUid: UID_A,
      });
      expect(built.prepared.sourceProjectIdStatus).toBe("valid");
      expect(built.prepared.compatibility.nodesCount).toBeGreaterThan(0);
      expect(built.prepared.compatibility.segmentsCount).toBeGreaterThan(0);
      expect(built.prepared.snapshot.project.demoOrigin?.sourceType).toBe("demo_catalog");
    }

    // FIX-02 R2 Cas B : un utilisateur a modifié un démo déjà ouvert, puis réouvre l'original
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const first = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: PR_DEMO_02 },
      effectiveUid: UID_A,
    });
    const r1 = orchestrateMultiProjectPreparedProject({
      payload: { ...first.prepared, flushActiveProject: seededA.flushActiveProject },
      ownerUid: UID_A,
      workspaceTabs: [seededA.tab],
      activeTabId: seededA.tab.id,
      activeProjectId: PROJECT_USER_A,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(r1.ok).toBe(true);

    // Simuler une modification utilisateur sur l'onglet démo déjà ouvert
    const modifiedSnap: IsoProjectFileV474 = {
      ...readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!),
      project: {
        ...readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!).project,
        name: "PR-02 modifié par l'utilisateur",
      },
    };
    const keysDemo = buildIsometricAutosaveKeys(UID_A, r1.targetProjectId!, PROD_ENV);
    memoryStorage.setItem(keysDemo.current, JSON.stringify(modifiedSnap));

    const reopenOriginal = buildValidatedDemoProjectImport({
      request: { kind: "catalog", demoId: PR_DEMO_02 },
      effectiveUid: UID_A,
    });
    const r2 = orchestrateMultiProjectPreparedProject({
      payload: { ...reopenOriginal.prepared, flushActiveProject: () => ({ ok: true, skipped: true, fingerprint: "" }) },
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
    expect(r2.targetTabId).toBe(r1.targetTabId);
    expect(readStoredSnapshot(memoryStorage, UID_A, r1.targetProjectId!).project.name).toBe(
      "PR-02 modifié par l'utilisateur"
    );
    expect(r2.nextTabs).toHaveLength(2);
  });

  it("DEMO-MP-14 — Un identifiant catalogue inconnu lève une erreur explicite sans aucune mutation du stockage ou des onglets", () => {
    const seededA = seedActiveUserProject(memoryStorage, UID_A, PROJECT_USER_A, "Projet A");
    const beforeStorage = memoryStorage.snapshot();

    expect(() =>
      buildValidatedDemoProjectImport({
        request: { kind: "catalog", demoId: "demo_inexistant_999" },
        effectiveUid: UID_A,
      })
    ).toThrow(/introuvable/i);

    expect(memoryStorage.snapshot()).toEqual(beforeStorage);
    expect(seededA.tab.projectId).toBe(PROJECT_USER_A);
    expect(DEFAULT_LINE_ID).toBe("line_default");
  });
});
