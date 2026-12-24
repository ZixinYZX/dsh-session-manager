/**
 * 回收站（软删除）数据契约、校验与远程描述符。
 *
 * 删除会话时不再直接 `rm` 转录工件，而是把会话目录 / 工件移动到插件自己的
 * 回收站目录，并在独立存储域 `archive_manager_trash` 里记录原路径、头部与
 * 删除前状态；用户可在「设置 → 归档会话 → 回收站」中恢复或彻底删除。
 */
import { record } from "./contracts.js";

export interface TrashEntry {
	sessionId: string;
	/** 删除时间（Unix 毫秒）。 */
	deletedAt: number;
	/** 被移走前的原始绝对路径（JSONL 后端为会话目录，其他后端为转录工件文件）。 */
	originalPath: string;
	/** 当前存放位置（回收站目录内的绝对路径）。 */
	storedPath: string;
	kind: "directory" | "file";
	/** 删除前的会话头部 JSON，用于恢复后重新建立宿主索引。 */
	headerJson: string;
	title?: string;
	cwd?: string;
	workspaceId?: string;
	archived: boolean;
	pinned: boolean;
	favorite: boolean;
	sizeBytes: number;
	/** 子代理会话：删除时所属的父会话 ID。 */
	parentSessionId?: string;
}

export interface TrashState {
	entries: TrashEntry[];
}

export interface TrashEntryView {
	sessionId: string;
	deletedAt: number;
	title?: string;
	cwd?: string;
	workspaceId?: string;
	archived: boolean;
	pinned: boolean;
	favorite: boolean;
	sizeBytes: number;
	parentSessionId?: string;
	/** 回收站内的工件是否已经丢失（仅剩元数据）。 */
	missing: boolean;
}

export interface TrashEntriesResult {
	entries: TrashEntryView[];
}

export interface RestoreTrashInput {
	sessionIds: string[];
}

export interface PurgeTrashInput {
	sessionIds?: string[];
	all?: boolean;
}

export interface TrashBatchFailure {
	sessionId: string;
	message: string;
}

export interface RestoreTrashResult {
	restoredSessionIds: string[];
	skippedSessionIds: string[];
	failures: TrashBatchFailure[];
}

export interface PurgeTrashResult {
	purgedSessionIds: string[];
	failures: TrashBatchFailure[];
}

const MAX_ENTRIES = 20000;

function checkedId(value: unknown, field: string, maxLength = 1024): string {
	if (typeof value !== "string" || value.length === 0 || value.length > maxLength) {
		throw new TypeError(`${field} must be a non-empty string`);
	}
	return value;
}

function optionalString(value: unknown, field: string, maxLength = 8192): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string" || value.length > maxLength) {
		throw new TypeError(`${field} must be a string`);
	}
	return value;
}

function parseEntry(input: unknown): TrashEntry {
	const row = record(input);
	const kind = row.kind;
	if (kind !== "directory" && kind !== "file") {
		throw new TypeError("trash entry kind must be directory or file");
	}
	if (typeof row.deletedAt !== "number" || !Number.isFinite(row.deletedAt) || row.deletedAt < 0) {
		throw new TypeError("trash entry deletedAt must be a non-negative finite number");
	}
	const sizeBytes = row.sizeBytes;
	if (typeof sizeBytes !== "number" || !Number.isFinite(sizeBytes) || sizeBytes < 0) {
		throw new TypeError("trash entry sizeBytes must be a non-negative finite number");
	}
	const archived = row.archived;
	const pinned = row.pinned;
	const favorite = row.favorite;
	if (typeof archived !== "boolean" || typeof pinned !== "boolean" || typeof favorite !== "boolean") {
		throw new TypeError("trash entry archived/pinned/favorite must be booleans");
	}
	return {
		sessionId: checkedId(row.sessionId, "sessionId"),
		deletedAt: row.deletedAt,
		originalPath: checkedId(row.originalPath, "originalPath", 4096),
		storedPath: checkedId(row.storedPath, "storedPath", 4096),
		kind,
		headerJson: checkedId(row.headerJson, "headerJson", 1024 * 1024),
		title: optionalString(row.title, "title", 4096),
		cwd: optionalString(row.cwd, "cwd", 4096),
		workspaceId: optionalString(row.workspaceId, "workspaceId"),
		archived,
		pinned,
		favorite,
		sizeBytes,
		parentSessionId: optionalString(row.parentSessionId, "parentSessionId"),
	};
}

/** 存储域全局状态校验（`archive_manager_trash`）。 */
export const trashStateSchema = {
	parse(input: unknown): TrashState {
		const value = record(input);
		if (!Array.isArray(value.entries) || value.entries.length > MAX_ENTRIES) {
			throw new TypeError("trash entries must be an array");
		}
		const seen = new Set<string>();
		const entries: TrashEntry[] = [];
		for (const item of value.entries) {
			const entry = parseEntry(item);
			if (seen.has(entry.sessionId)) continue;
			seen.add(entry.sessionId);
			entries.push(entry);
		}
		return { entries };
	},
	safeParse(input: unknown) {
		try {
			return { success: true as const, data: this.parse(input) };
		} catch (error) {
			return { success: false as const, error };
		}
	},
};

function stringArray(value: unknown, field: string, minLength = 0): string[] {
	if (!Array.isArray(value) || value.length < minLength) {
		throw new TypeError(`${field} must be an array`);
	}
	const result: string[] = [];
	for (const item of value) result.push(checkedId(item, field));
	return result;
}

function failureList(value: unknown, field: string): TrashBatchFailure[] {
	if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
	return value.map((item) => {
		const row = record(item);
		if (typeof row.sessionId !== "string" || typeof row.message !== "string") {
			throw new TypeError(`${field} items must contain sessionId and message`);
		}
		return { sessionId: row.sessionId, message: row.message };
	});
}

export const restoreTrashInputSchema = {
	parse(input: unknown): RestoreTrashInput {
		const value = record(input);
		return { sessionIds: [...new Set(stringArray(value.sessionIds, "sessionIds", 1))] };
	},
};

export const purgeTrashInputSchema = {
	parse(input: unknown): PurgeTrashInput {
		const value = record(input);
		if (value.all === true) return { all: true };
		if (value.sessionIds !== undefined) {
			return { sessionIds: [...new Set(stringArray(value.sessionIds, "sessionIds", 1))] };
		}
		if (value.all === false) throw new TypeError("purge target must contain sessionIds or all: true");
		throw new TypeError("purge target must contain sessionIds or all: true");
	},
};

export const trashEntryViewSchema = {
	parse(input: unknown): TrashEntryView {
		const row = record(input);
		if (typeof row.sessionId !== "string" || typeof row.deletedAt !== "number") {
			throw new TypeError("trash entry view must contain sessionId and deletedAt");
		}
		const archived = row.archived;
		const pinned = row.pinned;
		const favorite = row.favorite;
		const missing = row.missing;
		const sizeBytes = row.sizeBytes;
		if (typeof archived !== "boolean" || typeof pinned !== "boolean" || typeof favorite !== "boolean" || typeof missing !== "boolean") {
			throw new TypeError("trash entry view archived/pinned/favorite/missing must be booleans");
		}
		if (typeof sizeBytes !== "number") throw new TypeError("trash entry view sizeBytes must be a number");
		return {
			sessionId: row.sessionId,
			deletedAt: row.deletedAt,
			title: optionalString(row.title, "title", 4096),
			cwd: optionalString(row.cwd, "cwd", 4096),
			workspaceId: optionalString(row.workspaceId, "workspaceId"),
			archived,
			pinned,
			favorite,
			sizeBytes,
			parentSessionId: optionalString(row.parentSessionId, "parentSessionId"),
			missing,
		};
	},
};

export const trashEntriesResultSchema = {
	parse(input: unknown): TrashEntriesResult {
		const value = record(input);
		if (!Array.isArray(value.entries)) throw new TypeError("entries must be an array");
		return { entries: value.entries.map((entry) => trashEntryViewSchema.parse(entry)) };
	},
};

export const restoreTrashResultSchema = {
	parse(input: unknown): RestoreTrashResult {
		const value = record(input);
		return {
			restoredSessionIds: stringArray(value.restoredSessionIds, "restoredSessionIds"),
			skippedSessionIds: stringArray(value.skippedSessionIds, "skippedSessionIds"),
			failures: failureList(value.failures, "failures"),
		};
	},
};

export const purgeTrashResultSchema = {
	parse(input: unknown): PurgeTrashResult {
		const value = record(input);
		return {
			purgedSessionIds: stringArray(value.purgedSessionIds, "purgedSessionIds"),
			failures: failureList(value.failures, "failures"),
		};
	},
};

/** 构造客户端展示用的回收站条目。 */
export function trashEntryView(entry: TrashEntry, missing: boolean): TrashEntryView {
	return {
		sessionId: entry.sessionId,
		deletedAt: entry.deletedAt,
		title: entry.title,
		cwd: entry.cwd,
		workspaceId: entry.workspaceId,
		archived: entry.archived,
		pinned: entry.pinned,
		favorite: entry.favorite,
		sizeBytes: entry.sizeBytes,
		parentSessionId: entry.parentSessionId,
		missing,
	};
}

/**
 * 展开回收站条目及其子代理级联：返回按父在前、子在后排序的 sessionId 列表。
 * 未命中的 id 保持原位，交给调用方记失败。
 */
export function collectTrashFamily(entries: readonly TrashEntry[], sessionIds: readonly string[]): string[] {
	const byId = new Map(entries.map((entry) => [entry.sessionId, entry]));
	const childrenOf = new Map<string, string[]>();
	for (const entry of entries) {
		if (!entry.parentSessionId) continue;
		const list = childrenOf.get(entry.parentSessionId);
		if (list === undefined) childrenOf.set(entry.parentSessionId, [entry.sessionId]);
		else list.push(entry.sessionId);
	}
	const ordered: string[] = [];
	const visited = new Set<string>();
	const visit = (id: string, root: boolean) => {
		if (visited.has(id)) return;
		const entry = byId.get(id);
		if (entry === undefined) {
			if (root) ordered.push(id);
			return;
		}
		visited.add(id);
		ordered.push(id);
		for (const child of childrenOf.get(id) ?? []) visit(child, false);
	};
	for (const id of sessionIds) visit(id, true);
	return ordered;
}

/** 找出超过保留天数的回收站条目 id；`retentionDays <= 0` 表示永久保留。 */
export function expiredTrashSessionIds(entries: readonly TrashEntry[], retentionDays: number, now: number = Date.now()): string[] {
	if (!Number.isInteger(retentionDays) || retentionDays < 1) return [];
	const cutoff = now - retentionDays * 86400000;
	return entries.filter((entry) => entry.deletedAt <= cutoff).map((entry) => entry.sessionId);
}

export function trashInvocations() {
	const codec = (name: string, schema: object) => ({
		mode: "strict" as const,
		typeSymbol: `dsh-session-manager/types#${name}`,
		create: () => schema,
		schema,
	});
	return [
		{
			method: "trashEntries",
			parameters: [],
			result: codec("TrashEntriesResult", trashEntriesResultSchema),
		},
		{
			method: "restoreTrashedSessions",
			parameters: [
				{
					name: "input",
					wire: "input",
					source: "json" as const,
					codec: codec("RestoreTrashInput", restoreTrashInputSchema),
				},
			],
			result: codec("RestoreTrashResult", restoreTrashResultSchema),
		},
		{
			method: "purgeTrashedSessions",
			parameters: [
				{
					name: "input",
					wire: "input",
					source: "json" as const,
					codec: codec("PurgeTrashInput", purgeTrashInputSchema),
				},
			],
			result: codec("PurgeTrashResult", purgeTrashResultSchema),
		},
	].map(({ method, ...rest }) => ({
		id: `dsh-session-manager#workspaceRegistry/${method}`,
		service: "workspaceRegistry",
		namespace: "workspaceRegistry",
		method,
		invocation: { kind: "direct" as const },
		...rest,
		sourceLocation: { file: "dsh-session-manager/lib/workspace.js", line: 1, column: 1 },
	}));
}