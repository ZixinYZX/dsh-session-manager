/**
 * 多文件夹项目的 @文件 补全扩展。
 *
 * 官方 `fileReferences` 提供者只在 Agent 的单个工作目录（项目主文件夹）里建索引；
 * 多文件夹项目里环境的其它目录（DSH 0.4.0 起原生保存在工作区 defaultEnvironmentId
 * 指向的环境资源里）中的文件不会出现在 @ 候选里。这里包装宿主 `fileReferences.list`：
 * 项目还有其它源文件夹时，把它们的候选（绝对路径）并入返回结果，支持全局模糊搜索与
 * 绝对路径目录逐层展开，宿主原有候选及其顺序保持不变。
 */
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { symbols } from "@deepseek-ai/cordis";

/** 与宿主 `FileReferenceCandidate` 结构一致；此处独立声明，避免依赖未声明的宿主包。 */
export interface ProjectFileReferenceCandidate {
	path: string;
	kind: "file" | "directory";
}

export interface ProjectFileSearchConfig {
	readonly maxResults: number;
	readonly maxEntries: number;
	readonly excludedDirectories: readonly string[];
}

/** 与 `@deepseek-ai/dsh-file-reference-local` 默认值一致。 */
export const DEFAULT_PROJECT_FILE_MAX_RESULTS = 20;
export const DEFAULT_PROJECT_FILE_MAX_ENTRIES = 50_000;
export const DEFAULT_PROJECT_FILE_EXCLUDED_DIRECTORIES = [
	".git",
	"node_modules",
	"dist",
	"build",
	"out",
	"coverage",
	"target",
	".next",
	".nuxt",
	".turbo",
	".venv",
	"__pycache__",
	".pytest_cache",
	".mypy_cache",
	".gradle",
] as const;

/** 提供多文件夹项目其它源文件夹（原生工作区环境里的额外目录）的接口。 */
export interface ExtraDirectoriesProvider {
	extraDirectories(agent: unknown): Promise<readonly string[]>;
}

/** 宿主 `workspaceRegistry` 上读取原生环境资源用到的能力（DSH 0.4.0+）。 */
export interface WorkspaceEnvironmentRegistryLike {
	list?(): readonly unknown[];
	environments?: {
		get?(id: string): { resources?: readonly { path?: unknown }[] } | undefined;
	};
	requireEnvironmentTable?(): { get?(id: string): { resources?: readonly { path?: unknown }[] } | undefined } | undefined;
}

/** `WorkspaceDirectories` 用到的宿主 Context 能力。 */
export interface WorkspaceDirectoriesContext {
	get?(name: string): unknown;
	workspaceRegistry?: WorkspaceEnvironmentRegistryLike;
}

export interface WorkspaceEnvironmentEntityLike {
	id?: unknown;
	path?: unknown;
	defaultEnvironmentId?: unknown;
	sessionIds?: unknown;
}

/** 宿主 Context 上本模块用到的能力。 */
export interface ProjectFileReferenceContext {
	get?(name: string): unknown;
	on?(event: string, listener: (...args: unknown[]) => void): (() => void) | undefined;
	logger?: { warn?(message: string): void };
}

interface IndexedEntry {
	readonly path: string;
	readonly kind: "file" | "directory";
}

interface RankedCandidate {
	readonly candidate: ProjectFileReferenceCandidate;
	readonly score: number;
}

interface SettledIndex {
	readonly entries: IndexedEntry[];
	readonly startedAt: number;
}

interface IndexGeneration {
	readonly controller: AbortController;
	promise: Promise<IndexedEntry[]>;
}

function compareText(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

/** 统一成 `/` 分隔的展示路径（去掉末尾分隔符）。 */
function displayPath(path: string): string {
	const trimmed = path.replaceAll("\\", "/").replace(/\/+$/u, "");
	return trimmed === "" ? "/" : trimmed;
}

/** Windows 盘符或 UNC 路径比较时忽略大小写，POSIX 路径精确比较。 */
function isCaselessRoot(path: string): boolean {
	return /^[A-Za-z]:\//u.test(path) || path.startsWith("//");
}

function isAbsoluteDisplayPath(path: string): boolean {
	return path.startsWith("/") || /^[A-Za-z]:\//u.test(path) || path.startsWith("//");
}

/** `path` 在 `root` 之下时返回 `/` 分隔的剩余部分（根自身返回空串），否则 undefined。 */
function relativeUnder(root: string, path: string): string | undefined {
	const prefix = `${root.replace(/\/+$/u, "")}/`;
	const head = path.slice(0, prefix.length);
	const under = isCaselessRoot(prefix) ? head.toLowerCase() === prefix.toLowerCase() : head === prefix;
	return under ? path.slice(prefix.length) : undefined;
}

function visibleForGlobalQuery(path: string, query: string): boolean {
	if (query.startsWith(".") || query.includes("/.")) return true;
	return !path.split("/").some(segment => segment.startsWith("."));
}

function subsequenceScore(target: string, query: string): number | undefined {
	let targetIndex = 0;
	let gap = 0;
	for (const character of query) {
		const found = target.indexOf(character, targetIndex);
		if (found < 0) return undefined;
		gap += found - targetIndex;
		targetIndex = found + 1;
	}
	return Math.max(0, 100 - gap);
}

function scoreCandidate(candidate: { readonly path: string; readonly kind: "file" | "directory" }, query: string): number | undefined {
	if (query === "") return 0;
	const path = candidate.path.toLowerCase();
	const name = path.slice(path.lastIndexOf("/") + 1);
	const needle = query.toLowerCase();
	const directoryBonus = candidate.kind === "directory" ? 25 : 0;
	if (name === needle) return 1_000 + directoryBonus;
	if (name.startsWith(needle)) return 900 + directoryBonus;
	if (name.includes(needle)) return 700 + directoryBonus;
	if (path.includes(needle)) return 500 + directoryBonus;
	const subsequence = subsequenceScore(path, needle);
	return subsequence === undefined ? undefined : 300 + subsequence + directoryBonus;
}

function kindRank(kind: "file" | "directory"): number {
	return kind === "directory" ? 0 : 1;
}

function finishRanking(ranked: RankedCandidate[], query: string, limit: number): ProjectFileReferenceCandidate[] {
	ranked.sort((left, right) =>
		right.score - left.score
		|| kindRank(left.candidate.kind) - kindRank(right.candidate.kind)
		|| (query === "" ? 0 : left.candidate.path.length - right.candidate.path.length)
		|| compareText(left.candidate.path, right.candidate.path));
	return ranked.slice(0, limit).map(entry => entry.candidate);
}

function errorReason(reason: unknown, fallback: string): Error {
	return reason instanceof Error ? reason : new Error(fallback, { cause: reason });
}

function waitForPromise<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) return Promise.reject(errorReason(signal.reason, "project file search aborted"));
	return new Promise<T>((resolvePromise, rejectPromise) => {
		const onAbort = (): void => { rejectPromise(errorReason(signal.reason, "project file search aborted")); };
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", onAbort);
				resolvePromise(value);
			},
			(error: unknown) => {
				signal.removeEventListener("abort", onAbort);
				rejectPromise(errorReason(error, "project file search index failed"));
			},
		);
	});
}

async function readRootDirectory(absolute: string, signal: AbortSignal) {
	signal.throwIfAborted();
	const entries = await readdir(absolute, { withFileTypes: true });
	signal.throwIfAborted();
	return entries.sort((left, right) => compareText(left.name, right.name));
}

async function readDirectory(absolute: string, signal: AbortSignal) {
	signal.throwIfAborted();
	try {
		const entries = await readdir(absolute, { withFileTypes: true });
		signal.throwIfAborted();
		return entries.sort((left, right) => compareText(left.name, right.name));
	} catch {
		signal.throwIfAborted();
		// 不可读 / 已消失的子树不贡献候选，其它分支仍然可用。
		return [];
	}
}

/**
 * 一个额外源文件夹的文件索引与目录列举，行为对齐宿主 `WorkspaceFileSearch`：
 * 同样的排除目录、隐藏文件规则、模糊打分与数量上限，只是候选路径输出为绝对路径。
 */
export class ExtraFolderSearch {
	/** `/` 分隔的绝对根路径，用于候选展示与查询前缀匹配。 */
	readonly displayRoot: string;
	private readonly nativeRoot: string;
	private readonly excluded: ReadonlySet<string>;
	private settled: SettledIndex | undefined;
	private generation: IndexGeneration | undefined;
	private invalidations = 0;
	private disposed = false;

	constructor(root: string, private readonly config: ProjectFileSearchConfig) {
		this.nativeRoot = root;
		this.displayRoot = displayPath(root);
		this.excluded = new Set(config.excludedDirectories);
	}

	/** 缓存键：Windows 风格根忽略大小写。 */
	get cacheKey(): string {
		return isCaselessRoot(this.displayRoot) ? this.displayRoot.toLowerCase() : this.displayRoot;
	}

	/** 空查询（刚输入 `@`）时的入口候选：额外文件夹自身，供菜单选择后逐层展开。 */
	rootCandidate(): ProjectFileReferenceCandidate {
		return { path: this.displayRoot, kind: "directory" };
	}

	/** 标记索引过期；旧条目继续应答，下一次查询在后台重建。 */
	invalidate(): void {
		this.invalidations += 1;
	}

	/** 中止遍历并释放缓存。 */
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.generation?.controller.abort(new Error("project file reference index disposed"));
		this.generation = undefined;
		this.settled = undefined;
	}

	/** 不带 `/` 的模糊查询：按相对根路径匹配，输出绝对路径候选。 */
	async search(query: string, signal: AbortSignal): Promise<ProjectFileReferenceCandidate[]> {
		signal.throwIfAborted();
		if (this.disposed) return [];
		const indexed = await this.indexFor(signal);
		const ranked: RankedCandidate[] = [];
		for (const entry of indexed) {
			if (!visibleForGlobalQuery(entry.path, query)) continue;
			const score = scoreCandidate(entry, query);
			if (score === undefined) continue;
			ranked.push({ candidate: { path: `${this.displayRoot}/${entry.path}`, kind: entry.kind }, score });
		}
		const rootName = this.displayRoot.slice(this.displayRoot.lastIndexOf("/") + 1);
		if (visibleForGlobalQuery(rootName, query)) {
			const score = scoreCandidate({ path: rootName, kind: "directory" }, query);
			if (score !== undefined) ranked.push({ candidate: this.rootCandidate(), score });
		}
		return finishRanking(ranked, query, this.config.maxResults);
	}

	/**
	 * 列出绝对路径前缀下的目录项（`@` 菜单点选 / Tab 展开额外文件夹时使用）。
	 * @param dirPrefix - 以 `/` 结尾的绝对目录路径。
	 * @param fragment - 最后一个 `/` 之后的过滤文本。
	 */
	async listDirectory(dirPrefix: string, fragment: string, signal: AbortSignal): Promise<ProjectFileReferenceCandidate[]> {
		const relative = relativeUnder(this.displayRoot, dirPrefix);
		if (relative === undefined) return [];
		return this.listRelativeDirectory(relative, fragment, signal);
	}

	/**
	 * 列出相对本额外根的目录（用户直接输入 `@docs/` 这类相对路径时使用）。
	 * @param dirRelative - 以 `/` 结尾（或空串）的相对目录路径。
	 * @param fragment - 最后一个 `/` 之后的过滤文本。
	 */
	async listRelativeDirectory(dirRelative: string, fragment: string, signal: AbortSignal): Promise<ProjectFileReferenceCandidate[]> {
		signal.throwIfAborted();
		if (this.disposed) return [];
		const segments = dirRelative.split("/").filter(segment => segment !== "");
		if (segments.some(segment => segment === "." || segment === ".." || segment.includes("\0") || this.excluded.has(segment))) return [];
		let current = this.nativeRoot;
		try {
			const rootInfo = await lstat(current);
			signal.throwIfAborted();
			if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) return [];
			for (const segment of segments) {
				current = join(current, segment);
				const info = await lstat(current);
				signal.throwIfAborted();
				if (info.isSymbolicLink() || !info.isDirectory()) return [];
			}
		} catch {
			signal.throwIfAborted();
			return [];
		}
		const entries = await readDirectory(current, signal);
		const ranked: RankedCandidate[] = [];
		for (const entry of entries) {
			if (entry.name.startsWith(".") && !fragment.startsWith(".")) continue;
			let kind: "file" | "directory";
			if (entry.isDirectory()) {
				if (this.excluded.has(entry.name)) continue;
				kind = "directory";
			} else if (entry.isFile()) {
				kind = "file";
			} else {
				continue;
			}
			const relativePath = `${dirRelative}${entry.name}`;
			const score = scoreCandidate({ path: relativePath, kind }, fragment);
			if (score === undefined) continue;
			ranked.push({ candidate: { path: `${this.displayRoot}/${relativePath}`, kind }, score });
		}
		return finishRanking(ranked, fragment, this.config.maxResults);
	}

	private async indexFor(signal: AbortSignal): Promise<readonly IndexedEntry[]> {
		const settled = this.settled;
		if (settled === undefined) return waitForPromise(this.ensureIndex(), signal);
		if (settled.startedAt < this.invalidations) {
			void this.ensureIndex().catch(() => {
				// 后台刷新失败不打扰本次调用：旧索引继续应答，下一次查询再试。
			});
		}
		return settled.entries;
	}

	private ensureIndex(): Promise<IndexedEntry[]> {
		if (this.generation !== undefined) return this.generation.promise;
		const controller = new AbortController();
		const startedAt = this.invalidations;
		const generation: IndexGeneration = { controller, promise: Promise.resolve([]) };
		generation.promise = this.scanWorkspace(controller.signal).then(
			(entries) => {
				if (this.disposed) return entries;
				this.generation = undefined;
				this.settled = { entries, startedAt };
				return entries;
			},
			(error: unknown) => {
				if (this.generation === generation) this.generation = undefined;
				throw error;
			},
		);
		this.generation = generation;
		return generation.promise;
	}

	private async scanWorkspace(signal: AbortSignal): Promise<IndexedEntry[]> {
		const indexed: IndexedEntry[] = [];
		const directories: { absolute: string; relative: string }[] = [{ absolute: this.nativeRoot, relative: "" }];
		for (let cursor = 0; cursor < directories.length && indexed.length < this.config.maxEntries; cursor += 1) {
			signal.throwIfAborted();
			const directory = directories[cursor];
			if (directory === undefined) throw new Error("project file search selected a missing directory");
			const entries = cursor === 0
				? await readRootDirectory(directory.absolute, signal)
				: await readDirectory(directory.absolute, signal);
			for (const entry of entries) {
				signal.throwIfAborted();
				const path = directory.relative === "" ? entry.name : `${directory.relative}/${entry.name}`;
				if (entry.isDirectory()) {
					if (this.excluded.has(entry.name)) continue;
					indexed.push({ path, kind: "directory" });
					directories.push({ absolute: join(directory.absolute, entry.name), relative: path });
				} else if (entry.isFile()) {
					indexed.push({ path, kind: "file" });
				}
				if (indexed.length >= this.config.maxEntries) break;
			}
		}
		return indexed;
	}
}

/** 统一成 `/` 分隔的目录比较键：去掉末尾分隔符，Windows 盘符 / UNC 路径忽略大小写。 */
function directoryKey(path: string): string {
	let normalized = path.replaceAll("\\", "/").replace(/\/+$/u, "");
	if (normalized === "") normalized = "/";
	else if (/^[A-Za-z]:$/u.test(normalized)) normalized = `${normalized}/`;
	return /^[A-Za-z]:\//u.test(normalized) || normalized.startsWith("//") ? normalized.toLowerCase() : normalized;
}

/** `candidateKey` 是 `rootKey` 本身或位于其下。 */
function isSameOrInsideDirectory(rootKey: string, candidateKey: string): boolean {
	if (rootKey === candidateKey) return true;
	return candidateKey.startsWith(rootKey.endsWith("/") ? rootKey : `${rootKey}/`);
}

/**
 * 读取工作区默认环境的目录资源（DSH 0.4.0+）：按 `workspace.defaultEnvironmentId` 查
 * `workspaceRegistry.environments.get(id).resources`，回退到内部环境表。
 * 更早的宿主没有环境模型，返回空数组。
 */
export function workspaceResourcePaths(
	registry: WorkspaceEnvironmentRegistryLike | undefined,
	workspace: WorkspaceEnvironmentEntityLike | undefined,
): string[] {
	const environmentId = workspace?.defaultEnvironmentId;
	if (typeof environmentId !== "string" || environmentId === "") return [];
	let resources: readonly { path?: unknown }[] | undefined;
	try {
		resources = registry?.environments?.get?.(environmentId)?.resources;
	} catch {
		resources = undefined;
	}
	if (!Array.isArray(resources)) {
		try {
			resources = registry?.requireEnvironmentTable?.()?.get?.(environmentId)?.resources;
		} catch {
			resources = undefined;
		}
	}
	if (!Array.isArray(resources)) return [];
	const paths: string[] = [];
	for (const resource of resources) {
		const path = resource?.path;
		if (typeof path === "string" && path.length > 0 && !paths.includes(path)) paths.push(path);
	}
	return paths;
}

/**
 * 为本地工作区会话提供原生环境里的其它源文件夹（@文件补全用）。
 * 只对归属唯一工作区的本地会话生效；排除会话当前工作目录及其子目录（宿主索引已覆盖）
 * 和被其它保留目录包含的目录，并跳过已不存在的目录。
 */
export class WorkspaceDirectories implements ExtraDirectoriesProvider {
	constructor(private readonly ctx: WorkspaceDirectoriesContext) {}

	async extraDirectories(agent: unknown): Promise<readonly string[]> {
		const session = (agent as { session?: { id?: unknown } } | null | undefined)?.session;
		if (session === null || session === undefined || typeof session.id !== "string") return [];
		const registry = (this.ctx.workspaceRegistry ?? this.ctx.get?.("workspaceRegistry")) as WorkspaceEnvironmentRegistryLike | undefined;
		if (registry === undefined || typeof registry.list !== "function") return [];
		const workingDirectory = this.ctx.get?.("workingDirectory") as
			| { host?(session: unknown): unknown; get?(session: unknown): unknown }
			| undefined;
		try {
			if (typeof workingDirectory?.host === "function" && workingDirectory.host(session) !== undefined) return [];
		} catch {
			return [];
		}
		const owners = (registry.list() as unknown[]).filter((workspace) => {
			const entity = workspace as WorkspaceEnvironmentEntityLike;
			return Array.isArray(entity.sessionIds) && entity.sessionIds.includes(session.id);
		}) as WorkspaceEnvironmentEntityLike[];
		if (owners.length !== 1) return [];
		let cwd: string | undefined;
		try {
			const value = workingDirectory?.get?.(session);
			if (typeof value === "string" && value.length > 0) cwd = value;
		} catch {
			cwd = undefined;
		}
		const resources = workspaceResourcePaths(registry, owners[0]);
		// 取不到会话工作目录时按主目录（环境第一项）兜底，避免把主目录本身当成额外根。
		const cwdKey = cwd !== undefined
			? directoryKey(cwd)
			: resources.length > 0 ? directoryKey(resources[0]!) : undefined;
		const candidates = resources.filter((path) => cwdKey === undefined || !isSameOrInsideDirectory(cwdKey, directoryKey(path)));
		const kept = candidates.filter((path, index) =>
			!candidates.some((other, otherIndex) =>
				otherIndex !== index && isSameOrInsideDirectory(directoryKey(other), directoryKey(path))));
		const existing: string[] = [];
		for (const path of kept) {
			try {
				const info = await lstat(path);
				if (!info.isSymbolicLink() && info.isDirectory()) existing.push(path);
			} catch {
				// 环境里仍记录但已不存在的目录不参与补全。
			}
		}
		return existing;
	}
}

/** 从宿主 `fileReferences` 服务上读取索引配置；字段缺失或形状不符时退回官方默认值。 */
export function projectFileSearchConfigOf(service: unknown): ProjectFileSearchConfig {
	const config = (service as {
		config?: { maxResults?: unknown; maxEntries?: unknown; excludedDirectories?: unknown };
	} | undefined)?.config;
	const positive = (value: unknown, fallback: number): number =>
		typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
	const excluded = Array.isArray(config?.excludedDirectories)
		&& config.excludedDirectories.every(name => typeof name === "string" && name !== "" && !name.includes("/") && !name.includes("\\"))
		? config.excludedDirectories as string[]
		: [...DEFAULT_PROJECT_FILE_EXCLUDED_DIRECTORIES];
	return {
		maxResults: positive(config?.maxResults, DEFAULT_PROJECT_FILE_MAX_RESULTS),
		maxEntries: positive(config?.maxEntries, DEFAULT_PROJECT_FILE_MAX_ENTRIES),
		excludedDirectories: excluded,
	};
}

function cachedSearch(
	root: string,
	searches: Map<string, ExtraFolderSearch>,
	config: ProjectFileSearchConfig,
): ExtraFolderSearch {
	const display = displayPath(root);
	const key = isCaselessRoot(display) ? display.toLowerCase() : display;
	let search = searches.get(key);
	if (search === undefined) {
		search = new ExtraFolderSearch(root, config);
		searches.set(key, search);
	}
	return search;
}

/**
 * 计算一次 `@` 查询在全部额外文件夹上的候选。
 * 空查询给出各额外文件夹的根目录入口；无 `/` 的查询做模糊匹配；含 `/` 的绝对路径查询展开目录。
 */
export async function searchProjectFolders(
	roots: readonly string[],
	rawQuery: string,
	searches: Map<string, ExtraFolderSearch>,
	config: ProjectFileSearchConfig,
	signal: AbortSignal,
): Promise<ProjectFileReferenceCandidate[]> {
	const query = rawQuery.replaceAll("\\", "/");
	const slash = query.lastIndexOf("/");
	const dirPrefix = slash < 0 ? "" : query.slice(0, slash + 1);
	const fragment = slash < 0 ? "" : query.slice(slash + 1);
	const active = new Set<string>();
	const results: ProjectFileReferenceCandidate[] = [];
	try {
		for (const root of roots) {
			const search = cachedSearch(root, searches, config);
			active.add(search.cacheKey);
			if (query === "") {
				results.push(search.rootCandidate());
			} else if (slash < 0) {
				results.push(...await search.search(query, signal));
			} else if (isAbsoluteDisplayPath(dirPrefix)) {
				results.push(...await search.listDirectory(dirPrefix, fragment, signal));
			} else {
				results.push(...await search.listRelativeDirectory(dirPrefix, fragment, signal));
			}
		}
	} finally {
		for (const [key, search] of [...searches]) {
			if (active.has(key)) continue;
			search.dispose();
			searches.delete(key);
		}
	}
	return results;
}

function unwrapService<T extends object>(service: T): T {
	const original = Reflect.get(service, symbols.original);
	return original !== null && typeof original === "object" ? original as T : service;
}

/**
 * 包装宿主 `fileReferences.list`，把项目额外源文件夹的候选并入 `@` 补全。
 * 宿主服务不存在或形状不符时不做任何修改；停用时还原原方法与索引缓存。
 */
export function installProjectFileReferences(
	ctx: ProjectFileReferenceContext,
	projectDirectories: ExtraDirectoriesProvider,
): () => void {
	const service = ctx.get?.("fileReferences");
	if (service === null || typeof service !== "object") return () => {};
	const raw = unwrapService(service as { list?: unknown });
	const originalList = raw.list;
	if (typeof originalList !== "function") return () => {};
	const list = originalList as (
		this: unknown,
		agent: unknown,
		query: string,
		signal: AbortSignal,
	) => Promise<ProjectFileReferenceCandidate[]>;
	const config = projectFileSearchConfigOf(raw);
	const searches = new Map<string, ExtraFolderSearch>();

	const invalidateAll = (): void => {
		for (const search of searches.values()) search.invalidate();
	};
	const stopEvents = ctx.on?.("session/event", (_session: unknown, event: unknown) => {
		if ((event as { type?: unknown } | null | undefined)?.type === "tool/result") invalidateAll();
	});

	const wrappedList = async function (
		agent: unknown,
		query: string,
		signal: AbortSignal,
	): Promise<ProjectFileReferenceCandidate[]> {
		const base = await list.call(raw, agent, query, signal);
		if (typeof query !== "string") return base;
		let extra: ProjectFileReferenceCandidate[];
		try {
			const roots = await projectDirectories.extraDirectories(agent);
			if (roots.length === 0) return base;
			extra = await searchProjectFolders(roots, query, searches, config, signal);
		} catch (error) {
			if (!signal.aborted) ctx.logger?.warn?.(`session-manager: 额外文件夹的 @文件 搜索失败: ${String(error)}`);
			return base;
		}
		if (extra.length === 0) return base;
		const seen = new Set(base.map(candidate => candidate.path));
		return [...base, ...extra.filter(candidate => !seen.has(candidate.path))];
	};

	const ownDescriptor = Object.getOwnPropertyDescriptor(raw, "list");
	(raw as { list?: unknown }).list = wrappedList;
	let restored = false;
	return () => {
		if (restored) return;
		restored = true;
		stopEvents?.();
		for (const search of searches.values()) search.dispose();
		searches.clear();
		if ((raw as { list?: unknown }).list !== wrappedList) return;
		if (ownDescriptor === undefined) delete (raw as { list?: unknown }).list;
		else Object.defineProperty(raw, "list", ownDescriptor);
	};
}