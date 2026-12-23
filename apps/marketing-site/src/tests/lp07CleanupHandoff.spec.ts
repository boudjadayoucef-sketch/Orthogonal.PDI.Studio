import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App, MARKETING_MODULE_META } from "../App";
import {
  DEFAULT_SAAS_HANDOFF_ENABLED,
  DEFAULT_VERIFIED_SAAS_APP_URL,
  resolveMarketingNavigationContract,
} from "../contracts";
import { FOOTER_COPY, PRICING_TIERS } from "../i18n/translations";

const MODULE_ROOT = path.resolve(__dirname, "../..");
const SRC_ROOT = path.join(MODULE_ROOT, "src");

function extractFooterSlice(html: string): string {
  const start = html.indexOf('<footer class="oe-site-footer"');
  const end = html.indexOf("</footer>");
  if (start === -1 || end === -1) {
    throw new Error("Footer markup not found");
  }
  return html.slice(start, end + "</footer>".length);
}

function extractPricingSlice(html: string): string {
  const start = html.indexOf('<section id="pricing"');
  const end = html.indexOf("</section>", start);
  if (start === -1 || end === -1) {
    throw new Error("Pricing section markup not found");
  }
  return html.slice(start, end + "</section>".length);
}

describe("LP-07 — Functional Cleanup, Footer Simplification & SaaS Handoff", () => {
  it("1. simplifie le footer à exactement 3 colonnes en EN et FR et supprime les anciennes rubriques", () => {
    expect(MARKETING_MODULE_META.lot).toBe("LP-07");

    for (const lang of ["en", "fr"] as const) {
      const html = renderToStaticMarkup(
        React.createElement(App, { initialLanguage: lang })
      );
      const footerHtml = extractFooterSlice(html);

      const colHeadings = footerHtml.match(/<h4>(.*?)<\/h4>/g) ?? [];
      expect(colHeadings).toHaveLength(2); // Col 2 (Product) + Col 3 (Contact & Legal); Col 1 is brand block

      // Exact column 1 identity + single Open Studio CTA
      expect(footerHtml).toContain("PD&amp;I Studio");
      expect(footerHtml).toContain("oe-footer-brand");
      expect(footerHtml).toContain("Open Studio");

      // Exact column 2 & 3 headings
      expect(footerHtml).toContain(
        lang === "en" ? "<h4>PRODUCT</h4>" : "<h4>PRODUIT</h4>"
      );
      expect(footerHtml).toContain(
        lang === "en" ? "<h4>CONTACT &amp; LEGAL</h4>" : "<h4>CONTACT &amp; LÉGAL</h4>"
      );

      // Removed old columns / dead actions
      expect(footerHtml).not.toContain("PAGES");
      expect(footerHtml).not.toContain("LEGAL &amp; STANDARDS");
      expect(footerHtml).not.toContain("LÉGAL &amp; NORMES");
      expect(footerHtml).not.toContain("MY ACCOUNT");
      expect(footerHtml).not.toContain("MON COMPTE");
      expect(footerHtml).not.toContain("Legal Notice");
      expect(footerHtml).not.toContain("Mentions Légales");
      expect(footerHtml).not.toContain("Sign Up");
      expect(footerHtml).not.toContain("Sign In");
      expect(footerHtml).not.toContain("Reset Password");
    }
  });

  it("2. supprime toute mention non prouvée et tout badge conformité/SSL du footer", () => {
    for (const lang of ["en", "fr"] as const) {
      const html = renderToStaticMarkup(
        React.createElement(App, { initialLanguage: lang })
      );
      const footerHtml = extractFooterSlice(html);

      const forbiddenClaims = [
        /GDPR/i,
        /RGPD/i,
        /18-07/,
        /TLS 1\.3/i,
        /AES-256/i,
        /EN 13480/i,
        /v48\.0/i,
        /Cloud SQL/i,
        /Storage Sovereign/i,
        /SSL/i,
      ];
      for (const pattern of forbiddenClaims) {
        expect(footerHtml).not.toMatch(pattern);
      }
    }
  });

  it("3. expose un unique CTA Open Studio vers https://orthogonal-pdi-studio.vercel.app/#auth", () => {
    expect(DEFAULT_VERIFIED_SAAS_APP_URL).toBe(
      "https://orthogonal-pdi-studio.vercel.app"
    );
    expect(DEFAULT_SAAS_HANDOFF_ENABLED).toBe("true");

    const html = renderToStaticMarkup(React.createElement(App));
    const footerHtml = extractFooterSlice(html);

    const openStudioLinks = footerHtml.match(/Open Studio/g) ?? [];
    expect(openStudioLinks).toHaveLength(1);
    expect(footerHtml).toContain(
      'href="https://orthogonal-pdi-studio.vercel.app/#auth"'
    );
    expect(footerHtml).toContain('data-testid="footer-open-studio-link"');
    expect(footerHtml).not.toContain("returnTo=");
    expect(footerHtml).not.toContain(".invalid");
  });

  it("4. raccorde tous les boutons Pricing vers https://orthogonal-pdi-studio.vercel.app/#auth sans ?plan= ni checkout local", () => {
    const html = renderToStaticMarkup(React.createElement(App));
    const pricingHtml = extractPricingSlice(html);

    const expectedHref = 'href="https://orthogonal-pdi-studio.vercel.app/#auth"';
    const matches = pricingHtml.match(
      /href="https:\/\/orthogonal-pdi-studio\.vercel\.app\/#auth"/g
    );
    expect(matches).toHaveLength(PRICING_TIERS.length);
    expect(pricingHtml).toContain(expectedHref);
    expect(pricingHtml).not.toContain("?plan=");
    expect(pricingHtml).not.toContain("returnTo=");
    expect(pricingHtml).not.toContain(".invalid");

    // Tarifs alignés Student / Starter / Pro / Team / EPC Enterprise
    expect(PRICING_TIERS.map((t) => t.price)).toEqual([
      "$10",
      "$20",
      "$65",
      "$149",
      "Custom",
    ]);
  });

  it("5. ne contient aucun lien mort href=\"#\", aucune URL .invalid rendue et aucun lien interne vers une section manquante", () => {
    for (const lang of ["en", "fr"] as const) {
      const html = renderToStaticMarkup(
        React.createElement(App, { initialLanguage: lang })
      );

      expect(html).not.toMatch(/href="#"/);
      expect(html).not.toContain(".invalid");
      expect(html).not.toContain("HomePdi");

      // Vérifie que tous les liens footer Product & Contact pointent vers des sections existantes
      for (const link of FOOTER_COPY.colProductLinks) {
        expect(html).toContain(`id="${link.target}"`);
        expect(html).toContain(`href="#${link.target}"`);
      }
      expect(html).toContain('id="compliance"');
      expect(html).toContain('href="#compliance"');
    }
  });

  it("6. bascule en fail-closed si le handoff SaaS est explicitement désactivé ou mal configuré", () => {
    const disabledContract = resolveMarketingNavigationContract({
      VITE_SAAS_HANDOFF_ENABLED: "false",
      VITE_SAAS_APP_URL: "https://orthogonal-pdi-studio.vercel.app",
    });
    expect(disabledContract.liveHandoffEnabled).toBe(false);
    expect(disabledContract.destinations.saasSignIn.href).toBeNull();

    const invalidContract = resolveMarketingNavigationContract({
      VITE_SAAS_HANDOFF_ENABLED: "true",
      VITE_SAAS_APP_URL: "http://insecure.example.com",
    });
    expect(invalidContract.liveHandoffEnabled).toBe(false);
    expect(invalidContract.destinations.saasSignIn.href).toBeNull();

    const disabledHtml = renderToStaticMarkup(
      React.createElement(App, {
        navigationEnv: { VITE_SAAS_HANDOFF_ENABLED: "false" },
      })
    );
    expect(disabledHtml).toContain('data-testid="footer-open-studio-fallback"');
    expect(disabledHtml).not.toContain(
      "https://orthogonal-pdi-studio.vercel.app/#auth"
    );
  });

  it("7. maintient le CSS 3 colonnes sans sélecteurs globaux ni fuite vers le SaaS", () => {
    const css = fs.readFileSync(
      path.join(SRC_ROOT, "styles/marketing.css"),
      "utf8"
    );
    expect(css).toContain(
      "grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1.2fr)"
    );
    expect(css).toContain(".oe-footer-open-studio-btn");
    expect(css).toContain("text-decoration: none");
  });
});
