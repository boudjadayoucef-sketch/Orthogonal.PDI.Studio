/**
 * ISO Workspace Bridge & Foundation
 * Wraps and exposes the canonical V4.8d engine with professional ISO drafting contracts
 */

import React from "react";
import IsometrieModule, {
  type OnImportValidatedJsonProject,
  type OnOpenPreparedDemoProject,
} from "./engine/IsometrieModuleV48d";

export interface IsoWorkspaceProps {
  projectId?: string;
  initialProjectId?: string;
  readOnly?: boolean;
  onImportValidatedProject?: OnImportValidatedJsonProject;
  onOpenDemoProject?: OnOpenPreparedDemoProject;
}

export const IsoWorkspace: React.FC<IsoWorkspaceProps> = (props) => {
  return (
    <div
      className="pdi-iso-workspace-root w-full h-full min-h-screen overflow-hidden relative"
      data-iso-workspace="v4.8d-pro"
    >
      <IsometrieModule
        projectId={props.projectId ?? props.initialProjectId}
        onImportValidatedProject={props.onImportValidatedProject}
        onOpenDemoProject={props.onOpenDemoProject}
      />
    </div>
  );
};

export default IsoWorkspace;
