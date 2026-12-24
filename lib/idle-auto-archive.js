import { stat } from "node:fs/promises";
import { favoriteStateSchema } from "./archive-organizer.js";
import { errorMessage } from "./contracts.js";
const IDLE_ARCHIVE_INTERVAL_MS = 30 * 60 * 1e3;
const IDLE_ARCHIVE_INITIAL_DELAY_MS = 60 * 1e3;
const MAX_DAYS = 36500;
function finiteTime(value) {
  const time = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : void 0;
}
async function lastActivityAt(host, header) {
  const createdAt = finiteTime(header.createdAt);
  const persistence = host.ctx.get("sessionPersistence");
  if (persistence !== void 0 && typeof persistence.locate === "function") {
    let location;
    try {
      location = persistence.locate(header);
    } catch {
      return void 0;
    }
    if (location === void 0 || typeof location.path !== "string") return void 0;
    try {
      const info = await stat(location.path);
      const mtime = Number.isFinite(info.mtimeMs) ? info.mtimeMs : void 0;
      if (mtime === void 0) return createdAt;
      return createdAt === void 0 ? mtime : Math.max(createdAt, mtime);
    } catch {
      return void 0;
    }
  }
  return createdAt;
}
async function collectIdleArchiveCandidates(host, options) {
  const { days } = options;
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return [];
  const now = options.now ?? Date.now();
  const state = host.requireState?.() ?? { archivedSessionIds: [] };
  const archived = new Set(state.archivedSessionIds);
  const pinned = new Set(Array.isArray(state.pinnedSessionIds) ? state.pinnedSessionIds : []);
  let favorites = /* @__PURE__ */ new Set();
  try {
    if (typeof host.favoriteDomain === "function") {
      const domain = await host.favoriteDomain();
      favorites = new Set(favoriteStateSchema.parse(domain.global.get()).favoriteSessionIds);
    } else if (typeof host.favoriteSessions === "function") {
      favorites = new Set((await host.favoriteSessions()).favoriteSessionIds);
    }
  } catch (error) {
    options.logger?.warn?.(`archive-manager: idle auto-archive skipped (favorites unavailable): ${errorMessage(error)}`);
    return [];
  }
  const headers = /* @__PURE__ */ new Map();
  try {
    for (const stored of await host.listStoredHeaders?.() ?? []) {
      if (stored && typeof stored.id === "string") headers.set(stored.id, stored);
    }
  } catch (error) {
    options.logger?.warn?.(`archive-manager: idle auto-archive could not list stored sessions: ${errorMessage(error)}`);
  }
  if (host.headers !== void 0) {
    for (const [id, value] of host.headers) {
      if (value && typeof value === "object" && typeof value.id === "string") {
        headers.set(id, value);
      }
    }
  }
  const sessions = host.ctx.get("sessions");
  for (const live of sessions?.list?.() ?? []) {
    const header = live.header;
    const id = typeof header?.id === "string" ? header.id : live.id;
    if (header !== void 0 && typeof id === "string") headers.set(id, { ...header, id });
  }
  const cutoff = now - days * 864e5;
  const candidates = [];
  for (const header of headers.values()) {
    const id = header.id;
    if (typeof id !== "string" || id.length === 0) continue;
    if (archived.has(id) || pinned.has(id) || favorites.has(id)) continue;
    if (header.origin !== void 0) continue;
    if (sessions?.get?.(id) !== void 0) continue;
    const lastActivity = await lastActivityAt(host, header);
    if (lastActivity === void 0 || lastActivity > cutoff) continue;
    candidates.push({ id, lastActivity });
  }
  candidates.sort((left, right) => left.lastActivity - right.lastActivity || left.id.localeCompare(right.id));
  return candidates.map((candidate) => candidate.id);
}
const ACTIVE_ERROR_PATTERN = /active|正在|运行|执行/i;
async function runIdleAutoArchiveOnce(host, options) {
  const result = { archivedSessionIds: [], skippedActiveSessionIds: [], failures: [] };
  const candidates = await collectIdleArchiveCandidates(host, options);
  for (const sessionId of candidates) {
    try {
      await host.archiveSession(sessionId);
      const archived = host.requireState?.().archivedSessionIds ?? [];
      if (archived.includes(sessionId)) result.archivedSessionIds.push(sessionId);
      else result.skippedActiveSessionIds.push(sessionId);
    } catch (error) {
      const message = errorMessage(error);
      if (ACTIVE_ERROR_PATTERN.test(message)) {
        result.skippedActiveSessionIds.push(sessionId);
      } else {
        result.failures.push({ sessionId, message });
        options.logger?.warn?.(`archive-manager: idle auto-archive failed for "${sessionId}": ${message}`);
      }
    }
  }
  return result;
}
function installAutoMaintenance(target, options) {
  let disposed = false;
  let initialTimer;
  let intervalTimer;
  let running = false;
  const run = async () => {
    if (disposed || running) return;
    running = true;
    try {
      const days = options.readAutoArchiveIdleDays();
      if (Number.isInteger(days) && days >= 1 && days <= MAX_DAYS) {
        try {
          const result = await runIdleAutoArchiveOnce(target, {
            days,
            now: options.now?.() ?? Date.now(),
            logger: options.logger
          });
          if (result.archivedSessionIds.length > 0) {
            options.logger?.info?.(`archive-manager: idle auto-archive archived ${result.archivedSessionIds.length} session(s)`);
          }
        } catch (error) {
          options.logger?.warn?.(`archive-manager: idle auto-archive run failed: ${errorMessage(error)}`);
        }
      }
      const retention = options.readTrashRetentionDays();
      if (Number.isInteger(retention) && retention >= 1 && retention <= MAX_DAYS && typeof target.sweepExpiredTrash === "function") {
        try {
          const purged = await target.sweepExpiredTrash(retention, options.now?.() ?? Date.now());
          if (purged.length > 0) {
            options.logger?.info?.(`archive-manager: auto-purged ${purged.length} expired trash entr${purged.length === 1 ? "y" : "ies"}`);
          }
        } catch (error) {
          options.logger?.warn?.(`archive-manager: expired trash cleanup failed: ${errorMessage(error)}`);
        }
      }
    } finally {
      running = false;
    }
  };
  const intervalMs = options.intervalMs ?? IDLE_ARCHIVE_INTERVAL_MS;
  const initialDelayMs = options.initialDelayMs ?? IDLE_ARCHIVE_INITIAL_DELAY_MS;
  initialTimer = setTimeout(() => {
    initialTimer = void 0;
    if (disposed) return;
    void run();
    intervalTimer = setInterval(() => {
      void run();
    }, intervalMs);
    intervalTimer.unref?.();
  }, initialDelayMs);
  initialTimer.unref?.();
  return () => {
    disposed = true;
    if (initialTimer !== void 0) clearTimeout(initialTimer);
    if (intervalTimer !== void 0) clearInterval(intervalTimer);
    initialTimer = void 0;
    intervalTimer = void 0;
  };
}
export {
  IDLE_ARCHIVE_INITIAL_DELAY_MS,
  IDLE_ARCHIVE_INTERVAL_MS,
  collectIdleArchiveCandidates,
  installAutoMaintenance,
  runIdleAutoArchiveOnce
};
