// @ts-nocheck
/**
 * Client half of the features ported from dsh-session-menu:
 * - workspace context menu 「编辑项目…」 (multi-folder project editing + directory authorization),
 *   plus the per-folder shortcuts for extra source folders;
 * - 「未分组」relink button + dialog (moves stranded sessions into a project through the
 *   workspaceRegistry.moveSessionToWorkspace Remote);
 * - session hover card extras (working directory + last error row, fed by the host
 *   `sessionMenuStatus` projection);
 * - archived-row one-click delete button and the workspace-header bulk delete button;
 * - session menu items: copy working directory / reveal in file manager (through
 *   `remote.desktopFiles`), registered on the official `contextMenus` service.
 */
import * as react from "react";
import * as primitives from "@deepseek-ai/dsh-client-ui-primitives";
import { zh, en, STYLE } from "./session-manager-text.js";

const h = react.createElement;
const Fragment = react.Fragment;
/** Locale namespace of the ported session-menu strings. */
const NS = "session-manager";
const PKG = "dsh-session-manager";
/** Host Remote service key of SessionManagerService (wire namespace). */
const REMOTE_NS = "sessionManager";

// #region Shared state bound in install
let pluginCtx;
let clientHelpers = {};
let sessionsList;
let workspacesList;
let workspacesService;
let sessionManagerRemote;
let directoryPickerRemote;
let remoteGeneration = 0;
let hostPlatform = "";

/**
 * 复用归档客户端提供的共享 document.body 观察器（单一观察器 + 选择器过滤）。
 * 宿主提供的 helper 缺失或异常时返回 null，由调用方退回本地带过滤的观察器。
 */
function observeSharedBody(selector, onTouch) {
	if (typeof clientHelpers?.observeBodyMutations !== "function") return null;
	try {
		const handle = clientHelpers.observeBodyMutations(selector, onTouch);
		if (handle && typeof handle.disconnect === "function") return handle;
	} catch {}
	return null;
}

function getRemote() {
	if (sessionManagerRemote !== undefined) return sessionManagerRemote;
	try {
		const handle = pluginCtx?.get?.("remote.sessionManager") ?? pluginCtx?.remote?.[REMOTE_NS];
		if (handle !== undefined && handle !== null) sessionManagerRemote = handle;
	} catch {}
	return sessionManagerRemote;
}

function useSessionRow(sessionId) {
	return react.useSyncExternalStore(
		(listener) => (sessionsList === undefined ? () => {} : sessionsList.subscribe(listener)),
		() => sessionsList?.getSnapshot?.()?.byId?.[sessionId],
		() => sessionsList?.getSnapshot?.()?.byId?.[sessionId]
	);
}

let archivedCache = new Set();
let archivedSource;
function archivedSnapshot() {
	if (workspacesList === undefined) return archivedCache;
	const snapshot = workspacesList.getSnapshot();
	if (snapshot === archivedSource) return archivedCache;
	archivedSource = snapshot;
	archivedCache = new Set(Array.isArray(snapshot?.archivedSessionIds) ? snapshot.archivedSessionIds : []);
	return archivedCache;
}

function useArchivedIds() {
	return react.useSyncExternalStore(
		(listener) => (workspacesList === undefined ? () => {} : workspacesList.subscribe(listener)),
		archivedSnapshot,
		archivedSnapshot
	);
}

// #region Hover error switch (plugin config `hoverError`)
let hoverErrorEnabled = true;
const hoverErrorListeners = new Set();
function setHoverErrorEnabled(next) {
	const value = next !== false;
	if (value === hoverErrorEnabled) return;
	hoverErrorEnabled = value;
	for (const listener of [...hoverErrorListeners]) {
		try { listener(); } catch {}
	}
}
function useHoverError() {
	return react.useSyncExternalStore(
		(listener) => {
			hoverErrorListeners.add(listener);
			return () => { hoverErrorListeners.delete(listener); };
		},
		() => hoverErrorEnabled,
		() => hoverErrorEnabled
	);
}
function attachHoverErrorConfig(ctx) {
	const settingsNamespace = "ui-workspace-session-manager";
	const disposers = [];
	const attachForm = (forms) => {
		if (!forms || typeof forms.get !== "function") return () => {};
		let form;
		try {
			form = forms.get(settingsNamespace);
		} catch {
			return () => {};
		}
		if (!form || typeof form.getSnapshot !== "function" || typeof form.subscribe !== "function") return () => {};
		const adopt = () => {
			try {
				const snap = form.getSnapshot();
				if (snap?.status === "ready" && snap.value) setHoverErrorEnabled(snap.value.hoverError);
			} catch {}
		};
		adopt();
		const off = form.subscribe(adopt);
		return () => { try { off?.(); } catch {} };
	};
	try {
		const direct = ctx.get?.("configForms");
		if (direct) disposers.push(attachForm(direct));
	} catch {}
	try {
		if (typeof ctx.inject === "function") {
			const handle = ctx.inject(["configForms"], (scoped) => attachForm(scoped?.configForms));
			if (handle && typeof handle.dispose === "function") disposers.push(() => { try { handle.dispose(); } catch {} });
		}
	} catch {}
	return () => {
		for (const dispose of disposers.reverse()) {
			try { dispose(); } catch {}
		}
	};
}
// #endregion

// #region Host platform
async function loadHostPlatform() {
	const remote = getRemote();
	if (hostPlatform !== "" || remote === undefined) return hostPlatform;
	try {
		if (typeof remote.hostPlatform === "function") {
			const result = await remote.hostPlatform();
			if (result?.ok === true && typeof result.value === "string") hostPlatform = result.value;
		}
	} catch {}
	return hostPlatform;
}

function useHostPlatform() {
	const [value, setValue] = react.useState(hostPlatform);
	react.useEffect(() => {
		if (value !== "") return undefined;
		let alive = true;
		void loadHostPlatform().then((result) => {
			if (alive && result !== "") setValue(result);
		});
		return () => { alive = false; };
	}, [value]);
	return value;
}
// #endregion

function text(key, params, t) {
	if (typeof t === "function") {
		const localized = t(key, params);
		if (typeof localized === "string" && localized !== "") return localized;
	}
	const fallback = zh[key] ?? key;
	if (params === undefined) return fallback;
	return fallback.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
}

// #region Remote result helpers
function readRemoteResult(result) {
	if (result === null || typeof result !== "object") return { ok: false, value: undefined, message: "" };
	if (result.ok !== true) {
		const message = result.error?.message;
		return { ok: false, value: undefined, message: typeof message === "string" ? message : "" };
	}
	return { ok: true, value: result.value, message: "" };
}

async function callHost(invoke) {
	let result;
	try {
		result = await invoke();
	} catch (error) {
		return { ok: false, value: undefined, message: error instanceof Error ? error.message : String(error) };
	}
	return readRemoteResult(result);
}

const REVEAL_LABEL_KEYS = { darwin: "menu.revealFinder", win32: "menu.revealExplorer" };

const HOST_FAILURE_KEYS = {
	"workspace-unavailable": "host.workspaceUnavailable",
	"workspace-create-failed": "host.workspaceCreateFailed",
	"relink-failed": "host.relinkFailed"
};

function businessFailure(value, t) {
	if (value === null || typeof value !== "object") return "";
	const key = typeof value.code === "string" ? HOST_FAILURE_KEYS[value.code] : undefined;
	if (key !== undefined) return text(key, undefined, t);
	return typeof value.error === "string" ? value.error : "";
}

/**
 * Reveal a path in the host file manager through the kernel's `desktopFiles` Remote. A failure is surfaced
 * through the shared toast so a refused path is not silently ignored.
 */
async function openPath(path, options) {
	const say = (key, params) => text(key, params, options?.t);
	const failed = (message) => {
		options?.notify?.(message === "" ? say("open.failed") : say("open.failedWith", { message }), "danger");
	};
	const desktopFiles = pluginCtx?.get?.("remote.desktopFiles");
	if (typeof desktopFiles?.open !== "function") {
		failed(say("open.unavailable"));
		return;
	}
	const call = await callHost(() => desktopFiles.open({ path, action: "reveal" }));
	if (!call.ok) {
		failed(call.message);
		return;
	}
	if (call.value?.opened !== true) failed("");
}
// #endregion

// #region Bulk delete dialog (header button + archived session menu item)
let deleteRequest = null;
const deleteListeners = new Set();
function subscribeDelete(listener) {
	deleteListeners.add(listener);
	return () => { deleteListeners.delete(listener); };
}
function readDeleteRequest() {
	return deleteRequest;
}
function openDeleteDialog(request) {
	deleteRequest = request;
	for (const listener of [...deleteListeners]) {
		try { listener(); } catch {}
	}
}
function closeDeleteDialog() {
	if (deleteRequest === null) return;
	deleteRequest = null;
	for (const listener of [...deleteListeners]) {
		try { listener(); } catch {}
	}
}

/** Bulk-delete confirmation for the archived sessions (single-session delete is the archive-manager overlay). */
function DeleteArchivedForm({ request, t }) {
	const [busy, setBusy] = react.useState(false);
	const [error, setError] = react.useState(null);
	const [partial, setPartial] = react.useState(null);
	const close = () => { if (!busy) closeDeleteDialog(); };
	const confirm = () => {
		if (busy) return;
		setBusy(true);
		setError(null);
		setPartial(null);
		void (async () => {
			try {
				const batch = await clientHelpers.deleteArchivedSessions({ scope: "all" });
				const deleted = Array.isArray(batch?.deletedSessionIds) ? batch.deletedSessionIds.length : 0;
				const failed = Array.isArray(batch?.failures) ? batch.failures.length : 0;
				if (deleted === 0 && failed > 0) throw new Error(String(batch.failures[0]?.message ?? t("delete.unavailable")));
				if (failed > 0) {
					setPartial({ done: deleted, failed });
					return;
				}
				closeDeleteDialog();
			} catch (reason) {
				setError(reason instanceof Error ? reason.message : String(reason));
			} finally {
				setBusy(false);
			}
		})();
	};
	return h(primitives.Modal, {
		open: true,
		onClose: close,
		closeLabel: t("close"),
		title: t("delete.archivedTitle"),
		description: t("delete.archivedDesc", { n: request.sessionIds.length }),
		footer: h(Fragment, null,
			h(primitives.Button, { variant: "outline", disabled: busy, onClick: close }, t("delete.cancel")),
			h(primitives.Button, { variant: "outline", disabled: busy, onClick: confirm },
				h("span", { className: "dsm-danger-label" }, t("delete.archivedConfirm")))),
		children: [
			busy && h("div", { className: "dsm-status-text", role: "status", key: "busy" }, t("delete.archivedPending")),
			partial !== null && h("div", { className: "dsm-status-text", role: "status", key: "partial" },
				t("delete.archivedPartial", { done: partial.done, failed: partial.failed })),
			error !== null && h("div", { className: "dsm-error-text", role: "alert", key: "error" }, t("delete.failedWith", { message: error }))
		]
	});
}

function DeleteArchivedDialog({ t }) {
	const request = react.useSyncExternalStore(subscribeDelete, readDeleteRequest, readDeleteRequest);
	if (request === null) return null;
	return h(DeleteArchivedForm, { key: request.seq ?? 1, request, t });
}
// #endregion

// #region Seats on the session row
/** Extra lines in the session hover card: working directory + last error (with a copy button). */
function SessionHoverInfo({ sessionId, t }) {
	const row = useSessionRow(sessionId);
	const hoverError = useHoverError();
	const status = hoverError ? row?.projectionValues?.sessionMenuStatus : undefined;
	const cwd = typeof row?.cwd === "string" && row.cwd !== "" ? row.cwd : undefined;
	const message = typeof status?.message === "string" && status.message !== "" ? status.message : undefined;
	const lines = [];
	if (cwd !== undefined) lines.push(h("div", {
		key: "cwd",
		className: "dsm-hover-status",
		title: cwd
	}, h(primitives.IconFolderOpenRegular, { size: 14 }), h("span", { className: "dsm-hover-path" }, cwd)));
	if (status?.phase === "error") lines.push(h(HoverErrorLine, {
		key: "error",
		message,
		t
	}));
	if (lines.length === 0) return null;
	return h("div", { className: "dsm-hover-lines" }, lines);
}

function HoverErrorLine({ message, t }) {
	const [copied, setCopied] = react.useState(false);
	react.useEffect(() => {
		if (!copied) return undefined;
		const timer = setTimeout(() => setCopied(false), 1500);
		return () => clearTimeout(timer);
	}, [copied]);
	const full = message === undefined ? t("status.error") : message;
	return h("div", { className: "dsm-hover-status" },
		h(primitives.StateDot, { state: "error" }),
		h("span", null, message === undefined ? t("status.error") : t("status.errorWith", { message })),
		h(primitives.Tooltip, {
			label: copied ? t("hover.copied") : t("hover.copyError"),
			side: "bottom",
			align: "end",
			delayMs: 300
		}, h("button", {
			type: "button",
			className: "dsm-icon-button dsm-hover-copy",
			"aria-label": t("hover.copyError"),
			onClick: (event) => {
				event.stopPropagation();
				void primitives.writeClipboard(full);
				setCopied(true);
			}
		}, h(primitives.IconCopyOutlineRegular, { size: 12 }))));
}

/** One-click delete button inside an archived session row; opens the shared delete confirmation. */
function SessionRowDeleteButton({ sessionId, displayTitle, t }) {
	const archived = useArchivedIds();
	if (!archived.has(sessionId)) return null;
	return h(primitives.Tooltip, {
		label: t("menu.delete"),
		side: "bottom",
		align: "end",
		delayMs: 500
	}, h("button", {
		type: "button",
		className: "dsm-icon-button",
		"data-tone": "danger",
		"aria-label": t("menu.delete"),
		onClick: (event) => {
			event.stopPropagation();
			clientHelpers.requestDelete({
				sessionId,
				title: typeof displayTitle === "string" && displayTitle !== "" ? displayTitle : sessionId
			});
		}
	}, h(primitives.IconTrashOutlineRegular, { size: 14 })));
}
// #endregion

// #region Bulk delete button in the workspace header row
const HEADER_ANCHOR = "[data-sidebar-workspace-header]";
const HEADER_BUTTON_ATTR = "data-session-manager-header";
const HEADER_MIN_WIDTH = 150;
const TRASH_ARTWORK = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" stroke-width="1">' +
	'<path d="M1.28149 3.88831H14.7187" stroke="currentColor"></path>' +
	'<path d="M5.41602 3.88833V2.47962C5.41602 2.29282 5.52492 2.11366 5.71876 1.98157C5.9126 1.84948 6.17551 1.77527 6.44964 1.77527H9.55053C9.82466 1.77527 10.0876 1.84948 10.2814 1.98157C10.4753 2.11366 10.5842 2.29282 10.5842 2.47962V3.88833" stroke="currentColor"></path>' +
	'<path d="M2.57349 3.88831L3.19366 13.2943C3.21937 13.5502 3.33952 13.7872 3.53065 13.9593C3.72178 14.1313 3.97016 14.2259 4.22729 14.2246H11.7728C12.0299 14.2259 12.2783 14.1313 12.4694 13.9593C12.6605 13.7872 12.7807 13.5502 12.8064 13.2943L13.4266 3.88831" stroke="currentColor"></path>' +
	'<path d="M6.44946 6.98926V11.1238" stroke="currentColor"></path>' +
	'<path d="M9.55054 6.98926V11.1238" stroke="currentColor"></path>' +
	'</svg>';

function archivedRowsOnly(archived) {
	if (archived.size === 0) return false;
	if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return false;
	let rows;
	try {
		rows = document.querySelectorAll('[data-row-key^="session:"]');
	} catch {
		return false;
	}
	if (rows.length === 0) return false;
	for (let index = 0; index < rows.length; index += 1) {
		const key = rows[index].getAttribute("data-row-key") ?? "";
		if (!archived.has(key.slice("session:".length))) return false;
	}
	return true;
}

function installHeaderButton(ctx) {
	if (typeof document === "undefined" || document.body === undefined || document.body === null) return () => {};
	const bound = typeof ctx.locale?.bind === "function" ? ctx.locale.bind(NS) : null;
	const labelOf = (count) => (bound === null ? `Delete archived (${count})` : bound("menu.deleteArchivedCount", { n: count }));
	const button = document.createElement("button");
	button.type = "button";
	button.className = "dsm-header-button";
	button.setAttribute("data-tone", "danger");
	button.setAttribute(HEADER_BUTTON_ATTR, "");
	button.innerHTML = TRASH_ARTWORK;
	button.addEventListener("click", (event) => {
		event.stopPropagation();
		openDeleteDialog({ sessionIds: [...archivedSnapshot()], seq: Date.now() });
	});
	const findHeaderAnchor = () => (typeof document.querySelector === "function" ? document.querySelector(HEADER_ANCHOR) : null);
	let anchorNode = null;
	const removeNode = (node) => { if (node !== null && node !== undefined && typeof node.remove === "function") node.remove(); };
	const sync = () => {
		const anchor = findHeaderAnchor();
		anchorNode = anchor;
		if (anchor === null) {
			removeNode(button);
			return;
		}
		if (button.parentNode !== anchor && typeof anchor.appendChild === "function") anchor.appendChild(button);
		const archived = archivedSnapshot();
		const show = archived.size > 0 && anchor.clientWidth >= HEADER_MIN_WIDTH && archivedRowsOnly(archived);
		button.style.display = show ? "" : "none";
		if (show) {
			const label = labelOf(archived.size);
			button.title = label;
			button.setAttribute("aria-label", label);
		}
	};
	const relevant = (records) => {
		for (let index = 0; index < records.length; index += 1) {
			const record = records[index];
			if (record.target === button || (typeof button.contains === "function" && button.contains(record.target))) continue;
			if (button.parentNode === null || anchorNode === null) return true;
			const nodes = [...(record.addedNodes ?? []), ...(record.removedNodes ?? [])];
			for (const node of nodes) {
				if (node === button || node.nodeType !== 1) continue;
				if (node === anchorNode) return true;
				if (typeof node.querySelector !== "function") continue;
				if (typeof node.contains === "function" && node.contains(anchorNode)) return true;
				if (node.querySelector("[data-row-key]") !== null) return true;
			}
		}
		return false;
	};
	let frame = 0;
	const schedule = () => {
		if (typeof requestAnimationFrame !== "function") {
			sync();
			return;
		}
		if (frame !== 0) return;
		frame = requestAnimationFrame(() => {
			frame = 0;
			sync();
		});
	};
	const sharedObserver = observeSharedBody("[data-sidebar-workspace-header], [data-row-key]", schedule);
	const observer = sharedObserver === null && typeof MutationObserver === "function" ? new MutationObserver((records) => {
		if (relevant(records)) schedule();
	}) : null;
	if (observer !== null) observer.observe(document.body, { childList: true, subtree: true });
	if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("resize", schedule);
	const unsubscribe = workspacesList !== undefined && typeof workspacesList.subscribe === "function" ? workspacesList.subscribe(schedule) : null;
	sync();
	return () => {
		if (observer !== null) observer.disconnect();
		sharedObserver?.disconnect();
		if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("resize", schedule);
		if (typeof unsubscribe === "function") unsubscribe();
		if (frame !== 0 && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
		removeNode(button);
	};
}
// #endregion

// #region Session menu: copy working directory / reveal
function revealLabelKey(platform) {
	return REVEAL_LABEL_KEYS[platform] ?? "menu.reveal";
}

/** Read the optional `contextMenus` service through `ctx.get` so the client plugin need not declare it in `inject`. */
function contextMenuService(ctx) {
	if (ctx === null || ctx === undefined) return undefined;
	try {
		return ctx.get?.("contextMenus");
	} catch {
		return undefined;
	}
}

/**
 * Contribute 「复制工作目录」「在访达/资源管理器中显示」and (for archived rows)「删除所有已归档会话」to the
 * official session context menu (target 'session'). The path items read the session row's cwd from the
 * sessions list snapshot; the bulk delete item mirrors the workspace-header button.
 */
function installSessionPathMenu(ctx) {
	const contextMenus = contextMenuService(ctx);
	if (!contextMenus || typeof contextMenus.register !== "function") return () => {};
	const unregister = contextMenus.register({
		id: "session-manager.session-path",
		target: "session",
		order: 490,
		observe: () => [ctx.sessions.list, ctx.workspaces.list, ctx.locale],
		resolve: ({ sessionId }) => {
			const row = ctx.sessions.list?.getSnapshot?.()?.byId?.[sessionId];
			const cwd = typeof row?.cwd === "string" && row.cwd !== "" ? row.cwd : undefined;
			const t = ctx.locale.bind(NS);
			const items = [];
			if (cwd !== undefined) {
				const platform = hostPlatform;
				void loadHostPlatform();
				items.push({
					id: "copy-cwd",
					label: t("menu.copyPath"),
					icon: { key: "workspace.copy" },
					separatorBefore: true,
					run: () => { void primitives.writeClipboard(cwd); }
				});
				items.push({
					id: "reveal-cwd",
					label: t(revealLabelKey(platform)),
					icon: { key: "session-manager.reveal" },
					run: () => { void openPath(cwd, { t, notify: clientHelpers.showToast }); }
				});
			}
			const archived = archivedSnapshot();
			if (archived.has(sessionId) && archived.size > 0) {
				items.push({
					id: "delete-all-archived",
					label: t("menu.deleteArchived"),
					icon: { key: "workspace.delete" },
					danger: true,
					afterContent: true,
					run: () => { openDeleteDialog({ sessionIds: [...archivedSnapshot()], seq: Date.now() }); }
				});
			}
			return items;
		}
	});
	return () => { try { unregister?.(); } catch {} };
}
// #endregion

// #region Directory picker
async function pickDirectory(t) {
	const ctx = pluginCtx;
	if (directoryPickerRemote === undefined && ctx !== undefined) {
		try { directoryPickerRemote = ctx.get("remote.directoryPicker"); } catch {}
	}
	if (directoryPickerRemote === undefined || typeof directoryPickerRemote.pick !== "function") throw new Error(t("picker.unavailable"));
	const call = await callHost(() => directoryPickerRemote.pick());
	if (!call.ok) throw new Error(call.message === "" ? t("picker.unavailable") : call.message);
	const picked = call.value;
	return typeof picked === "string" && picked !== "" ? picked : undefined;
}
// #endregion

// #region Project menu
function workspaceViews() {
	const snapshot = workspacesList?.getSnapshot?.();
	const items = snapshot?.items;
	if (!Array.isArray(items)) return [];
	return items.filter((item) => item !== null && typeof item === "object" && typeof item.workspaceId === "string");
}

function findWorkspace(workspaceId) {
	return workspaceViews().find((item) => item.workspaceId === workspaceId);
}

let projectEditRequest = null;
const projectEditListeners = new Set();
function subscribeProjectEdit(listener) {
	projectEditListeners.add(listener);
	return () => { projectEditListeners.delete(listener); };
}
function readProjectEdit() {
	return projectEditRequest;
}
function publishProjectEdit() {
	for (const listener of [...projectEditListeners]) {
		try { listener(); } catch {}
	}
}
function updateProjectEdit(patch) {
	if (projectEditRequest === null) return;
	projectEditRequest = { ...projectEditRequest, ...patch };
	publishProjectEdit();
}

function openProjectEdit(seed, t) {
	const workspace = findWorkspace(seed.workspaceId);
	const path = workspace?.path ?? seed.path;
	const title = workspace?.title ?? seed.title;
	const request = {
		workspaceId: seed.workspaceId,
		id: {},
		name: title,
		title,
		paths: path ? [path] : [],
		primary: path,
		baselinePaths: [],
		tickets: [],
		access: "loading",
		canAdd: false,
		picking: false,
		remove: false,
		busy: false,
		error: null
	};
	projectEditRequest = request;
	publishProjectEdit();
	void loadProjectFolders(request, t);
}

async function loadProjectFolders(request, t) {
	const host = getRemote();
	if (typeof host?.projectDirectoryAccess !== "function") {
		updateProjectEdit({ access: "unsupported" });
		return;
	}
	const { ok, value } = await callHost(() => host.projectDirectoryAccess(request.workspaceId));
	if (projectEditRequest?.id !== request.id) return;
	if (ok && value?.ok === true && Array.isArray(value.paths) && typeof value.canAdd === "boolean") {
		const paths = value.paths.filter((path) => typeof path === "string" && path !== "");
		updateProjectEdit({
			access: "ready",
			canAdd: value.canAdd,
			baselinePaths: paths,
			paths: [...new Set([...request.paths, ...paths])]
		});
	} else if (ok && value?.code === "unsupported") {
		updateProjectEdit({ access: "unsupported" });
	} else {
		updateProjectEdit({ access: "failed", error: t("project.accessUnavailable") });
	}
}

function closeProjectEdit() {
	if (projectEditRequest === null) return;
	projectEditRequest = null;
	publishProjectEdit();
}

function projectErrorText(reason) {
	return reason instanceof Error ? reason.message : String(reason);
}

async function saveProjectEdit(t) {
	const request = projectEditRequest;
	if (request === null || request.busy || request.picking) return;
	if (request.access !== "ready" && request.access !== "unsupported") return;
	const name = request.name.trim();
	if (!request.remove && name === "") {
		updateProjectEdit({ error: t("project.nameRequired") });
		return;
	}
	if (!request.remove && !request.primary) return;
	updateProjectEdit({ busy: true, error: null });
	try {
		if (request.access === "unsupported") {
			if (workspacesService === undefined) throw new Error(t("project.unavailable"));
			if (request.remove) await workspacesService.delete(request.workspaceId);
			else if (name !== request.title) await workspacesService.rename(request.workspaceId, name);
		} else {
			const host = getRemote();
			if (typeof host?.saveProjectEdit !== "function") throw new Error(t("project.unavailable"));
			const { ok, value, message } = await callHost(() => host.saveProjectEdit(request.workspaceId, {
				name,
				primary: request.primary,
				paths: request.paths.filter((path) => path !== request.primary),
				baselinePaths: request.baselinePaths,
				tickets: request.tickets.filter((item) => request.paths.includes(item.path)).map((item) => item.ticket),
				remove: request.remove
			}));
			if (!ok || value?.ok !== true) throw new Error(message || value?.error || t("project.unavailable"));
		}
		if (projectEditRequest?.id === request.id) closeProjectEdit();
	} catch (reason) {
		if (projectEditRequest?.id === request.id) updateProjectEdit({ busy: false, error: projectErrorText(reason) });
	}
}

async function addProjectFolder(t) {
	const request = projectEditRequest;
	const host = getRemote();
	if (request === null || request.busy || request.picking || request.remove || !request.canAdd ||
		typeof host?.pickProjectDirectory !== "function") return;
	updateProjectEdit({ picking: true, error: null });
	const { ok, value, message } = await callHost(() => host.pickProjectDirectory(request.workspaceId));
	const current = projectEditRequest;
	if (current?.id !== request.id) return;
	if (!ok || value?.ok !== true || (value.path !== null && (typeof value.path !== "string" || typeof value.ticket !== "string"))) {
		updateProjectEdit({ picking: false, error: message || value?.error || t("project.accessUnavailable") });
		return;
	}
	if (value.path === null) {
		updateProjectEdit({ picking: false });
		return;
	}
	if (current.paths.includes(value.path)) {
		updateProjectEdit({ picking: false, error: t("project.folderDuplicate") });
		return;
	}
	updateProjectEdit({
		picking: false,
		paths: [...current.paths, value.path],
		primary: current.primary || value.path,
		tickets: [...current.tickets.filter((entry) => entry.path !== value.path), { path: value.path, ticket: value.ticket }]
	});
}

function ProjectFolderRow({ path, primary, busy, editable, t }) {
	const parts = path.split(/[\\/]/).filter(Boolean);
	const name = parts.at(-1) ?? path;
	return h("div", { className: "dsm-project-folder", "data-primary": primary ? "true" : undefined },
		h("span", { className: "dsm-project-folder-icon", "aria-hidden": "true" }, h(primitives.IconFolderOpenRegular, { size: 14 })),
		h("span", { className: "dsm-project-folder-text" }, h("span", { className: "dsm-project-folder-name", title: path }, name)),
		h("span", { className: "dsm-project-folder-actions" },
			primary ? h("span", { className: "dsm-project-badge" }, t("project.primary")) : h("button", {
				type: "button", className: "dsm-project-promote", disabled: busy,
				onClick: () => updateProjectEdit({ primary: path, error: null })
			}, t("project.setPrimary")),
			editable && h("button", {
				type: "button", className: "dsm-icon-button", disabled: busy,
				"aria-label": t("project.removeFolder"), title: t("project.removeFolder"),
				onClick: () => {
					const current = projectEditRequest;
					if (current === null) return;
					const paths = current.paths.filter((entry) => entry !== path);
					updateProjectEdit({ paths, primary: current.primary === path ? paths[0] ?? "" : current.primary, error: null });
				}
			}, h(primitives.IconCloseFillRegular, { size: 12 }))));
}

function ProjectEditForm({ request, t }) {
	const busy = request.busy || request.picking;
	const ready = request.access === "ready" || request.access === "unsupported";
	const editable = request.access === "ready";
	const canSave = ready && !busy && (request.remove || (request.name.trim() !== "" && Boolean(request.primary)));
	const close = () => { if (!request.busy) closeProjectEdit(); };
	const rows = request.paths.map((path) => h(ProjectFolderRow, {
		key: path, path, primary: path === request.primary, busy: busy || request.remove, editable, t
	}));
	rows.push(h("button", {
		key: "add", type: "button", className: "dsm-project-add",
		disabled: busy || request.remove || request.access === "loading" || !request.canAdd,
		title: t(request.canAdd ? "project.accessAddTitle" : "project.accessUnavailable"),
		onClick: () => void addProjectFolder(t)
	}, h(primitives.IconPlusOutlineRegular, { size: 14 }), h("span", null, t("project.accessAdd"))));
	return h(primitives.Modal, {
		open: true,
		onClose: close,
		closeLabel: t("close"),
		title: t("project.editTitle"),
		className: "dsm-project-modal",
		footer: h(Fragment, null,
			h(primitives.Button, {
				variant: "ghost", className: "dsm-project-remove-local", disabled: busy || !ready,
				"aria-pressed": request.remove,
				onClick: () => updateProjectEdit({ remove: !request.remove, error: null })
			}, t(request.remove ? "project.keepLocal" : "project.removeLocal")),
			h(primitives.Button, { variant: "ghost", disabled: request.busy, onClick: close }, t("project.cancel")),
			h(primitives.Button, { variant: "primary", disabled: !canSave, onClick: () => void saveProjectEdit(t) },
				t(request.busy ? "project.saving" : "project.save"))),
		children: [h("label", { className: "dsm-project-name-field", key: "name" },
			h("span", { className: "dsm-project-name-icon", "aria-hidden": "true" }, h(primitives.IconFolderOpenRegular, { size: 14 })),
			h("input", {
				className: "dsm-project-input", value: request.name, maxLength: 120, spellCheck: false,
				disabled: busy || request.remove, "aria-label": t("project.name"),
				onChange: (event) => updateProjectEdit({ name: event.target.value })
			})), h("div", { className: "dsm-project-field", key: "folders" },
			h("span", { className: "dsm-project-label" }, t("project.folders")),
			h("div", { className: "dsm-project-folder-list", "aria-busy": request.access === "loading" }, rows)),
			request.error !== null && h("div", {
				className: "dsm-error-text", role: "alert", key: "error"
			}, t("project.failedWith", { message: request.error }))]
	});
}

function ProjectEditDialog({ t }) {
	const request = react.useSyncExternalStore(subscribeProjectEdit, readProjectEdit, readProjectEdit);
	if (request === null) return null;
	return h(ProjectEditForm, { key: request.workspaceId, request, t });
}

/** Contribute 「编辑项目…」to the official workspace context menu. */
function installWorkspaceMenu(ctx) {
	const contextMenus = contextMenuService(ctx);
	if (typeof contextMenus?.register !== "function") return () => {};
	const unregister = contextMenus.register({
		id: "session-manager.workspace.edit",
		target: "workspace",
		order: 110,
		resolve: ({ workspaceId, path, displayTitle }) => [{
			id: "edit",
			label: ctx.locale.bind(NS)("project.edit"),
			icon: { key: "session-manager.edit" },
			run: () => openProjectEdit({
				workspaceId,
				path: typeof path === "string" ? path : "",
				title: typeof displayTitle === "string" ? displayTitle : ""
			}, ctx.locale.bind(NS))
		}]
	});
	return () => {
		try { unregister?.(); } catch {}
		closeProjectEdit();
	};
}

/** Budget for the folder query inside the workspace menu resolution. */
const FOLDERS_RESOLVE_BUDGET_MS = 800;

function folderBaseName(path) {
	const parts = String(path).split(/[\\/]/).filter((part) => part !== "");
	if (parts.length === 0) return String(path);
	if (parts.length === 1 && /^[A-Za-z]:$/.test(parts[0])) return String(path);
	return parts[parts.length - 1];
}

function sourceFolderLabels(paths) {
	const parts = paths.map((path) => String(path).split(/[\\/]/).filter((part) => part !== ""));
	const names = paths.map((path) => folderBaseName(path));
	const nameCounts = new Map();
	for (const name of names) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
	const labels = paths.map((path, index) => {
		const name = names[index];
		if ((nameCounts.get(name) ?? 0) <= 1) return name;
		const pathParts = parts[index];
		return pathParts.length >= 2 ? `${pathParts[pathParts.length - 2]}/${name}` : String(path);
	});
	const labelCounts = new Map();
	for (const label of labels) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
	return labels.map((label, index) => ((labelCounts.get(label) ?? 0) > 1 ? String(paths[index]) : label));
}

async function revealSourceFolder(ctx, folder, t) {
	const desktopFiles = ctx.get("remote.desktopFiles");
	if (typeof desktopFiles?.open !== "function") {
		contextMenuService(ctx)?.notify?.(t("workspace.revealError"));
		return;
	}
	const call = await callHost(() => desktopFiles.open({ path: folder, action: "reveal" }));
	if (call.ok && call.value?.opened === true) return;
	const reason = call.ok ? "" : call.message;
	contextMenuService(ctx)?.notify?.(reason === "" ? t("workspace.revealError") : t("workspace.revealErrorWith", { message: reason }));
}

async function createProjectFromFolder(ctx, folder, t) {
	if (workspacesService === undefined) {
		contextMenuService(ctx)?.notify?.(t("workspace.createFailedWith", { message: t("project.unavailable") }));
		return;
	}
	let view;
	try {
		view = await workspacesService.create({ path: folder });
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		contextMenuService(ctx)?.notify?.(reason === "" ? t("workspace.createFailed") : t("workspace.createFailedWith", { message: reason }));
		return;
	}
	const workspaceId = typeof view?.workspaceId === "string" ? view.workspaceId : "";
	const ui = ctx.get("uiWorkspace");
	if (workspaceId !== "" && typeof ui?.startSession === "function") {
		try {
			ui.startSession(workspaceId);
			return;
		} catch {}
	}
	const title = typeof view?.title === "string" && view.title !== "" ? view.title : folderBaseName(folder);
	contextMenuService(ctx)?.notify?.(t("workspace.projectCreated", { name: title }), true);
}

/** Source-folder shortcuts for multi-folder projects: reveal a folder / turn it into its own project. */
function installWorkspaceFolders(ctx) {
	const contextMenus = contextMenuService(ctx);
	if (typeof contextMenus?.register !== "function") return () => {};
	const unregister = contextMenus.register({
		id: "session-manager.workspace.folders",
		target: "workspace",
		order: 120,
		observe: () => [ctx.locale, workspacesList].filter((source) => source !== undefined && source !== null),
		resolve: async ({ workspaceId, path }, signal) => {
			const host = getRemote();
			if (typeof host?.projectDirectoryAccess !== "function") return [];
			let timer;
			const timeout = new Promise((resolve) => {
				timer = setTimeout(() => resolve({ ok: false, value: undefined, message: "" }), FOLDERS_RESOLVE_BUDGET_MS);
			});
			const call = await Promise.race([callHost(() => host.projectDirectoryAccess(workspaceId)), timeout]);
			clearTimeout(timer);
			signal?.throwIfAborted?.();
			if (!call.ok || call.value?.ok !== true || !Array.isArray(call.value.paths)) return [];
			const primary = typeof path === "string" ? path : "";
			const folders = [...new Set(call.value.paths.filter((folder) => typeof folder === "string" && folder !== "" && folder !== primary))];
			if (folders.length === 0) return [];
			const t = ctx.locale.bind(NS);
			const labels = sourceFolderLabels(folders);
			const items = [{
				id: "folders",
				label: t("workspace.folders", { n: folders.length }),
				icon: { key: "session-manager.folders" },
				children: folders.map((folder, index) => ({
					id: `folder-${index}`,
					label: labels[index],
					failureLabel: t("workspace.revealError"),
					run: () => revealSourceFolder(ctx, folder, t)
				}))
			}];
			const known = new Set();
			for (const workspace of workspaceViews()) {
				if (typeof workspace.path === "string" && workspace.path !== "") known.add(workspace.path);
			}
			const candidates = folders.map((folder, index) => ({ folder, index })).filter((entry) => !known.has(entry.folder));
			if (candidates.length > 0) {
				items.push({
					id: "new-project",
					label: t("workspace.newProject"),
					icon: { key: "session-manager.newProject" },
					children: candidates.map(({ folder, index }) => ({
						id: `new-project-${index}`,
						label: labels[index],
						failureLabel: t("workspace.createFailed"),
						run: () => createProjectFromFolder(ctx, folder, t)
					}))
				});
			}
			return items;
		}
	});
	return () => { try { unregister?.(); } catch {} };
}
// #endregion

// #region Relink ungrouped sessions
const RELINK_BUTTON_CLASS = "dsm-relink-button";
const UNGROUPED_ROW_SELECTOR = '[data-row-key="workspace:"]';
const WORKSPACE_ACTIONS_SELECTOR = '[class*="rowActions"]';

function orphanSessions() {
	const snapshot = sessionsList?.getSnapshot?.();
	const byId = snapshot?.byId;
	if (byId === null || byId === undefined || typeof byId !== "object") return [];
	const accounted = new Set();
	for (const workspace of workspaceViews()) {
		for (const id of Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []) accounted.add(id);
	}
	const archived = archivedSnapshot();
	const rows = [];
	for (const [id, row] of Object.entries(byId)) {
		if (accounted.has(id) || archived.has(id)) continue;
		if (row === null || typeof row !== "object") continue;
		if (row.origin === "subagent") continue;
		if (row.blank === true) continue;
		rows.push({
			id,
			title: typeof row.title === "string" ? row.title : "",
			cwd: typeof row.cwd === "string" ? row.cwd : ""
		});
	}
	return rows;
}

function defaultRelinkTarget(sessions) {
	const folders = new Set(sessions.map((entry) => entry.cwd).filter((cwd) => cwd !== ""));
	if (folders.size !== 1) return "";
	const [folder] = [...folders];
	const match = workspaceViews().find((workspace) => typeof workspace.path === "string" && workspace.path === folder);
	return match === undefined ? "" : match.path;
}

const RELINK_ALL_SOURCES = "__all";

function relinkSources(sessions) {
	const counts = new Map();
	for (const entry of sessions) counts.set(entry.cwd, (counts.get(entry.cwd) ?? 0) + 1);
	return [...counts.entries()].map(([cwd, count]) => ({ cwd, count })).sort((left, right) => right.count - left.count);
}

function defaultRelinkSource(sources) {
	const known = new Set();
	for (const workspace of workspaceViews()) if (typeof workspace.path === "string" && workspace.path !== "") known.add(workspace.path);
	const stale = sources.find((entry) => !known.has(entry.cwd));
	return stale === undefined ? RELINK_ALL_SOURCES : stale.cwd;
}

let relinkRequest = null;
let relinkSeq = 0;
const relinkListeners = new Set();
function publishRelink() {
	for (const listener of [...relinkListeners]) {
		try { listener(); } catch {}
	}
}
function subscribeRelink(listener) {
	relinkListeners.add(listener);
	return () => { relinkListeners.delete(listener); };
}
function readRelink() {
	return relinkRequest;
}
function openRelinkDialog() {
	const sessions = orphanSessions();
	const sources = relinkSources(sessions);
	relinkSeq += 1;
	relinkRequest = {
		seq: relinkSeq,
		sessions,
		sources,
		source: defaultRelinkSource(sources),
		target: defaultRelinkTarget(sessions),
		busy: false,
		error: null
	};
	publishRelink();
}
function relinkChosen(request) {
	if (request.source === RELINK_ALL_SOURCES) return request.sessions;
	return request.sessions.filter((entry) => entry.cwd === request.source);
}
function closeRelinkDialog() {
	if (relinkRequest === null) return;
	relinkRequest = null;
	publishRelink();
}
function updateRelink(patch) {
	if (relinkRequest === null) return;
	relinkRequest = { ...relinkRequest, ...patch };
	publishRelink();
}

async function chooseRelinkFolder(t) {
	if (relinkRequest === null || relinkRequest.busy) return;
	try {
		const picked = await pickDirectory(t);
		if (typeof picked === "string" && picked !== "") updateRelink({ target: picked, error: null });
	} catch (error) {
		updateRelink({ error: t("project.failedWith", { message: error instanceof Error ? error.message : String(error) }) });
	}
}

/**
 * Run the relink through the workspaceRegistry.moveSessionToWorkspace Remote (the archive-manager host
 * overlay moves the session directory, rewrites its header and detaches it from every source workspace).
 * The chosen target folder becomes a workspace first when it is not registered yet.
 */
async function saveRelink(t) {
	const request = relinkRequest;
	if (request === null || request.busy) return;
	const targetPath = request.target.trim();
	if (targetPath === "") {
		updateRelink({ error: t("relink.noTarget") });
		return;
	}
	const chosen = relinkChosen(request);
	if (chosen.length === 0) {
		updateRelink({ busy: false, error: t("relink.empty") });
		return;
	}
	updateRelink({ busy: true, error: null });
	const registry = pluginCtx?.get?.("remote.workspaceRegistry");
	if (registry === undefined || typeof registry.moveSessionToWorkspace !== "function") {
		updateRelink({ busy: false, error: t("relink.unavailable") });
		return;
	}
	const ctx = pluginCtx;
	try {
		let workspace = workspaceViews().find((item) => typeof item.path === "string" && item.path === targetPath);
		if (workspace === undefined) {
			if (workspacesService === undefined || typeof workspacesService.create !== "function") {
				updateRelink({ busy: false, error: t("host.workspaceUnavailable") });
				return;
			}
			workspace = await workspacesService.create({ path: targetPath });
		}
		const targetWorkspaceId = typeof workspace?.workspaceId === "string" ? workspace.workspaceId : "";
		if (targetWorkspaceId === "") {
			updateRelink({ busy: false, error: t("host.workspaceCreateFailed") });
			return;
		}
		let linked = 0;
		let failed = 0;
		for (const entry of chosen) {
			const call = await callHost(() => registry.moveSessionToWorkspace({ sessionId: entry.id, targetWorkspaceId }));
			if (call.ok && call.value?.ok === true) linked += 1;
			else failed += 1;
		}
		closeRelinkDialog();
		const say = (key, params) => text(key, params, t);
		const message = failed > 0 ? `${say("relink.done", { linked })} · ${say("relink.failed", { failed })}` : say("relink.done", { linked });
		clientHelpers.showToast?.(message, failed > 0 ? "danger" : "success");
	} catch (error) {
		updateRelink({ busy: false, error: t("project.failedWith", { message: error instanceof Error ? error.message : String(error) }) });
	}
}

function RelinkSessionRow({ entry, t }) {
	const label = entry.title !== "" ? entry.title : t("relink.untitled");
	return h("div", { className: "dsm-relink-row" }, h("span", { className: "dsm-relink-title" }, label), h("span", {
		className: "dsm-relink-path"
	}, entry.cwd !== "" ? entry.cwd : t("relink.noFolder")));
}

function RelinkForm({ request, t }) {
	const workspaces = workspaceViews();
	const target = request.target;
	const known = workspaces.some((workspace) => workspace.path === target);
	const options = workspaces.map((workspace) => h("option", {
		key: workspace.workspaceId,
		value: typeof workspace.path === "string" ? workspace.path : ""
	}, `${typeof workspace.title === "string" ? workspace.title : ""} — ${typeof workspace.path === "string" ? workspace.path : ""}`));
	const chosen = relinkChosen(request);
	const sources = request.sources ?? [];
	const list = chosen.length === 0
		? [h("div", { className: "dsm-relink-empty", key: "empty" }, t("relink.empty"))]
		: chosen.map((entry) => h(RelinkSessionRow, { key: entry.id, entry, t }));
	return h(primitives.Modal, {
		open: true,
		onClose: closeRelinkDialog,
		closeLabel: t("close"),
		title: t("relink.title"),
		description: t("relink.desc"),
		className: "dsm-relink-modal",
		footer: h(Fragment, null, h(primitives.Button, {
			variant: "outline",
			disabled: request.busy,
			onClick: closeRelinkDialog
		}, t("project.cancel")), h(primitives.Button, {
			variant: "outline",
			disabled: request.busy || chosen.length === 0 || target === "",
			onClick: () => { void saveRelink(t); }
		}, request.busy ? t("relink.busy") : t("relink.confirmCount", { n: chosen.length }))),
		children: [
			h("div", { className: "dsm-project-field", key: "source" }, h("span", { className: "dsm-project-label" }, t("relink.source")), h("select", {
				className: "dsm-project-input",
				value: request.source,
				disabled: request.busy,
				"aria-label": t("relink.source"),
				onChange: (event) => {
					const value = event.target.value;
					const match = workspaces.find((workspace) => workspace.path === value);
					updateRelink(match === undefined ? { source: value } : { source: value, target: value });
				}
			}, [h("option", { key: "__all", value: RELINK_ALL_SOURCES }, t("relink.allSources", { n: request.sessions.length })), ...sources.map((entry) => h("option", {
				key: entry.cwd === "" ? "__none" : entry.cwd,
				value: entry.cwd
			}, `${entry.cwd !== "" ? entry.cwd : t("relink.noFolder")} · ${entry.count}`))])),
			h("div", { className: "dsm-project-field", key: "list" }, h("span", { className: "dsm-project-label" }, t("relink.listTitle")), h("div", {
				className: "dsm-relink-list"
			}, list)),
			h("div", { className: "dsm-project-field", key: "target" }, h("span", { className: "dsm-project-label" }, t("relink.target")), h("select", {
				className: "dsm-project-input",
				value: known ? target : "",
				disabled: request.busy,
				"aria-label": t("relink.target"),
				onChange: (event) => updateRelink({ target: event.target.value })
			}, [h("option", { key: "", value: "" }, t("relink.choose")), ...options, known || target === "" ? null : h("option", {
				key: "__picked",
				value: target
			}, target)]), h("div", { className: "dsm-project-folder-path" }, target !== "" ? target : t("relink.noTargetPath")), h("button", {
				type: "button",
				className: "dsm-project-link",
				disabled: request.busy,
				onClick: () => { void chooseRelinkFolder(t); }
			}, t("relink.otherFolder"))),
			request.error === null ? null : h("div", { className: "dsm-error-text", role: "alert", key: "error" }, request.error)
		]
	});
}

function RelinkDialog({ t }) {
	const request = react.useSyncExternalStore(subscribeRelink, readRelink, readRelink);
	if (request === null) return null;
	return h(RelinkForm, { key: request.seq, request, t });
}

/** Put a relink button on the 「未分组」header row while stranded sessions exist. */
function installRelinkButton(ctx) {
	const body = typeof document === "undefined" ? null : document?.body ?? null;
	if (body === null || typeof body.addEventListener !== "function") return () => {};
	const t = typeof ctx?.locale?.bind === "function" ? ctx.locale.bind(NS) : (key) => zh[key] ?? key;

	const onClick = (event) => {
		const target = event?.target;
		if (target === null || target === undefined || typeof target !== "object") return;
		const element = typeof target.closest === "function" ? target : target.parentElement;
		if (element === null || element === undefined || typeof element.closest !== "function") return;
		if (element.closest(`.${RELINK_BUTTON_CLASS}`) === null) return;
		if (typeof event.preventDefault === "function") event.preventDefault();
		if (typeof event.stopPropagation === "function") event.stopPropagation();
		openRelinkDialog();
	};

	const createButton = () => {
		const button = document.createElement("button");
		button.type = "button";
		button.className = `dsm-icon-button ${RELINK_BUTTON_CLASS}`;
		button.title = t("relink.button");
		if (typeof button.setAttribute === "function") button.setAttribute("aria-label", t("relink.button"));
		button.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 9.5L9.5 6.5"/><path d="M8.5 4.5L10 3A2.83 2.83 0 0 1 14 7L12.5 8.5"/><path d="M7.5 11.5L6 13A2.83 2.83 0 0 1 2 9L3.5 7.5"/></svg>';
		return button;
	};

	const sync = () => {
		const row = typeof document.querySelector === "function" ? document.querySelector(UNGROUPED_ROW_SELECTOR) : null;
		const wanted = orphanSessions().length > 0;
		const buttons = typeof document.querySelectorAll === "function" ? document.querySelectorAll(`.${RELINK_BUTTON_CLASS}`) : [];
		for (const button of buttons) {
			if (button === null || typeof button !== "object") continue;
			const inside = row !== null && typeof row.contains === "function" && row.contains(button);
			if (inside && wanted) continue;
			if (typeof button.remove === "function") button.remove();
		}
		if (!wanted || row === null || typeof row !== "object") return;
		const existing = typeof row.querySelector === "function" ? row.querySelector(`.${RELINK_BUTTON_CLASS}`) : null;
		if (existing !== null) return;
		if (typeof document.createElement !== "function") return;
		const actions = typeof row.querySelector === "function" ? row.querySelector(WORKSPACE_ACTIONS_SELECTOR) : null;
		const holder = actions !== null && typeof actions.appendChild === "function" ? actions : row;
		const button = createButton();
		if (typeof holder.insertBefore === "function" && holder.firstChild !== null && holder.firstChild !== undefined) holder.insertBefore(button, holder.firstChild);
		else if (typeof holder.appendChild === "function") holder.appendChild(button);
	};

	let frame = 0;
	const schedule = () => {
		if (frame !== 0) return;
		if (typeof requestAnimationFrame !== "function") {
			sync();
			return;
		}
		frame = requestAnimationFrame(() => {
			frame = 0;
			sync();
		});
	};

	/** 本地回退过滤器：只在「未分组」行（或其容器）增删时唤醒，不再因为页面任意 DOM 变化每帧全量扫描。 */
	const touchesUngroupedRow = (records) => {
		for (const record of records ?? []) {
			const nodes = [...(record.addedNodes ?? []), ...(record.removedNodes ?? [])];
			for (const node of nodes) {
				if (!node || node.nodeType !== 1) continue;
				if (typeof node.matches === "function" && node.matches(UNGROUPED_ROW_SELECTOR)) return true;
				if (typeof node.closest === "function" && node.closest(UNGROUPED_ROW_SELECTOR) !== null) return true;
				if (typeof node.querySelector === "function" && node.querySelector(UNGROUPED_ROW_SELECTOR) !== null) return true;
			}
			const target = record.target;
			if (target && target.nodeType === 1) {
				if (typeof target.matches === "function" && target.matches(UNGROUPED_ROW_SELECTOR)) return true;
				if (typeof target.closest === "function" && target.closest(UNGROUPED_ROW_SELECTOR) !== null) return true;
			}
		}
		return false;
	};

	body.addEventListener("click", onClick, true);
	const sharedObserver = observeSharedBody(UNGROUPED_ROW_SELECTOR, schedule);
	const observer = sharedObserver === null && typeof MutationObserver === "function"
		? new MutationObserver((records) => { if (touchesUngroupedRow(records)) schedule(); })
		: null;
	if (observer !== null) observer.observe(body, { childList: true, subtree: true });
	const unsubscribes = [];
	if (sessionsList !== undefined && typeof sessionsList.subscribe === "function") unsubscribes.push(sessionsList.subscribe(schedule));
	if (workspacesList !== undefined && typeof workspacesList.subscribe === "function") unsubscribes.push(workspacesList.subscribe(schedule));
	if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("resize", schedule);
	sync();
	return () => {
		if (typeof body.removeEventListener === "function") body.removeEventListener("click", onClick, true);
		if (observer !== null) observer.disconnect();
		sharedObserver?.disconnect();
		for (const unsubscribe of unsubscribes) unsubscribe();
		if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("resize", schedule);
		if (frame !== 0 && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
		closeRelinkDialog();
		const buttons = typeof document.querySelectorAll === "function" ? document.querySelectorAll(`.${RELINK_BUTTON_CLASS}`) : [];
		for (const button of buttons) if (button !== null && typeof button.remove === "function") button.remove();
	};
}
// #endregion

// #region Host Remote contribution
function strictCodec(typeSymbol) {
	const schema = { parse: (value) => value };
	return { mode: "strict", typeSymbol, create: () => schema, schema };
}

function accessDescriptor(method, names) {
	const id = `${PKG}#${REMOTE_NS}/${method}`;
	return {
		id,
		service: REMOTE_NS,
		namespace: REMOTE_NS,
		method,
		invocation: { kind: "direct" },
		parameters: names.map((name) => ({ name, wire: name, source: "json", codec: strictCodec(`${id}:param:${name}`) })),
		result: strictCodec(`${id}:result`)
	};
}

const SESSION_MANAGER_REMOTE = {
	// Distinct registry key: the archive contribution already owns package "dsh-session-manager".
	package: `${PKG}-session-menu`,
	descriptors: [
		accessDescriptor("hostPlatform", []),
		accessDescriptor("projectDirectoryAccess", ["workspaceId"]),
		accessDescriptor("pickProjectDirectory", ["workspaceId"]),
		accessDescriptor("saveProjectEdit", ["workspaceId", "edit"])
	]
};

async function mountRemote(ctx) {
	const generation = ++remoteGeneration;
	const remote = ctx.get("remote");
	if (remote === undefined || typeof remote.$mount !== "function") return;
	try {
		await remote.$mount(SESSION_MANAGER_REMOTE);
	} catch (error) {
		ctx.logger?.warn?.(`${PKG}: remote mount failed: ${String(error)}`);
	}
	if (generation !== remoteGeneration) return;
	try {
		sessionManagerRemote = ctx.get(`remote.${REMOTE_NS}`);
		directoryPickerRemote = ctx.get("remote.directoryPicker");
	} catch {}
}
// #endregion

/**
 * Install every client-side contribution ported from dsh-session-menu. Called from the archive-manager
 * client's `applyWorkspaceBrowser` once the lists and context helpers are wired up.
 */
export function installSessionManagerClient(ctx, helpers) {
	if (ctx === null || typeof ctx !== "object") return;
	pluginCtx = ctx;
	clientHelpers = helpers ?? {};
	ctx.effect(() => {
		if (typeof document === "undefined") return () => {};
		const style = document.createElement("style");
		style.textContent = STYLE;
		const head = document.head ?? document.documentElement;
		if (head && typeof head.appendChild === "function") head.appendChild(style);
		return () => { if (typeof style.remove === "function") style.remove(); };
	}, `${PKG}: style`);
	ctx.effect(() => ctx.locale.register(NS, { zh, en }), `${PKG}: dictionaries`);
	ctx.effect(() => {
		sessionsList = ctx.get("sessions")?.list ?? ctx.sessions?.list;
		workspacesList = ctx.get("workspaces")?.list ?? ctx.workspaces?.list;
		workspacesService = ctx.get("workspaces") ?? ctx?.workspaces;
		if (typeof sessionsList?.subscribe !== "function" || typeof sessionsList?.getSnapshot !== "function") sessionsList = undefined;
		if (typeof workspacesList?.subscribe !== "function" || typeof workspacesList?.getSnapshot !== "function") workspacesList = undefined;
	}, `${PKG}: lists`);
	ctx.effect(() => {
		void mountRemote(ctx).then(() => loadHostPlatform());
		return () => {
			remoteGeneration += 1;
			sessionManagerRemote = undefined;
			directoryPickerRemote = undefined;
			hostPlatform = "";
		};
	}, `${PKG}: remote`);
	ctx.effect(() => attachHoverErrorConfig(ctx), `${PKG}: hover error config`);

	const registerOverlay = (id, order, component) => {
		try {
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id,
				order,
				locale: NS,
				inject: () => ({ t: ctx.locale.bind(NS) })
			}, component));
		} catch (error) {
			console.warn(`${PKG}: overlay ${id} failed`, error);
		}
	};
	registerOverlay("session-manager-bulk-delete", 60, DeleteArchivedDialog);
	registerOverlay("session-manager-project-edit", 66, ProjectEditDialog);
	registerOverlay("session-manager-relink", 68, RelinkDialog);

	try {
		ctx.slots.inject("contextMenu.icon", function* () {
			yield ctx.slots.register({ name: "contextMenu.icon", key: "session-manager.edit" }, primitives.IconEditOutlineRegular);
			yield ctx.slots.register({ name: "contextMenu.icon", key: "session-manager.folders" }, primitives.IconFolderOpenRegular);
			yield ctx.slots.register({ name: "contextMenu.icon", key: "session-manager.newProject" }, primitives.IconPlusOutlineRegular);
			yield ctx.slots.register({ name: "contextMenu.icon", key: "session-manager.reveal" }, primitives.IconBrowseOutlineRegular);
		});
	} catch {}

	const installContextMenus = (scope) => {
		const disposers = [
			installWorkspaceMenu(scope),
			installWorkspaceFolders(scope),
			installSessionPathMenu(scope)
		];
		return () => {
			for (const dispose of disposers) {
				try { if (typeof dispose === "function") dispose(); } catch {}
			}
		};
	};
	if (typeof ctx.inject === "function") {
		// contextMenus 可能晚于本插件激活：用 inject 等它就绪，避免一次性 ctx.get 拿到 undefined。
		ctx.inject(["contextMenus"], installContextMenus);
	} else {
		ctx.effect(() => installContextMenus(ctx), `${PKG}: context menus`);
	}
	ctx.effect(() => installHeaderButton(ctx), `${PKG}: header button`);
	ctx.effect(() => installRelinkButton(ctx), `${PKG}: relink button`);

	try {
		ctx.slots.inject("sidebar.workspaces.session.row.action", () => ctx.slots.register({
			name: "sidebar.workspaces.session.row.action",
			id: "session-manager-row-delete",
			order: 300,
			locale: NS,
			inject: () => ({ t: ctx.locale.bind(NS) })
		}, SessionRowDeleteButton));
	} catch (error) {
		console.warn(`${PKG}: row action slot failed`, error);
	}

	try {
		ctx.slots.inject("sidebar.session.row.hover", () => ctx.slots.register({
			name: "sidebar.session.row.hover",
			id: "session-manager-hover-info",
			order: 20,
			locale: NS,
			inject: () => ({ t: ctx.locale.bind(NS) })
		}, SessionHoverInfo));
	} catch (error) {
		console.warn(`${PKG}: hover slot failed`, error);
	}
}