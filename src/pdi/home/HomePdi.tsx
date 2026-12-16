import React from "react";
export interface HomePdiProps {
  onEnterModule?: (moduleId: string) => void;
  onNewProject?: () => void;
  onOpenProject?: () => void;
  onLoginRequest?: (role?: string) => void;
  userEmail?: string;
  isLoggedIn?: boolean;
}
export const HomePdi: React.FC<HomePdiProps> = () => {
  return (
    <div data-clarity-mask="true" data-testid="retired-home-pdi">
      Retired HomePdi placeholder
    </div>
  );
};
export default HomePdi;
