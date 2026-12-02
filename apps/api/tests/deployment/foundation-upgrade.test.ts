import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { foundationOwner, hashFile, type FoundationManifest } from "../../../../scripts/foundation-manifest";
import { applyFoundationUpgrade, planFoundationUpgrade } from "../../../../scripts/upgrade-foundation";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true }); });
function put(root: string, path: string, data: string) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), data); }
function release(root: string, version: string, files: Record<string, string>, dirty = false) {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  for (const [path, data] of Object.entries(files)) put(root, path, data);
  const manifest: FoundationManifest = { format: 2, version, commit: version, contractVersion: 1, dirty,
    files: Object.fromEntries(Object.entries(files).map(([path, data]) => [path, hashFile(data)])),
    ownership: Object.fromEntries(Object.keys(files).map(path => [path, foundationOwner(path)])),
  };
  put(root, "foundation-source.json", JSON.stringify(manifest));
}
const platformFile = "packages/auth-core/src/policy.ts";
const productFile = "apps/api/src/composition/product-runtime.ts";
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "foundation-upgrade-test-")); roots.push(root);
  const target = join(root, "application"), incoming = join(root, "release");
  release(target, "1.0.0", { [platformFile]: "old policy", [productFile]: "Notes" });
  release(incoming, "1.1.0", { [platformFile]: "fixed policy", [productFile]: "New Notes example" });
  return { root, target, incoming };
}

describe("versioned foundation upgrades", () => {
  it("initializes newly required extension files without replacing a derivative's existing implementation", () => {
    const { target, incoming } = fixture();
    const extension = "apps/api/src/composition/product-operations.ts";
    release(incoming, "1.1.0", { [platformFile]: "fixed policy", [productFile]: "Notes", [extension]: "default extension" });
    applyFoundationUpgrade(planFoundationUpgrade(target, incoming));
    expect(readFileSync(join(target, extension), "utf8")).toBe("default extension");
    release(target, "1.0.0", { [platformFile]: "old policy", [productFile]: "Notes" });
    put(target, extension, "custom extension");
    applyFoundationUpgrade(planFoundationUpgrade(target, incoming));
    expect(readFileSync(join(target, extension), "utf8")).toBe("custom extension");
  });
  it("updates platform code and preserves a replacement product with a recoverable backup", () => {
    const { target, incoming } = fixture();
    put(target, productFile, "My completely different product");
    put(target, "packages/my-product/src/domain.ts", "product logic");
    const plan = planFoundationUpgrade(target, incoming);
    expect(readFileSync(join(target, platformFile), "utf8")).toBe("old policy");
    const result = applyFoundationUpgrade(plan);
    expect(result.updated).toBe(1);
    expect(readFileSync(join(target, platformFile), "utf8")).toBe("fixed policy");
    expect(readFileSync(join(result.backup, platformFile), "utf8")).toBe("old policy");
    expect(readFileSync(join(target, productFile), "utf8")).toBe("My completely different product");
    expect(readFileSync(join(target, "packages/my-product/src/domain.ts"), "utf8")).toBe("product logic");
    expect(JSON.parse(readFileSync(join(target, "foundation-source.json"), "utf8")).version).toBe("1.1.0");
  });

  it("requires a reviewed manual merge when both projects edited platform code", () => {
    const { target, incoming } = fixture();
    put(target, platformFile, "local policy customization");
    expect(() => applyFoundationUpgrade(planFoundationUpgrade(target, incoming))).toThrow("conflicts");
    put(target, platformFile, "fixed policy with local customization");
    applyFoundationUpgrade(planFoundationUpgrade(target, incoming, false, [platformFile]));
    expect(readFileSync(join(target, platformFile), "utf8")).toBe("fixed policy with local customization");
  });

  it("protects applied SQL and requires an incremental migration review", () => {
    const { target, incoming } = fixture();
    release(target, "1.0.0", { "foundation-baseline.sql": "old trigger" });
    release(incoming, "1.1.0", { "foundation-baseline.sql": "fixed trigger" });
    put(target, "packages/platform-db/drizzle/0000_applied.sql", "already applied schema");
    expect(() => applyFoundationUpgrade(planFoundationUpgrade(target, incoming))).toThrow("incremental migrations");
    applyFoundationUpgrade(planFoundationUpgrade(target, incoming), true);
    expect(readFileSync(join(target, "foundation-baseline.sql"), "utf8")).toBe("old trigger");
    expect(readFileSync(join(target, "packages/platform-db/drizzle/0000_applied.sql"), "utf8")).toBe("already applied schema");
  });

  it("detects tampered releases and edits made after the plan", () => {
    const { target, incoming } = fixture();
    const plan = planFoundationUpgrade(target, incoming);
    put(target, platformFile, "concurrent edit");
    expect(() => applyFoundationUpgrade(plan)).toThrow("changed after planning");
    put(incoming, platformFile, "tampered release");
    expect(() => planFoundationUpgrade(target, incoming)).toThrow("does not match");
  });

  it("rejects unsafe paths, symlinks and uncommitted releases", () => {
    const { root, target, incoming } = fixture();
    const manifest = JSON.parse(readFileSync(join(incoming, "foundation-source.json"), "utf8"));
    manifest.files["../escape"] = hashFile("escape"); manifest.ownership["../escape"] = "platform";
    put(incoming, "foundation-source.json", JSON.stringify(manifest));
    expect(() => planFoundationUpgrade(target, incoming)).toThrow("Invalid foundation file");
    release(incoming, "1.1.0", { [platformFile]: "fixed policy" }, true);
    expect(() => planFoundationUpgrade(target, incoming)).toThrow("clean committed");
    rmSync(join(target, "packages"), { recursive: true });
    symlinkSync(join(root, "outside"), join(target, "packages"));
    expect(() => planFoundationUpgrade(target, incoming, true)).toThrow("Symlinks");
  });

  it("deletes only an unmodified platform file removed upstream", () => {
    const { target, incoming } = fixture();
    release(incoming, "1.1.0", { [productFile]: "Notes" });
    const plan = planFoundationUpgrade(target, incoming);
    expect(plan.changes).toContainEqual(expect.objectContaining({ path: platformFile, action: "delete" }));
    applyFoundationUpgrade(plan);
    expect(() => readFileSync(join(target, platformFile))).toThrow();
  });
});
