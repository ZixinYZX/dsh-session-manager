import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { symbols } from "@deepseek-ai/cordis";
const DEFAULT_PROJECT_FILE_MAX_RESULTS = 20;
const DEFAULT_PROJECT_FILE_MAX_ENTRIES = 5e4;
const DEFAULT_PROJECT_FILE_EXCLUDED_DIRECTORIES = [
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
  ".gradle"
];
function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function displayPath(path) {
  const trimmed = path.replaceAll("\\", "/").replace(/\/+$/u, "");
  return trimmed === "" ? "/" : trimmed;
}
function isCaselessRoot(path) {
  return /^[A-Za-z]:\//u.test(path) || path.startsWith("//");
}
function isAbsoluteDisplayPath(path) {
  return path.startsWith("/") || /^[A-Za-z]:\//u.test(path) || path.startsWith("//");
}
function relativeUnder(root, path) {
  const prefix = `${root.replace(/\/+$/u, "")}/`;
  const head = path.slice(0, prefix.length);
  const under = isCaselessRoot(prefix) ? head.toLowerCase() === prefix.toLowerCase() : head === prefix;
  return under ? path.slice(prefix.length) : void 0;
}
function visibleForGlobalQuery(path, query) {
  if (query.startsWith(".") || query.includes("/.")) return true;
  return !path.split("/").some((segment) => segment.startsWith("."));
}
function subsequenceScore(target, query) {
  let targetIndex = 0;
  let gap = 0;
  for (const character of query) {
    const found = target.indexOf(character, targetIndex);
    if (found < 0) return void 0;
    gap += found - targetIndex;
    targetIndex = found + 1;
  }
  return Math.max(0, 100 - gap);
}
function scoreCandidate(candidate, query) {
  if (query === "") return 0;
  const path = candidate.path.toLowerCase();
  const name = path.slice(path.lastIndexOf("/") + 1);
  const needle = query.toLowerCase();
  const directoryBonus = candidate.kind === "directory" ? 25 : 0;
  if (name === needle) return 1e3 + directoryBonus;
  if (name.startsWith(needle)) return 900 + directoryBonus;
  if (name.includes(needle)) return 700 + directoryBonus;
  if (path.includes(needle)) return 500 + directoryBonus;
  const subsequence = subsequenceScore(path, needle);
  return subsequence === void 0 ? void 0 : 300 + subsequence + directoryBonus;
}
function kindRank(kind) {
  return kind === "directory" ? 0 : 1;
}
function finishRanking(ranked, query, limit) {
  ranked.sort((left, right) => right.score - left.score || kindRank(left.candidate.kind) - kindRank(right.candidate.kind) || (query === "" ? 0 : left.candidate.path.length - right.candidate.path.length) || compareText(left.candidate.path, right.candidate.path));
  return ranked.slice(0, limit).map((entry) => entry.candidate);
}
function errorReason(reason, fallback) {
  return reason instanceof Error ? reason : new Error(fallback, { cause: reason });
}
function waitForPromise(promise, signal) {
  if (signal.aborted) return Promise.reject(errorReason(signal.reason, "project file search aborted"));
  return new Promise((resolvePromise, rejectPromise) => {
    const onAbort = () => {
      rejectPromise(errorReason(signal.reason, "project file search aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolvePromise(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        rejectPromise(errorReason(error, "project file search index failed"));
      }
    );
  });
}
async function readRootDirectory(absolute, signal) {
  signal.throwIfAborted();
  const entries = await readdir(absolute, { withFileTypes: true });
  signal.throwIfAborted();
  return entries.sort((left, right) => compareText(left.name, right.name));
}
async function readDirectory(absolute, signal) {
  signal.throwIfAborted();
  try {
    const entries = await readdir(absolute, { withFileTypes: true });
    signal.throwIfAborted();
    return entries.sort((left, right) => compareText(left.name, right.name));
  } catch {
    signal.throwIfAborted();
    return [];
  }
}
class ExtraFolderSearch {
  constructor(root, config) {
    this.config = config;
    this.nativeRoot = root;
    this.displayRoot = displayPath(root);
    this.excluded = new Set(config.excludedDirectories);
  }
  /** `/` 分隔的绝对根路径，用于候选展示与查询前缀匹配。 */
  displayRoot;
  nativeRoot;
  excluded;
  settled;
  generation;
  invalidations = 0;
  disposed = false;
  /** 缓存键：Windows 风格根忽略大小写。 */
  get cacheKey() {
    return isCaselessRoot(this.displayRoot) ? this.displayRoot.toLowerCase() : this.displayRoot;
  }
  /** 空查询（刚输入 `@`）时的入口候选：额外文件夹自身，供菜单选择后逐层展开。 */
  rootCandidate() {
    return { path: this.displayRoot, kind: "directory" };
  }
  /** 标记索引过期；旧条目继续应答，下一次查询在后台重建。 */
  invalidate() {
    this.invalidations += 1;
  }
  /** 中止遍历并释放缓存。 */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.generation?.controller.abort(new Error("project file reference index disposed"));
    this.generation = void 0;
    this.settled = void 0;
  }
  /** 不带 `/` 的模糊查询：按相对根路径匹配，输出绝对路径候选。 */
  async search(query, signal) {
    signal.throwIfAborted();
    if (this.disposed) return [];
    const indexed = await this.indexFor(signal);
    const ranked = [];
    for (const entry of indexed) {
      if (!visibleForGlobalQuery(entry.path, query)) continue;
      const score = scoreCandidate(entry, query);
      if (score === void 0) continue;
      ranked.push({ candidate: { path: `${this.displayRoot}/${entry.path}`, kind: entry.kind }, score });
    }
    const rootName = this.displayRoot.slice(this.displayRoot.lastIndexOf("/") + 1);
    if (visibleForGlobalQuery(rootName, query)) {
      const score = scoreCandidate({ path: rootName, kind: "directory" }, query);
      if (score !== void 0) ranked.push({ candidate: this.rootCandidate(), score });
    }
    return finishRanking(ranked, query, this.config.maxResults);
  }
  /**
   * 列出绝对路径前缀下的目录项（`@` 菜单点选 / Tab 展开额外文件夹时使用）。
   * @param dirPrefix - 以 `/` 结尾的绝对目录路径。
   * @param fragment - 最后一个 `/` 之后的过滤文本。
   */
  async listDirectory(dirPrefix, fragment, signal) {
    const relative = relativeUnder(this.displayRoot, dirPrefix);
    if (relative === void 0) return [];
    return this.listRelativeDirectory(relative, fragment, signal);
  }
  /**
   * 列出相对本额外根的目录（用户直接输入 `@docs/` 这类相对路径时使用）。
   * @param dirRelative - 以 `/` 结尾（或空串）的相对目录路径。
   * @param fragment - 最后一个 `/` 之后的过滤文本。
   */
  async listRelativeDirectory(dirRelative, fragment, signal) {
    signal.throwIfAborted();
    if (this.disposed) return [];
    const segments = dirRelative.split("/").filter((segment) => segment !== "");
    if (segments.some((segment) => segment === "." || segment === ".." || segment.includes("\0") || this.excluded.has(segment))) return [];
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
    const ranked = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".") && !fragment.startsWith(".")) continue;
      let kind;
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
      if (score === void 0) continue;
      ranked.push({ candidate: { path: `${this.displayRoot}/${relativePath}`, kind }, score });
    }
    return finishRanking(ranked, fragment, this.config.maxResults);
  }
  async indexFor(signal) {
    const settled = this.settled;
    if (settled === void 0) return waitForPromise(this.ensureIndex(), signal);
    if (settled.startedAt < this.invalidations) {
      void this.ensureIndex().catch(() => {
      });
    }
    return settled.entries;
  }
  ensureIndex() {
    if (this.generation !== void 0) return this.generation.promise;
    const controller = new AbortController();
    const startedAt = this.invalidations;
    const generation = { controller, promise: Promise.resolve([]) };
    generation.promise = this.scanWorkspace(controller.signal).then(
      (entries) => {
        if (this.disposed) return entries;
        this.generation = void 0;
        this.settled = { entries, startedAt };
        return entries;
      },
      (error) => {
        if (this.generation === generation) this.generation = void 0;
        throw error;
      }
    );
    this.generation = generation;
    return generation.promise;
  }
  async scanWorkspace(signal) {
    const indexed = [];
    const directories = [{ absolute: this.nativeRoot, relative: "" }];
    for (let cursor = 0; cursor < directories.length && indexed.length < this.config.maxEntries; cursor += 1) {
      signal.throwIfAborted();
      const directory = directories[cursor];
      if (directory === void 0) throw new Error("project file search selected a missing directory");
      const entries = cursor === 0 ? await readRootDirectory(directory.absolute, signal) : await readDirectory(directory.absolute, signal);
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
function directoryKey(path) {
  let normalized = path.replaceAll("\\", "/").replace(/\/+$/u, "");
  if (normalized === "") normalized = "/";
  else if (/^[A-Za-z]:$/u.test(normalized)) normalized = `${normalized}/`;
  return /^[A-Za-z]:\//u.test(normalized) || normalized.startsWith("//") ? normalized.toLowerCase() : normalized;
}
function isSameOrInsideDirectory(rootKey, candidateKey) {
  if (rootKey === candidateKey) return true;
  return candidateKey.startsWith(rootKey.endsWith("/") ? rootKey : `${rootKey}/`);
}
function workspaceResourcePaths(registry, workspace) {
  const environmentId = workspace?.defaultEnvironmentId;
  if (typeof environmentId !== "string" || environmentId === "") return [];
  let resources;
  try {
    resources = registry?.environments?.get?.(environmentId)?.resources;
  } catch {
    resources = void 0;
  }
  if (!Array.isArray(resources)) {
    try {
      resources = registry?.requireEnvironmentTable?.()?.get?.(environmentId)?.resources;
    } catch {
      resources = void 0;
    }
  }
  if (!Array.isArray(resources)) return [];
  const paths = [];
  for (const resource of resources) {
    const path = resource?.path;
    if (typeof path === "string" && path.length > 0 && !paths.includes(path)) paths.push(path);
  }
  return paths;
}
class WorkspaceDirectories {
  constructor(ctx) {
    this.ctx = ctx;
  }
  async extraDirectories(agent) {
    const session = agent?.session;
    if (session === null || session === void 0 || typeof session.id !== "string") return [];
    const registry = this.ctx.workspaceRegistry ?? this.ctx.get?.("workspaceRegistry");
    if (registry === void 0 || typeof registry.list !== "function") return [];
    const workingDirectory = this.ctx.get?.("workingDirectory");
    try {
      if (typeof workingDirectory?.host === "function" && workingDirectory.host(session) !== void 0) return [];
    } catch {
      return [];
    }
    const owners = registry.list().filter((workspace) => {
      const entity = workspace;
      return Array.isArray(entity.sessionIds) && entity.sessionIds.includes(session.id);
    });
    if (owners.length !== 1) return [];
    let cwd;
    try {
      const value = workingDirectory?.get?.(session);
      if (typeof value === "string" && value.length > 0) cwd = value;
    } catch {
      cwd = void 0;
    }
    const resources = workspaceResourcePaths(registry, owners[0]);
    const cwdKey = cwd !== void 0 ? directoryKey(cwd) : resources.length > 0 ? directoryKey(resources[0]) : void 0;
    const candidates = resources.filter((path) => cwdKey === void 0 || !isSameOrInsideDirectory(cwdKey, directoryKey(path)));
    const kept = candidates.filter((path, index) => !candidates.some((other, otherIndex) => otherIndex !== index && isSameOrInsideDirectory(directoryKey(other), directoryKey(path))));
    const existing = [];
    for (const path of kept) {
      try {
        const info = await lstat(path);
        if (!info.isSymbolicLink() && info.isDirectory()) existing.push(path);
      } catch {
      }
    }
    return existing;
  }
}
function projectFileSearchConfigOf(service) {
  const config = service?.config;
  const positive = (value, fallback) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
  const excluded = Array.isArray(config?.excludedDirectories) && config.excludedDirectories.every((name) => typeof name === "string" && name !== "" && !name.includes("/") && !name.includes("\\")) ? config.excludedDirectories : [...DEFAULT_PROJECT_FILE_EXCLUDED_DIRECTORIES];
  return {
    maxResults: positive(config?.maxResults, DEFAULT_PROJECT_FILE_MAX_RESULTS),
    maxEntries: positive(config?.maxEntries, DEFAULT_PROJECT_FILE_MAX_ENTRIES),
    excludedDirectories: excluded
  };
}
function cachedSearch(root, searches, config) {
  const display = displayPath(root);
  const key = isCaselessRoot(display) ? display.toLowerCase() : display;
  let search = searches.get(key);
  if (search === void 0) {
    search = new ExtraFolderSearch(root, config);
    searches.set(key, search);
  }
  return search;
}
async function searchProjectFolders(roots, rawQuery, searches, config, signal) {
  const query = rawQuery.replaceAll("\\", "/");
  const slash = query.lastIndexOf("/");
  const dirPrefix = slash < 0 ? "" : query.slice(0, slash + 1);
  const fragment = slash < 0 ? "" : query.slice(slash + 1);
  const active = /* @__PURE__ */ new Set();
  const results = [];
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
function unwrapService(service) {
  const original = Reflect.get(service, symbols.original);
  return original !== null && typeof original === "object" ? original : service;
}
function installProjectFileReferences(ctx, projectDirectories) {
  const service = ctx.get?.("fileReferences");
  if (service === null || typeof service !== "object") return () => {
  };
  const raw = unwrapService(service);
  const originalList = raw.list;
  if (typeof originalList !== "function") return () => {
  };
  const list = originalList;
  const config = projectFileSearchConfigOf(raw);
  const searches = /* @__PURE__ */ new Map();
  const invalidateAll = () => {
    for (const search of searches.values()) search.invalidate();
  };
  const stopEvents = ctx.on?.("session/event", (_session, event) => {
    if (event?.type === "tool/result") invalidateAll();
  });
  const wrappedList = async function(agent, query, signal) {
    const base = await list.call(raw, agent, query, signal);
    if (typeof query !== "string") return base;
    let extra;
    try {
      const roots = await projectDirectories.extraDirectories(agent);
      if (roots.length === 0) return base;
      extra = await searchProjectFolders(roots, query, searches, config, signal);
    } catch (error) {
      if (!signal.aborted) ctx.logger?.warn?.(`session-manager: \u989D\u5916\u6587\u4EF6\u5939\u7684 @\u6587\u4EF6 \u641C\u7D22\u5931\u8D25: ${String(error)}`);
      return base;
    }
    if (extra.length === 0) return base;
    const seen = new Set(base.map((candidate) => candidate.path));
    return [...base, ...extra.filter((candidate) => !seen.has(candidate.path))];
  };
  const ownDescriptor = Object.getOwnPropertyDescriptor(raw, "list");
  raw.list = wrappedList;
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    stopEvents?.();
    for (const search of searches.values()) search.dispose();
    searches.clear();
    if (raw.list !== wrappedList) return;
    if (ownDescriptor === void 0) delete raw.list;
    else Object.defineProperty(raw, "list", ownDescriptor);
  };
}
export {
  DEFAULT_PROJECT_FILE_EXCLUDED_DIRECTORIES,
  DEFAULT_PROJECT_FILE_MAX_ENTRIES,
  DEFAULT_PROJECT_FILE_MAX_RESULTS,
  ExtraFolderSearch,
  WorkspaceDirectories,
  installProjectFileReferences,
  projectFileSearchConfigOf,
  searchProjectFolders,
  workspaceResourcePaths
};
