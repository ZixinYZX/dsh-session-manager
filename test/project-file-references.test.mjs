// 覆盖多文件夹项目的 @文件 补全：额外源文件夹的文件与目录候选并入宿主 fileReferences.list。
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Context, Service } from "@deepseek-ai/cordis";
import {
	DEFAULT_PROJECT_FILE_EXCLUDED_DIRECTORIES,
	ExtraFolderSearch,
	WorkspaceDirectories,
	installProjectFileReferences,
	projectFileSearchConfigOf,
	searchProjectFolders,
	workspaceResourcePaths,
} from "../src/project-file-references.ts";

const signal = () => new AbortController().signal;
const display = (path) => path.replaceAll("\\", "/");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function makeProjectTree() {
	const base = await mkdtemp(join(tmpdir(), "dsh-project-files-"));
	const alpha = join(base, "alpha");
	const beta = join(base, "beta");
	await mkdir(join(alpha, "docs", "nested"), { recursive: true });
	await mkdir(join(alpha, "node_modules", "pkg"), { recursive: true });
	await mkdir(join(alpha, ".secret"), { recursive: true });
	await mkdir(beta, { recursive: true });
	await writeFile(join(alpha, "readme.md"), "alpha readme");
	await writeFile(join(alpha, "docs", "guide.md"), "guide");
	await writeFile(join(alpha, "docs", "nested", "deep.ts"), "export {}");
	await writeFile(join(alpha, "node_modules", "pkg", "index.js"), "module.exports = {}");
	await writeFile(join(alpha, ".secret", "hidden.txt"), "hidden");
	await writeFile(join(beta, "config.json"), "{}");
	await writeFile(join(base, "outside.txt"), "outside");
	return { base, alpha, beta };
}

const CONFIG = {
	maxResults: 20,
	maxEntries: 1_000,
	excludedDirectories: DEFAULT_PROJECT_FILE_EXCLUDED_DIRECTORIES,
};

test("ExtraFolderSearch 全局模糊查询：相对根打分、输出绝对路径，排除依赖目录与隐藏目录", async () => {
	const tree = await makeProjectTree();
	try {
		const search = new ExtraFolderSearch(tree.alpha, CONFIG);
		const alphaDisplay = display(tree.alpha);

		const readme = await search.search("readme", signal());
		assert.deepEqual(readme, [{ path: `${alphaDisplay}/readme.md`, kind: "file" }]);

		const guide = await search.search("guide", signal());
		assert.deepEqual(guide, [{ path: `${alphaDisplay}/docs/guide.md`, kind: "file" }]);

		const deep = await search.search("deep", signal());
		assert.deepEqual(deep, [{ path: `${alphaDisplay}/docs/nested/deep.ts`, kind: "file" }]);

		const docs = await search.search("docs", signal());
		assert.ok(docs.some((item) => item.path === `${alphaDisplay}/docs` && item.kind === "directory"), "目录本身应作为候选");
		assert.ok(docs.some((item) => item.path === `${alphaDisplay}/docs/guide.md`), "目录下的文件按路径命中");

		const root = await search.search("alpha", signal());
		assert.deepEqual(root[0], { path: alphaDisplay, kind: "directory" }, "额外根自身应能按文件夹名找到");

		assert.deepEqual(await search.search("index", signal()), [], "node_modules 内文件不得进入候选");
		assert.deepEqual(await search.search("hidden", signal()), [], "隐藏目录不参与普通查询");
		const hidden = await search.search(".hidden", signal());
		assert.deepEqual(hidden, [{ path: `${alphaDisplay}/.secret/hidden.txt`, kind: "file" }], "显式点前缀查询可命中隐藏文件");
		search.dispose();
	} finally {
		await rm(tree.base, { recursive: true, force: true });
	}
});

test("ExtraFolderSearch 绝对路径目录展开：根与子目录逐层列举，拒绝越界、排除目录与链接", async () => {
	const tree = await makeProjectTree();
	try {
		const search = new ExtraFolderSearch(tree.alpha, CONFIG);
		const alphaDisplay = display(tree.alpha);

		const rootItems = await search.listDirectory(`${alphaDisplay}/`, "", signal());
		assert.deepEqual(
			rootItems.map((item) => [item.path, item.kind]),
			[
				[`${alphaDisplay}/docs`, "directory"],
				[`${alphaDisplay}/readme.md`, "file"],
			],
			"只列出根的直接子项：不含 node_modules 与隐藏目录",
		);

		const docs = await search.listDirectory(`${alphaDisplay}/docs/`, "", signal());
		assert.deepEqual(
			docs.map((item) => [item.path, item.kind]).sort(),
			[
				[`${alphaDisplay}/docs/guide.md`, "file"],
				[`${alphaDisplay}/docs/nested`, "directory"],
			],
		);

		const filtered = await search.listDirectory(`${alphaDisplay}/docs/`, "gui", signal());
		assert.deepEqual(filtered, [{ path: `${alphaDisplay}/docs/guide.md`, kind: "file" }]);

		const relative = await search.listRelativeDirectory("docs/", "", signal());
		assert.deepEqual(relative, docs, "相对额外根的目录查询与绝对路径展开结果一致");

		assert.deepEqual(await search.listDirectory(`${alphaDisplay}/readme.md/`, "", signal()), [], "文件不能当目录展开");
		assert.deepEqual(await search.listDirectory(`${display(tree.base)}/`, "", signal()), [], "额外根之外的目录不得列出");
		assert.deepEqual(await search.listDirectory(`${alphaDisplay}/../`, "", signal()), [], "拒绝 .. 越界");
		assert.deepEqual(await search.listDirectory(`${alphaDisplay}/node_modules/`, "", signal()), [], "排除目录不可展开");

		const outside = join(tree.base, "outside-dir");
		await mkdir(outside, { recursive: true });
		await writeFile(join(outside, "leak.txt"), "leak");
		const link = join(tree.alpha, "linked");
		await symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
		assert.deepEqual(await search.listDirectory(`${alphaDisplay}/linked/`, "", signal()), [], "符号链接 / 目录联接不跟随");
		search.dispose();
	} finally {
		await rm(tree.base, { recursive: true, force: true });
	}
});

test("searchProjectFolders：空查询给根入口、无斜杠走模糊、绝对路径走目录列举，并回收失效缓存", async () => {
	const tree = await makeProjectTree();
	try {
		const searches = new Map();
		const alphaDisplay = display(tree.alpha);
		const betaDisplay = display(tree.beta);

		const empty = await searchProjectFolders([tree.alpha, tree.beta], "", searches, CONFIG, signal());
		assert.deepEqual(
			empty.map((item) => item.path).sort(),
			[alphaDisplay, betaDisplay].sort(),
			"刚输入 @ 时给出各额外文件夹入口",
		);
		assert.ok(empty.every((item) => item.kind === "directory"));
		assert.equal(searches.size, 2);

		const config = await searchProjectFolders([tree.alpha, tree.beta], "config", searches, CONFIG, signal());
		assert.deepEqual(config, [{ path: `${betaDisplay}/config.json`, kind: "file" }]);

		const drilled = await searchProjectFolders([tree.alpha, tree.beta], `${alphaDisplay}/`, searches, CONFIG, signal());
		assert.ok(drilled.some((item) => item.path === `${alphaDisplay}/readme.md`));
		assert.ok(drilled.some((item) => item.path === `${alphaDisplay}/docs`));

		const relativeDir = await searchProjectFolders([tree.alpha, tree.beta], "docs/", searches, CONFIG, signal());
		assert.deepEqual(
			relativeDir.map((item) => item.path).sort(),
			[`${alphaDisplay}/docs/guide.md`, `${alphaDisplay}/docs/nested`].sort(),
			"相对目录查询同样覆盖额外文件夹",
		);

		// 项目移除一个源文件夹后，旧缓存应被释放。
		await searchProjectFolders([tree.beta], "config", searches, CONFIG, signal());
		assert.equal(searches.size, 1);
		assert.equal([...searches.values()][0].displayRoot, betaDisplay);
	} finally {
		await rm(tree.base, { recursive: true, force: true });
	}
});

test("ExtraFolderSearch 索引失效后在后台重建，不阻塞当前查询", async () => {
	const tree = await makeProjectTree();
	try {
		const search = new ExtraFolderSearch(tree.alpha, CONFIG);
		assert.deepEqual(await search.search("fresh", signal()), []);
		await writeFile(join(tree.alpha, "fresh.txt"), "new");
		search.invalidate();
		// 失效后的第一次查询仍用旧索引应答，并触发后台重建。
		assert.deepEqual(await search.search("fresh", signal()), []);
		let found = [];
		for (let attempt = 0; attempt < 100; attempt += 1) {
			found = await search.search("fresh", signal());
			if (found.length > 0) break;
			await sleep(10);
		}
		assert.deepEqual(found, [{ path: `${display(tree.alpha)}/fresh.txt`, kind: "file" }]);
		search.dispose();
	} finally {
		await rm(tree.base, { recursive: true, force: true });
	}
});

test("projectFileSearchConfigOf 读取宿主提供者配置并在缺失时回退官方默认", () => {
	const config = projectFileSearchConfigOf({
		config: { maxResults: 7, maxEntries: 123, excludedDirectories: ["node_modules", ".cache"] },
	});
	assert.deepEqual(config, { maxResults: 7, maxEntries: 123, excludedDirectories: ["node_modules", ".cache"] });
	const fallback = projectFileSearchConfigOf({ config: { maxResults: 0, excludedDirectories: ["bad/name"] } });
	assert.equal(fallback.maxResults, 20);
	assert.equal(fallback.maxEntries, 50_000);
	assert.deepEqual([...fallback.excludedDirectories], [...DEFAULT_PROJECT_FILE_EXCLUDED_DIRECTORIES]);
});

/** 模拟宿主 fileReferences 服务与 ctx：记录 session/event 订阅，供失效与卸载断言。 */
function fakeHost(service) {
	const listeners = new Map();
	const warnings = [];
	const ctx = {
		get: (name) => (name === "fileReferences" ? service : undefined),
		on: (event, listener) => {
			const list = listeners.get(event) ?? [];
			list.push(listener);
			listeners.set(event, list);
			return () => {
				const index = list.indexOf(listener);
				if (index >= 0) list.splice(index, 1);
			};
		},
		logger: { warn: (message) => { warnings.push(message); } },
	};
	return { ctx, listeners, warnings, emit: (event, ...args) => { for (const listener of listeners.get(event) ?? []) listener(...args); } };
}

test("installProjectFileReferences：把额外文件夹候选并入宿主结果、保留原顺序、失败回退并可在停用时还原", async (t) => {
	const tree = await makeProjectTree();
	t.after(() => rm(tree.base, { recursive: true, force: true }));
	const alphaDisplay = display(tree.alpha);
	const betaDisplay = display(tree.beta);
	const baseCandidate = { path: "main.ts", kind: "file" };
	let calls = 0;
	const service = {
		config: { maxResults: 10, maxEntries: 1_000, excludedDirectories: ["node_modules", "dist"] },
		async list(agent, query) {
			calls += 1;
			return query.startsWith("self/") ? [{ path: "self/child.ts", kind: "file" }] : [baseCandidate];
		},
	};
	const originalList = service.list;
	const { ctx, warnings, emit } = fakeHost(service);
	let extra = [tree.alpha, tree.beta];
	let fail = false;
	const dispose = installProjectFileReferences(ctx, {
		async extraDirectories() {
			if (fail) throw new Error("storage unavailable");
			return extra;
		},
	});
	assert.notEqual(service.list, originalList, "必须包装宿主 list");
	const agent = { session: { id: "s1" } };

	try {
		const fuzzy = await service.list(agent, "config", signal());
		assert.deepEqual(fuzzy[0], baseCandidate, "宿主主文件夹候选保持在前");
		assert.deepEqual(fuzzy[1], { path: `${betaDisplay}/config.json`, kind: "file" });

		const empty = await service.list(agent, "", signal());
		assert.deepEqual(empty[0], baseCandidate);
		assert.deepEqual(empty.slice(1), [
			{ path: alphaDisplay, kind: "directory" },
			{ path: betaDisplay, kind: "directory" },
		]);

		const drilled = await service.list(agent, `${alphaDisplay}/docs/`, signal());
		assert.equal(drilled[0], baseCandidate);
		assert.deepEqual(drilled.slice(1).map((item) => item.path).sort(), [
			`${alphaDisplay}/docs/guide.md`,
			`${alphaDisplay}/docs/nested`,
		]);

		const relative = await service.list(agent, "self/", signal());
		assert.deepEqual(relative, [{ path: "self/child.ts", kind: "file" }], "宿主自己的相对路径结果原样返回");
		const relativeExtra = await service.list(agent, "docs/", signal());
		assert.ok(relativeExtra.some((item) => item.path === `${alphaDisplay}/docs/guide.md`), "相对目录查询并入额外文件夹候选");

		extra = [];
		const none = await service.list(agent, "config", signal());
		assert.deepEqual(none, [baseCandidate], "没有额外文件夹时与宿主行为一致");

		extra = [tree.alpha];
		fail = true;
		const failed = await service.list(agent, "config", signal());
		assert.deepEqual(failed, [baseCandidate], "额外搜索失败时回退宿主结果");
		assert.equal(warnings.length, 1);
		fail = false;

		// 工具结果事件触发额外文件夹索引失效，新文件可被后续查询看到。
		await writeFile(join(tree.alpha, "after-tool.txt"), "new");
		emit("session/event", null, { type: "tool/result" });
		let found = [];
		for (let attempt = 0; attempt < 100; attempt += 1) {
			const result = await service.list(agent, "after-tool", signal());
			found = result.filter((item) => item.path === `${alphaDisplay}/after-tool.txt`);
			if (found.length > 0) break;
			await sleep(10);
		}
		assert.equal(found.length, 1, "tool/result 后重建索引并发现新文件");
		assert.equal(calls > 0, true);
	} finally {
		dispose();
	}
	assert.equal(service.list, originalList, "停用后必须还原宿主原方法");
	dispose();
});

test("installProjectFileReferences 在真实 Cordis 上下文里包装 traceable 服务，停用后恢复原型方法", async (t) => {
	const tree = await makeProjectTree();
	t.after(() => rm(tree.base, { recursive: true, force: true }));
	const ctx = new Context();
	class FileReferences extends Service {
		constructor(scope) {
			super(scope, "fileReferences");
			this.config = { maxResults: 20, maxEntries: 1_000, excludedDirectories: ["node_modules"] };
		}
		async list() {
			return [{ path: "main.ts", kind: "file" }];
		}
	}
	await ctx.plugin({ apply: (scope) => { new FileReferences(scope); } });
	const service = ctx.get("fileReferences");
	assert.ok(service, "服务应已注册");
	const dispose = installProjectFileReferences(ctx, { extraDirectories: async () => [tree.alpha] });
	const merged = await service.list({ session: { id: "s1" } }, "guide", signal());
	assert.deepEqual(merged, [
		{ path: "main.ts", kind: "file" },
		{ path: `${display(tree.alpha)}/docs/guide.md`, kind: "file" },
	]);
	dispose();
	const restored = await service.list({ session: { id: "s1" } }, "guide", signal());
	assert.deepEqual(restored, [{ path: "main.ts", kind: "file" }], "停用后应回到宿主原方法");
});

test("WorkspaceDirectories.extraDirectories 从原生工作区环境 resources 读取其它源文件夹", async () => {
	const tree = await makeProjectTree();
	try {
		const main = join(tree.base, "main");
		await mkdir(main, { recursive: true });
		const workspaces = [{ id: "w1", path: main, defaultEnvironmentId: "env-1", sessionIds: ["s1"] }];
		let resourcePaths = [main, tree.alpha, tree.beta];
		const registry = {
			list: () => workspaces,
			environments: {
				get: (id) => (id === "env-1" ? { resources: resourcePaths.map((path) => ({ kind: "dir", path })) } : undefined),
			},
		};
		const services = {
			workingDirectory: {
				host: (session) => session.host,
				get: (session) => session.cwd ?? main,
			},
			workspaceRegistry: registry,
		};
		const access = new WorkspaceDirectories({ get: (name) => services[name], workspaceRegistry: registry });

		assert.deepEqual(await access.extraDirectories({ session: { id: "s1" } }), [tree.alpha, tree.beta]);
		assert.deepEqual(
			await access.extraDirectories({ session: { id: "s1", cwd: tree.alpha } }),
			[main, tree.beta],
			"会话工作目录在其它资源目录时，只排除当前目录",
		);

		resourcePaths = [main, join(tree.alpha, "docs"), tree.alpha];
		assert.deepEqual(await access.extraDirectories({ session: { id: "s1" } }), [tree.alpha], "被其它保留目录包含的目录不重复加入");

		assert.deepEqual(await access.extraDirectories({ session: { id: "s1", host: { id: "ssh", cwd: "/x" } } }), [], "远端执行主机的会话不走本地额外目录");
		assert.deepEqual(await access.extraDirectories({ session: { id: "loose" } }), [], "未归入工作区的会话不扩展");
		assert.deepEqual(await access.extraDirectories(undefined), []);

		workspaces.push({ id: "w2", path: tree.beta, defaultEnvironmentId: "env-2", sessionIds: ["s1"] });
		assert.deepEqual(await access.extraDirectories({ session: { id: "s1" } }), [], "归属不唯一时不扩展");
		workspaces.pop();

		resourcePaths = [main, join(tree.base, "missing")];
		assert.deepEqual(await access.extraDirectories({ session: { id: "s1" } }), [], "已不存在的目录不参与补全");

		assert.deepEqual(
			workspaceResourcePaths({ requireEnvironmentTable: () => ({ get: (id) => id === "env-1" ? { resources: [{ path: tree.alpha }] } : undefined }) },
				{ defaultEnvironmentId: "env-1" }),
			[tree.alpha],
			"environments.get 不可用时回退到内部环境表",
		);
		const legacy = new WorkspaceDirectories({
			get: () => undefined,
			workspaceRegistry: { list: () => [{ id: "w1", path: main, sessionIds: ["s1"] }] },
		});
		assert.deepEqual(await legacy.extraDirectories({ session: { id: "s1" } }), [], "0.3.x 旧宿主没有环境资源");
	} finally {
		await rm(tree.base, { recursive: true, force: true });
	}
});