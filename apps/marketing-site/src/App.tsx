import React, { useEffect, useState } from "react";
import { CharcoalRail } from "./components/CharcoalRail";
import { CommercialNoticeModal } from "./components/CommercialNoticeModal";
import { SiteHeader } from "./components/SiteHeader";
import { SystemRequirementsModal } from "./components/SystemRequirementsModal";
import type { MarketingNavigationEnvInput } from "./contracts/navigationContract";
import { useMarketingNavigation } from "./hooks/useMarketingNavigation";
import { DEFAULT_LANGUAGE } from "./i18n/translations";
import type { CadTabKey, Language, NoticeTopic } from "./i18n/types";
import { ComparisonSection } from "./sections/ComparisonSection";
import { ComplianceSection } from "./sections/ComplianceSection";
import { EditorialSuiteSection } from "./sections/EditorialSuiteSection";
import { FaqSection } from "./sections/FaqSection";
import { FooterSection } from "./sections/FooterSection";
import { HeroSection } from "./sections/HeroSection";
import { PricingSection } from "./sections/PricingSection";
import { RoadmapSection } from "./sections/RoadmapSection";
import { StudioLiveSection } from "./sections/StudioLiveSection";
import { PublicAnnouncementsSection } from "./sections/PublicAnnouncementsSection";

export const MARKETING_MODULE_META = {
  lot: "LP-07",
  status: "ported",
  studioLiveBackground: "#FFFFFF",
  rootBackground: "#0A0D10",
  defaultLanguage: DEFAULT_LANGUAGE,
} as const;

export interface AppProps {
  initialLanguage?: Language;
  initialCadTab?: CadTabKey;
  initialRailCollapsed?: boolean;
  initialSysReqOpen?: boolean;
  initialNoticeTopic?: NoticeTopic | null;
  navigationEnv?: MarketingNavigationEnvInput;
}

export function App({
  initialLanguage = DEFAULT_LANGUAGE,
  initialCadTab = "editor",
  initialRailCollapsed = false,
  initialSysReqOpen = false,
  initialNoticeTopic = null,
  navigationEnv,
}: AppProps): React.ReactElement {
  const [language, setLanguage] = useState<Language>(initialLanguage);
  const [activeTab, setActiveTab] = useState<CadTabKey>(initialCadTab);
  const [railCollapsed, setRailCollapsed] = useState<boolean>(initialRailCollapsed);
  const [sysReqOpen, setSysReqOpen] = useState<boolean>(initialSysReqOpen);
  const [noticeTopic, setNoticeTopic] = useState<NoticeTopic | null>(
    initialNoticeTopic
  );

  const { activeSection, isHeaderHidden, scrollToSection } =
    useMarketingNavigation();

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = language;
    }
  }, [language]);

  return (
    <div
      className="oe-marketing-root"
      data-testid="oe-marketing-root"
      data-lang={language}
    >
      <a href="#main-content" className="oe-skip-link">
        {language === "fr"
          ? "Aller au contenu principal"
          : "Skip to main content"}
      </a>

      <SiteHeader
        language={language}
        activeSection={activeSection}
        isHeaderHidden={isHeaderHidden}
        onLanguageChange={setLanguage}
        onNavigateSection={scrollToSection}
      />

      <CharcoalRail
        language={language}
        activeSection={activeSection}
        isHeaderCompact={isHeaderHidden}
        collapsed={railCollapsed}
        onToggleCollapse={() => setRailCollapsed((prev) => !prev)}
        onNavigateSection={scrollToSection}
        onOpenSystemRequirements={() => setSysReqOpen(true)}
      />

      <main id="main-content">
        <HeroSection
          language={language}
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          onNavigateSection={scrollToSection}
        />

        <PublicAnnouncementsSection language={language} channel="featured" />

        <StudioLiveSection language={language} />

        <EditorialSuiteSection
          language={language}
          onNavigateSection={scrollToSection}
        />

        <ComparisonSection language={language} />

        <ComplianceSection language={language} />

        <RoadmapSection language={language} />


        <PricingSection
          language={language}
          navigationEnv={navigationEnv}
          onOpenNotice={setNoticeTopic}
        />

        <FaqSection language={language} />
      </main>

      <FooterSection
        language={language}
        navigationEnv={navigationEnv}
        onNavigateSection={scrollToSection}
        onOpenNotice={setNoticeTopic}
      />

      <SystemRequirementsModal
        open={sysReqOpen}
        language={language}
        onClose={() => setSysReqOpen(false)}
      />

      <CommercialNoticeModal
        topic={noticeTopic}
        language={language}
        navigationEnv={navigationEnv}
        onClose={() => setNoticeTopic(null)}
        onNavigateSection={scrollToSection}
      />
    </div>
  );
}

export default App;
