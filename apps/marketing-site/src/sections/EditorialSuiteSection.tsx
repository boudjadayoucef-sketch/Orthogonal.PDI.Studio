import React from "react";
import pdiBadge from "../assets/pdi-badge.jpg";
import view3dSupports from "../assets/view3d-supports.jpg";
import { EDITORIAL_SUITE_COPY, pickText } from "../i18n/translations";
import type { Language, SectionId } from "../i18n/types";

export interface EditorialSuiteSectionProps {
  language: Language;
  onNavigateSection: (sectionId: SectionId) => void;
}

export function EditorialSuiteSection({
  language,
  onNavigateSection,
}: EditorialSuiteSectionProps): React.ReactElement {
  return (
    <section id="suite-overview" className="oe-editorial-suite-section">
      <div className="oe-container">
        <div className="oe-editorial-layout">
          <div className="oe-editorial-main-grid">
            <div className="oe-editorial-copy">
              <div className="oe-suite-brand-row">
                <img
                  src={pdiBadge}
                  alt={pickText(EDITORIAL_SUITE_COPY.iconAlt, language)}
                  loading="lazy"
                  decoding="async"
                />
                <span>{EDITORIAL_SUITE_COPY.brandLabel}</span>
              </div>

              <h2>{pickText(EDITORIAL_SUITE_COPY.heading, language)}</h2>

              <p className="oe-lead-bold">
                {pickText(EDITORIAL_SUITE_COPY.leadBold, language)}
              </p>

              <p>{pickText(EDITORIAL_SUITE_COPY.description, language)}</p>

              <div className="oe-included-title">
                {pickText(EDITORIAL_SUITE_COPY.includedTitle, language)}
              </div>

              <div className="oe-included-badges">
                {EDITORIAL_SUITE_COPY.modules.map((mod) => (
                  <span
                    key={mod.code}
                    className={`oe-mod-pill ${mod.colorClass}`}
                  >
                    {mod.code}
                  </span>
                ))}
                <span className="oe-mod-extra-label">
                  {pickText(EDITORIAL_SUITE_COPY.extraModule, language)}
                </span>
              </div>

              <a
                href="#pricing"
                className="oe-btn-editorial-outline"
                onClick={(event) => {
                  event.preventDefault();
                  onNavigateSection("pricing");
                }}
              >
                {pickText(EDITORIAL_SUITE_COPY.ctaLabel, language)}
              </a>
            </div>

            <div className="oe-editorial-visual-card">
              <img
                src={view3dSupports}
                alt={pickText(EDITORIAL_SUITE_COPY.visualAlt, language)}
                loading="lazy"
                decoding="async"
              />
              <div className="oe-editorial-credit">
                {pickText(EDITORIAL_SUITE_COPY.visualCredit, language)}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
