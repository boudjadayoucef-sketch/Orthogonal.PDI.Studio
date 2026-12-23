import React from "react";
import isoEditorReal from "../assets/iso-editor-real.png";
import view3dSupports from "../assets/view3d-supports.jpg";
import { BOQ_ROWS, SITE_META, STUDIO_LIVE_COPY, pickText } from "../i18n/translations";
import type { Language } from "../i18n/types";

export interface StudioLiveSectionProps {
  language: Language;
}

export function StudioLiveSection({
  language,
}: StudioLiveSectionProps): React.ReactElement {
  const { row1, row2, row3 } = STUDIO_LIVE_COPY;

  return (
    <section id="studio-live" className="oe-studio-live-surface">
      <div className="oe-container">
        <div className="oe-section-heading-centered">
          <span className="oe-eyebrow-dark">
            {pickText(STUDIO_LIVE_COPY.eyebrow, language)}
          </span>
          <h2>{pickText(STUDIO_LIVE_COPY.heading, language)}</h2>
          <p>{pickText(STUDIO_LIVE_COPY.subtitle, language)}</p>
        </div>

        {/* ROW 1: TEXT LEFT / REAL EDITOR SCREENSHOT RIGHT */}
        <div className="oe-feature-row">
          <div className="oe-feature-text">
            <div className="oe-step-badge">
              <span className="oe-step-badge-num">{row1.stepNumber}</span>
              <span aria-hidden="true">•</span>
              <span>{pickText(row1.badge, language)}</span>
            </div>
            <h3>{pickText(row1.title, language)}</h3>
            <p>{pickText(row1.description, language)}</p>
            <ul className="oe-feature-bullets">
              {row1.bullets.map((bullet) => (
                <li key={bullet.en}>{pickText(bullet, language)}</li>
              ))}
            </ul>
          </div>

          <div className="oe-feature-media">
            <div className="oe-media-frame">
              <img
                src={isoEditorReal}
                alt={pickText(row1.imgAlt, language)}
                loading="lazy"
                decoding="async"
              />
            </div>
            <div className="oe-media-caption">
              <span>{pickText(row1.caption, language)}</span>
              <span className="oe-media-pill">{row1.pill}</span>
            </div>
          </div>
        </div>

        {/* ROW 2: REAL 3D SCREENSHOT LEFT / TEXT RIGHT */}
        <div className="oe-feature-row oe-reverse">
          <div className="oe-feature-media">
            <div className="oe-media-frame">
              <img
                src={view3dSupports}
                alt={pickText(row2.imgAlt, language)}
                loading="lazy"
                decoding="async"
              />
            </div>
            <div className="oe-media-caption">
              <span>{pickText(row2.caption, language)}</span>
              <span className="oe-media-pill">{row2.pill}</span>
            </div>
          </div>

          <div className="oe-feature-text">
            <div className="oe-step-badge">
              <span className="oe-step-badge-num">{row2.stepNumber}</span>
              <span aria-hidden="true">•</span>
              <span>{pickText(row2.badge, language)}</span>
            </div>
            <h3>{pickText(row2.title, language)}</h3>
            <p>{pickText(row2.description, language)}</p>
            <ul className="oe-feature-bullets">
              {row2.bullets.map((bullet) => (
                <li key={bullet.en}>{pickText(bullet, language)}</li>
              ))}
            </ul>
          </div>
        </div>

        {/* ROW 3: TEXT LEFT / LIVE MTO & BOQ TABLE RIGHT */}
        <div className="oe-feature-row">
          <div className="oe-feature-text">
            <div className="oe-step-badge">
              <span className="oe-step-badge-num">{row3.stepNumber}</span>
              <span aria-hidden="true">•</span>
              <span>{pickText(row3.badge, language)}</span>
            </div>
            <h3>{pickText(row3.title, language)}</h3>
            <p>{pickText(row3.description, language)}</p>
            <ul className="oe-feature-bullets">
              {row3.bullets.map((bullet) => (
                <li key={bullet.en}>{pickText(bullet, language)}</li>
              ))}
            </ul>
          </div>

          <div className="oe-feature-media">
            <div className="oe-boq-preview-card">
              <div className="oe-boq-card-header">
                <span>{SITE_META.boqExtractTitle}</span>
                <span>{SITE_META.boqStandardBadge}</span>
              </div>
              <div className="oe-boq-table-scroll">
                <table className="oe-boq-table">
                  <thead>
                    <tr>
                      <th scope="col">
                        {pickText(row3.tableHeaders.component, language)}
                      </th>
                      <th scope="col">
                        {pickText(row3.tableHeaders.spec, language)}
                      </th>
                      <th scope="col">
                        {pickText(row3.tableHeaders.qty, language)}
                      </th>
                      <th scope="col">
                        {pickText(row3.tableHeaders.ruleCheck, language)}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {BOQ_ROWS.map((row) => (
                      <tr key={`${row.component}-${row.spec}`}>
                        <td>{row.component}</td>
                        <td>{row.spec}</td>
                        <td>{row.qty}</td>
                        <td>
                          <span className="oe-status-ok">{row.status}</span>
                        </td>
                      </tr>
                    ))}
                    <tr>
                      <td colSpan={2}>
                        {pickText(row3.weldSummaryLabel, language)}
                      </td>
                      <td>{row3.weldSummaryQty}</td>
                      <td>
                        <span className="oe-status-ok">
                          {row3.weldSummaryStatus}
                        </span>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
            <div className="oe-media-caption">
              <span>{pickText(row3.caption, language)}</span>
              <span className="oe-media-pill">{row3.pill}</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
