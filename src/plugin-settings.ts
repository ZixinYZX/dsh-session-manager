/**
 * 插件设置契约与纯归一化工具。
 *
 * 自接入 DSH 原生设置体系（`Config` + `ctx.settings` / `configForms`）起，
 * 插件不再读写独立的 `$DSH_HOME/archive-manager/settings.json`，
 * 仅在此模块保留跨宿主与浏览器端共用的枚举常量、类型及默认值规则。
 */

export const ARCHIVE_MANAGER_SETTINGS_NAMESPACE = "ui-workspace-session-manager";
export const ENTRY_LOCATION_FIELD = "entryLocation";
export const SIDEBAR_FAVORITE_STAR_FIELD = "sidebarFavoriteStar";
export const HOVER_ERROR_FIELD = "hoverError";
export const AUTO_ARCHIVE_IDLE_DAYS_FIELD = "autoArchiveIdleDays";
export const TRASH_RETENTION_DAYS_FIELD = "trashRetentionDays";
export const DEFAULT_HOVER_ERROR = true;
/** 闲置自动归档天数；0 表示关闭。 */
export const DEFAULT_AUTO_ARCHIVE_IDLE_DAYS = 0;
/** 回收站保留天数；0 表示永久保留不自动清理。 */
export const DEFAULT_TRASH_RETENTION_DAYS = 30;
export const MAX_IDLE_OR_RETENTION_DAYS = 36500;

export const ENTRY_LOCATIONS = ["both", "sidebar", "settings"] as const;
export type EntryLocation = (typeof ENTRY_LOCATIONS)[number];
export const DEFAULT_ENTRY_LOCATION: EntryLocation = "settings";

export const FAVORITE_STAR_MODES = ["all", "favorites", "none"] as const;
export type FavoriteStarMode = (typeof FAVORITE_STAR_MODES)[number];
export const DEFAULT_FAVORITE_STAR_MODE: FavoriteStarMode = "all";

export interface ArchiveManagerSettings {
  entryLocation: EntryLocation;
  sidebarFavoriteStar: FavoriteStarMode;
  hoverError?: boolean;
}

/** 归一化「悬浮卡显示上次报错」开关，仅布尔值生效，其余回退默认开启。 */
export function normalizeHoverError(value: unknown): boolean {
  return typeof value === "boolean" ? value : DEFAULT_HOVER_ERROR;
}

/** 归一化入口展示位置；无效值回退默认 `"settings"`。 */
export function normalizeEntryLocation(value: unknown): EntryLocation {
  if (value === "both" || value === "sidebar" || value === "settings") return value;
  return DEFAULT_ENTRY_LOCATION;
}

/** 归一化闲置自动归档天数，仅 0～36500 的整数生效，其余回退默认关闭。 */
export function normalizeAutoArchiveIdleDays(value: unknown): number {
  const numeric = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof numeric !== "number" || !Number.isInteger(numeric) || numeric < 0 || numeric > MAX_IDLE_OR_RETENTION_DAYS) {
    return DEFAULT_AUTO_ARCHIVE_IDLE_DAYS;
  }
  return numeric;
}

/** 归一化回收站保留天数，仅 0～36500 的整数生效，其余回退默认 30 天。 */
export function normalizeTrashRetentionDays(value: unknown): number {
  const numeric = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof numeric !== "number" || !Number.isInteger(numeric) || numeric < 0 || numeric > MAX_IDLE_OR_RETENTION_DAYS) {
    return DEFAULT_TRASH_RETENTION_DAYS;
  }
  return numeric;
}

/** 归一化侧栏收藏星标模式，兼容历史布尔值。 */
export function normalizeFavoriteStarMode(value: unknown): FavoriteStarMode {
  if (value === "all" || value === "favorites" || value === "none") return value;
  if (value === false) return "none";
  return DEFAULT_FAVORITE_STAR_MODE;
}

/** 将任意配置对象归一化为完整设置结构。 */
export function normalizeArchiveManagerSettings(value: unknown): ArchiveManagerSettings {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {
      entryLocation: DEFAULT_ENTRY_LOCATION,
      sidebarFavoriteStar: DEFAULT_FAVORITE_STAR_MODE,
    };
  }
  const item = value as Record<string, unknown>;
  const entryLocation =
    item.entryLocation === "both" || item.entryLocation === "sidebar" || item.entryLocation === "settings"
      ? item.entryLocation
      : item.sidebarEntry === true
        ? "both"
        : DEFAULT_ENTRY_LOCATION;
  return {
    entryLocation,
    sidebarFavoriteStar: normalizeFavoriteStarMode(item.sidebarFavoriteStar),
  };
}
