import React from "react";
import { FOOTER_COPY, SITE_META, pickText } from "../i18n/translations";
import type { Language, NoticeTopic, SectionId } from "../i18n/types";

export interface FooterSectionProps {
  language: Language;
  onNavigateSection: (sectionId: SectionId) => void;
  onOpenNotice: (topic: NoticeTopic) => void;
}

function BrandMarkSvg(): React.ReactElement {
  return (
    <svg
      width="32"
      height="32"
      viewBox="0 0 64 64"
      role="img"
      aria-label="PD&I Logo"
    >
      <rect width="64" height="64" rx="10" fill="none" />
      <rect
        x="11"
        y="13"
        width="32"
        height="38"
        rx="2"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="4"
      />
      <path
        d="M35 13H52M35 13V51M35 32H49M35 51H52"
        fill="none"
        stroke="#00D8F6"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <rect x="7" y="8" width="5" height="5" fill="#00D8F6" />
    </svg>
  );
}

function ShieldCheckIcon(): React.ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <polyline points="9 12 11 14 15 10" />
    </svg>
  );
}

function LockIcon(): React.ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

export function FooterSection({
  language,
  onNavigateSection,
  onOpenNotice,
}: FooterSectionProps): React.ReactElement {
  const handleAnchor = (
    event: React.MouseEvent<HTMLAnchorElement>,
    target: SectionId
  ) => {
    event.preventDefault();
    onNavigateSection(target);
  };

  return (
    <footer className="oe-site-footer">
      <div className="oe-container">
        <div className="oe-footer-grid">
          {/* Col 1 */}
          <div className="oe-footer-brand">
            <div className="oe-footer-brand-head">
              <BrandMarkSvg />
              <div>
                <div className="oe-footer-brand-title">
                  {FOOTER_COPY.brandTitle}
                </div>
                <div className="oe-footer-brand-sub">
                  {FOOTER_COPY.brandSubtitle}
                </div>
              </div>
            </div>
            <p className="oe-footer-brand-desc">
              {pickText(FOOTER_COPY.brandDescription, language)}
            </p>
            <p className="oe-footer-copyright">
              {pickText(FOOTER_COPY.copyright, language)}
            </p>
          </div>

          {/* Col 2 */}
          <div className="oe-footer-col">
            <h4>{pickText(FOOTER_COPY.colPagesHeading, language)}</h4>
            <ul>
              {FOOTER_COPY.colPagesLinks.map((item) => (
                <li key={item.label.en}>
                  <a
                    href={`#${item.target}`}
                    onClick={(e) => handleAnchor(e, item.target)}
                  >
                    {pickText(item.label, language)}
                  </a>
                </li>
              ))}
            </ul>
          </div>

          {/* Col 3 */}
          <div className="oe-footer-col">
            <h4>{pickText(FOOTER_COPY.colLegalHeading, language)}</h4>
            <ul>
              <li>
                <button
                  type="button"
                  className="oe-footer-link-btn oe-footer-link-highlight"
                  onClick={() => onOpenNotice("legal")}
                >
                  {pickText(FOOTER_COPY.legalActionLabel, language)}
                </button>
              </li>
              <li>
                <a
                  href="#compliance"
                  onClick={(e) => handleAnchor(e, "compliance")}
                >
                  {pickText(FOOTER_COPY.standardsAnchorLabel, language)}
                </a>
              </li>
              <li>
                <button
                  type="button"
                  className="oe-footer-link-btn"
                  onClick={() => onOpenNotice("payment")}
                >
                  {pickText(FOOTER_COPY.paymentActionLabel, language)}
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="oe-footer-link-btn"
                  onClick={() => onOpenNotice("gdpr")}
                >
                  {pickText(FOOTER_COPY.gdprActionLabel, language)}
                </button>
              </li>
            </ul>
          </div>

          {/* Col 4 */}
          <div className="oe-footer-col">
            <h4>{pickText(FOOTER_COPY.colAccountHeading, language)}</h4>
            <ul>
              <li>
                <button
                  type="button"
                  className="oe-footer-link-btn oe-footer-link-strong"
                  onClick={() => onOpenNotice("signup")}
                >
                  {pickText(FOOTER_COPY.signupActionLabel, language)}
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="oe-footer-link-btn"
                  onClick={() => onOpenNotice("signin")}
                >
                  {pickText(FOOTER_COPY.signinActionLabel, language)}
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="oe-footer-link-btn"
                  onClick={() => onOpenNotice("reset-password")}
                >
                  {pickText(FOOTER_COPY.resetPasswordActionLabel, language)}
                </button>
              </li>
            </ul>

            <div className="oe-footer-gdpr-wrap">
              <span className="oe-footer-gdpr-badge">
                <ShieldCheckIcon />
                <span>{pickText(FOOTER_COPY.gdprBadge, language)}</span>
              </span>
            </div>
          </div>
        </div>

        <div className="oe-footer-bottom">
          <div className="oe-footer-trust-list">
            <span className="oe-trust-item oe-trust-green">
              <ShieldCheckIcon />
              <span>{pickText(FOOTER_COPY.bottomCompliance, language)}</span>
            </span>
            <span className="oe-trust-sep" aria-hidden="true">
              •
            </span>
            <span className="oe-trust-item oe-trust-blue">
              <LockIcon />
              <span>{pickText(FOOTER_COPY.bottomEncryption, language)}</span>
            </span>
            <span className="oe-trust-sep" aria-hidden="true">
              •
            </span>
            <span className="oe-trust-item oe-trust-amber">
              {pickText(FOOTER_COPY.bottomStandards, language)}
            </span>
          </div>

          <div className="oe-footer-version">
            {SITE_META.footerEngineVersion}{" "}
            <span className="oe-trust-sep" aria-hidden="true">
              •
            </span>{" "}
            {FOOTER_COPY.bottomInfra}
          </div>
        </div>
      </div>
    </footer>
  );
}
