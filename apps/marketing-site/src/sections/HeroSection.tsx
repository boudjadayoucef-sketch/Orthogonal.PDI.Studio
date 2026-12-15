import React from "react";
import isoEditorReal from "../assets/iso-editor-real.png";
import view3dSupports from "../assets/view3d-supports.jpg";
import { HERO_COPY, SITE_META, pickText } from "../i18n/translations";
import type { CadTabKey, Language, SectionId } from "../i18n/types";

export interface HeroSectionProps {
  language: Language;
  activeTab: CadTabKey;
  onSelectTab: (tab: CadTabKey) => void;
  onNavigateSection: (sectionId: SectionId) => void;
}

export function HeroSection({
  language,
  activeTab,
  onSelectTab,
  onNavigateSection,
}: HeroSectionProps): React.ReactElement {
  const handleAnchor = (
    event: React.MouseEvent<HTMLAnchorElement>,
    target: SectionId
  ) => {
    event.preventDefault();
    onNavigateSection(target);
  };

  return (
    <section id="top" className="oe-hero-section">
      <div className="oe-container">
        <span className="oe-eyebrow">
          {pickText(HERO_COPY.eyebrow, language)}
        </span>

        <h1 className="oe-hero-title">
          {pickText(HERO_COPY.titlePrefix, language)}
          <span>{pickText(HERO_COPY.titleHighlight, language)}</span>
        </h1>

        <p className="oe-hero-subtitle">
          {pickText(HERO_COPY.subtitle, language)}
        </p>

        <div className="oe-hero-buttons">
          <a
            href="#studio-live"
            className="oe-btn-solid-white"
            onClick={(e) => handleAnchor(e, "studio-live")}
          >
            {pickText(HERO_COPY.primaryCta, language)}
          </a>
          <a
            href="#pricing"
            className="oe-btn-outline-light"
            onClick={(e) => handleAnchor(e, "pricing")}
          >
            {pickText(HERO_COPY.secondaryCta, language)}
          </a>
        </div>

        {/* Interactive Live CAD Window */}
        <div className="oe-cad-window">
          <div className="oe-cad-window-bar">
            <div className="oe-window-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>

            <div className="oe-window-url">{SITE_META.cadWindowUrl}</div>

            <div
              className="oe-viewport-tabs"
              role="tablist"
              aria-label="CAD Viewport"
            >
              <button
                type="button"
                role="tab"
                id="tab-editor"
                aria-selected={activeTab === "editor"}
                aria-controls="vp-editor"
                className={`oe-vp-tab${activeTab === "editor" ? " oe-active" : ""}`}
                onClick={() => onSelectTab("editor")}
              >
                {pickText(HERO_COPY.tabEditor, language)}
              </button>
              <button
                type="button"
                role="tab"
                id="tab-view3d"
                aria-selected={activeTab === "view3d"}
                aria-controls="vp-view3d"
                className={`oe-vp-tab${activeTab === "view3d" ? " oe-active" : ""}`}
                onClick={() => onSelectTab("view3d")}
              >
                {pickText(HERO_COPY.tabView3d, language)}
              </button>
            </div>
          </div>

          <div className="oe-cad-viewport-body">
            <div
              id="vp-editor"
              role="tabpanel"
              aria-labelledby="tab-editor"
              hidden={activeTab !== "editor"}
              className={`oe-cad-panel${activeTab === "editor" ? " oe-active" : ""}`}
            >
              <img
                src={isoEditorReal}
                alt={pickText(HERO_COPY.editorAlt, language)}
              />
              <div className="oe-cad-caption-bar">
                <span>
                  <strong>{pickText(HERO_COPY.liveCaptureLabel, language)}</strong>{" "}
                  <span>{pickText(HERO_COPY.editorCaption, language)}</span>
                </span>
                <span>{HERO_COPY.editorMeta}</span>
              </div>
            </div>

            <div
              id="vp-view3d"
              role="tabpanel"
              aria-labelledby="tab-view3d"
              hidden={activeTab !== "view3d"}
              className={`oe-cad-panel${activeTab === "view3d" ? " oe-active" : ""}`}
            >
              <img
                src={view3dSupports}
                alt={pickText(HERO_COPY.view3dAlt, language)}
              />
              <div className="oe-cad-caption-bar">
                <span>
                  <strong>{pickText(HERO_COPY.liveCaptureLabel, language)}</strong>{" "}
                  <span>{pickText(HERO_COPY.view3dCaption, language)}</span>
                </span>
                <span>{HERO_COPY.view3dMeta}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
