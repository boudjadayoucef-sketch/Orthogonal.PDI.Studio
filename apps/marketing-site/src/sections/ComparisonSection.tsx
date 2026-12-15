import React from "react";
import {
  COMPARISON_COPY,
  COMPARISON_NEW_POINTS,
  COMPARISON_OLD_POINTS,
  pickText,
} from "../i18n/translations";
import type { Language } from "../i18n/types";

export interface ComparisonSectionProps {
  language: Language;
}

export function ComparisonSection({
  language,
}: ComparisonSectionProps): React.ReactElement {
  return (
    <section id="comparison" className="oe-dark-section">
      <div className="oe-container">
        <div className="oe-dark-heading-centered">
          <span className="oe-eyebrow">
            {pickText(COMPARISON_COPY.eyebrow, language)}
          </span>
          <h2>{pickText(COMPARISON_COPY.heading, language)}</h2>
          <p>{pickText(COMPARISON_COPY.subtitle, language)}</p>
        </div>

        <div className="oe-vs-grid">
          <div className="oe-vs-card oe-old">
            <h3>
              <span className="oe-vs-mark-old" aria-hidden="true">
                ✕
              </span>
              <span>{pickText(COMPARISON_COPY.oldTitle, language)}</span>
            </h3>
            <ul className="oe-vs-list">
              {COMPARISON_OLD_POINTS.map((point) => (
                <li key={point.title.en}>
                  <strong>{pickText(point.title, language)}</strong>
                  <span>{pickText(point.description, language)}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="oe-vs-card oe-new">
            <h3>
              <span className="oe-vs-mark-new" aria-hidden="true">
                ✓
              </span>
              <span>{pickText(COMPARISON_COPY.newTitle, language)}</span>
            </h3>
            <ul className="oe-vs-list">
              {COMPARISON_NEW_POINTS.map((point) => (
                <li key={point.title.en}>
                  <strong>{pickText(point.title, language)}</strong>
                  <span>{pickText(point.description, language)}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}
