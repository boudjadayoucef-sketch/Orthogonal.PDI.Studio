import { useCallback, useEffect, useRef, useState } from "react";
import type { SectionId } from "../i18n/types";

export const TRACKED_SECTION_IDS: readonly SectionId[] = [
  "top",
  "studio-live",
  "suite-overview",
  "comparison",
  "compliance",
  "rd-roadmap",
  "pricing",
  "faq",
];

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }
  const el = target as { tagName?: string; isContentEditable?: boolean };
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return Boolean(el.isContentEditable);
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function resolveRailActiveSection(activeSection: SectionId): SectionId {
  return activeSection === "top" ? "studio-live" : activeSection;
}

export function useMarketingNavigation() {
  const [activeSection, setActiveSection] = useState<SectionId>("top");
  const [isHeaderHidden, setIsHeaderHidden] = useState(false);
  const lastScrollYRef = useRef(0);

  const updateActiveSectionFromScroll = useCallback(() => {
    if (typeof document === "undefined") {
      return;
    }
    let nextActive: SectionId = "top";
    for (const id of TRACKED_SECTION_IDS) {
      const sectionEl = document.getElementById(id);
      if (sectionEl) {
        const rect = sectionEl.getBoundingClientRect();
        if (rect.top <= 180) {
          nextActive = id;
        }
      }
    }
    setActiveSection(nextActive);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    lastScrollYRef.current = window.scrollY;

    const handleScroll = () => {
      const currentY = window.scrollY;
      if (currentY > 80 && currentY > lastScrollYRef.current) {
        setIsHeaderHidden(true);
      } else if (currentY <= 80 || currentY < lastScrollYRef.current) {
        setIsHeaderHidden(false);
      }
      lastScrollYRef.current = currentY;
      updateActiveSectionFromScroll();
    };

    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
    };
  }, [updateActiveSectionFromScroll]);

  const scrollToSection = useCallback((sectionId: SectionId) => {
    setActiveSection(sectionId);
    if (typeof document === "undefined" || typeof window === "undefined") {
      return;
    }
    const targetEl = document.getElementById(sectionId);
    if (!targetEl) {
      return;
    }
    const headerOffset = 68;
    const targetTop = targetEl.getBoundingClientRect().top + window.scrollY - headerOffset;
    window.scrollTo({
      top: Math.max(0, targetTop),
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  }, []);

  return {
    activeSection,
    isHeaderHidden,
    scrollToSection,
  };
}
