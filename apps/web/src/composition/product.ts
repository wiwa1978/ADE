import type { PlatformWebContribution } from "@platform/module-contracts";

export const productWebContributions: readonly PlatformWebContribution[] = [
  {
    id: "ade",
    navigation: [
      {
        id: "ade-workspace",
        href: "/ade",
        labelKey: "dashboard.nav.ade",
        iconKey: "Sparkles",
        order: 10,
      },
    ],
  },
];
