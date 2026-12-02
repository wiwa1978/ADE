type ReleaseRun = { id: number; display_title?: string };
type ReleaseJob = { name: string; conclusion: string | null };

const TRANSIENT_GITHUB_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

export async function githubApiGet<T>(
  path: string,
  token: string,
  options?: { apiUrl?: string; maxAttempts?: number },
): Promise<T> {
  const apiUrl = options?.apiUrl ?? process.env.GITHUB_API_URL ?? "https://api.github.com";
  const maxAttempts = options?.maxAttempts ?? 5;
  let lastStatus: number | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await fetch(`${apiUrl}${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      signal: AbortSignal.timeout(30_000),
    });
    if (response.ok) return await response.json() as T;
    lastStatus = response.status;
    if (!TRANSIENT_GITHUB_HTTP_STATUSES.has(response.status) || attempt >= maxAttempts) {
      throw new Error(`Cannot establish production release baseline: GitHub HTTP ${response.status}`);
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(2 ** (attempt - 1) * 1_000, 10_000)));
  }
  throw new Error(`Cannot establish production release baseline: GitHub HTTP ${lastStatus ?? "unknown"}`);
}

/** Only a successful deployment job establishes an applied release baseline. */
export async function lastProductionRelease(
  repository: string,
  get: <T>(path: string) => Promise<T>,
): Promise<string | null> {
  for (let page = 1; page <= 10; page++) {
    const { workflow_runs: runs } = await get<{ workflow_runs: ReleaseRun[] }>(
      `/repos/${repository}/actions/workflows/deploy-production.yml/runs?branch=main&status=completed&per_page=100&page=${page}`,
    );
    for (const run of runs) {
      const { jobs } = await get<{ jobs: ReleaseJob[] }>(`/repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`);
      // A failed/cancelled deploy may already have updated an image or migrated
      // the database. A diff from an older success cannot prove its live state
      // (especially after a revert), so force a recovery deployment.
      if (jobs.some(job => job.name === "deploy" && job.conclusion !== "success" && job.conclusion !== "skipped")) return null;
      if (jobs.some(job => job.name === "deploy" && job.conclusion === "success")) {
        // workflow_run head_sha is the workflow revision, which can be newer
        // than the application CI revision used to build the deployed images.
        // The workflow records DEPLOY_SHA in its run-name. Older releases lack
        // that evidence and therefore require a full deployment once.
        return run.display_title?.match(/^Production release ([a-f0-9]{40})$/)?.[1] ?? null;
      }
    }
    if (runs.length < 100) return null;
  }
  // No established baseline means a full deployment, never a guessed recent diff.
  return null;
}

if (import.meta.main) {
  const repository = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !token) throw new Error("GitHub repository and token are required");
  const sha = await lastProductionRelease(repository, path => githubApiGet(path, token));
  process.stdout.write(sha ?? "");
}
