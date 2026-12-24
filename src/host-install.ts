import type { Context } from "@deepseek-ai/cordis";
import { bindArchiveManagerRemote, installArchiveWorkspace } from "./workspace.js";
import { installSessionLifecycle } from "./session-lifecycle.js";
import { sessionMenuStatusProjection, SessionManagerService } from "./legacy/session-manager.js";
import { installAutoMaintenance } from "./idle-auto-archive.js";
import type { MaintenanceTarget } from "./idle-auto-archive.js";
import { normalizeAutoArchiveIdleDays, normalizeTrashRetentionDays } from "./plugin-settings.js";

/**
 * 根宿主安装入口。官方 workspace 与 sessionProjectionCache 保持原样，
 * 归档能力装在官方 workspace 实例上；本服务停用时卸下，workspaceController 仍能创建工作区。
 * 项目目录授权、悬浮卡状态投影与 hostPlatform 走独立的 `sessionManager` 服务。
 */
const inject = ["workspaceRegistry", "sessionPersistence", "typert", "sessionProjections"];

/** 插件 Config 里的字段可能是 volatile 引用（带 get()），也可能是裸值（旧宿主 / 测试）。 */
export interface HostInstallOptions {
	config?: {
		autoArchiveIdleDays?: unknown;
		trashRetentionDays?: unknown;
	};
}

function readSettingValue(value: unknown): unknown {
	if (value !== null && typeof value === "object" && typeof (value as { get?: unknown }).get === "function") {
		try {
			return (value as { get(): unknown }).get();
		} catch {
			return void 0;
		}
	}
	return value;
}

async function apply(ctx: Context, options?: HostInstallOptions) {
	const registry = ctx.workspaceRegistry;
	const uninstallWorkspace = installArchiveWorkspace(registry);
	let unbindRemote = () => {};
	let uninstallLifecycle = () => {};
	let disposeMaintenance = () => {};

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
			disposeMaintenance();
		} finally {
			try {
				unbindRemote();
			} finally {
				try {
					uninstallLifecycle();
				} finally {
					uninstallWorkspace();
				}
			}
		}
	};
	try {
		unbindRemote = bindArchiveManagerRemote(ctx);
		// 周期维护：闲置自动归档与回收站过期清理。每轮实时读取配置，设置变更无需重启。
		disposeMaintenance = installAutoMaintenance(registry as unknown as MaintenanceTarget, {
			readAutoArchiveIdleDays: () => normalizeAutoArchiveIdleDays(readSettingValue(options?.config?.autoArchiveIdleDays)),
			readTrashRetentionDays: () => normalizeTrashRetentionDays(readSettingValue(options?.config?.trashRetentionDays)),
			logger: (ctx as unknown as { logger?: { info?(message: string): void; warn?(message: string): void } }).logger,
		});
	} catch (error) {
		await dispose();
		throw error;
	}
	return dispose;
}

export { apply, inject };