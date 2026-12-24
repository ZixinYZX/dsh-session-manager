import * as React from "react";
import { IconArchiveOutlineMedium, SegmentedControl } from "@deepseek-ai/dsh-client-ui-primitives";
import type { ConfigForm, ConfigFormSnapshot, ConfigForms } from "@deepseek-ai/dsh-client-ui-settings/client";
import type { ClientContext } from "./client-compat.js";
import type { Translate } from "./client-types.js";
import {
  ARCHIVE_MANAGER_SETTINGS_NAMESPACE,
  AUTO_ARCHIVE_IDLE_DAYS_FIELD,
  DEFAULT_AUTO_ARCHIVE_IDLE_DAYS,
  DEFAULT_ENTRY_LOCATION,
  DEFAULT_FAVORITE_STAR_MODE,
  DEFAULT_HOVER_ERROR,
  DEFAULT_TRASH_RETENTION_DAYS,
  ENTRY_LOCATION_FIELD,
  HOVER_ERROR_FIELD,
  MAX_IDLE_OR_RETENTION_DAYS,
  SIDEBAR_FAVORITE_STAR_FIELD,
  TRASH_RETENTION_DAYS_FIELD,
  normalizeAutoArchiveIdleDays,
  normalizeEntryLocation,
  normalizeFavoriteStarMode,
  normalizeHoverError,
  normalizeTrashRetentionDays,
  type ArchiveManagerSettings,
  type EntryLocation,
  type FavoriteStarMode,
} from "./plugin-settings.js";
import { NumberField } from "./plugin-ui.js";

const h = React.createElement;

export const BUNDLE_KEY = "dsh-session-manager";
export const SIDEBAR_PANEL_ID = "archived-sessions";
export const SIDEBAR_PANEL_ORDER = 4;

export const SIDEBAR_ENTRY_STYLE_ID = "dsham-sidebar-entry-style";

export const sidebarEntryCss = `
.dsham_mainPanel{box-sizing:border-box;height:100%;min-height:0;overflow-y:auto;display:flex;flex-direction:column;align-items:center;padding:28px clamp(24px,4vw,48px) 48px}
.dsham_mainPanel>*{width:100%;max-width:960px}
.dsham_bundle_row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 0;border-bottom:0.5px solid var(--dsw-alias-border-l2)}
.dsham_bundle_label_box{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1;text-align:left}
.dsham_bundle_title{font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary)}
.dsham_bundle_desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsham_bundle_error{font-size:12px;line-height:16px;color:var(--dsw-alias-state-error-primary,#ef4444);margin-top:2px}
`;

export function ensureSidebarEntryStyle(): void {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  if (document.getElementById(SIDEBAR_ENTRY_STYLE_ID) !== null) return;
  if (typeof document.createElement !== "function") return;
  const style = document.createElement("style");
  style.id = SIDEBAR_ENTRY_STYLE_ID;
  style.textContent = sidebarEntryCss;
  (document.head ?? document.documentElement)?.appendChild?.(style);
}

export function ArchiveSidebarIcon(props?: { size?: number }) {
  const size = props && typeof props.size === "number" ? props.size : 16;
  return h(IconArchiveOutlineMedium, { size });
}

export function ArchiveBundleConfigCard(props: {
  t: Translate;
  location?: EntryLocation;
  onLocationChange?: (location: EntryLocation) => void;
  errorMessage?: string | null;
  favoriteStarErrorMessage?: string | null;
  enabled?: boolean;
  onToggle?: (enabled: boolean) => void;
  disabled?: boolean;
  sidebarFavoriteStarEnabled?: boolean;
  onToggleSidebarFavoriteStar?: (enabled: boolean) => void;
  sidebarFavoriteStarDisabled?: boolean;
  sidebarFavoriteStarMode?: FavoriteStarMode;
  onSidebarFavoriteStarModeChange?: (mode: FavoriteStarMode) => void;
  hoverErrorEnabled?: boolean;
  onHoverErrorChange?: (enabled: boolean) => void;
  hoverErrorDisabled?: boolean;
  autoArchiveIdleDays?: number;
  onAutoArchiveIdleDaysChange?: (days: number) => void;
  autoArchiveDisabled?: boolean;
  trashRetentionDays?: number;
  onTrashRetentionDaysChange?: (days: number) => void;
  trashRetentionDisabled?: boolean;
}) {
  ensureSidebarEntryStyle();
  const {
    t,
    location: propLocation,
    onLocationChange,
    errorMessage,
    favoriteStarErrorMessage,
    enabled = false,
    onToggle,
    disabled,
    sidebarFavoriteStarEnabled = true,
    onToggleSidebarFavoriteStar,
    sidebarFavoriteStarDisabled,
    sidebarFavoriteStarMode: propStarMode,
    onSidebarFavoriteStarModeChange,
  } = props;

  const effectiveLocation: EntryLocation = propLocation ?? (enabled ? "both" : "settings");
  const effectiveStarMode: FavoriteStarMode =
    propStarMode ?? (sidebarFavoriteStarEnabled === false ? "none" : "all");

  const handleLocationChange = (next: string) => {
    if (next === "both" || next === "sidebar" || next === "settings") {
      if (typeof onLocationChange === "function") {
        onLocationChange(next);
      } else if (typeof onToggle === "function") {
        onToggle(next !== "settings");
      }
    }
  };

  const handleStarModeChange = (next: string) => {
    if (next === "all" || next === "favorites" || next === "none") {
      if (typeof onSidebarFavoriteStarModeChange === "function") {
        onSidebarFavoriteStarModeChange(next);
      } else if (typeof onToggleSidebarFavoriteStar === "function") {
        onToggleSidebarFavoriteStar(next !== "none");
      }
    }
  };

  const rows = [
    h("div", { key: "entry-location", className: "dsham_bundle_row" },
      h("div", { className: "dsham_bundle_label_box" },
        h("span", { className: "dsham_bundle_title" }, t("entry.location.title")),
        h("span", { className: "dsham_bundle_desc" }, t("entry.location.desc")),
        errorMessage ? h("span", { className: "dsham_bundle_error", role: "alert" }, errorMessage) : null
      ),
      h(SegmentedControl, {
        id: "dsham-bundle-entry-location",
        value: effectiveLocation,
        onChange: handleLocationChange,
        label: t("entry.location.title"),
        disabled: disabled,
        options: [
          { value: "both", label: t("entry.location.both") },
          { value: "sidebar", label: t("entry.location.sidebar") },
          { value: "settings", label: t("entry.location.settings") },
        ],
      })
    ),
  ];

  if (typeof onSidebarFavoriteStarModeChange === "function" || typeof onToggleSidebarFavoriteStar === "function") {
    rows.push(
      h("div", { key: "sidebar-favorite-star", className: "dsham_bundle_row" },
        h("div", { className: "dsham_bundle_label_box" },
          h("span", { className: "dsham_bundle_title" }, t("sidebar.favoriteStar.title")),
          h("span", { className: "dsham_bundle_desc" }, t("sidebar.favoriteStar.desc")),
          favoriteStarErrorMessage ? h("span", { className: "dsham_bundle_error", role: "alert" }, favoriteStarErrorMessage) : null
        ),
        h(SegmentedControl, {
          id: "dsham-bundle-favorite-star-mode",
          value: effectiveStarMode,
          onChange: handleStarModeChange,
          label: t("sidebar.favoriteStar.title"),
          disabled: sidebarFavoriteStarDisabled ?? disabled,
          options: [
            { value: "all", label: t("sidebar.favoriteStar.all") },
            { value: "favorites", label: t("sidebar.favoriteStar.favorites") },
            { value: "none", label: t("sidebar.favoriteStar.none") },
          ],
        })
      )
    );
  }

  if (typeof props.onHoverErrorChange === "function") {
    const hoverTitle = t("hover.error.title");
    const hoverDesc = t("hover.error.desc");
    rows.push(
      h("div", { key: "hover-error", className: "dsham_bundle_row" },
        h("div", { className: "dsham_bundle_label_box" },
          h("span", { className: "dsham_bundle_title" }, hoverTitle === "hover.error.title" ? "Hover card error" : hoverTitle),
          h("span", { className: "dsham_bundle_desc" }, hoverDesc === "hover.error.desc" ? "Show the working directory and last error on the session hover card" : hoverDesc)
        ),
        h(SegmentedControl, {
          id: "dsham-bundle-hover-error",
          value: props.hoverErrorEnabled === false ? "off" : "on",
          onChange: (next: string) => props.onHoverErrorChange?.(next === "on"),
          label: hoverTitle,
          disabled: props.hoverErrorDisabled ?? disabled,
          options: [
            { value: "on", label: t("hover.error.on") === "hover.error.on" ? "On" : t("hover.error.on") },
            { value: "off", label: t("hover.error.off") === "hover.error.off" ? "Off" : t("hover.error.off") },
          ],
        })
      )
    );
  }

  if (typeof props.onAutoArchiveIdleDaysChange === "function") {
    rows.push(
      h("div", { key: "auto-archive-idle-days", className: "dsham_bundle_row" },
        h("div", { className: "dsham_bundle_label_box" },
          h("span", { className: "dsham_bundle_title" }, t("autoArchive.title")),
          h("span", { className: "dsham_bundle_desc" }, t("autoArchive.desc"))
        ),
        h(NumberField, {
          min: 0,
          max: MAX_IDLE_OR_RETENTION_DAYS,
          value: typeof props.autoArchiveIdleDays === "number" ? props.autoArchiveIdleDays : DEFAULT_AUTO_ARCHIVE_IDLE_DAYS,
          disabled: props.autoArchiveDisabled ?? disabled,
          "aria-label": t("autoArchive.title"),
          onChange: (value: number | null) => props.onAutoArchiveIdleDaysChange?.(value === null ? 0 : value),
        })
      )
    );
  }

  if (typeof props.onTrashRetentionDaysChange === "function") {
    rows.push(
      h("div", { key: "trash-retention-days", className: "dsham_bundle_row" },
        h("div", { className: "dsham_bundle_label_box" },
          h("span", { className: "dsham_bundle_title" }, t("trashRetention.title")),
          h("span", { className: "dsham_bundle_desc" }, t("trashRetention.desc"))
        ),
        h(NumberField, {
          min: 0,
          max: MAX_IDLE_OR_RETENTION_DAYS,
          value: typeof props.trashRetentionDays === "number" ? props.trashRetentionDays : DEFAULT_TRASH_RETENTION_DAYS,
          disabled: props.trashRetentionDisabled ?? disabled,
          "aria-label": t("trashRetention.title"),
          onChange: (value: number | null) => props.onTrashRetentionDaysChange?.(value === null ? 0 : value),
        })
      )
    );
  }

  return h(React.Fragment, null, rows);
}

export function ArchiveBundleConfigCardWrapper(props: {
  t: Translate;
  getLocation: () => EntryLocation;
  setLocation: (next: EntryLocation) => Promise<unknown>;
  getEnabled?: () => boolean;
  setSidebar?: (next: boolean) => Promise<unknown>;
  getSidebarFavoriteStarEnabled?: () => boolean;
  setSidebarFavoriteStar?: (next: boolean) => Promise<unknown>;
  getSidebarFavoriteStarMode?: () => FavoriteStarMode;
  setSidebarFavoriteStarMode?: (next: FavoriteStarMode) => Promise<unknown>;
  getHoverErrorEnabled?: () => boolean;
  setHoverError?: (next: boolean) => Promise<unknown>;
  getAutoArchiveIdleDays?: () => number;
  setAutoArchiveIdleDays?: (days: number) => Promise<unknown>;
  getTrashRetentionDays?: () => number;
  setTrashRetentionDays?: (days: number) => Promise<unknown>;
  isWritable?: () => boolean;
  subscribe: (fn: () => void) => () => void;
}) {
  const [location, setLocation] = React.useState<EntryLocation>(props.getLocation);
  const resolveInitialStarMode = (): FavoriteStarMode => {
    if (props.getSidebarFavoriteStarMode) return props.getSidebarFavoriteStarMode();
    if (props.getSidebarFavoriteStarEnabled) return props.getSidebarFavoriteStarEnabled() ? "all" : "none";
    return "all";
  };
  const resolveWritable = (): boolean => (typeof props.isWritable === "function" ? props.isWritable() : true);
  const [sidebarFavoriteStarMode, setSidebarFavoriteStarMode] = React.useState<FavoriteStarMode>(resolveInitialStarMode);
  const [hoverErrorEnabled, setHoverErrorEnabled] = React.useState<boolean>(() => (props.getHoverErrorEnabled ? props.getHoverErrorEnabled() : DEFAULT_HOVER_ERROR));
  const [autoArchiveIdleDays, setAutoArchiveIdleDays] = React.useState<number>(() => (props.getAutoArchiveIdleDays ? props.getAutoArchiveIdleDays() : DEFAULT_AUTO_ARCHIVE_IDLE_DAYS));
  const [trashRetentionDays, setTrashRetentionDays] = React.useState<number>(() => (props.getTrashRetentionDays ? props.getTrashRetentionDays() : DEFAULT_TRASH_RETENTION_DAYS));
  const [writable, setWritable] = React.useState<boolean>(resolveWritable);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [favoriteStarError, setFavoriteStarError] = React.useState<string | null>(null);
  const [savingLocation, setSavingLocation] = React.useState(false);
  const [savingFavoriteStar, setSavingFavoriteStar] = React.useState(false);
  const [savingHoverError, setSavingHoverError] = React.useState(false);
  const [savingAutoArchive, setSavingAutoArchive] = React.useState(false);
  const [savingTrashRetention, setSavingTrashRetention] = React.useState(false);

  React.useEffect(() => {
    const syncState = () => {
      setLocation(props.getLocation());
      setWritable(typeof props.isWritable === "function" ? props.isWritable() : true);
      if (props.getSidebarFavoriteStarMode) {
        setSidebarFavoriteStarMode(props.getSidebarFavoriteStarMode());
      } else if (props.getSidebarFavoriteStarEnabled) {
        setSidebarFavoriteStarMode(props.getSidebarFavoriteStarEnabled() ? "all" : "none");
      }
      if (props.getHoverErrorEnabled) setHoverErrorEnabled(props.getHoverErrorEnabled());
      if (props.getAutoArchiveIdleDays) setAutoArchiveIdleDays(props.getAutoArchiveIdleDays());
      if (props.getTrashRetentionDays) setTrashRetentionDays(props.getTrashRetentionDays());
    };
    syncState();
    return props.subscribe(syncState);
  }, [props]);

  const onLocationChange = (next: EntryLocation) => {
    setSavingLocation(true);
    setSaveError(null);
    setLocation(next);
    props.setLocation(next).catch((err) => {
      console.error("archive-manager: setLocation failed:", err);
      setLocation(props.getLocation());
      setSaveError(props.t("entry.location.saveFailed") || "保存入口设置失败，请检查网络或重启宿主进程");
    }).finally(() => {
      setSavingLocation(false);
    });
  };

  const onSidebarFavoriteStarModeChange = (props.setSidebarFavoriteStarMode || props.setSidebarFavoriteStar) ? (next: FavoriteStarMode) => {
    setSavingFavoriteStar(true);
    setFavoriteStarError(null);
    setSidebarFavoriteStarMode(next);
    const savePromise = props.setSidebarFavoriteStarMode
      ? props.setSidebarFavoriteStarMode(next)
      : props.setSidebarFavoriteStar!(next !== "none");
    savePromise.catch((err) => {
      console.error("archive-manager: setSidebarFavoriteStarMode failed:", err);
      setSidebarFavoriteStarMode(resolveInitialStarMode());
      setFavoriteStarError(props.t("sidebar.favoriteStar.saveFailed") || "保存收藏星标设置失败，请检查网络或重启宿主进程");
    }).finally(() => {
      setSavingFavoriteStar(false);
    });
  } : undefined;

  const onHoverErrorChange = props.setHoverError ? (next: boolean) => {
    setSavingHoverError(true);
    setHoverErrorEnabled(next);
    props.setHoverError!(next).catch((err) => {
      console.error("archive-manager: setHoverError failed:", err);
      setHoverErrorEnabled(props.getHoverErrorEnabled ? props.getHoverErrorEnabled() : DEFAULT_HOVER_ERROR);
    }).finally(() => {
      setSavingHoverError(false);
    });
  } : undefined;

  const onAutoArchiveIdleDaysChange = props.setAutoArchiveIdleDays ? (next: number) => {
    const normalized = normalizeAutoArchiveIdleDays(Math.max(0, Math.min(MAX_IDLE_OR_RETENTION_DAYS, Math.round(next))));
    setSavingAutoArchive(true);
    setAutoArchiveIdleDays(normalized);
    props.setAutoArchiveIdleDays!(normalized).catch((err) => {
      console.error("archive-manager: setAutoArchiveIdleDays failed:", err);
      setAutoArchiveIdleDays(props.getAutoArchiveIdleDays ? props.getAutoArchiveIdleDays() : DEFAULT_AUTO_ARCHIVE_IDLE_DAYS);
    }).finally(() => {
      setSavingAutoArchive(false);
    });
  } : undefined;

  const onTrashRetentionDaysChange = props.setTrashRetentionDays ? (next: number) => {
    const normalized = normalizeTrashRetentionDays(Math.max(0, Math.min(MAX_IDLE_OR_RETENTION_DAYS, Math.round(next))));
    setSavingTrashRetention(true);
    setTrashRetentionDays(normalized);
    props.setTrashRetentionDays!(normalized).catch((err) => {
      console.error("archive-manager: setTrashRetentionDays failed:", err);
      setTrashRetentionDays(props.getTrashRetentionDays ? props.getTrashRetentionDays() : DEFAULT_TRASH_RETENTION_DAYS);
    }).finally(() => {
      setSavingTrashRetention(false);
    });
  } : undefined;

  return h(ArchiveBundleConfigCard, {
    t: props.t,
    location,
    errorMessage: saveError,
    favoriteStarErrorMessage: favoriteStarError,
    disabled: savingLocation || !writable,
    onLocationChange,
    sidebarFavoriteStarMode,
    sidebarFavoriteStarEnabled: sidebarFavoriteStarMode !== "none",
    sidebarFavoriteStarDisabled: savingFavoriteStar || !writable,
    onSidebarFavoriteStarModeChange,
    onToggleSidebarFavoriteStar: onSidebarFavoriteStarModeChange ? ((enabled) => onSidebarFavoriteStarModeChange(enabled ? "all" : "none")) : undefined,
    hoverErrorEnabled,
    onHoverErrorChange,
    hoverErrorDisabled: savingHoverError || !writable,
    autoArchiveIdleDays,
    onAutoArchiveIdleDaysChange,
    autoArchiveDisabled: savingAutoArchive || !writable,
    trashRetentionDays,
    onTrashRetentionDaysChange,
    trashRetentionDisabled: savingTrashRetention || !writable,
  });
}

export interface SetupSidebarEntryOptions {
  renderPanel: (ownerProps?: Record<string, unknown>) => React.ReactNode;
  injectProps?: () => Record<string, unknown>;
  ns: string;
  settingsNamespace?: string;
  configForms?: ConfigForms;
  onSidebarFavoriteStarChange?: (enabled: boolean) => void;
  onSidebarFavoriteStarModeChange?: (mode: FavoriteStarMode) => void;
  onLocationChange?: (location: EntryLocation) => void;
}

export interface SidebarEntryController {
  getLocation(): EntryLocation;
  setLocation(location: EntryLocation): Promise<EntryLocation>;
  isSettingsSectionEnabled(): boolean;
  isEnabled(): boolean;
  isSupported(): boolean;
  setEnabled(next: boolean): Promise<boolean>;
  isSidebarFavoriteStarEnabled(): boolean;
  setSidebarFavoriteStar(next: boolean): Promise<boolean>;
  getSidebarFavoriteStarMode(): FavoriteStarMode;
  setSidebarFavoriteStarMode(mode: FavoriteStarMode): Promise<FavoriteStarMode>;
  getHoverErrorEnabled(): boolean;
  setHoverError(next: boolean): Promise<boolean>;
  getAutoArchiveIdleDays(): number;
  setAutoArchiveIdleDays(days: number): Promise<number>;
  getTrashRetentionDays(): number;
  setTrashRetentionDays(days: number): Promise<number>;
  destroy(): void;
}

export function setupSidebarEntry(
  ctx: ClientContext,
  options: SetupSidebarEntryOptions
): SidebarEntryController {
  ensureSidebarEntryStyle();
  if (!ctx.locale) {
    return {
      getLocation: () => DEFAULT_ENTRY_LOCATION,
      setLocation: async () => DEFAULT_ENTRY_LOCATION,
      isSettingsSectionEnabled: () => true,
      isEnabled: () => false,
      isSupported: () => false,
      setEnabled: async () => false,
      isSidebarFavoriteStarEnabled: () => true,
      setSidebarFavoriteStar: async () => false,
      getSidebarFavoriteStarMode: () => DEFAULT_FAVORITE_STAR_MODE,
      setSidebarFavoriteStarMode: async () => DEFAULT_FAVORITE_STAR_MODE,
      getHoverErrorEnabled: () => DEFAULT_HOVER_ERROR,
      setHoverError: async () => DEFAULT_HOVER_ERROR,
      getAutoArchiveIdleDays: () => DEFAULT_AUTO_ARCHIVE_IDLE_DAYS,
      setAutoArchiveIdleDays: async () => DEFAULT_AUTO_ARCHIVE_IDLE_DAYS,
      getTrashRetentionDays: () => DEFAULT_TRASH_RETENTION_DAYS,
      setTrashRetentionDays: async () => DEFAULT_TRASH_RETENTION_DAYS,
      destroy: () => {},
    };
  }
  const { renderPanel, ns } = options;
  const settingsNamespace = options.settingsNamespace ?? ARCHIVE_MANAGER_SETTINGS_NAMESPACE;
  let entryLocation: EntryLocation = DEFAULT_ENTRY_LOCATION;
  let sidebarFavoriteStarMode: FavoriteStarMode = DEFAULT_FAVORITE_STAR_MODE;
  let hoverErrorEnabled = DEFAULT_HOVER_ERROR;
  let autoArchiveIdleDays = DEFAULT_AUTO_ARCHIVE_IDLE_DAYS;
  let trashRetentionDays = DEFAULT_TRASH_RETENTION_DAYS;
  let sidebarSupported = false;
  let mainSupported = false;
  let offPanel: (() => void) | null = null;
  let offRow: (() => void) | null = null;
  let epoch = 0;
  let favoriteStarEpoch = 0;
  let destroyed = false;
  let layoutService: {
    selectPanel(id: string | null): void;
    panelInfo?: { getSnapshot(): { activePanelId?: string | null } };
  } | undefined;
  let attachedForms: ConfigForms | undefined;
  let activeForm: ConfigForm<ArchiveManagerSettings> | undefined;
  let unsubscribeForm: (() => void) | null = null;
  let configFormsInjectDisposer: (() => void) | null = null;
  let configFormsServiceDisposer: (() => void) | null = null;
  let layoutInjectDisposer: (() => void) | null = null;
  let pendingLocationWrites = 0;
  let pendingStarWrites = 0;
  const listeners = new Set<() => void>();

  const isSidebarEnabled = () => entryLocation === "both" || entryLocation === "sidebar";
  const isSettingsSectionEnabled = () => entryLocation === "both" || entryLocation === "settings";
  const isFormWritable = (): boolean => {
    if (!activeForm) return false;
    const snap = activeForm.getSnapshot();
    return snap.status === "ready" && snap.writable;
  };

  const notify = () => {
    if (destroyed) return;
    for (const listener of listeners) {
      try { listener(); } catch {}
    }
  };

  const mountMain = () => {
    if (destroyed || !mainSupported || !isSidebarEnabled() || offPanel) return;
    const res = ctx.slots.register({
      name: "main",
      key: SIDEBAR_PANEL_ID,
      locale: ns,
      inject: () => {
        const extra = typeof options.injectProps === "function" ? options.injectProps() : {};
        return Object.assign({ t: ctx.locale?.bind ? ctx.locale.bind(ns) : undefined }, extra);
      },
    }, (ownerProps?: unknown) => h("div", { className: "dsham_mainPanel" }, renderPanel(ownerProps as Record<string, unknown> | undefined)));
    offPanel = typeof res === "function" ? (res as () => void) : () => {};
  };

  const unmountMain = () => {
    if (offPanel) {
      try { offPanel(); } catch {}
      offPanel = null;
    }
  };

  const mountRow = () => {
    if (destroyed || !sidebarSupported || !isSidebarEnabled() || offRow) return;
    const res = ctx.slots.register({
      name: "sidebar.panellist",
      id: SIDEBAR_PANEL_ID,
      order: SIDEBAR_PANEL_ORDER,
      label: () => ctx.locale.bind(ns)("archives.title"),
      locale: ns,
    }, (ownerProps?: unknown) => ArchiveSidebarIcon(ownerProps && typeof ownerProps === "object" && "size" in ownerProps ? (ownerProps as { size?: number }) : undefined));
    offRow = typeof res === "function" ? (res as () => void) : () => {};
  };

  const unmountRow = () => {
    if (offRow) {
      try { offRow(); } catch {}
      offRow = null;
    }
  };

  const sync = () => {
    if (destroyed) return;
    if (isSidebarEnabled()) {
      mountMain();
      mountRow();
    } else {
      if (layoutService?.panelInfo && typeof layoutService.selectPanel === "function") {
        try {
          if (layoutService.panelInfo.getSnapshot().activePanelId === SIDEBAR_PANEL_ID) {
            layoutService.selectPanel(null);
          }
        } catch {}
      }
      unmountRow();
      unmountMain();
    }
  };

  const emitLocationChange = (next: EntryLocation) => {
    if (typeof options.onLocationChange === "function") {
      try { options.onLocationChange(next); } catch {}
    }
  };

  const emitStarModeChange = (next: FavoriteStarMode) => {
    if (typeof options.onSidebarFavoriteStarModeChange === "function") {
      try { options.onSidebarFavoriteStarModeChange(next); } catch {}
    } else if (typeof options.onSidebarFavoriteStarChange === "function") {
      try { options.onSidebarFavoriteStarChange(next !== "none"); } catch {}
    }
  };

  const adoptSnapshot = (snap: ConfigFormSnapshot<ArchiveManagerSettings>) => {
    if (destroyed) return;
    if (snap.status === "ready" && snap.value) {
      if (pendingLocationWrites === 0) {
        const nextLocation = normalizeEntryLocation(snap.value.entryLocation);
        if (nextLocation !== entryLocation) {
          entryLocation = nextLocation;
          sync();
          emitLocationChange(entryLocation);
        }
      }
      if (pendingStarWrites === 0) {
        const nextStarMode = normalizeFavoriteStarMode(snap.value.sidebarFavoriteStar);
        if (nextStarMode !== sidebarFavoriteStarMode) {
          sidebarFavoriteStarMode = nextStarMode;
          emitStarModeChange(sidebarFavoriteStarMode);
        }
      }
      hoverErrorEnabled = normalizeHoverError((snap.value as { hoverError?: unknown }).hoverError);
      autoArchiveIdleDays = normalizeAutoArchiveIdleDays((snap.value as { autoArchiveIdleDays?: unknown }).autoArchiveIdleDays);
      trashRetentionDays = normalizeTrashRetentionDays((snap.value as { trashRetentionDays?: unknown }).trashRetentionDays);
    }
    notify();
  };

  const releaseCurrentForm = () => {
    if (unsubscribeForm) {
      try { unsubscribeForm(); } catch {}
      unsubscribeForm = null;
    }
    attachedForms = undefined;
    activeForm = undefined;
    notify();
  };

  const attachConfigForms = (forms: ConfigForms | undefined): (() => void) => {
    if (destroyed || !forms || typeof forms.get !== "function") return () => {};
    let form: ConfigForm<ArchiveManagerSettings> | undefined;
    try {
      form = forms.get<ArchiveManagerSettings>(settingsNamespace);
    } catch {
      releaseCurrentForm();
      return () => {};
    }
    if (!form || typeof form.getSnapshot !== "function" || typeof form.subscribe !== "function") {
      releaseCurrentForm();
      return () => {};
    }
    const release = () => {
      if (activeForm !== form) return;
      releaseCurrentForm();
    };
    if (attachedForms === forms && activeForm === form) return release;
    if (unsubscribeForm) {
      try { unsubscribeForm(); } catch {}
      unsubscribeForm = null;
    }
    attachedForms = forms;
    activeForm = form;
    try {
      unsubscribeForm = form.subscribe(() => {
        adoptSnapshot(form.getSnapshot());
      });
      adoptSnapshot(form.getSnapshot());
    } catch {
      releaseCurrentForm();
      return () => {};
    }
    return release;
  };

  const requireWritableForm = (): ConfigForm<ArchiveManagerSettings> => {
    if (!activeForm) throw new Error("archive-manager: settings form is unavailable");
    const snap = activeForm.getSnapshot();
    if (snap.status !== "ready" || !snap.writable) {
      throw new Error("archive-manager: settings form is read-only or not ready");
    }
    return activeForm;
  };

  const setLocation = async (next: EntryLocation): Promise<EntryLocation> => {
    if (destroyed) return entryLocation;
    const form = requireWritableForm();
    const currentEpoch = ++epoch;
    const previous = entryLocation;
    pendingLocationWrites++;
    entryLocation = next;
    sync();
    notify();
    emitLocationChange(next);
    try {
      const accepted = await form.set(ENTRY_LOCATION_FIELD, next);
      if (!accepted) {
        throw new Error("archive-manager: host rejected entryLocation update");
      }
      return entryLocation;
    } catch (err) {
      if (!destroyed && currentEpoch === epoch) {
        const latest = activeForm?.getSnapshot();
        entryLocation = latest?.status === "ready" && latest.value
          ? normalizeEntryLocation(latest.value.entryLocation)
          : previous;
        sync();
        notify();
        emitLocationChange(entryLocation);
      }
      throw err;
    } finally {
      pendingLocationWrites = Math.max(0, pendingLocationWrites - 1);
      if (!destroyed && pendingLocationWrites === 0 && activeForm) {
        adoptSnapshot(activeForm.getSnapshot());
      }
    }
  };

  const setEnabled = async (next: boolean): Promise<boolean> => {
    await setLocation(next ? "both" : "settings");
    return isSidebarEnabled();
  };

  const setSidebarFavoriteStarMode = async (next: FavoriteStarMode): Promise<FavoriteStarMode> => {
    if (destroyed) return sidebarFavoriteStarMode;
    const form = requireWritableForm();
    const currentEpoch = ++favoriteStarEpoch;
    const previous = sidebarFavoriteStarMode;
    pendingStarWrites++;
    sidebarFavoriteStarMode = next;
    notify();
    emitStarModeChange(next);
    try {
      const accepted = await form.set(SIDEBAR_FAVORITE_STAR_FIELD, next);
      if (!accepted) {
        throw new Error("archive-manager: host rejected sidebarFavoriteStar update");
      }
      return sidebarFavoriteStarMode;
    } catch (err) {
      if (!destroyed && currentEpoch === favoriteStarEpoch) {
        const latest = activeForm?.getSnapshot();
        sidebarFavoriteStarMode = latest?.status === "ready" && latest.value
          ? normalizeFavoriteStarMode(latest.value.sidebarFavoriteStar)
          : previous;
        notify();
        emitStarModeChange(sidebarFavoriteStarMode);
      }
      throw err;
    } finally {
      pendingStarWrites = Math.max(0, pendingStarWrites - 1);
      if (!destroyed && pendingStarWrites === 0 && activeForm) {
        adoptSnapshot(activeForm.getSnapshot());
      }
    }
  };

  const setSidebarFavoriteStar = async (next: boolean): Promise<boolean> => {
    const res = await setSidebarFavoriteStarMode(next ? "all" : "none");
    return res !== "none";
  };

  const getHoverErrorEnabled = (): boolean => hoverErrorEnabled;
  const setHoverError = async (next: boolean): Promise<boolean> => {
    if (destroyed) return hoverErrorEnabled;
    const form = requireWritableForm();
    const previous = hoverErrorEnabled;
    hoverErrorEnabled = next !== false;
    notify();
    try {
      const accepted = await form.set(HOVER_ERROR_FIELD as never, hoverErrorEnabled as never);
      if (!accepted) throw new Error("archive-manager: host rejected hoverError update");
      return hoverErrorEnabled;
    } catch (err) {
      if (!destroyed) {
        hoverErrorEnabled = previous;
        notify();
      }
      throw err;
    }
  };
  const getAutoArchiveIdleDays = (): number => autoArchiveIdleDays;
  const setAutoArchiveIdleDays = async (next: number): Promise<number> => {
    if (destroyed) return autoArchiveIdleDays;
    const form = requireWritableForm();
    const previous = autoArchiveIdleDays;
    const normalized = normalizeAutoArchiveIdleDays(next);
    autoArchiveIdleDays = normalized;
    notify();
    try {
      const accepted = await form.set(AUTO_ARCHIVE_IDLE_DAYS_FIELD as never, normalized as never);
      if (!accepted) throw new Error("archive-manager: host rejected autoArchiveIdleDays update");
      return autoArchiveIdleDays;
    } catch (err) {
      if (!destroyed) {
        autoArchiveIdleDays = previous;
        notify();
      }
      throw err;
    }
  };
  const getTrashRetentionDays = (): number => trashRetentionDays;
  const setTrashRetentionDays = async (next: number): Promise<number> => {
    if (destroyed) return trashRetentionDays;
    const form = requireWritableForm();
    const previous = trashRetentionDays;
    const normalized = normalizeTrashRetentionDays(next);
    trashRetentionDays = normalized;
    notify();
    try {
      const accepted = await form.set(TRASH_RETENTION_DAYS_FIELD as never, normalized as never);
      if (!accepted) throw new Error("archive-manager: host rejected trashRetentionDays update");
      return trashRetentionDays;
    } catch (err) {
      if (!destroyed) {
        trashRetentionDays = previous;
        notify();
      }
      throw err;
    }
  };

  const safeGetConfigForms = (): ConfigForms | undefined => {
    if (options.configForms) return options.configForms;
    if (typeof ctx.get !== "function") return undefined;
    try {
      return ctx.get("configForms");
    } catch {
      return undefined;
    }
  };

  const initialForms = safeGetConfigForms();
  if (initialForms) {
    attachConfigForms(initialForms);
  }

  type HostOptionalInjector = {
    inject?(
      deps: string[],
      fn: (scoped: {
        layout?: { selectPanel(id: string | null): void; panelInfo?: { getSnapshot(): { activePanelId?: string | null } } };
        configForms?: ConfigForms;
      }) => (() => void) | void
    ): unknown;
    on?(event: string, listener: (...args: unknown[]) => void): () => void;
  };
  const hostCtx = ctx as unknown as HostOptionalInjector;
  if (typeof hostCtx.inject === "function") {
    const layoutHandle = hostCtx.inject(["layout"], (scoped) => {
      if (!destroyed && scoped.layout) layoutService = scoped.layout;
    });
    if (layoutHandle && typeof (layoutHandle as { dispose?: () => void }).dispose === "function") {
      layoutInjectDisposer = () => {
        try { (layoutHandle as { dispose: () => void }).dispose(); } catch {}
      };
    }
    const formsHandle = hostCtx.inject(["configForms"], (scoped) => {
      if (destroyed || !scoped.configForms) return;
      return attachConfigForms(scoped.configForms);
    });
    if (formsHandle && typeof (formsHandle as { dispose?: () => void }).dispose === "function") {
      configFormsInjectDisposer = () => {
        try { (formsHandle as { dispose: () => void }).dispose(); } catch {}
      };
    }
  } else if (typeof hostCtx.on === "function") {
    configFormsServiceDisposer = hostCtx.on("internal/service", (name: unknown) => {
      if (destroyed || name !== "configForms") return;
      const latestForms = safeGetConfigForms();
      if (latestForms) attachConfigForms(latestForms);
      else releaseCurrentForm();
    });
  }

  ctx.slots.inject("main", () => {
    if (destroyed) return;
    mainSupported = true;
    mountMain();
    return () => {
      mainSupported = false;
      unmountMain();
    };
  });

  ctx.slots.inject("sidebar.panellist", () => {
    if (destroyed) return;
    sidebarSupported = true;
    mountRow();
    return () => {
      sidebarSupported = false;
      unmountRow();
    };
  });

  ctx.slots.inject("plugins.bundle.config", () => {
    if (destroyed) return;
    return ctx.slots.register({
      name: "plugins.bundle.config",
      key: BUNDLE_KEY,
      locale: ns,
    }, (ownerProps?: { view?: string }) => {
      if (ownerProps && ownerProps.view === "summary") return null;
      return h(ArchiveBundleConfigCardWrapper, {
        t: ctx.locale.bind(ns),
        getLocation: () => entryLocation,
        setLocation: setLocation,
        getEnabled: () => isSidebarEnabled(),
        setSidebar: setEnabled,
        getSidebarFavoriteStarEnabled: () => sidebarFavoriteStarMode !== "none",
        setSidebarFavoriteStar: setSidebarFavoriteStar,
        getSidebarFavoriteStarMode: () => sidebarFavoriteStarMode,
        setSidebarFavoriteStarMode: setSidebarFavoriteStarMode,
        getHoverErrorEnabled: getHoverErrorEnabled,
        setHoverError: setHoverError,
        getAutoArchiveIdleDays: getAutoArchiveIdleDays,
        setAutoArchiveIdleDays: setAutoArchiveIdleDays,
        getTrashRetentionDays: getTrashRetentionDays,
        setTrashRetentionDays: setTrashRetentionDays,
        isWritable: () => isFormWritable(),
        subscribe: (fn) => {
          listeners.add(fn);
          return () => { listeners.delete(fn); };
        },
      });
    });
  });

  return {
    getLocation: () => entryLocation,
    setLocation,
    isSettingsSectionEnabled,
    isEnabled: () => isSidebarEnabled(),
    isSupported: () => sidebarSupported,
    setEnabled,
    isSidebarFavoriteStarEnabled: () => sidebarFavoriteStarMode !== "none",
    setSidebarFavoriteStar,
    getSidebarFavoriteStarMode: () => sidebarFavoriteStarMode,
    setSidebarFavoriteStarMode,
    getHoverErrorEnabled: getHoverErrorEnabled,
    setHoverError: setHoverError,
    getAutoArchiveIdleDays: getAutoArchiveIdleDays,
    setAutoArchiveIdleDays: setAutoArchiveIdleDays,
    getTrashRetentionDays: getTrashRetentionDays,
    setTrashRetentionDays: setTrashRetentionDays,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      epoch++;
      favoriteStarEpoch++;
      if (unsubscribeForm) {
        try { unsubscribeForm(); } catch {}
        unsubscribeForm = null;
      }
      if (configFormsInjectDisposer) {
        configFormsInjectDisposer();
        configFormsInjectDisposer = null;
      }
      if (configFormsServiceDisposer) {
        try { configFormsServiceDisposer(); } catch {}
        configFormsServiceDisposer = null;
      }
      if (layoutInjectDisposer) {
        layoutInjectDisposer();
        layoutInjectDisposer = null;
      }
      attachedForms = undefined;
      activeForm = undefined;
      layoutService = undefined;
      listeners.clear();
      unmountRow();
      unmountMain();
    },
  };
}
