// 覆盖从 dsh-session-menu 移植过来的能力：宿主投影 / Remote 标记 / 设置归一化 / 客户端注册。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { SessionManagerService, sessionMenuStatusProjection } from "../src/legacy/session-manager.ts";
import { DEFAULT_HOVER_ERROR, HOVER_ERROR_FIELD, normalizeHoverError } from "../src/plugin-settings.ts";

// 0.2.2 代宿主的 ui-primitives 把 react / shiki / katex 等依赖留给宿主打包器解析，Node 直接 import 会缺包。
// 这里只在测试进程内把 primitives 指向空桩：本文件不渲染组件，只校验注册与菜单解析。
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "@deepseek-ai/dsh-client-ui-primitives") {
			return { url: "data:text/javascript,export {}", shortCircuit: true };
		}
		return nextResolve(specifier, context);
	},
});
const { installSessionManagerClient } = await import("../src/legacy/session-manager-client.ts");

test("sessionMenuStatus 投影：turn/start 复位、turn/end 记录 error 消息", () => {
  assert.equal(sessionMenuStatusProjection.key, "sessionMenuStatus");
  const idle = sessionMenuStatusProjection.init();
  assert.deepEqual(idle, { phase: "idle", message: "" });
  assert.deepEqual(sessionMenuStatusProjection.apply(idle, { type: "turn/start" }), idle);
  const errored = sessionMenuStatusProjection.apply(idle, { type: "turn/end", data: { reason: { kind: "error", error: { message: "boom" } } } });
  assert.deepEqual(errored, { phase: "error", message: "boom" });
  assert.deepEqual(sessionMenuStatusProjection.apply(errored, { type: "turn/start" }), idle);
  assert.equal(sessionMenuStatusProjection.stateSchema.parse(null).phase, "idle");
  assert.equal(sessionMenuStatusProjection.wire.view(errored).message, "boom");
});

test("SessionManagerService 暴露 4 个 Remote 方法：hostPlatform / projectDirectoryAccess / pickProjectDirectory / saveProjectEdit", () => {
  const marker = SessionManagerService.prototype["@deepseek-ai/dsh-typert-protocol/remote-methods"];
  assert.equal(marker.version, 1);
  assert.deepEqual(marker.methods.map((entry) => entry.method).sort(), [
    "hostPlatform",
    "pickProjectDirectory",
    "projectDirectoryAccess",
    "saveProjectEdit"
  ]);
  for (const entry of marker.methods) assert.deepEqual(entry.invocation, { kind: "direct" });
  assert.equal(SessionManagerService.prototype.hostPlatform.call({}), process.platform);
});

test("hoverError 开关归一化：默认开启，仅布尔值生效", () => {
  assert.equal(HOVER_ERROR_FIELD, "hoverError");
  assert.equal(DEFAULT_HOVER_ERROR, true);
  assert.equal(normalizeHoverError(undefined), true);
  assert.equal(normalizeHoverError("0"), true);
  assert.equal(normalizeHoverError(false), false);
  assert.equal(normalizeHoverError(true), true);
});

function makeClientContext() {
  const slotRegistrations = [];
  const menuRegistrations = [];
  const disposers = [];
  const ctx = {
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: {
      inject: (_name, callback) => {
        const result = callback();
        if (result && typeof result.next === "function") {
          let step = result.next();
          while (!step.done) step = result.next();
          return () => {};
        }
        if (typeof result === "function") disposers.push(result);
        return () => {};
      },
      register: (options, component) => {
        slotRegistrations.push({ options, component });
        return () => {};
      },
      entries: () => []
    },
    contextMenus: {
      register: (definition) => {
        menuRegistrations.push(definition);
        return () => {};
      },
      notify: () => {}
    },
    effect: (fn) => {
      const result = fn();
      if (typeof result === "function") disposers.push(result);
      return () => {};
    },
    on: () => () => {},
    get: (name) => (name === "contextMenus" ? ctx.contextMenus : undefined),
    sessions: { list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} } },
    workspaces: { list: { getSnapshot: () => ({ items: [], archivedSessionIds: [] }), subscribe: () => () => {} } }
  };
  return {
    ctx,
    slotRegistrations,
    menuRegistrations,
    dispose: () => {
      for (const disposer of disposers.splice(0)) {
        try { disposer(); } catch {}
      }
    }
  };
}

test("installSessionManagerClient 注册编辑项目 / 重新链接 / 悬浮卡 / 删除按钮 / 会话路径菜单", () => {
  const { ctx, slotRegistrations, menuRegistrations, dispose } = makeClientContext();
  installSessionManagerClient(ctx, {
    showToast: () => {},
    requestDelete: () => {},
    deleteArchivedSessions: async () => ({ deletedSessionIds: [], skippedSessionIds: [], failures: [] })
  });
  const slotNames = slotRegistrations.map((item) => item.options.name);
  for (const name of ["shell.overlay", "contextMenu.icon", "sidebar.workspaces.session.row.action", "sidebar.session.row.hover"]) {
    assert.ok(slotNames.includes(name), `缺少插槽注册：${name}`);
  }
  const ids = slotRegistrations.map((item) => item.options.id ?? item.options.key).filter(Boolean);
  for (const id of [
    "session-manager-bulk-delete",
    "session-manager-project-edit",
    "session-manager-relink",
    "session-manager-row-delete",
    "session-manager-hover-info",
    "session-manager.edit",
    "session-manager.folders",
    "session-manager.newProject",
    "session-manager.reveal"
  ]) {
    assert.ok(ids.includes(id), `缺少注册 id：${id}`);
  }
  const menuIds = menuRegistrations.map((item) => item.id).sort();
  assert.deepEqual(menuIds, [
    "session-manager.session-path",
    "session-manager.workspace.edit",
    "session-manager.workspace.folders"
  ]);
  const editMenu = menuRegistrations.find((item) => item.id === "session-manager.workspace.edit");
  const editItems = editMenu.resolve({ workspaceId: "w1", path: "/p", displayTitle: "p" });
  assert.equal(editItems.length, 1);
  assert.equal(editItems[0].id, "edit");
  assert.equal(editItems[0].icon.key, "session-manager.edit");
  dispose();
});

test("会话菜单：带 cwd 时有复制/显示；归档会话额外有「删除所有已归档会话」", () => {
  const { ctx, menuRegistrations } = makeClientContext();
  ctx.sessions.list = {
    getSnapshot: () => ({ byId: { s1: { cwd: "/tmp/p" }, s3: { cwd: "/tmp/p" } } }),
    subscribe: () => () => {}
  };
  ctx.workspaces.list = {
    getSnapshot: () => ({ items: [], archivedSessionIds: ["s1", "s2"] }),
    subscribe: () => () => {}
  };
  installSessionManagerClient(ctx, {
    showToast: () => {},
    requestDelete: () => {},
    deleteArchivedSessions: async () => ({ deletedSessionIds: [], skippedSessionIds: [], failures: [] })
  });
  const pathMenu = menuRegistrations.find((item) => item.id === "session-manager.session-path");
  const archivedItems = pathMenu.resolve({ sessionId: "s1" });
  assert.deepEqual(archivedItems.map((item) => item.id), ["copy-cwd", "reveal-cwd", "delete-all-archived"]);
  assert.equal(archivedItems[2].danger, true);
  const activeItems = pathMenu.resolve({ sessionId: "s3" });
  assert.deepEqual(activeItems.map((item) => item.id), ["copy-cwd", "reveal-cwd"]);
});

test("Cordis ctx 防护：类型不向 ctx 写属性，且不直接读取未注入的 contextMenus 属性", () => {
  const { ctx, menuRegistrations } = makeClientContext();
  const guarded = new Proxy(ctx, {
    set(_target, prop) {
      throw new Error(`cannot set property "${String(prop)}" without provide`);
    },
    get(target, prop, receiver) {
      if (prop === "contextMenus") throw new Error('cannot get property "contextMenus" without inject');
      return Reflect.get(target, prop, receiver);
    }
  });
  assert.doesNotThrow(() => installSessionManagerClient(guarded, {
    showToast: () => {},
    requestDelete: () => {},
    deleteArchivedSessions: async () => ({ deletedSessionIds: [], skippedSessionIds: [], failures: [] })
  }));
  // 直接读 ctx.contextMenus 会被代理拦截抛错；走 ctx.get("contextMenus") 则 3 个原生菜单都应注册成功
  assert.equal(menuRegistrations.length, 3);
});

test("legacy Remote 贡献使用独立包名，避免与归档贡献的 dsh-session-manager 冲突", async () => {
  const fs = await import("node:fs");
  const legacy = fs.readFileSync(new URL("../src/legacy/session-manager-client.ts", import.meta.url), "utf8");
  const legacyPackage = legacy.match(/const SESSION_MANAGER_REMOTE = \{[\s\S]*?package: ([^,\n]+)/)?.[1] ?? "";
  assert.ok(legacyPackage.length > 0 && legacyPackage !== '"dsh-session-manager"', "legacy Remote 包名必须与归档贡献的 dsh-session-manager 区分");
});

function makeFakeDom() {
  const body = { nodeType: 1, addEventListener() {}, removeEventListener() {} };
  const element = () => ({
    nodeType: 1,
    type: "",
    className: "",
    style: {},
    dataset: {},
    innerHTML: "",
    setAttribute() {},
    addEventListener() {},
    remove() {}
  });
  const doc = {
    body,
    head: { appendChild() {} },
    documentElement: { appendChild() {} },
    createElement(tag) {
      return tag === "style" ? { textContent: "", remove() {} } : element();
    },
    querySelector: () => null,
    querySelectorAll: () => []
  };
  return { doc, body };
}

async function withFakeLegacyDom(run) {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    MutationObserver: globalThis.MutationObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame
  };
  const { doc, body } = makeFakeDom();
  globalThis.document = doc;
  globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; } };
  globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  try {
    return await run({ doc, body });
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
}

test("未分组重链与标题删除按钮复用共享 body 观察器（带选择器过滤），不再自建无过滤 body 观察器", async () => {
  await withFakeLegacyDom(async ({ doc }) => {
    const observed = [];
    const disconnected = [];
    let observerConstructed = 0;
    globalThis.MutationObserver = class {
      constructor() { observerConstructed += 1; }
      observe() {}
      disconnect() {}
    };
    const { ctx, dispose } = makeClientContext();
    installSessionManagerClient(ctx, {
      showToast: () => {},
      requestDelete: () => {},
      deleteArchivedSessions: async () => ({ deletedSessionIds: [], skippedSessionIds: [], failures: [] }),
      observeBodyMutations: (selector) => {
        observed.push(selector);
        return { disconnect() { disconnected.push(selector); } };
      }
    });
    assert.ok(observed.includes('[data-row-key="workspace:"]'), "重链按钮应以未分组行选择器订阅共享观察器");
    assert.ok(observed.some((selector) => selector.includes("[data-sidebar-workspace-header]")), "标题删除按钮应通过共享观察器监听头部锚点与行变化");
    assert.equal(observerConstructed, 0, "提供共享观察器时不应再自建 document.body MutationObserver");
    dispose();
    for (const selector of observed) {
      assert.ok(disconnected.includes(selector), `${selector} 的共享订阅必须在卸载时断开`);
    }
    assert.ok(doc);
  });
});

test("无共享观察器时，未分组重链按钮的本地回退观察器只放行未分组行变更", async () => {
  await withFakeLegacyDom(async ({ doc }) => {
    const observers = [];
    let rafCalls = 0;
    globalThis.MutationObserver = class {
      constructor(callback) { this.cb = callback; this.observed = []; observers.push(this); }
      observe(target) { this.observed.push(target); }
      disconnect() { this.disconnected = true; }
    };
    globalThis.requestAnimationFrame = (fn) => { rafCalls += 1; fn(); return 1; };
    const { ctx, dispose } = makeClientContext();
    installSessionManagerClient(ctx, {
      showToast: () => {},
      requestDelete: () => {},
      deleteArchivedSessions: async () => ({ deletedSessionIds: [], skippedSessionIds: [], failures: [] })
    });
    const bodyObservers = observers.filter((observer) => observer.observed.includes(doc.body));
    assert.ok(bodyObservers.length >= 2, "标题按钮与重链按钮各自挂上带过滤的本地回退观察器");
    const textRecord = { target: doc.body, addedNodes: [{ nodeType: 3, textContent: "streamed" }], removedNodes: [] };
    const rowEl = { nodeType: 1, matches: (selector) => selector === '[data-row-key="workspace:"]', closest: () => null, querySelector: () => null };
    const rowRecord = { target: doc.body, addedNodes: [rowEl], removedNodes: [] };
    const behaviors = bodyObservers.map((observer) => {
      rafCalls = 0;
      observer.cb([textRecord]);
      const textTriggers = rafCalls;
      rafCalls = 0;
      observer.cb([rowRecord]);
      const rowTriggers = rafCalls;
      return { textTriggers, rowTriggers };
    });
    assert.ok(
      behaviors.some((item) => item.textTriggers === 0 && item.rowTriggers >= 1),
      "未分组重链按钮的回退观察器必须只对未分组行变更唤醒，不能对任意 DOM 变化每帧扫描"
    );
    dispose();
    assert.ok(bodyObservers.every((observer) => observer.disconnected === true), "卸载时必须断开本地回退观察器");
  });
});