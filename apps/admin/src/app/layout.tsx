import type { ReactNode } from "react";
import { Outfit } from "next/font/google";
import Script from "next/script";
import { headers } from "next/headers";
import { serializePublicRuntimeConfig } from "@platform/frontend-shared/runtime-config";
import { env } from "@/env";

import "./globals.css";

const outfit = Outfit({
  variable: "--font-outfit",
  subsets: ["latin"],
});

// A per-request CSP nonce can only be stamped during a dynamic render; the
// prerendered HTML would ship inline RSC payload scripts the policy blocks.
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const publicConfig = {
    NEXT_PUBLIC_APP_URL: env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_APP_NAME: env.NEXT_PUBLIC_APP_NAME,
    NEXT_PUBLIC_API_URL: env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_MAIN_APP_URL: env.NEXT_PUBLIC_MAIN_APP_URL,
  };
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <Script id="public-runtime-config" strategy="beforeInteractive" nonce={nonce}
          dangerouslySetInnerHTML={{ __html: serializePublicRuntimeConfig(publicConfig) }} />
      </head>
      <body className={`${outfit.className} antialiased`}>
        {children}
      </body>
    </html>
  );
}
