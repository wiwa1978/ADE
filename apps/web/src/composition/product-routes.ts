import { createElement } from "react";
import type { PlatformWebContribution } from "@platform/module-contracts";
import { AdeWorkspaceClient } from "@/features/ade/AdeWorkspaceClient";

export const productRouteContributions: readonly PlatformWebContribution[] = [
  {
    id: "ade",
    routes: [
      {
        id: "ade-workspace",
        path: "/ade",
        render: () => createElement(AdeWorkspaceClient, {
          apiBaseUrl: process.env.NEXT_PUBLIC_API_URL ?? "",
        }),
      },
    ],
  },
];
