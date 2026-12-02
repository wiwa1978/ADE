import { spawn, type ChildProcess } from "node:child_process";
import { browseDirectories, openInExternalApp, pickNativeFolder } from "../project-onboarding.ts";
import type { Router } from "../router.ts";
import {
	validateCopilotAuth,
	validateModelCredentials,
	validateOpenIn,
	validateProviderTools,
} from "../validators.ts";
import type { RouteDeps } from "./context.ts";

let sleepInhibitor: ChildProcess | null = null;
let preventSleepEnabled = false;

const WINDOWS_PREVENT_SLEEP_SCRIPT = [
	"$code = '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint esFlags);';",
	"$t = Add-Type -MemberDefinition $code -Name AdeSleep -Namespace Win32 -PassThru;",
	"while ($true) { $t::SetThreadExecutionState(0x80000001) | Out-Null; Start-Sleep -Seconds 30 }",
].join(" ");

function setPreventSleep(enabled: boolean): { enabled: boolean; supported: boolean } {
	const supported = process.platform === "darwin" || process.platform === "linux" || process.platform === "win32";
	if (!enabled) {
		if (sleepInhibitor && !sleepInhibitor.killed) {
			sleepInhibitor.kill();
		}
		sleepInhibitor = null;
		preventSleepEnabled = false;
		return { enabled: false, supported };
	}
	if (preventSleepEnabled && sleepInhibitor && !sleepInhibitor.killed) {
		return { enabled: true, supported: true };
	}
	try {
		if (process.platform === "darwin") {
			sleepInhibitor = spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore", detached: false });
		} else if (process.platform === "linux") {
			sleepInhibitor = spawn("systemd-inhibit", ["--what=idle", "--who=ADE", "--why=ADE agents running", "sleep", "infinity"], { stdio: "ignore", detached: false });
		} else if (process.platform === "win32") {
			sleepInhibitor = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", WINDOWS_PREVENT_SLEEP_SCRIPT], { stdio: "ignore", windowsHide: true, detached: false });
		} else {
			return { enabled: false, supported: false };
		}
		sleepInhibitor.unref?.();
		sleepInhibitor.once("error", () => { sleepInhibitor = null; preventSleepEnabled = false; });
		sleepInhibitor.once("exit", () => { sleepInhibitor = null; preventSleepEnabled = false; });
		preventSleepEnabled = true;
		return { enabled: true, supported: true };
	} catch {
		sleepInhibitor = null;
		preventSleepEnabled = false;
		return { enabled: false, supported: false };
	}
}

export function registerSystemRoutes(router: Router, { host }: RouteDeps): void {
	router.get("/api/health", async (ctx) => {
		ctx.json(200, await host.health(ctx.url.searchParams.get("provider") ?? undefined));
	});

	router.get("/api/models/catalog", async (ctx) => {
		ctx.json(200, await host.modelCatalog());
	});

	router.get("/api/events", (ctx) => {
		host.events.attachSse(ctx.response, ctx.url.searchParams.get("sessionId"));
	});

	router.get("/api/system/browse-dirs", (ctx) => {
		ctx.json(200, browseDirectories(ctx.url.searchParams.get("path") ?? undefined));
	});

	router.post(
		"/api/system/pick-folder",
		async (ctx) => {
			await ctx.readBody();
			const picked = await pickNativeFolder();
			ctx.json(200, { path: picked });
		},
		{ originError: "Use ADE to browse local folders." },
	);

	router.post(
		"/api/system/open-in",
		async (ctx) => {
			const input = validateOpenIn(await ctx.readBody());
			ctx.json(200, await openInExternalApp(input.app, input.path));
		},
		{ originError: "Use ADE to open a workspace in an external app." },
	);

	router.post(
		"/api/system/prevent-sleep",
		async (ctx) => {
			const body = await ctx.readBody();
			ctx.json(200, setPreventSleep(Boolean(body?.enabled)));
		},
		{ originError: "Use ADE Settings to change sleep prevention." },
	);

	router.post(
		"/api/copilot/auth",
		async (ctx) => {
			ctx.json(200, await host.copilotAuth(validateCopilotAuth(await ctx.readBody()).action));
		},
		{ originError: "Use ADE Settings to manage Copilot sign-in." },
	);

	router.post(
		"/api/model-credentials",
		async (ctx) => {
			ctx.json(200, await host.modelCredentials(validateModelCredentials(await ctx.readBody())));
		},
		{ originError: "Use ADE Settings to manage model credentials." },
	);

	router.post(
		"/api/provider-tools",
		async (ctx) => {
			ctx.json(200, await host.providerTools(validateProviderTools(await ctx.readBody())));
		},
		{ originError: "Use ADE Settings to scan providers." },
	);
}
