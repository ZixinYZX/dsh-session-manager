import { bindArchiveManagerRemote, installArchiveWorkspace } from "./workspace.js";
import { installSessionLifecycle } from "./session-lifecycle.js";
import { sessionMenuStatusProjection, SessionManagerService } from "./legacy/session-manager.js";
import { installAutoMaintenance } from "./idle-auto-archive.js";
import { normalizeAutoArchiveIdleDays, normalizeTrashRetentionDays } from "./plugin-settings.js";
const inject = ["workspaceRegistry", "sessionPersistence", "typert", "sessionProjections"];
function readSettingValue(value) {
  if (value !== null && typeof value === "object" && typeof value.get === "function") {
    try {
      return value.get();
    } catch {
      return void 0;
    }
  }
  return value;
}
async function apply(ctx, options) {
  const registry = ctx.workspaceRegistry;
  const uninstallWorkspace = installArchiveWorkspace(registry);
  let unbindRemote = () => {
  };
  let uninstallLifecycle = () => {
  };
  let disposeMaintenance = () => {
  };
  const projections = ctx.get?.("sessionProjections");
  if (projections !== void 0 && typeof projections?.register === "function") {
    projections.register(sessionMenuStatusProjection);
  }
  if (typeof ctx.plugin === "function") {
    ctx.plugin(SessionManagerService);
  }
  if (typeof ctx.inject === "function") {
    ctx.inject(["agents"], (agentCtx) => {
      uninstallLifecycle = installSessionLifecycle(agentCtx);
      return () => {
        uninstallLifecycle();
      };
    });
  } else if (ctx.get?.("agents") || ctx.agents) {
    uninstallLifecycle = installSessionLifecycle(ctx);
  }
  const dispose = async () => {
    try {
      disposeMaintenance();
    } finally {
      try {
        unbindRemote();
      } finally {
        try {
          uninstallLifecycle();
        } finally {
          uninstallWorkspace();
        }
      }
    }
  };
  try {
    unbindRemote = bindArchiveManagerRemote(ctx);
    disposeMaintenance = installAutoMaintenance(registry, {
      readAutoArchiveIdleDays: () => normalizeAutoArchiveIdleDays(readSettingValue(options?.config?.autoArchiveIdleDays)),
      readTrashRetentionDays: () => normalizeTrashRetentionDays(readSettingValue(options?.config?.trashRetentionDays)),
      logger: ctx.logger
    });
  } catch (error) {
    await dispose();
    throw error;
  }
  return dispose;
}
export {
  apply,
  inject
};
