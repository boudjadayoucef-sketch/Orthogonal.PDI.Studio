/**
 * ORTHOGONAL - ENG · PIPING DESIGN & ISOMETRICS (PD&I)
 * COPYRIGHT (C) 2026 ORTHOGONAL - ENG. ALL RIGHTS RESERVED.
 * PROPRIETARY INDUSTRIAL PIPING CAD & ISOMETRIC ENGINE.
 * PALIER 2C : COMPOSANT VECTORIEL DE RENDU DES SUPPORTS INDUSTRIELS MSS SP-58 / SP-69
 */

import React from "react";
import { IsoPipingSupport, MSS_SUPPORT_CATALOG } from "./pdiMssSupportEngine";

interface IsoSupportRendererProps {
  supports: IsoPipingSupport[];
  selectedSupportId: string | null;
  onSelectSupport: (id: string, e: React.MouseEvent) => void;
  onPointerDownSupport?: (id: string, e: React.PointerEvent<any>) => void;
  projectFn: (x: number, y: number, z: number) => { x: number; y: number };
  zoom: number;
  showLabels?: boolean;
  renderMode?: "all" | "symbols" | "labels";
}

export const IsoSupportRenderer: React.FC<IsoSupportRendererProps> = ({
  supports,
  selectedSupportId,
  onSelectSupport,
  onPointerDownSupport,
  projectFn,
  zoom,
  showLabels = true,
  renderMode = "all",
}) => {
  const showSymbols = renderMode === "all" || renderMode === "symbols";
  const showTagLabels = showLabels && (renderMode === "all" || renderMode === "labels");

  return (
    <g
      id={renderMode === "labels" ? "iso-mss-support-labels-layer" : "iso-mss-supports-layer"}
      className="iso-supports-group"
    >
      {supports.map((sup, idx) => {
        const pt = projectFn(sup.worldPos.x, sup.worldPos.y, sup.worldPos.z);
        const isSelected = selectedSupportId === sup.id;
        const def = MSS_SUPPORT_CATALOG[sup.type] || MSS_SUPPORT_CATALOG.mss_type_35;
        const scale = Math.max(0.68, Math.min(1.15, zoom));

        const isHigh = sup.type === "mss_type_1" || sup.type === "mss_type_51";
        const isLow = sup.type === "mss_type_39" || sup.type === "mss_type_57";
        const offsetX = 16;
        const offsetY = isHigh ? -20 : isLow ? 18 : (idx % 2 === 0 ? -18 : 18);
        const chipWidth = sup.tag.length * 3.3 + 20;

        return (
          <g
            key={`${renderMode}-${sup.id}`}
            id={showSymbols ? `support-${sup.id}` : undefined}
            data-iso-object={showSymbols ? "true" : undefined}
            data-iso-support={showSymbols ? "true" : undefined}
            data-support-id={showSymbols ? sup.id : undefined}
            transform={`translate(${pt.x}, ${pt.y}) scale(${scale})`}
            className={showSymbols ? "cursor-pointer group" : undefined}
            pointerEvents={showSymbols ? undefined : "none"}
            onClick={
              showSymbols
                ? (e) => {
                    e.stopPropagation();
                    onSelectSupport(sup.id, e);
                  }
                : undefined
            }
            onPointerDown={
              showSymbols
                ? (e) => {
                    e.stopPropagation();
                    if (onPointerDownSupport) {
                      onPointerDownSupport(sup.id, e);
                    }
                  }
                : undefined
            }
          >
            {showSymbols && (
              <>
                {/* Zone de clic compacte et ultra-précise */}
                <circle cx="0" cy="0" r="10" fill="transparent" />

                {/* HALO DE SÉLECTION COMPACT ET PRÉCIS */}
                {isSelected && (
                  <circle
                    cx="0"
                    cy="0"
                    r="11"
                    fill="#f59e0b"
                    fillOpacity="0.25"
                    stroke="#f59e0b"
                    strokeWidth="1.5"
                    strokeDasharray="3 2"
                  />
                )}

                {/* SYMBOLE MSS SELON LE TYPE */}
                {sup.type === "mss_type_57" && (
                  <g>
                    <rect x="-8" y="-8" width="16" height="16" fill="#0f172a" stroke={isSelected ? "#f59e0b" : "#ef4444"} strokeWidth="1.8" rx="2" />
                    <line x1="-5.5" y1="-5.5" x2="5.5" y2="5.5" stroke={isSelected ? "#f59e0b" : "#ef4444"} strokeWidth="1.6" />
                    <line x1="-5.5" y1="5.5" x2="5.5" y2="-5.5" stroke={isSelected ? "#f59e0b" : "#ef4444"} strokeWidth="1.6" />
                    <line x1="-10" y1="10" x2="10" y2="10" stroke="#64748b" strokeWidth="1.6" />
                    <line x1="-8" y1="10" x2="-11" y2="14" stroke="#64748b" strokeWidth="1" />
                    <line x1="0" y1="10" x2="-3" y2="14" stroke="#64748b" strokeWidth="1" />
                    <line x1="6" y1="10" x2="3" y2="14" stroke="#64748b" strokeWidth="1" />
                  </g>
                )}

                {sup.type === "mss_type_35" && (
                  <g>
                    <rect x="-9" y="-4" width="18" height="8" fill="#0f172a" stroke={isSelected ? "#f59e0b" : "#38bdf8"} strokeWidth="1.6" rx="1.5" />
                    <line x1="-9" y1="0" x2="9" y2="0" stroke={isSelected ? "#f59e0b" : "#38bdf8"} strokeWidth="1.3" />
                    <path d="M-6.5 -2.5 L-9 0 L-6.5 2.5" fill="none" stroke={isSelected ? "#f59e0b" : "#38bdf8"} strokeWidth="1.3" strokeLinecap="round" />
                    <path d="M6.5 -2.5 L9 0 L6.5 2.5" fill="none" stroke={isSelected ? "#f59e0b" : "#38bdf8"} strokeWidth="1.3" strokeLinecap="round" />
                    <line x1="0" y1="4" x2="0" y2="11" stroke={isSelected ? "#f59e0b" : "#38bdf8"} strokeWidth="1.6" />
                    <line x1="-6" y1="11" x2="6" y2="11" stroke="#64748b" strokeWidth="1.6" />
                  </g>
                )}

                {sup.type === "mss_type_1" && (
                  <g>
                    <line x1="0" y1="0" x2="0" y2="-15" stroke={isSelected ? "#f59e0b" : "#10b981"} strokeWidth="1.6" />
                    <circle cx="0" cy="0" r="3.5" fill="#0f172a" stroke={isSelected ? "#f59e0b" : "#10b981"} strokeWidth="1.6" />
                    <path d="M-5 -15 L5 -15 L0 -20 Z" fill={isSelected ? "#f59e0b" : "#10b981"} />
                    <line x1="-8" y1="-20" x2="8" y2="-20" stroke="#64748b" strokeWidth="1.6" />
                  </g>
                )}

                {sup.type === "mss_type_39" && (
                  <g>
                    <circle cx="0" cy="0" r="3" fill={isSelected ? "#f59e0b" : "#a855f7"} />
                    <line x1="0" y1="3" x2="0" y2="10" stroke={isSelected ? "#f59e0b" : "#a855f7"} strokeWidth="2" />
                    <line x1="-7.5" y1="10" x2="7.5" y2="10" stroke={isSelected ? "#f59e0b" : "#a855f7"} strokeWidth="2" />
                    <line x1="-10" y1="13" x2="10" y2="13" stroke="#64748b" strokeWidth="1.2" strokeDasharray="2 2" />
                  </g>
                )}

                {sup.type === "mss_type_51" && (
                  <g>
                    <rect x="-6" y="-17" width="12" height="12" fill="#0f172a" stroke={isSelected ? "#f59e0b" : "#f97316"} strokeWidth="1.6" rx="1.5" />
                    <path d="M-3.5 -14.5 L3.5 -12 L-3.5 -9.5 L3.5 -7 L0 -5" fill="none" stroke={isSelected ? "#f59e0b" : "#f97316"} strokeWidth="1.2" />
                    <line x1="0" y1="-5" x2="0" y2="0" stroke={isSelected ? "#f59e0b" : "#f97316"} strokeWidth="1.6" />
                    <circle cx="0" cy="0" r="3" fill="#0f172a" stroke={isSelected ? "#f59e0b" : "#f97316"} strokeWidth="1.4" />
                    <line x1="-7" y1="-17" x2="7" y2="-17" stroke="#64748b" strokeWidth="1.6" />
                  </g>
                )}

                {(sup.type === "mss_type_8" || sup.type === "mss_type_26") && (
                  <g>
                    <circle cx="0" cy="0" r="5.5" fill="none" stroke={isSelected ? "#f59e0b" : "#ec4899"} strokeWidth="1.8" />
                    <line x1="-8.5" y1="0" x2="-5.5" y2="0" stroke={isSelected ? "#f59e0b" : "#ec4899"} strokeWidth="1.8" />
                    <line x1="5.5" y1="0" x2="8.5" y2="0" stroke={isSelected ? "#f59e0b" : "#ec4899"} strokeWidth="1.8" />
                    <circle cx="-7.5" cy="0" r="1.2" fill="#f59e0b" />
                    <circle cx="7.5" cy="0" r="1.2" fill="#f59e0b" />
                  </g>
                )}
              </>
            )}

            {/* ÉTIQUETTE DU SUPPORT (TAG ET TYPE MSS) - Puce compacte placée sous les tubes */}
            {showTagLabels && (zoom >= 0.48 || isSelected) && (
              <g transform={`translate(${offsetX}, ${offsetY})`} pointerEvents="none">
                <line x1={-offsetX * 0.72} y1={-offsetY * 0.72} x2="0" y2="0" stroke="#475569" strokeWidth="0.6" strokeDasharray="2 2" strokeOpacity="0.6" />
                <rect
                  x="0"
                  y="-6.5"
                  width={chipWidth}
                  height="9"
                  rx="2"
                  fill="#020617"
                  fillOpacity="0.65"
                  stroke={isSelected ? "#f59e0b" : "#334155"}
                  strokeWidth="0.7"
                />
                <text
                  x="3"
                  y="0"
                  fill={isSelected ? "#fde68a" : "#e2e8f0"}
                  fontSize="4.8"
                  fontWeight="bold"
                  fontFamily="monospace"
                >
                  {sup.tag} <tspan fill="#94a3b8">[{def.mssStandardNumber}]</tspan>
                </text>
              </g>
            )}
          </g>
        );
      })}
    </g>
  );
};
