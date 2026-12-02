import { createHash } from "node:crypto";

export type FoundationOwner = "platform" | "application" | "migration";
export type FoundationManifest = {
  format: 2;
  version: string;
  contractVersion: number;
  commit: string;
  dirty: boolean;
  files: Record<string, string>;
  ownership: Record<string, FoundationOwner>;
};

export const hashFile = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** Conservative ownership: domain composition, copy and branding always stay with the app. */
export function foundationOwner(path: string): FoundationOwner {
  if (path.includes("/drizzle/") || path === "foundation-baseline.sql") return "migration";
  if (/^apps\/api\/src\/composition\/product-(?!lifecycle\.)/.test(path)
    || /^apps\/(web|admin)\/src\/composition\/product/.test(path)
    || /^apps\/(web|admin)\/src\/(features\/|messages\/|components\/icons\/logo|components\/layout\/frontend\/|config\/frontend-navbar)/.test(path)
    || /^apps\/(web|admin)\/src\/app\/\[locale\]\/\(frontend\)\/\(landing\)/.test(path)
    || path === "README.md" || path.endsWith(".env.example") || path === "bun.lock") return "application";
  return "platform";
}

export function parseFoundationManifest(value: unknown): FoundationManifest {
  const candidate = value as Partial<FoundationManifest> | null;
  if (!candidate || candidate.format !== 2 || !/^\d+\.\d+\.\d+$/.test(candidate.version ?? "")
    || !Number.isInteger(candidate.contractVersion) || typeof candidate.commit !== "string" || typeof candidate.dirty !== "boolean"
    || !candidate.files || typeof candidate.files !== "object" || !candidate.ownership || typeof candidate.ownership !== "object") {
    throw new Error("Expected a versioned foundation manifest (format 2); legacy exports need an explicit baseline comparison first");
  }
  for (const [path, hash] of Object.entries(candidate.files)) {
    if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").some(part => !part || part === "." || part === ".." || part === ".git" || part === ".foundation-upgrades" || part === "node_modules" || part === ".env")
      || path === "foundation-source.json" || !/^[a-f0-9]{64}$/.test(hash)
      || !["platform", "application", "migration"].includes(candidate.ownership[path] ?? "")) throw new Error(`Invalid foundation file entry: ${path}`);
  }
  return candidate as FoundationManifest;
}
