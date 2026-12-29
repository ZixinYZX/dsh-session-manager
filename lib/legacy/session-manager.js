import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
const REMOTE_METHODS_KEY = "@deepseek-ai/dsh-typert-protocol/remote-methods";
function idleStatus() {
  return { phase: "idle", message: "" };
}
const statusSchema = {
  parse(value) {
    if (value === null || typeof value !== "object") return idleStatus();
    return {
      phase: typeof value.phase === "string" && value.phase !== "" ? value.phase : "idle",
      message: typeof value.message === "string" ? value.message : ""
    };
  }
};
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
export {
  SessionManagerService,
  sessionMenuStatusProjection
};
