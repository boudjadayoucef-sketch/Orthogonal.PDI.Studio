import React from "react";
import {
  resolveMarketingNavigationContract,
  type MarketingNavigationEnvInput,
} from "../contracts/navigationContract";
import { FOOTER_COPY, pickText } from "../i18n/translations";
import type { Language, NoticeTopic, SectionId } from "../i18n/types";
import { PublicAnnouncementsSection } from "./PublicAnnouncementsSection";

export interface FooterSectionProps {
  language: Language;
  navigationEnv?: MarketingNavigationEnvInput;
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

export function FooterSection({
  language,
  navigationEnv,
  onNavigateSection,
  onOpenNotice,
}: FooterSectionProps): React.ReactElement {
  const navContract = resolveMarketingNavigationContract(navigationEnv);
  const saasAuth = navContract.destinations.saasSignIn;

  const handleAnchor = (
    event: React.MouseEvent<HTMLAnchorElement>,
    target: SectionId
  ) => {
    event.preventDefault();
    onNavigateSection(target);
  };

  return (
    <footer className="oe-site-footer">
      <PublicAnnouncementsSection language={language} channel="footer" />
      <div className="oe-container">
        <div className="oe-footer-grid">
          {/* Column 1 — PD&I Studio */}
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

            <div className="oe-footer-studio-cta-wrap">
              {saasAuth.href ? (
                <a
                  href={saasAuth.href}
                  className="oe-footer-open-studio-btn"
                  data-testid="footer-open-studio-link"
                >
                  {FOOTER_COPY.openStudioLabel}
                </a>
              ) : (
                <button
                  type="button"
                  className="oe-footer-open-studio-btn oe-btn-disabled"
                  data-testid="footer-open-studio-fallback"
                  onClick={() => onOpenNotice("saas-unconfigured")}
                >
                  {FOOTER_COPY.openStudioLabel}
                </button>
              )}
            </div>
          </div>

          {/* Column 2 — Product */}
          <div className="oe-footer-col">
            <h4>{pickText(FOOTER_COPY.colProductHeading, language)}</h4>
            <ul>
              {FOOTER_COPY.colProductLinks.map((item) => (
                <li key={item.target}>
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

          {/* Column 3 — Contact & Legal */}
          <div className="oe-footer-col">
            <h4>{pickText(FOOTER_COPY.colContactLegalHeading, language)}</h4>
            <ul>
              <li>
                <a
                  href="#compliance"
                  onClick={(e) => handleAnchor(e, "compliance")}
                >
                  {pickText(FOOTER_COPY.standardsAnchorLabel, language)}
                </a>
              </li>
            </ul>
            <p className="oe-footer-legal-note">
              {pickText(FOOTER_COPY.legalScopeNotice, language)}
            </p>
          </div>
        </div>

        <div className="oe-footer-bottom">
          <p className="oe-footer-copyright">
            {pickText(FOOTER_COPY.copyright, language)}
          </p>
          <p className="oe-footer-scope-note">
            {pickText(FOOTER_COPY.bottomScopeNote, language)}
          </p>
        </div>
      </div>
    </footer>
  );
}
