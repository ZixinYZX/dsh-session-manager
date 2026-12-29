// @ts-nocheck
/**
 * Host half of the session-menu features ported from dsh-session-menu:
 * - the `sessionMenuStatus` session projection (last-turn outcome for the sidebar hover card);
 * - `SessionManagerService`: the `hostPlatform` Remote entry (namespace `sessionManager`).
 *
 * 多文件夹项目与目录授权已改由原生工作区环境（DSH 0.4.0+）承担，插件不再保存项目目录授权，
 * 也不再暴露编辑项目的 Remote。
 */
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";

const REMOTE_METHODS_KEY = "@deepseek-ai/dsh-typert-protocol/remote-methods";

/** The projection state for "this turn had no error". */
function idleStatus() {
  return { phase: "idle", message: "" };
}

/** Projection state schema: session-projection only uses `parse()` to validate cached and wire values, so no schema library is needed. */
const statusSchema = {
  parse(value) {
    if (value === null || typeof value !== "object") return idleStatus();
    return {
      phase: typeof value.phase === "string" && value.phase !== "" ? value.phase : "idle",
      message: typeof value.message === "string" ? value.message : ""
    };
  }
};

/**
 * Session menu status projection: `turn/start` resets it, `turn/end` records the outcome; the red dot lights
 * up only for `phase === "error"`, while `blocked` / `max-tokens` / `aborted` / `interrupted` / `forked` are
 * not errors (see DESIGN.md §4.4).
 */
const sessionMenuStatusProjection = {
  key: "sessionMenuStatus",
  stateVersion: 1,
  stateSchema: statusSchema,
  init: () => idleStatus(),
  apply(state, event) {
    if (event === null || typeof event !== "object") return state;
    if (event.type === "turn/start") return idleStatus();
    if (event.type !== "turn/end") return state;
    const reason = event.data?.reason;
    if (reason === null || typeof reason !== "object") return state;
    return {
      phase: typeof reason.kind === "string" && reason.kind !== "" ? reason.kind : "aborted",
      message: typeof reason.error?.message === "string" ? reason.error.message : ""
    };
  },
  wire: { viewSchema: statusSchema, view: (state) => state }
};

/**
 * Mark a prototype method as remote (equivalent to `@Remote("deleteSession")`, but without decorator syntax).
 * @param prototype - the service prototype.
 * @param method - the name of the method to expose.
 */
function markRemoteMethod(prototype, method) {
  const current = prototype[REMOTE_METHODS_KEY];
  const methods = current !== null && typeof current === "object" && Array.isArray(current.methods) ? current.methods : [];
  Object.defineProperty(prototype, REMOTE_METHODS_KEY, {
    configurable: true,
    value: Object.freeze({
      version: 1,
      methods: Object.freeze([
        ...methods.filter((entry) => entry?.method !== method),
        Object.freeze({ method, invocation: Object.freeze({ kind: "direct" }) })
      ])
    })
  });
}

class SessionManagerService extends TypertRemoteService {
  static inject = ["workspaceRegistry"];

  constructor(ctx) {
    super(ctx, "sessionManager");
  }

  /** `process.platform` of the host (darwin / win32 / linux): decides the "Reveal in Finder" wording. */
  hostPlatform() {
    return process.platform;
  }
}

markRemoteMethod(SessionManagerService.prototype, "hostPlatform");

export { SessionManagerService, sessionMenuStatusProjection };