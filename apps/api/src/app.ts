/** Application host: the only entry point that selects the installed product. */
import { createPlatformDb } from "@platform/platform-db";
import { env } from "./env";
import { databasePoolMax } from "./config/connection-pools";
import { createPlatformServices } from "./bootstrap";
import { createPlatformApp } from "./platform-app";
import { productDefinition, productApplicationSchema } from "./composition/product-definition";
import { productRuntimeSettings } from "./composition/product-settings";
import { productOperationalMetrics } from "./composition/product-metrics";
import { productOperationalChecks } from "./composition/product-operations";
import { createProductRuntime } from "./composition/product-runtime";

export { createPlatformApp } from "./platform-app";
const { db } = createPlatformDb({ connectionString: env.DATABASE_URL, schema: productApplicationSchema, max: databasePoolMax() });
export const services = {
  ...createPlatformServices(productDefinition, { db, settings: productRuntimeSettings, metrics: productOperationalMetrics, operationalChecks: () => productOperationalChecks(db) }),
  db,
};
export const app = createPlatformApp(services, createProductRuntime(services));
