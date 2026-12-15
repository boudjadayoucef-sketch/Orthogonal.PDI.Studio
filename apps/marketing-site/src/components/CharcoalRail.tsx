import React from "react";
import { HEADER_COPY, RAIL_SECTIONS, pickText } from "../i18n/translations";
import type { Language, SectionId } from "../i18n/types";
import { resolveRailActiveSection } from "../hooks/useMarketingNavigation";

export interface CharcoalRailProps {
  language: Language;
  activeSection: SectionId;
  isHeaderCompact: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onNavigateSection: (sectionId: SectionId) => void;
  onOpenSystemRequirements: () => void;
}

export function CharcoalRail({
  language,
  activeSection,
  isHeaderCompact,
  collapsed,
  onToggleCollapse,
  onNavigateSection,
  onOpenSystemRequirements,
}: CharcoalRailProps): React.ReactElement {
  const railActive = resolveRailActiveSection(activeSection);

  const handleNavClick = (
    event: React.MouseEvent<HTMLAnchorElement>,
    sectionId: SectionId
  ) => {
    event.preventDefault();
    onNavigateSection(sectionId);
  };

  return (
    <aside
      id="charcoalRail"
      aria-label={pickText(HEADER_COPY.railTitle, language)}
      className={`oe-charcoal-rail${isHeaderCompact ? " oe-header-compact" : ""}${
        collapsed ? " oe-collapsed" : ""
      }`}
    >
      <div className="oe-rail-top">
        <span className="oe-rail-title-text">
          {pickText(HEADER_COPY.railTitle, language)}
        </span>
        <button
          type="button"
          id="railToggle"
          className="oe-rail-toggle-btn"
          title={pickText(HEADER_COPY.railToggleTitle, language)}
          aria-label={pickText(HEADER_COPY.railToggleTitle, language)}
          aria-expanded={!collapsed}
          onClick={onToggleCollapse}
        >
          {collapsed ? "→" : "←"}
        </button>
      </div>

      <ul className="oe-rail-links">
        {RAIL_SECTIONS.map((item) => (
          <li key={item.target}>
            <a
              href={`#${item.target}`}
              data-rail-target={item.target}
              className={railActive === item.target ? "oe-active" : undefined}
              onClick={(e) => handleNavClick(e, item.target)}
            >
              <span className="oe-rail-bullet" aria-hidden="true">
                •
              </span>
              <span>{pickText(item.label, language)}</span>
            </a>
          </li>
        ))}
      </ul>

      <div className="oe-rail-divider" />

      <ul className="oe-rail-links">
        <li>
          <button type="button" onClick={onOpenSystemRequirements}>
            <span aria-hidden="true">🖥</span>
            <span>{pickText(HEADER_COPY.systemRequirements, language)}</span>
          </button>
        </li>
        <li>
          <a
            href="#comparison"
            data-rail-target="comparison"
            onClick={(e) => handleNavClick(e, "comparison")}
          >
            <span aria-hidden="true">⇄</span>
            <span>{pickText(HEADER_COPY.compareProducts, language)}</span>
          </a>
        </li>
      </ul>
    </aside>
  );
}
