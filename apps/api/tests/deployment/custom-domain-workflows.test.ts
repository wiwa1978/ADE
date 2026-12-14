import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

function readWorkflow(name: string) {
  return readFileSync(join(process.cwd(), "../../.github/workflows", name), "utf8");
}

function readInfrastructure(name: string) {
  return readFileSync(join(process.cwd(), "../../infra", name), "utf8");
}

function getDeployJobEnvironment(workflow: string) {
  const deployJobStart = workflow.indexOf("\n  deploy:\n");
  const stepsStart = workflow.indexOf("\n    steps:\n", deployJobStart);
  const environmentStart = workflow.lastIndexOf("\n    env:\n", stepsStart);

  expect(deployJobStart).toBeGreaterThan(-1);
  expect(environmentStart).toBeGreaterThan(-1);
  expect(environmentStart).toBeGreaterThan(deployJobStart);
  expect(stepsStart).toBeGreaterThan(environmentStart);
  return workflow.slice(environmentStart, stepsStart);
}

function getStep(workflow: string, name: string) {
  const marker = `      - name: ${name}\n`;
  const stepStart = workflow.indexOf(marker);
  const nextStepStart = workflow.indexOf("\n      - name:", stepStart + marker.length);

  expect(stepStart).toBeGreaterThan(-1);
  return workflow.slice(stepStart, nextStepStart === -1 ? undefined : nextStepStart);
}

const productionWorkflows = ["deploy-production.yml", "deploy-production-infra.yml"] as const;
const resolveCookieDomainScript = join(process.cwd(), "../../.github/scripts/resolve-cookie-domain.sh");

function runCookieDomainResolver(options: {
  generatedApiUrl?: string;
  cookieDomain?: string;
  publicWebUrl?: string;
  publicApiUrl?: string;
  publicAdminUrl?: string;
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), "cookie-domain-resolver-"));
  const githubEnvironment = join(directory, "github-env");
  writeFileSync(githubEnvironment, "");

  const result = spawnSync("bash", [resolveCookieDomainScript], {
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_ENV: githubEnvironment,
      GENERATED_API_URL: options.generatedApiUrl ?? "https://saas-platform-api.example.westeurope.azurecontainerapps.io",
      COOKIE_DOMAIN: options.cookieDomain ?? "",
      PUBLIC_WEB_URL: options.publicWebUrl ?? "",
      PUBLIC_API_URL: options.publicApiUrl ?? "",
      PUBLIC_ADMIN_URL: options.publicAdminUrl ?? "",
    },
  });

  const output = {
    environment: readFileSync(githubEnvironment, "utf8"),
    result,
  };
  rmSync(directory, { force: true, recursive: true });
  return output;
}

describe("production deployment custom domains", () => {
  it("isolates Azure CLI credentials and refreshes the OIDC login before Container App updates", () => {
    const workflow = readWorkflow("deploy-production.yml");
    const isolateConfig = getStep(workflow, "Isolate Azure CLI configuration");
    const refreshLogin = getStep(workflow, "Refresh Azure login before Container App updates");

    expect(isolateConfig).toContain('azure_config_dir="${RUNNER_TEMP}/azure-${GITHUB_RUN_ID}"');
    expect(isolateConfig).toContain('printf \'AZURE_CONFIG_DIR=%s\\n\' "${azure_config_dir}" >> "${GITHUB_ENV}"');
    expect(workflow.indexOf(isolateConfig)).toBeLessThan(workflow.indexOf(getStep(workflow, "Azure login")));
    expect(refreshLogin).toContain("uses: azure/login@");
    expect(refreshLogin).toContain("client-id: ${{ vars.AZURE_CLIENT_ID }}");
    expect(workflow.indexOf(refreshLogin)).toBeGreaterThan(workflow.indexOf(getStep(workflow, "Run database migrations")));
    expect(workflow.indexOf(refreshLogin)).toBeLessThan(workflow.indexOf(getStep(workflow, "Refresh Dodo webhook signing secret")));
  });

  it("derives a shared cookie domain for generated Container Apps URLs", () => {
    const { environment, result } = runCookieDomainResolver();

    expect(result.status).toBe(0);
    expect(environment).toBe("EFFECTIVE_COOKIE_DOMAIN=example.westeurope.azurecontainerapps.io\n");
  });

  it("uses the configured cookie domain for custom public URLs", () => {
    const { environment, result } = runCookieDomainResolver({
      cookieDomain: ".example.test",
      publicWebUrl: "https://saas-platform-icu-web.example.test",
      publicApiUrl: "https://saas-platform-icu-api.example.test",
      publicAdminUrl: "https://saas-platform-icu-admin.example.test",
    });

    expect(result.status).toBe(0);
    expect(environment).toBe("EFFECTIVE_COOKIE_DOMAIN=.example.test\n");
  });

  it("rejects custom public URLs without a shared cookie domain", () => {
    const { result } = runCookieDomainResolver({
      publicWebUrl: "https://saas-platform-icu-web.example.test",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("COOKIE_DOMAIN is required");
  });

  it.each(["deploy-production.yml", "deploy-production-infra.yml"])(
    "%s supports custom public URLs at runtime",
    (workflowName) => {
      const workflow = readWorkflow(workflowName);

      expect(workflow).toContain("PUBLIC_WEB_URL:");
      expect(workflow).toContain("PUBLIC_API_URL:");
      expect(workflow).toContain("PUBLIC_ADMIN_URL:");
      expect(workflow).toContain("public_web_url=");
      expect(workflow).toContain("public_api_url=");
      expect(workflow).toContain("public_admin_url=");
      expect(workflow).not.toContain("--build-arg NEXT_PUBLIC_");
      if (workflowName === "deploy-production.yml") {
        expect(workflow).toContain("NEXT_PUBLIC_APP_URL=${{ steps.azure.outputs.public_web_url }}");
        expect(workflow).toContain("NEXT_PUBLIC_API_URL=${{ steps.azure.outputs.public_api_url }}");
      } else {
        expect(workflow).toContain("publicWebUrl=\"${{ steps.infra.outputs.public_web_url }}\"");
        expect(workflow).toContain("publicApiUrl=\"${{ steps.infra.outputs.public_api_url }}\"");
      }
    },
  );

  it("passes custom public URLs and cookie settings to the API runtime", () => {
    const workflow = readWorkflow("deploy-production-infra.yml");

    expect(workflow).toContain("APP_URL=${{ steps.infra.outputs.public_web_url }}");
    expect(workflow).toContain("API_URL=${{ steps.infra.outputs.public_api_url }}");
    expect(workflow).toContain("ADMIN_APP_URL=${{ steps.infra.outputs.public_admin_url }}");
    expect(workflow).toContain("COOKIE_DOMAIN:");
    expect(workflow).toContain("BETTER_AUTH_ALLOWED_ORIGINS:");
    expect(workflow).toContain("COOKIE_DOMAIN=${EFFECTIVE_COOKIE_DOMAIN}");
    expect(workflow).toContain("BETTER_AUTH_ALLOWED_ORIGINS=${BETTER_AUTH_ALLOWED_ORIGINS}");
  });

  it("rebinds and checks custom public hostnames after infrastructure reconciliation", () => {
    const workflow = readWorkflow("deploy-production-infra.yml");

    expect(workflow).toContain("az containerapp hostname bind");
    expect(workflow).toContain("--validation-method CNAME");
    expect(workflow).toContain('"${{ steps.infra.outputs.public_api_url }}/ready"');
    expect(workflow).toContain('"${{ steps.infra.outputs.public_web_url }}/ready"');
    expect(workflow).toContain('"${{ steps.infra.outputs.public_admin_url }}/ready"');
  });

  it("verifies the deployed public apps allow the configured API in their CSP", () => {
    const workflow = readWorkflow("deploy-production.yml");
    const verify = getStep(workflow, "Verify public app CSP allows the configured API");

    expect(verify).toContain("EXPECTED_API_URL: ${{ steps.azure.outputs.public_api_url }}");
    expect(verify).toContain('"${PUBLIC_WEB_URL}/en"');
    expect(verify).toContain('"${PUBLIC_ADMIN_URL}/en/login"');
    expect(verify).toContain('connect-src \'self\' ${EXPECTED_API_URL%/}');
  });
});

describe("production infrastructure", () => {
  it("normalizes an optional PostgreSQL port before constructing DATABASE_URL", () => {
    const template = readInfrastructure("main.resources.bicep");

    expect(template).toContain("var postgresServerHost = split(postgresServerFqdn, ':')[0]");
    expect(template).toContain("@${postgresServerHost}:5432/");
    expect(template).not.toContain("@${postgresServerFqdn}:5432/");
  });

  it("refreshes the OIDC login after a potentially long infrastructure bootstrap", () => {
    const workflow = readWorkflow("deploy-production-infra.yml");
    const bootstrapStart = workflow.indexOf("      - name: Resolve or bootstrap Azure infrastructure\n");
    const refreshStart = workflow.indexOf("      - name: Refresh Azure login after infrastructure provisioning\n");
    const registryLoginStart = workflow.indexOf("      - name: Log in to Azure Container Registry\n");
    const refreshStep = getStep(workflow, "Refresh Azure login after infrastructure provisioning");

    expect(bootstrapStart).toBeGreaterThan(-1);
    expect(refreshStart).toBeGreaterThan(bootstrapStart);
    expect(registryLoginStart).toBeGreaterThan(refreshStart);
    expect(refreshStep).toContain("uses: azure/login@f5d393ae46f8fde4be8b75f32e3fc50e654ad0ca");
    expect(refreshStep).toContain("client-id: ${{ vars.AZURE_CLIENT_ID }}");
    expect(refreshStep).toContain("tenant-id: ${{ vars.AZURE_TENANT_ID }}");
    expect(refreshStep).toContain("subscription-id: ${{ vars.AZURE_SUBSCRIPTION_ID }}");
  });
});

describe("SaaS Platform production deployment", () => {
  it("grants the deployment identity ACR push access before publishing app images", () => {
    const workflow = readWorkflow("deploy-production.yml");
    const permissionStep = workflow.indexOf("- name: Ensure Azure Container Registry push permission");
    const loginStep = workflow.indexOf("- name: Log in to Azure Container Registry");
    const imagesStep = workflow.indexOf("- name: Build and push selected images");

    expect(permissionStep).toBeGreaterThan(-1);
    expect(loginStep).toBeGreaterThan(permissionStep);
    expect(imagesStep).toBeGreaterThan(loginStep);
    expect(workflow).toContain("--role AcrPush");
    expect(workflow).toContain("--assignee-principal-type ServicePrincipal");
  });

  it("routes Coolify deployments through a runner that can reach the Tailscale host", () => {
    const workflow = readWorkflow("deploy-dev-coolify.yml");

    expect(workflow).toContain("branches:\n      - main");
    expect(workflow).not.toContain("      - dev");
    expect(workflow).toContain("runs-on: [self-hosted, Linux, X64, home]");
    expect(workflow).toContain("--noproxy '*'");
    expect(workflow).toContain("/api/v1/deployments/${DEPLOYMENT_UUID}");
    expect(workflow).toContain("failed|cancelled");
    expect(workflow).toContain("finished)");
    expect(workflow).toContain("git_commit_sha: $sha");
    expect(workflow).toContain('"${commit}" != "${EXPECTED_SHA}"');
  });

  it("fails a Coolify deployment when a public endpoint stays unhealthy", () => {
    const step = getStep(readWorkflow("deploy-dev-coolify.yml"), "Check public dev endpoints");
    expect(step).toContain("github.event_name != 'workflow_dispatch' || inputs.deployment_uuid == ''");
    const script = step.split("\n        run: |\n")[1]?.split("\n").map((line) => line.slice(10)).join("\n");
    if (!script) throw new Error("Missing public endpoint check script");
    const directory = mkdtempSync(join(tmpdir(), "coolify-readiness-"));
    try {
      const calls = join(directory, "calls");
      writeFileSync(join(directory, "curl"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\ncase "$*" in *api.example.test/ready*) printf "%s" "$HTTP_STATUS";; *) printf 200;; esac\n');
      writeFileSync(join(directory, "sleep"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(directory, "curl"), 0o755);
      chmodSync(join(directory, "sleep"), 0o755);
      const env = {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        CALLS: calls,
        DEV_PUBLIC_WEB_URL: "https://web.example.test",
        DEV_PUBLIC_ADMIN_URL: "https://admin.example.test",
        DEV_PUBLIC_API_URL: "https://api.example.test",
      };
      const healthy = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...env, HTTP_STATUS: "200" } });
      expect(healthy.status).toBe(0);
      const requested = readFileSync(calls, "utf8");
      expect(requested).toContain("https://web.example.test/en/login");
      expect(requested).toContain("https://admin.example.test/en/login");
      expect(requested).toContain("https://api.example.test/ready");
      const unhealthy = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...env, HTTP_STATUS: "503" } });
      expect(unhealthy.status).toBe(1);
      expect(unhealthy.stderr).toContain("Public dev endpoints did not become ready.");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("allows TOTP enrollment in Coolify dev while keeping Azure deployment policy explicit", () => {
    const compose = readFileSync(join(process.cwd(), "../../docker-compose.coolify.yml"), "utf8");
    const deployWorkflow = readWorkflow("deploy-production.yml");
    const infraWorkflow = readWorkflow("deploy-production-infra.yml");

    expect(compose).toContain("APP_DEPLOYMENT_ENVIRONMENT: development");
    expect(compose).toContain("COOKIE_DOMAIN: ${COOKIE_DOMAIN:-wauters.dev}");
    expect(compose).toContain('ADMIN_PORTAL_TOTP_REQUIRED: "false"');
    expect(getStep(deployWorkflow, "Deploy API image")).toContain("APP_DEPLOYMENT_ENVIRONMENT=production");
    expect(getStep(infraWorkflow, "Configure API environment variables")).toContain("APP_DEPLOYMENT_ENVIRONMENT=production");
  });

  it("uses the Compose API service for server-side app requests in Coolify", () => {
    const compose = readFileSync(join(process.cwd(), "../../docker-compose.coolify.yml"), "utf8");

    expect(compose.match(/^\s+INTERNAL_API_URL: http:\/\/api:8787$/gm)).toHaveLength(2);
  });

  it("passes the explicitly configured development blob connection string to the API", () => {
    const compose = readFileSync(join(process.cwd(), "../../docker-compose.coolify.yml"), "utf8");

    expect(compose).toContain("AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING: ${AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING:-}");
  });

  it("runs a dedicated health-checked background worker in Coolify dev", () => {
    const compose = readFileSync(join(process.cwd(), "../../docker-compose.coolify.yml"), "utf8");

    expect(compose).toContain("environment: &api-environment");
    expect(compose).toContain('command: ["bun", "--cwd", "apps/api", "src/worker.ts"]');
    expect(compose).toContain("environment: *api-environment");
  });

  it("accepts healthy maximum-scale revisions without skipping latest-ready verification", () => {
    for (const step of ["Wait for API revision", "Wait for web revision", "Wait for admin revision"]) {
      const source = getStep(readWorkflow("deploy-production.yml"), step);
      expect(source).toContain('"${running_state}" == "RunningAtMaxScale"');
      expect(source).toContain('"${ready_revision}" == "${latest_revision}"');
    }
    expect(readWorkflow("deploy-production-infra.yml")).toContain('"${running_state}" == "RunningAtMaxScale"');
  });

  it("stops other API revisions before updating, because each revision runs a worker", () => {
    const source = getStep(readWorkflow("deploy-production.yml"), "Deploy API image");
    const guard = source.indexOf("active_revisions()");
    const update = source.indexOf(".github/scripts/update-container-app.sh");
    expect(guard).toBeGreaterThan(-1);
    expect(update).toBeGreaterThan(guard);
    expect(source).toContain("az containerapp revision deactivate");
    expect(source).toContain("refusing to start the new revision");
    expect(source).not.toContain("az containerapp revision restart");
  });

  it("cancels superseded pull request CI runs but never main runs, and builds images after the tests", () => {
    const workflow = readWorkflow("test.yml");
    expect(workflow).toContain("group: ci-${{ github.event.pull_request.number || github.ref }}");
    expect(workflow).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
    const checks = workflow.indexOf("- name: Run CI checks");
    for (const name of ["api", "web", "admin"]) {
      expect(workflow.indexOf(`- name: Build and verify ${name} production container`)).toBeGreaterThan(checks);
    }
  });

  it("grants runtime queue access during upgrades and starts stopped apps after deployment", () => {
    const workflow = readWorkflow("deploy-production.yml");
    expect(getDeployJobEnvironment(workflow)).toContain("POSTGRES_RUNTIME_LOGIN: ${{ vars.POSTGRES_RUNTIME_LOGIN }}");
    const start = getStep(workflow, "Start selected Container Apps");
    expect(start).toContain('"Stopped"');
    expect(start).toContain("/start?api-version=2024-03-01");
    expect(start).toContain("needs.changes.outputs.deploy_api");
    expect(start).toContain("needs.changes.outputs.deploy_web");
    expect(start).toContain("needs.changes.outputs.deploy_admin");
    expect(workflow.indexOf("- name: Start selected Container Apps")).toBeGreaterThan(workflow.indexOf("- name: Deploy admin image"));
    expect(workflow.indexOf("- name: Start selected Container Apps")).toBeLessThan(workflow.indexOf("- name: Wait for API revision"));
    expect(getStep(workflow, "Deploy API image")).toContain("INNGEST_APP_ID INNGEST_DEV INNGEST_EVENT_KEY INNGEST_SIGNING_KEY");
  });

  it("uses SaaS Platform resource, application, and database defaults", () => {
    const entrypoint = readInfrastructure("main.bicep");
    const parameters = readInfrastructure("main.parameters.example.json");
    const infraWorkflow = getDeployJobEnvironment(readWorkflow("deploy-production-infra.yml"));
    const appWorkflow = getDeployJobEnvironment(readWorkflow("deploy-production.yml"));

    expect(entrypoint).toContain("param resourceGroupName string = 'RG-SaaSPlatform'");
    expect(entrypoint).toContain("param appName string = 'saas-platform'");
    expect(entrypoint).toContain("param postgresDatabaseName string = 'saas-platform'");
    expect(parameters).toContain('"value": "RG-SaaSPlatform"');
    expect(parameters).toContain('"value": "saas-platform"');
    for (const environment of [infraWorkflow, appWorkflow]) {
      expect(environment).toContain("AZURE_RESOURCE_GROUP_NAME: ${{ vars.AZURE_RESOURCE_GROUP_NAME || 'RG-SaaSPlatform' }}");
      expect(environment).toContain("APP_NAME: ${{ vars.APP_NAME || 'saas-platform' }}");
      expect(environment).toContain("POSTGRES_DATABASE_NAME: ${{ vars.POSTGRES_DATABASE_NAME || 'saas-platform' }}");
      expect(environment).not.toContain("singletenant-hono");
    }
  });

  it("keeps the reusable secure Container Apps topology", () => {
    const template = readInfrastructure("main.resources.bicep");

    expect(template).toContain("resource acr 'Microsoft.ContainerRegistry/registries@");
    expect(template).toContain("adminUserEnabled: false");
    expect(template).toContain("resource containerAppsEnvironment 'Microsoft.App/managedEnvironments@");
    expect(template).toContain("resource apiApp 'Microsoft.App/containerApps@");
    expect(template).toContain("resource webApp 'Microsoft.App/containerApps@");
    expect(template).toContain("resource adminApp 'Microsoft.App/containerApps@");
    expect(template).toContain("module applicationStorage './application-storage.bicep'");
    expect(template).toContain("resource elevatedFiveHundredAlerts 'Microsoft.Insights/metricAlerts@");
  });

  it("uses one private application storage account with managed-identity Blob access", () => {
    const template = readInfrastructure("main.resources.bicep");
    const storageTemplate = readInfrastructure("application-storage.bicep");
    const infraWorkflow = readWorkflow("deploy-production-infra.yml");
    const deployWorkflow = readWorkflow("deploy-production.yml");

    expect(storageTemplate).toContain("purpose: 'application-data'");
    expect(storageTemplate).toContain("allowBlobPublicAccess: false");
    expect(storageTemplate).toContain("param allowSharedKeyAccess bool = false");
    expect(storageTemplate).toContain("name: privacyExportContainerName");
    expect(storageTemplate).toContain("storageBlobDataContributorRoleDefinitionId");
    expect(template).toContain("name: 'AZURE_STORAGE_ACCOUNT_URL'");
    expect(template).toContain("name: 'AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID'");
    expect(infraWorkflow).not.toContain("AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING=secretref:");
    expect(deployWorkflow).toContain('tags.purpose == "application-data"');
    expect(deployWorkflow).toContain("AZURE_PRIVACY_EXPORT_STORAGE_CONTAINER");
  });



  it("rejects undersized production authentication and administration secrets before provisioning", () => {
    const validation = getStep(readWorkflow("deploy-production-infra.yml"), "Validate production configuration");

    expect(validation).toContain("minimum_length_secrets=(BETTER_AUTH_SECRET JWT_SECRET ADMIN_SECRET BILLING_RECONCILIATION_SECRET)");
    expect(validation).toContain('value="${!name}"');
    expect(validation).toContain('if [[ "${#value}" -lt 32 ]]');
    expect(validation).toContain("must contain at least 32 characters");
  });



  it("fails terminal revision activation immediately with container diagnostics", () => {
    const workflow = readWorkflow("deploy-production.yml");

    for (const stepName of ["Wait for API revision", "Wait for web revision", "Wait for admin revision"]) {
      const waitStep = getStep(workflow, stepName);
      expect(waitStep).toContain('if [[ "${running_state}" == "ActivationFailed"');
      expect(waitStep).toContain("properties.runningStateDetails");
      expect(waitStep).toContain("az containerapp logs show");
    }
  });
});

describe("CI environment", () => {
  it("configures Dodo credentials without a second billing policy", () => {
    const workflow = readWorkflow("test.yml");

    expect(workflow).toContain("DODO_PAYMENTS_API_KEY: test-dodo-api-key");
    expect(workflow).toContain("DODO_PAYMENTS_WEBHOOK_SECRET: test-dodo-webhook-secret");
    expect(workflow).not.toContain("DODO_CREDITS_BRAND_ID:");
    expect(workflow).not.toContain("DODO_PAYMENTS_ENVIRONMENT:");
  });

  it("configures the local Blob emulator for API system tests", () => {
    const workflow = readWorkflow("test.yml");

    expect(workflow).toContain("AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING: UseDevelopmentStorage=true");
    expect(workflow).toContain("AZURE_PRIVACY_EXPORT_STORAGE_CONTAINER: privacy-exports");
  });
});

describe("single-file payment deployment", () => {
  it.each(productionWorkflows)("%s validates the shipped JSON without variable overrides", name => {
    const workflow = readWorkflow(name);
    const check = getStep(workflow, "Validate payment configuration");
    expect(workflow.indexOf(check)).toBeGreaterThan(workflow.indexOf(getStep(workflow, "Install dependencies")));
    expect(check).toContain("bun scripts/validate-payment-configuration.ts");
    const environment = getDeployJobEnvironment(workflow);
    for (const key of ["PAYMENT_PROVIDER", "DODO_PAYMENTS_ENVIRONMENT", "DODO_TEST_PRODUCT_BINDINGS", "DODO_LIVE_PRODUCT_BINDINGS", "DODO_CREDITS_BRAND_ID", "DODO_SUBSCRIPTIONS_BRAND_ID", "DODO_TRANSACTIONS_BRAND_ID"]) expect(environment).not.toContain(key);
    expect(workflow).not.toContain("resolve-dodo-brands.sh");
    expect(workflow).not.toContain("vars.DODO_WEBHOOK_ID");
  });
  it("cleans obsolete Container App variables while preserving secrets and the MFA switch", () => {
    const step = getStep(readWorkflow("deploy-production.yml"), "Deploy API image");
    expect(step).toContain("--remove-env-vars DEV_BYPASS_BILLING_RESTRICTIONS PAYMENT_PROVIDER DODO_PAYMENTS_ENVIRONMENT");
    expect(step).toContain("DODO_PAYMENTS_WEBHOOK_SECRET=secretref:dodo-webhook-secret");
    expect(step).toContain("ADMIN_PORTAL_TOTP_REQUIRED=${ADMIN_PORTAL_TOTP_REQUIRED}");
  });
});

describe("internal job worker deployment", () => {
  it("does not require workflow provider credentials during infrastructure bootstrap", () => {
    const validationStep = getStep(readWorkflow("deploy-production-infra.yml"), "Validate production configuration");
    expect(validationStep).not.toContain("INNGEST_API_KEY");
    expect(validationStep).not.toContain("INNGEST_EVENT_KEY");
    expect(validationStep).not.toContain("INNGEST_SIGNING_KEY");
  });

  it.each(["deploy-production.yml", "deploy-production-infra.yml"])("reconciles the internal worker in %s", workflow => {
    const source = readWorkflow(workflow);
    expect(source).toContain("bun scripts/configure-job-worker.ts");
    expect(source).not.toContain("sync-inngest.ts");
    expect(source).not.toContain("/api/inngest");
  });
});
