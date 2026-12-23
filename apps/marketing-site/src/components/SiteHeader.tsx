import React, { useEffect, useRef, useState } from "react";
import orthogonaiLogo from "../assets/orthogonai-logo.png";
import pdiBadge from "../assets/pdi-badge.jpg";
import {
  DROPDOWN_SECTIONS,
  HEADER_COPY,
  SITE_META,
  TOP_NAV_ITEMS,
  getDropdownLabel,
  pickText,
} from "../i18n/translations";
import type { Language, SectionId } from "../i18n/types";

export interface SiteHeaderProps {
  language: Language;
  activeSection: SectionId;
  isHeaderHidden: boolean;
  onLanguageChange: (lang: Language) => void;
  onNavigateSection: (sectionId: SectionId) => void;
}

export function SiteHeader({
  language,
  activeSection,
  isHeaderHidden,
  onLanguageChange,
  onNavigateSection,
}: SiteHeaderProps): React.ReactElement {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const dropdownContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }

    const handleClickOutside = (event: MouseEvent) => {
      if (
        dropdownContainerRef.current &&
        event.target instanceof Node &&
        !dropdownContainerRef.current.contains(event.target)
      ) {
        setDropdownOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDropdownOpen(false);
        setMobileMenuOpen(false);
      }
    };

    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  const handleAnchorClick = (
    event: React.MouseEvent<HTMLAnchorElement>,
    sectionId: SectionId
  ) => {
    event.preventDefault();
    setDropdownOpen(false);
    setMobileMenuOpen(false);
    onNavigateSection(sectionId);
  };

  return (
    <header
      className={`oe-site-header${isHeaderHidden ? " oe-top-hidden" : ""}`}
      id="siteHeader"
    >
      {/* Primary Top Bar */}
      <div className="oe-top-bar">
        <a
          href="#top"
          className="oe-brand-link"
          onClick={(e) => handleAnchorClick(e, "top")}
        >
          <img
            src={orthogonaiLogo}
            alt={pickText(HEADER_COPY.brandLogoAlt, language)}
          />
        </a>

        <nav
          className="oe-top-nav"
          aria-label={pickText(HEADER_COPY.topNavAria, language)}
        >
          {TOP_NAV_ITEMS.map((item) => (
            <a
              key={item.id}
              href={`#${item.id}`}
              className={activeSection === item.id ? "oe-active" : undefined}
              onClick={(e) => handleAnchorClick(e, item.id)}
            >
              {pickText(item.label, language)}
            </a>
          ))}
        </nav>

        <div className="oe-top-actions">
          <div
            className="oe-lang-switch"
            role="group"
            aria-label={pickText(HEADER_COPY.languageSwitchAria, language)}
          >
            <button
              type="button"
              id="btnEn"
              className={`oe-lang-btn${language === "en" ? " oe-active" : ""}`}
              aria-pressed={language === "en"}
              onClick={() => onLanguageChange("en")}
            >
              EN
            </button>
            <button
              type="button"
              id="btnFr"
              className={`oe-lang-btn${language === "fr" ? " oe-active" : ""}`}
              aria-pressed={language === "fr"}
              onClick={() => onLanguageChange("fr")}
            >
              FR
            </button>
          </div>

          <a
            href="#pricing"
            className="oe-btn-cta-top"
            onClick={(e) => handleAnchorClick(e, "pricing")}
          >
            {pickText(HEADER_COPY.requestDemo, language)}
          </a>

          <button
            type="button"
            className="oe-mobile-menu-btn"
            aria-expanded={mobileMenuOpen}
            aria-controls="oeMobileDrawer"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
          >
            <span>{mobileMenuOpen ? "✕" : "☰"}</span>
            <span>{pickText(HEADER_COPY.mobileMenuToggle, language)}</span>
          </button>
        </div>
      </div>

      {/* Responsive Mobile Navigation Drawer */}
      <div
        id="oeMobileDrawer"
        className={`oe-mobile-drawer${mobileMenuOpen ? " oe-open" : ""}`}
        aria-hidden={!mobileMenuOpen}
      >
        <nav
          className="oe-mobile-drawer-nav"
          aria-label={pickText(HEADER_COPY.topNavAria, language)}
        >
          {TOP_NAV_ITEMS.map((item) => (
            <a
              key={`mobile-${item.id}`}
              href={`#${item.id}`}
              className={activeSection === item.id ? "oe-active" : undefined}
              onClick={(e) => handleAnchorClick(e, item.id)}
            >
              {pickText(item.label, language)}
            </a>
          ))}
        </nav>
      </div>

      {/* Secondary Product Sub-Bar */}
      <div className="oe-sub-bar">
        <div className="oe-product-identity">
          <img
            src={pdiBadge}
            alt={pickText(HEADER_COPY.productBadgeAlt, language)}
          />
          <div className="oe-product-title-group">
            <span className="oe-product-name">{SITE_META.productName}</span>
            <span className="oe-product-tag">{SITE_META.productTag}</span>
          </div>
        </div>

        {/* Charcoal Dropdown */}
        <div
          className="oe-section-dropdown"
          id="sectionDropdown"
          ref={dropdownContainerRef}
        >
          <button
            type="button"
            className="oe-dropdown-trigger"
            id="dropdownTrigger"
            aria-expanded={dropdownOpen}
            aria-haspopup="true"
            aria-controls="dropdownMenu"
            onClick={() => setDropdownOpen((prev) => !prev)}
          >
            <span className="oe-dropdown-left">
              <span className="oe-status-dot" aria-hidden="true" />
              <span className="oe-dropdown-label-prefix">
                {pickText(HEADER_COPY.sectionsPrefix, language)}
              </span>
              <span className="oe-dropdown-current" id="currentSectionLabel">
                {getDropdownLabel(activeSection, language)}
              </span>
            </span>
            <span aria-hidden="true">{dropdownOpen ? "▴" : "▾"}</span>
          </button>

          <div
            className={`oe-dropdown-menu${dropdownOpen ? " oe-open" : ""}`}
            id="dropdownMenu"
            role="menu"
          >
            {DROPDOWN_SECTIONS.map((item) => (
              <a
                key={item.id}
                href={`#${item.id}`}
                role="menuitem"
                className={`oe-dropdown-item${
                  activeSection === item.id ? " oe-active" : ""
                }`}
                data-target={item.id}
                onClick={(e) => handleAnchorClick(e, item.id)}
              >
                {pickText(item.label, language)}
              </a>
            ))}
          </div>
        </div>
      </div>
    </header>
  );
}
