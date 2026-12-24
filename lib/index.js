import z from "@deepseek-ai/schemastery";
import {
  DEFAULT_AUTO_ARCHIVE_IDLE_DAYS,
  DEFAULT_ENTRY_LOCATION,
  DEFAULT_FAVORITE_STAR_MODE,
  DEFAULT_HOVER_ERROR,
  DEFAULT_TRASH_RETENTION_DAYS,
  ENTRY_LOCATIONS,
  FAVORITE_STAR_MODES,
  MAX_IDLE_OR_RETENTION_DAYS
} from "./plugin-settings.js";
import { apply as installHost, inject as hostInject } from "./host-install.js";
const Config = z.object({
  entryLocation: z.union([...ENTRY_LOCATIONS]).default(DEFAULT_ENTRY_LOCATION).volatile(),
  sidebarFavoriteStar: z.union([...FAVORITE_STAR_MODES]).default(DEFAULT_FAVORITE_STAR_MODE).volatile(),
  hoverError: z.boolean().default(DEFAULT_HOVER_ERROR).volatile(),
  autoArchiveIdleDays: z.number().min(0).max(MAX_IDLE_OR_RETENTION_DAYS).step(1).default(DEFAULT_AUTO_ARCHIVE_IDLE_DAYS).volatile(),
  trashRetentionDays: z.number().min(0).max(MAX_IDLE_OR_RETENTION_DAYS).step(1).default(DEFAULT_TRASH_RETENTION_DAYS).volatile()
});
const inject = [...hostInject];
async function apply(ctx, config) {
  let disposeSettingsPolicy;
  if (typeof ctx.inject === "function") {
    const policyFiber = ctx.inject(["settings"], (child) => {
      child.effect(() => ctx.fiber ? child.settings.configure({ auto: false }, ctx.fiber) : () => {
      });
    });
    disposeSettingsPolicy = () => {
      try {
        policyFiber?.dispose?.();
      } catch {
      }
    };
  }
  let disposeHost;
  try {
    disposeHost = await installHost(ctx, { config });
  } catch (error) {
    disposeSettingsPolicy?.();
    throw error;
  }
  return async () => {
    try {
      disposeSettingsPolicy?.();
    } finally {
      await disposeHost();
    }
  };
}
export {
  Config,
  apply,
  inject
};
