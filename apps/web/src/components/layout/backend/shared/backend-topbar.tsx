import { BackendTopbarNotifications } from "@/components/layout/backend/shared/backend-topbar-notifications";
import { BackendTopbarCart } from "./backend-topbar-cart";
import { BackendTopbarBreadcrumbs } from "./backend-topbar-breadcrumbs";
import { BackendTopbarAppSwitcher } from "./backend-topbar-appswitcher";

export function BackendTopbar() {
  return (
    <header className="bg-background/95 supports-backdrop-filter:bg-background/60 sticky top-0 z-10 border-b border-border/90 px-2 py-2 backdrop-blur sm:px-4 sm:py-3 xl:px-6">
      <div className="flex min-w-0 w-full items-center justify-between gap-2">
        <BackendTopbarBreadcrumbs />
        <div className="flex shrink-0 items-center gap-1 sm:gap-3">
          <BackendTopbarAppSwitcher />
          <BackendTopbarCart />
          <BackendTopbarNotifications />
        </div>
      </div>
    </header>
  );
}
