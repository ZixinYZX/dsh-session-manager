const ARCHIVE_MANAGER_SETTINGS_NAMESPACE = "ui-workspace-session-manager";
const ENTRY_LOCATION_FIELD = "entryLocation";
const SIDEBAR_FAVORITE_STAR_FIELD = "sidebarFavoriteStar";
const HOVER_ERROR_FIELD = "hoverError";
const AUTO_ARCHIVE_IDLE_DAYS_FIELD = "autoArchiveIdleDays";
const TRASH_RETENTION_DAYS_FIELD = "trashRetentionDays";
const DEFAULT_HOVER_ERROR = true;
const DEFAULT_AUTO_ARCHIVE_IDLE_DAYS = 0;
const DEFAULT_TRASH_RETENTION_DAYS = 30;
const MAX_IDLE_OR_RETENTION_DAYS = 36500;
const ENTRY_LOCATIONS = ["both", "sidebar", "settings"];
const DEFAULT_ENTRY_LOCATION = "settings";
const FAVORITE_STAR_MODES = ["all", "favorites", "none"];
const DEFAULT_FAVORITE_STAR_MODE = "all";
function normalizeHoverError(value) {
  return typeof value === "boolean" ? value : DEFAULT_HOVER_ERROR;
}
function normalizeEntryLocation(value) {
  if (value === "both" || value === "sidebar" || value === "settings") return value;
  return DEFAULT_ENTRY_LOCATION;
}
function normalizeAutoArchiveIdleDays(value) {
  const numeric = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof numeric !== "number" || !Number.isInteger(numeric) || numeric < 0 || numeric > MAX_IDLE_OR_RETENTION_DAYS) {
    return DEFAULT_AUTO_ARCHIVE_IDLE_DAYS;
  }
  return numeric;
}
function normalizeTrashRetentionDays(value) {
  const numeric = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof numeric !== "number" || !Number.isInteger(numeric) || numeric < 0 || numeric > MAX_IDLE_OR_RETENTION_DAYS) {
    return DEFAULT_TRASH_RETENTION_DAYS;
  }
  return numeric;
}
function normalizeFavoriteStarMode(value) {
  if (value === "all" || value === "favorites" || value === "none") return value;
  if (value === false) return "none";
  return DEFAULT_FAVORITE_STAR_MODE;
}
function normalizeArchiveManagerSettings(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {
      entryLocation: DEFAULT_ENTRY_LOCATION,
      sidebarFavoriteStar: DEFAULT_FAVORITE_STAR_MODE
    };
  }
  const item = value;
  const entryLocation = item.entryLocation === "both" || item.entryLocation === "sidebar" || item.entryLocation === "settings" ? item.entryLocation : item.sidebarEntry === true ? "both" : DEFAULT_ENTRY_LOCATION;
  return {
    entryLocation,
    sidebarFavoriteStar: normalizeFavoriteStarMode(item.sidebarFavoriteStar)
  };
}
export {
  ARCHIVE_MANAGER_SETTINGS_NAMESPACE,
  AUTO_ARCHIVE_IDLE_DAYS_FIELD,
  DEFAULT_AUTO_ARCHIVE_IDLE_DAYS,
  DEFAULT_ENTRY_LOCATION,
  DEFAULT_FAVORITE_STAR_MODE,
  DEFAULT_HOVER_ERROR,
  DEFAULT_TRASH_RETENTION_DAYS,
  ENTRY_LOCATIONS,
  ENTRY_LOCATION_FIELD,
  FAVORITE_STAR_MODES,
  HOVER_ERROR_FIELD,
  MAX_IDLE_OR_RETENTION_DAYS,
  SIDEBAR_FAVORITE_STAR_FIELD,
  TRASH_RETENTION_DAYS_FIELD,
  normalizeArchiveManagerSettings,
  normalizeAutoArchiveIdleDays,
  normalizeEntryLocation,
  normalizeFavoriteStarMode,
  normalizeHoverError,
  normalizeTrashRetentionDays
};
