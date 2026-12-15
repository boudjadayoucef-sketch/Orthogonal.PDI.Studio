import React from "react";
import { ROADMAP_CARDS, ROADMAP_COPY, pickText } from "../i18n/translations";
import type { Language } from "../i18n/types";

export interface RoadmapSectionProps {
  language: Language;
}

export function RoadmapSection({
  language,
}: RoadmapSectionProps): React.ReactElement {
  return (
    <section id="rd-roadmap" className="oe-dark-section">
      <div className="oe-container">
        <div className="oe-dark-heading-centered">
          <span className="oe-eyebrow">
            {pickText(ROADMAP_COPY.eyebrow, language)}
          </span>
          <h2>{pickText(ROADMAP_COPY.heading, language)}</h2>
          <p>{pickText(ROADMAP_COPY.subtitle, language)}</p>
        </div>

        <div className="oe-rd-grid">
          {ROADMAP_CARDS.map((card) => (
            <div key={card.pill} className="oe-rd-card">
              <span className="oe-rd-pill">{card.pill}</span>
              <h3>{pickText(card.title, language)}</h3>
              <p>{pickText(card.description, language)}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
