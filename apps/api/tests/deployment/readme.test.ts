import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readme = readFileSync(join(process.cwd(), "../../README.md"), "utf8");
const databaseReadme = readFileSync(join(process.cwd(), "../../packages/platform-db/README.md"), "utf8");

describe("deployment README", () => {
  it("points public billing policy to the single product-owned JSON file", () => {
    expect(readme).toContain("apps/api/src/composition/product-billing.json");
    expect(readme).toContain("not GitHub variables");
    expect(readme).not.toContain("DODO_PAYMENTS_ENVIRONMENT");
  });

  it("documents the operational lock for transaction dashboard index migration 0021", () => {
    expect(databaseReadme).toContain("`0021_transaction_orders_created_at_id_idx` uses a normal `CREATE INDEX`");
    expect(databaseReadme).toContain("brief write lock");
    expect(databaseReadme).toContain("maintenance window");
  });
});
