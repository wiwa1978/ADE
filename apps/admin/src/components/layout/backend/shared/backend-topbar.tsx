import { BackendTopbarNotifications } from "@/components/layout/backend/shared/backend-topbar-notifications";
import { BackendTopbarBreadcrumbs } from "./backend-topbar-breadcrumbs";

export function BackendTopbar() {
  return (
    <header className="bg-background/95 supports-backdrop-filter:bg-background/60 sticky top-0 z-10 border-b border-border/90 px-6 py-3 backdrop-blur">
      <div className="flex w-full items-center justify-between gap-2">
        <BackendTopbarBreadcrumbs />
        <div className="flex shrink-0 items-center gap-3">
          <BackendTopbarNotifications />
        </div>
      </div>
    </header>
  );
}
