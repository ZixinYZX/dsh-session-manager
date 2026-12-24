/**
 * 闲置自动归档与回收站过期清理。
 *
 * 宿主按固定周期读取插件配置：达到闲置天数的普通会话自动归档；超过保留天数
 * 的回收站条目自动彻底删除。候选判定只依赖会话头部与工件 mtime，不读正文。
 */
import { stat } from "node:fs/promises";
import { favoriteStateSchema } from "./archive-organizer.js";
import { errorMessage } from "./contracts.js";
import type { Header } from "./host-compat.js";

export const IDLE_ARCHIVE_INTERVAL_MS = 30 * 60 * 1000;
export const IDLE_ARCHIVE_INITIAL_DELAY_MS = 60 * 1000;
const MAX_DAYS = 36500;

export interface MaintenanceLogger {
	info?(message: string): void;
	warn?(message: string): void;
}

interface IdleHeader extends Partial<Header> {
	id: string;
}

export interface IdleArchiveHost {
	ctx: {
		get(name: string): unknown;
		logger?: MaintenanceLogger;
	};
	headers?: Map<string, unknown>;
	listStoredHeaders?(): Promise<IdleHeader[]>;
	requireState?(): { archivedSessionIds: string[]; pinnedSessionIds?: string[] };
	favoriteDomain?(): Promise<{ global: { get(): unknown } }>;
	favoriteSessions?(): Promise<{ favoriteSessionIds: string[] }>;
	archiveSession(id: string, options?: { readonly stopActivity?: boolean }): Promise<unknown>;
}

export interface IdleArchiveOptions {
	days: number;
	now?: number;
	logger?: MaintenanceLogger;
}

export interface IdleArchiveRunResult {
	archivedSessionIds: string[];
	skippedActiveSessionIds: string[];
	failures: { sessionId: string; message: string }[];
}

export interface MaintenanceSchedulerOptions {
	readAutoArchiveIdleDays(): number;
	readTrashRetentionDays(): number;
	intervalMs?: number;
	initialDelayMs?: number;
	now?: () => number;
	logger?: MaintenanceLogger;
}

export interface MaintenanceTarget extends IdleArchiveHost {
	sweepExpiredTrash?(retentionDays: number, now?: number): Promise<string[]>;
}

function finiteTime(value: unknown): number | undefined {
	const time = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
	return Number.isFinite(time) ? time : undefined;
}

/**
 * 估算会话最后活跃时间：优先持久化工件 mtime（JSONL 日志每次落盘都会刷新），
 * 与头部 createdAt 取较晚者；工件缺失或无法定位时返回 undefined，不参与自动归档。
 */
async function lastActivityAt(host: IdleArchiveHost, header: IdleHeader): Promise<number | undefined> {
	const createdAt = finiteTime(header.createdAt);
	const persistence = host.ctx.get("sessionPersistence") as
		| { locate?(header: unknown): { path?: string } | undefined }
		| undefined;
	if (persistence !== undefined && typeof persistence.locate === "function") {
		let location: { path?: string } | undefined;
		try {
			location = persistence.locate(header);
		} catch {
			return void 0;
		}
		if (location === undefined || typeof location.path !== "string") return void 0;
		try {
			const info = await stat(location.path);
			const mtime = Number.isFinite(info.mtimeMs) ? info.mtimeMs : void 0;
			if (mtime === void 0) return createdAt;
			return createdAt === void 0 ? mtime : Math.max(createdAt, mtime);
		} catch {
			return void 0;
		}
	}
	return createdAt;
}

/** 收集本轮应自动归档的闲置会话 ID（最久未活跃的在前）。 */
export async function collectIdleArchiveCandidates(host: IdleArchiveHost, options: IdleArchiveOptions): Promise<string[]> {
	const { days } = options;
	if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return [];
	const now = options.now ?? Date.now();
	const state = host.requireState?.() ?? { archivedSessionIds: [] };
	const archived = new Set(state.archivedSessionIds);
	const pinned = new Set(Array.isArray(state.pinnedSessionIds) ? state.pinnedSessionIds : []);
	let favorites = new Set<string>();
	try {
		if (typeof host.favoriteDomain === "function") {
			const domain = await host.favoriteDomain();
			favorites = new Set(favoriteStateSchema.parse(domain.global.get()).favoriteSessionIds);
		} else if (typeof host.favoriteSessions === "function") {
			favorites = new Set((await host.favoriteSessions()).favoriteSessionIds);
		}
	} catch (error) {
		// 收藏状态读不到就无法保证不误归档收藏会话，本轮整体跳过。
		options.logger?.warn?.(`archive-manager: idle auto-archive skipped (favorites unavailable): ${errorMessage(error)}`);
		return [];
	}
	const headers = new Map<string, IdleHeader>();
	try {
		for (const stored of (await host.listStoredHeaders?.()) ?? []) {
			if (stored && typeof stored.id === "string") headers.set(stored.id, stored);
		}
	} catch (error) {
		options.logger?.warn?.(`archive-manager: idle auto-archive could not list stored sessions: ${errorMessage(error)}`);
	}
	if (host.headers !== undefined) {
		for (const [id, value] of host.headers) {
			if (value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string") {
				headers.set(id, value as IdleHeader);
			}
		}
	}
	const sessions = host.ctx.get("sessions") as
		| { get?(id: string): unknown; list?(): { id?: string; header?: IdleHeader }[] }
		| undefined;
	for (const live of sessions?.list?.() ?? []) {
		const header = live.header;
		const id = typeof header?.id === "string" ? header.id : live.id;
		if (header !== undefined && typeof id === "string") headers.set(id, { ...header, id });
	}
	const cutoff = now - days * 86400000;
	const candidates: { id: string; lastActivity: number }[] = [];
	for (const header of headers.values()) {
		const id = header.id;
		if (typeof id !== "string" || id.length === 0) continue;
		if (archived.has(id) || pinned.has(id) || favorites.has(id)) continue;
		// 只自动归档普通会话；子代理、支线、撤回分支由宿主自身生命周期管理。
		if (header.origin !== undefined) continue;
		// 仍在驻留（用户可能正打开的会话）跳过，避免归档活动视图。
		if (sessions?.get?.(id) !== undefined) continue;
		const lastActivity = await lastActivityAt(host, header);
		if (lastActivity === undefined || lastActivity > cutoff) continue;
		candidates.push({ id, lastActivity });
	}
	candidates.sort((left, right) => left.lastActivity - right.lastActivity || left.id.localeCompare(right.id));
	return candidates.map((candidate) => candidate.id);
}

const ACTIVE_ERROR_PATTERN = /active|正在|运行|执行/i;

/** 执行一轮闲置自动归档：逐条调用官方 archiveSession，失败不影响后续会话。 */
export async function runIdleAutoArchiveOnce(host: IdleArchiveHost, options: IdleArchiveOptions): Promise<IdleArchiveRunResult> {
	const result: IdleArchiveRunResult = { archivedSessionIds: [], skippedActiveSessionIds: [], failures: [] };
	const candidates = await collectIdleArchiveCandidates(host, options);
	for (const sessionId of candidates) {
		try {
			await host.archiveSession(sessionId);
			const archived = host.requireState?.().archivedSessionIds ?? [];
			if (archived.includes(sessionId)) result.archivedSessionIds.push(sessionId);
			else result.skippedActiveSessionIds.push(sessionId);
		} catch (error) {
			const message = errorMessage(error);
			if (ACTIVE_ERROR_PATTERN.test(message)) {
				result.skippedActiveSessionIds.push(sessionId);
			} else {
				result.failures.push({ sessionId, message });
				options.logger?.warn?.(`archive-manager: idle auto-archive failed for "${sessionId}": ${message}`);
			}
		}
	}
	return result;
}

/**
 * 安装周期维护任务：闲置自动归档 + 回收站过期清理。每轮运行时实时读取配置，
 * 因此设置变更无需重启宿主即可生效；定时器 unref，不阻止进程退出。
 */
export function installAutoMaintenance(target: MaintenanceTarget, options: MaintenanceSchedulerOptions): () => void {
	let disposed = false;
	let initialTimer: ReturnType<typeof setTimeout> | undefined;
	let intervalTimer: ReturnType<typeof setInterval> | undefined;
	let running = false;
	const run = async () => {
		if (disposed || running) return;
		running = true;
		try {
			const days = options.readAutoArchiveIdleDays();
			if (Number.isInteger(days) && days >= 1 && days <= MAX_DAYS) {
				try {
					const result = await runIdleAutoArchiveOnce(target, {
						days,
						now: options.now?.() ?? Date.now(),
						logger: options.logger,
					});
					if (result.archivedSessionIds.length > 0) {
						options.logger?.info?.(`archive-manager: idle auto-archive archived ${result.archivedSessionIds.length} session(s)`);
					}
				} catch (error) {
					options.logger?.warn?.(`archive-manager: idle auto-archive run failed: ${errorMessage(error)}`);
				}
			}
			const retention = options.readTrashRetentionDays();
			if (Number.isInteger(retention) && retention >= 1 && retention <= MAX_DAYS && typeof target.sweepExpiredTrash === "function") {
				try {
					const purged = await target.sweepExpiredTrash(retention, options.now?.() ?? Date.now());
					if (purged.length > 0) {
						options.logger?.info?.(`archive-manager: auto-purged ${purged.length} expired trash entr${purged.length === 1 ? "y" : "ies"}`);
					}
				} catch (error) {
					options.logger?.warn?.(`archive-manager: expired trash cleanup failed: ${errorMessage(error)}`);
				}
			}
		} finally {
			running = false;
		}
	};
	const intervalMs = options.intervalMs ?? IDLE_ARCHIVE_INTERVAL_MS;
	const initialDelayMs = options.initialDelayMs ?? IDLE_ARCHIVE_INITIAL_DELAY_MS;
	initialTimer = setTimeout(() => {
		initialTimer = undefined;
		if (disposed) return;
		void run();
		intervalTimer = setInterval(() => {
			void run();
		}, intervalMs);
		(intervalTimer as { unref?: () => void }).unref?.();
	}, initialDelayMs);
	(initialTimer as { unref?: () => void }).unref?.();
	return () => {
		disposed = true;
		if (initialTimer !== undefined) clearTimeout(initialTimer);
		if (intervalTimer !== undefined) clearInterval(intervalTimer);
		initialTimer = undefined;
		intervalTimer = undefined;
	};
}