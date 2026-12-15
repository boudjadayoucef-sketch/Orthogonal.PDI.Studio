import React from "react";
import { ASME_CARDS, COMPLIANCE_COPY, pickText } from "../i18n/translations";
import type { Language } from "../i18n/types";

export interface ComplianceSectionProps {
  language: Language;
}

export function ComplianceSection({
  language,
}: ComplianceSectionProps): React.ReactElement {
  return (
    <section id="compliance" className="oe-compliance-white-section">
      <div className="oe-container">
        <div className="oe-section-heading-centered">
          <span className="oe-eyebrow-dark">
            {pickText(COMPLIANCE_COPY.eyebrow, language)}
          </span>
          <h2>{pickText(COMPLIANCE_COPY.heading, language)}</h2>
          <p>{pickText(COMPLIANCE_COPY.subtitle, language)}</p>
        </div>

        <div className="oe-asme-grid">
          {ASME_CARDS.map((card) => (
            <div
              key={card.code}
              className={`oe-asme-card${card.highlighted ? " oe-highlight" : ""}`}
            >
              <span className="oe-asme-code-tag">{card.code}</span>
              <h3>{pickText(card.title, language)}</h3>
              <p>{pickText(card.description, language)}</p>
            </div>
          ))}
        </div>

        <div className="oe-evidence-banner">
          <div>
            <strong>{pickText(COMPLIANCE_COPY.evidenceTitle, language)}</strong>
            <p>{pickText(COMPLIANCE_COPY.evidenceText, language)}</p>
          </div>
          <span className="oe-evidence-badge">
            {COMPLIANCE_COPY.evidenceBadge}
          </span>
        </div>
      </div>
    </section>
  );
}
