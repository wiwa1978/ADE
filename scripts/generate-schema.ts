import { existsSync, readFileSync, appendFileSync } from "node:fs";
const journal = "packages/platform-db/drizzle/meta/_journal.json";
const fresh = !existsSync(journal);
const generation = Bun.spawn([process.execPath, "x", "drizzle-kit", "generate", "--config", "drizzle.config.ts"], { stdout: "inherit", stderr: "inherit" });
if (await generation.exited) process.exit(1);
if (fresh) {
  const { entries } = JSON.parse(readFileSync(journal, "utf8"));
  if (entries.length !== 1) throw new Error("Expected one fresh baseline migration");
  appendFileSync("packages/platform-db/drizzle/" + entries[0].tag + ".sql", "\n--> statement-breakpoint\n" + readFileSync("foundation-baseline.sql", "utf8"));
}
