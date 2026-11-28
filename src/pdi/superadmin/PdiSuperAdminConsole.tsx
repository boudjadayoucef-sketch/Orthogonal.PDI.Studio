/**
 * ORTHOGONAL PD&I STUDIO — MIG-06
 * Console Super Admin unifiée 100 % Supabase (zéro dépendance Firebase / Firestore).
 * Délègue intégralement à `PdiSupabaseSuperAdminPanel` qui interroge l'API
 * serveur autoritative `GET /api/admin/supabase/overview`.
 */

import React from "react";
import { PdiSupabaseSuperAdminPanel } from "./PdiSupabaseSuperAdminPanel";

export function PdiSuperAdminConsole({
  currentUserEmail,
  onSwitchModule,
}: {
  currentUserEmail?: string;
  onSwitchModule?: (mod: string) => void;
}) {
  return (
    <PdiSupabaseSuperAdminPanel
      currentUserEmail={currentUserEmail}
      onSwitchModule={onSwitchModule}
    />
  );
}

export default PdiSuperAdminConsole;
