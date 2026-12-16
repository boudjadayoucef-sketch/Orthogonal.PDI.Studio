import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App, MARKETING_MODULE_META } from "../App";
import {
  isEditableEventTarget,
  resolveRailActiveSection,
} from "../hooks/useMarketingNavigation";
import {
  ASME_CARDS,
  BOQ_ROWS,
  DROPDOWN_SECTIONS,
  PRICING_TIERS,
  RAIL_SECTIONS,
  TOP_NAV_ITEMS,
} from "../i18n/translations";

const MODULE_ROOT = path.resolve(__dirname, "../..");
const SRC_ROOT = path.join(MODULE_ROOT, "src");

function listSourceFiles(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx|css)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe("LP-03 — Portail Landing React Orthogonal PD&I Studio", () => {
  it("1. rend les neuf blocs majeurs de la page dans leur ordre d'origine", () => {
    const html = renderToStaticMarkup(React.createElement(App));

    const headerIdx = html.indexOf('id="siteHeader"');
    const railIdx = html.indexOf('id="charcoalRail"');
    const heroIdx = html.indexOf('id="top"');
    const studioIdx = html.indexOf('id="studio-live"');
    const suiteIdx = html.indexOf('id="suite-overview"');
    const comparisonIdx = html.indexOf('id="comparison"');
    const complianceIdx = html.indexOf('id="compliance"');
    const roadmapIdx = html.indexOf('id="rd-roadmap"');
    const pricingIdx = html.indexOf('id="pricing"');
    const footerIdx = html.indexOf('<footer class="oe-site-footer"');

    expect(headerIdx).toBeGreaterThan(-1);
    expect(railIdx).toBeGreaterThan(headerIdx);
    expect(heroIdx).toBeGreaterThan(railIdx);
    expect(studioIdx).toBeGreaterThan(heroIdx);
    expect(suiteIdx).toBeGreaterThan(studioIdx);
    expect(comparisonIdx).toBeGreaterThan(suiteIdx);
    expect(complianceIdx).toBeGreaterThan(comparisonIdx);
    expect(roadmapIdx).toBeGreaterThan(complianceIdx);
    expect(pricingIdx).toBeGreaterThan(roadmapIdx);
    expect(footerIdx).toBeGreaterThan(pricingIdx);

    expect(BOQ_ROWS).toHaveLength(4);
    expect(ASME_CARDS).toHaveLength(3);
    expect(PRICING_TIERS.map((t) => t.price)).toEqual([
      "€19–29",
      "€49–79",
      "€129–249",
      "Custom",
    ]);
  });

  it("2. utilise l'anglais (EN) comme langue par défaut et synchronise index.html", () => {
    expect(MARKETING_MODULE_META.defaultLanguage).toBe("en");
    const indexHtml = fs.readFileSync(path.join(MODULE_ROOT, "index.html"), "utf8");
    expect(indexHtml).toContain('<html lang="en">');

    const enHtml = renderToStaticMarkup(React.createElement(App));
    expect(enHtml).toContain('data-lang="en"');
    expect(enHtml).toContain("The Deterministic Cloud CAD for");
    expect(enHtml).toContain("Built for Real Piping Engineering Workflows");
    expect(enHtml).toContain("Discover Orthogonal PD&amp;I Suite");
    expect(enHtml).toContain("Engineered for Safety-Critical Piping Standards");
    expect(enHtml).toContain("Flexible Plans from Independent Engineers to EPC Teams");
  });

  it("3. bascule intégralement vers le français (FR) sans rechargement", () => {
    const frHtml = renderToStaticMarkup(
      React.createElement(App, { initialLanguage: "fr" })
    );
    expect(frHtml).toContain('data-lang="fr"');
    expect(frHtml).toContain("La CAO Cloud déterministe pour");
    expect(frHtml).toContain("Conçu pour les vrais flux d&#x27;ingénierie de tuyauterie");
    expect(frHtml).toContain("Découvrir la Suite Orthogonal PD&amp;I");
    expect(frHtml).toContain("Pourquoi l&#x27;ingénierie industrielle exige le déterminisme");
    expect(frHtml).toContain("Conçu pour les environnements industriels critiques");
    expect(frHtml).toContain("Accélérer l&#x27;automatisation du terrain vers la CAO");
    expect(frHtml).toContain("Des offres adaptées aux bureaux d&#x27;études et sous-traitants EPC");

    const appSource = fs.readFileSync(path.join(SRC_ROOT, "App.tsx"), "utf8");
    expect(appSource).toContain("document.documentElement.lang = language");
  });

  it("4. relie la navigation principale, les ancres de sections et la garde clavier des champs", () => {
    const html = renderToStaticMarkup(React.createElement(App));
    for (const nav of TOP_NAV_ITEMS) {
      expect(html).toContain(`href="#${nav.id}"`);
      expect(html).toContain(`id="${nav.id}"`);
    }
    for (const item of DROPDOWN_SECTIONS) {
      expect(html).toContain(`data-target="${item.id}"`);
    }

    expect(isEditableEventTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableEventTarget({ tagName: "TEXTAREA" } as unknown as EventTarget)).toBe(true);
    expect(isEditableEventTarget({ tagName: "SELECT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableEventTarget({ isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(isEditableEventTarget({ tagName: "BUTTON" } as unknown as EventTarget)).toBe(false);
  });

  it("5. gère le dropdown, le menu latéral repliable et la modale Configuration requise", () => {
    const expandedHtml = renderToStaticMarkup(
      React.createElement(App, { initialRailCollapsed: false })
    );
    expect(expandedHtml).toContain('id="charcoalRail"');
    expect(expandedHtml).toContain('aria-expanded="true"');
    for (const rail of RAIL_SECTIONS) {
      expect(expandedHtml).toContain(`data-rail-target="${rail.target}"`);
    }

    const collapsedHtml = renderToStaticMarkup(
      React.createElement(App, { initialRailCollapsed: true })
    );
    expect(collapsedHtml).toContain("oe-charcoal-rail oe-collapsed");
    expect(collapsedHtml).toContain('aria-expanded="false"');

    expect(resolveRailActiveSection("top")).toBe("studio-live");
    expect(resolveRailActiveSection("compliance")).toBe("compliance");

    const modalHtml = renderToStaticMarkup(
      React.createElement(App, { initialSysReqOpen: true })
    );
    expect(modalHtml).toContain('id="sysReqModal"');
    expect(modalHtml).toContain('role="dialog"');
    expect(modalHtml).toContain("System Requirements — Zero Installation");
  });

  it("6. pilote les onglets de démonstration CAD (2D/Iso Editor et 3D Spatial View)", () => {
    const editorHtml = renderToStaticMarkup(
      React.createElement(App, { initialCadTab: "editor" })
    );
    expect(editorHtml).toContain('id="tab-editor" aria-selected="true"');
    expect(editorHtml).toContain('id="tab-view3d" aria-selected="false"');
    expect(editorHtml).toContain('id="vp-view3d" role="tabpanel" aria-labelledby="tab-view3d" hidden=""');

    const view3dHtml = renderToStaticMarkup(
      React.createElement(App, { initialCadTab: "view3d" })
    );
    expect(view3dHtml).toContain('id="tab-editor" aria-selected="false"');
    expect(view3dHtml).toContain('id="tab-view3d" aria-selected="true"');
    expect(view3dHtml).toContain('id="vp-editor" role="tabpanel" aria-labelledby="tab-editor" hidden=""');
  });

  it("7. inclut les règles responsive, reduced-motion et protection contre le débordement horizontal", () => {
    const css = fs.readFileSync(path.join(SRC_ROOT, "styles/marketing.css"), "utf8");
    expect(css).toContain("@media (max-width: 1120px)");
    expect(css).toContain("@media (max-width: 640px)");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain("overflow-x: clip");
    expect(css).toContain(".oe-boq-table-scroll");
    expect(css).toContain("oe-mobile-drawer");

    const html = renderToStaticMarkup(React.createElement(App));
    expect(html).toContain('class="oe-boq-table-scroll"');
    expect(html).toContain('id="oeMobileDrawer"');
  });

  it("8. interdit innerHTML, onclick HTML inline, document.querySelector, eval et new Function", () => {
    const codeFiles = listSourceFiles(SRC_ROOT).filter(
      (file) => /\.(ts|tsx)$/.test(file) && !file.endsWith(".spec.ts")
    );

    const forbiddenPatterns = [
      /\.innerHTML\b/,
      /dangerouslySetInnerHTML/,
      /\bonclick\s*=\s*["']/i,
      /document\.querySelector/,
      /\beval\s*\(/,
      /new Function\s*\(/,
    ];

    for (const file of codeFiles) {
      const content = fs.readFileSync(file, "utf8");
      for (const pattern of forbiddenPatterns) {
        expect(content).not.toMatch(pattern);
      }
    }
  });

  it("9. garantit l'isolation CSS sous .oe-marketing-root et le fond #FFFFFF pour #studio-live", () => {
    const rawCss = fs.readFileSync(path.join(SRC_ROOT, "styles/marketing.css"), "utf8");
    const cssWithoutComments = rawCss.replace(/\/\*[\s\S]*?\*\//g, "");

    expect(rawCss).not.toContain("#46da84");
    expect(cssWithoutComments).not.toContain("#020617");
    expect(cssWithoutComments).not.toMatch(/(?:^|\n)\s*(\*|html|body|:root)\s*[,{]/);
    expect(cssWithoutComments).toMatch(/\.oe-studio-live-surface\s*\{[^}]*background-color:\s*#FFFFFF/i);
  });

  it("10. n'importe aucun module du cœur SaaS, Auth Supabase, Sanity ou Clarity", () => {
    const codeFiles = listSourceFiles(SRC_ROOT).filter(
      (file) => /\.(ts|tsx)$/.test(file) && !file.endsWith(".spec.ts")
    );

    const forbiddenImports = [
      /src\/pdi\//,
      /src\/server\//,
      /src\/security\//,
      /src\/lib\//,
      /@supabase\/supabase-js/,
      /@sanity\/client/,
      /@microsoft\/clarity/,
      /HomePdi/,
      /PdiUnifiedApp/,
      /PdiAuthPage/,
      /PdiInfoModals/,
      /NetworkAnimation/,
    ];

    for (const file of codeFiles) {
      const content = fs.readFileSync(file, "utf8");
      for (const pattern of forbiddenImports) {
        expect(content).not.toMatch(pattern);
      }
    }
  });

  it("11. ne contient aucun secret, jeton ou clé privée", () => {
    const allFiles = listSourceFiles(SRC_ROOT).filter(
      (file) => !file.endsWith(".spec.ts")
    );
    const secretPatterns = [
      /SANITY_API_TOKEN/,
      /SANITY_WEBHOOK_SECRET/,
      /SUPABASE_SERVICE_ROLE_KEY/,
      /sb_secret_/,
      /-----BEGIN [A-Z ]+ PRIVATE KEY-----/,
    ];

    for (const file of allFiles) {
      const content = fs.readFileSync(file, "utf8");
      for (const pattern of secretPatterns) {
        expect(content).not.toMatch(pattern);
      }
    }
  });

  it("12. évite tout lien mort href=\"#\", route fictive ou domaine .invalid et gère le fallback fail-closed", () => {
    const html = renderToStaticMarkup(React.createElement(App));
    expect(html).not.toMatch(/href="#"/);
    expect(html).not.toMatch(/href="\/(?:demo|contact|legal|privacy|signup|login)"/i);
    expect(html).not.toContain(".invalid");
    expect(html).toContain('href="https://orthogonal-pdi-studio.vercel.app/#auth"');

    const noticeHtml = renderToStaticMarkup(
      React.createElement(App, {
        initialNoticeTopic: "pro",
        navigationEnv: { VITE_SAAS_HANDOFF_ENABLED: "false" },
      })
    );
    expect(noticeHtml).toContain('id="commercialNoticeModal"');
    expect(noticeHtml).toContain("Pro Plan (€49–79 / user / mo)");
    expect(noticeHtml).toContain('data-integration-status="placeholder_unwired"');
  });
});
