import type { Context } from "@deepseek-ai/cordis";
import { bindArchiveManagerRemote, installArchiveWorkspace } from "./workspace.js";
import { installSessionLifecycle } from "./session-lifecycle.js";
import { sessionMenuStatusProjection, SessionManagerService } from "./legacy/session-manager.js";

/**
 * 根宿主安装入口。官方 workspace 与 sessionProjectionCache 保持原样，
 * 归档能力装在官方 workspace 实例上；本服务停用时卸下，workspaceController 仍能创建工作区。
 * 项目目录授权、悬浮卡状态投影与 hostPlatform 走独立的 `sessionManager` 服务。
 */
const inject = ["workspaceRegistry", "sessionPersistence", "typert", "sessionProjections"];

async function apply(ctx: Context) {
	const registry = ctx.workspaceRegistry;
	const uninstallWorkspace = installArchiveWorkspace(registry);
	let unbindRemote = () => {};
	let uninstallLifecycle = () => {};

	// Session status projection (last turn outcome) for the sidebar hover card, plus the
	// `sessionManager` Remote service (project directory access / hostPlatform). Both are looked up through
	// `ctx.get` so a host (or a test harness) without the projection service still loads the rest.
	const projections = (ctx as unknown as { get?: (name: string) => { register?(projection: unknown): void } | undefined }).get?.("sessionProjections");
	if (projections !== undefined && typeof projections?.register === "function") {
		projections.register(sessionMenuStatusProjection);
	}
	if (typeof (ctx as unknown as { plugin?: unknown }).plugin === "function") {
		(ctx as unknown as { plugin(plugin: unknown): unknown }).plugin(SessionManagerService);
	}

	if (typeof ctx.inject === "function") {
		ctx.inject(["agents"], (agentCtx) => {
			uninstallLifecycle = installSessionLifecycle(agentCtx as unknown as { agents?: unknown });
			return () => {
				uninstallLifecycle();
			};
		});
	} else if (ctx.get?.("agents") || (ctx as unknown as { agents?: unknown }).agents) {
		uninstallLifecycle = installSessionLifecycle(ctx as unknown as { agents?: unknown });
	}

	const dispose = async () => {
		try {
			unbindRemote();
		} finally {
			try {
				uninstallLifecycle();
			} finally {
				uninstallWorkspace();
			}
		}
	};
	try {
		unbindRemote = bindArchiveManagerRemote(ctx);
	} catch (error) {
		await dispose();
		throw error;
	}
	return dispose;
}

export { apply, inject };