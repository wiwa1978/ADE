"use client";

import { useEffect, useState } from "react";
import { setCaptainEndpoint } from "./src/api";
import AdeApp from "./src/App";
import "./src/ade.css";

type AdeWorkspaceClientProps = {
  userEmail: string;
  apiBaseUrl: string;
};

export function AdeWorkspaceClient({ apiBaseUrl }: AdeWorkspaceClientProps) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const baseUrl = `${apiBaseUrl.replace(/\/+$/, "")}/api/ade`;
    setCaptainEndpoint({
      flavor: "remote",
      baseUrl,
      region: "eu",
    });
    setReady(true);
  }, [apiBaseUrl]);

  if (!ready) {
    return (
      <div className="flex h-[calc(100vh-4rem)] items-center justify-center text-sm text-muted-foreground">
        Loading ADE Workspace...
      </div>
    );
  }

  return (
    <div className="h-[calc(100vh-4rem)] w-full overflow-hidden">
      <AdeApp />
    </div>
  );
}
