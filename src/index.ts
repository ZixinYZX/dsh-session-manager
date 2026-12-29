import type { Context, Volatile } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-settings";
import z from "@deepseek-ai/schemastery";
//#region lib/types/index.js
/**
 * dsh-session-manager 根宿主入口。
 *
 * 发布包是单个 DSH 插件：悬浮卡状态投影 / hostPlatform 走 sessionManager 服务，
 * 多文件夹项目的 @文件 补全与源文件夹入口读取原生工作区环境（DSH 0.4.0+），
 * 归档、恢复、收藏、搜索、跨工作区移动与永久删除由安装在官方 workspace 实例上的归档能力提供。
 * 浏览器端由 package.json 的 `dsh.client` 声明发现，对应同一个插件入口。
 *
 * 早期版本自建的 `/open-in-explorer` HTTP 路由已移除：在文件管理器中显示统一走内核的 `remote.desktopFiles`。
 */
import {
	DEFAULT_AUTO_ARCHIVE_IDLE_DAYS,
	DEFAULT_ENTRY_LOCATION,
	DEFAULT_FAVORITE_STAR_MODE,
	DEFAULT_HOVER_ERROR,
	DEFAULT_TRASH_RETENTION_DAYS,
	ENTRY_LOCATIONS,
	FAVORITE_STAR_MODES,
	MAX_IDLE_OR_RETENTION_DAYS,
	type EntryLocation,
	type FavoriteStarMode,
} from "./plugin-settings.js";
import { apply as installHost, inject as hostInject } from "./host-install.js";

export interface PluginConfig {
	/** 归档管理入口展示位置 */
	entryLocation: Volatile<EntryLocation>;
	/** 侧栏收藏星标展示模式 */
	sidebarFavoriteStar: Volatile<FavoriteStarMode>;
	/** 会话行悬浮卡是否显示上次报错 */
	hoverError: Volatile<boolean>;
	/** 闲置自动归档天数（0 表示关闭） */
	autoArchiveIdleDays: Volatile<number>;
	/** 回收站保留天数（0 表示永久保留） */
	trashRetentionDays: Volatile<number>;
}

const Config = z.object({
	entryLocation: z.union([...ENTRY_LOCATIONS]).default(DEFAULT_ENTRY_LOCATION).volatile(),
	sidebarFavoriteStar: z.union([...FAVORITE_STAR_MODES]).default(DEFAULT_FAVORITE_STAR_MODE).volatile(),
	hoverError: z.boolean().default(DEFAULT_HOVER_ERROR).volatile(),
	autoArchiveIdleDays: z.number().min(0).max(MAX_IDLE_OR_RETENTION_DAYS).step(1).default(DEFAULT_AUTO_ARCHIVE_IDLE_DAYS).volatile(),
	trashRetentionDays: z.number().min(0).max(MAX_IDLE_OR_RETENTION_DAYS).step(1).default(DEFAULT_TRASH_RETENTION_DAYS).volatile(),
});

const inject = [...hostInject];

async function apply(ctx: Context, config?: PluginConfig) {
	// 自有插件详情页设置卡负责编辑，通知宿主不额外自动生成配置页面；settings 缺失时静默跳过。
	let disposeSettingsPolicy: (() => void) | undefined;
	if (typeof ctx.inject === "function") {
		const policyFiber = ctx.inject(["settings"], (child) => {
			child.effect(() => ctx.fiber ? child.settings.configure({ auto: false }, ctx.fiber) : () => {});
		});
		disposeSettingsPolicy = () => {
			try { (policyFiber as unknown as { dispose?: () => void })?.dispose?.(); } catch {}
		};
	}

	let disposeHost: () => void | Promise<void>;
	try {
		disposeHost = await installHost(ctx, { config });
	} catch (error) {
		disposeSettingsPolicy?.();
		throw error;
	}
	return async () => {
		try {
			disposeSettingsPolicy?.();
		} finally {
			await disposeHost();
		}
	};
}
//#endregion
export { apply, Config, inject };