import { record } from "./contracts.js";
const MAX_ENTRIES = 2e4;
function checkedId(value, field, maxLength = 1024) {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
}
function optionalString(value, field, maxLength = 8192) {
  if (value === void 0 || value === null) return void 0;
  if (typeof value !== "string" || value.length > maxLength) {
    throw new TypeError(`${field} must be a string`);
  }
  return value;
}
function parseEntry(input) {
  const row = record(input);
  const kind = row.kind;
  if (kind !== "directory" && kind !== "file") {
    throw new TypeError("trash entry kind must be directory or file");
  }
  if (typeof row.deletedAt !== "number" || !Number.isFinite(row.deletedAt) || row.deletedAt < 0) {
    throw new TypeError("trash entry deletedAt must be a non-negative finite number");
  }
  const sizeBytes = row.sizeBytes;
  if (typeof sizeBytes !== "number" || !Number.isFinite(sizeBytes) || sizeBytes < 0) {
    throw new TypeError("trash entry sizeBytes must be a non-negative finite number");
  }
  const archived = row.archived;
  const pinned = row.pinned;
  const favorite = row.favorite;
  if (typeof archived !== "boolean" || typeof pinned !== "boolean" || typeof favorite !== "boolean") {
    throw new TypeError("trash entry archived/pinned/favorite must be booleans");
  }
  return {
    sessionId: checkedId(row.sessionId, "sessionId"),
    deletedAt: row.deletedAt,
    originalPath: checkedId(row.originalPath, "originalPath", 4096),
    storedPath: checkedId(row.storedPath, "storedPath", 4096),
    kind,
    headerJson: checkedId(row.headerJson, "headerJson", 1024 * 1024),
    title: optionalString(row.title, "title", 4096),
    cwd: optionalString(row.cwd, "cwd", 4096),
    workspaceId: optionalString(row.workspaceId, "workspaceId"),
    archived,
    pinned,
    favorite,
    sizeBytes,
    parentSessionId: optionalString(row.parentSessionId, "parentSessionId")
  };
}
const trashStateSchema = {
  parse(input) {
    const value = record(input);
    if (!Array.isArray(value.entries) || value.entries.length > MAX_ENTRIES) {
      throw new TypeError("trash entries must be an array");
    }
    const seen = /* @__PURE__ */ new Set();
    const entries = [];
    for (const item of value.entries) {
      const entry = parseEntry(item);
      if (seen.has(entry.sessionId)) continue;
      seen.add(entry.sessionId);
      entries.push(entry);
    }
    return { entries };
  },
  safeParse(input) {
    try {
      return { success: true, data: this.parse(input) };
    } catch (error) {
      return { success: false, error };
    }
  }
};
function stringArray(value, field, minLength = 0) {
  if (!Array.isArray(value) || value.length < minLength) {
    throw new TypeError(`${field} must be an array`);
  }
  const result = [];
  for (const item of value) result.push(checkedId(item, field));
  return result;
}
function failureList(value, field) {
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
  return value.map((item) => {
    const row = record(item);
    if (typeof row.sessionId !== "string" || typeof row.message !== "string") {
      throw new TypeError(`${field} items must contain sessionId and message`);
    }
    return { sessionId: row.sessionId, message: row.message };
  });
}
const restoreTrashInputSchema = {
  parse(input) {
    const value = record(input);
    return { sessionIds: [...new Set(stringArray(value.sessionIds, "sessionIds", 1))] };
  }
};
const purgeTrashInputSchema = {
  parse(input) {
    const value = record(input);
    if (value.all === true) return { all: true };
    if (value.sessionIds !== void 0) {
      return { sessionIds: [...new Set(stringArray(value.sessionIds, "sessionIds", 1))] };
    }
    if (value.all === false) throw new TypeError("purge target must contain sessionIds or all: true");
    throw new TypeError("purge target must contain sessionIds or all: true");
  }
};
const trashEntryViewSchema = {
  parse(input) {
    const row = record(input);
    if (typeof row.sessionId !== "string" || typeof row.deletedAt !== "number") {
      throw new TypeError("trash entry view must contain sessionId and deletedAt");
    }
    const archived = row.archived;
    const pinned = row.pinned;
    const favorite = row.favorite;
    const missing = row.missing;
    const sizeBytes = row.sizeBytes;
    if (typeof archived !== "boolean" || typeof pinned !== "boolean" || typeof favorite !== "boolean" || typeof missing !== "boolean") {
      throw new TypeError("trash entry view archived/pinned/favorite/missing must be booleans");
    }
    if (typeof sizeBytes !== "number") throw new TypeError("trash entry view sizeBytes must be a number");
    return {
      sessionId: row.sessionId,
      deletedAt: row.deletedAt,
      title: optionalString(row.title, "title", 4096),
      cwd: optionalString(row.cwd, "cwd", 4096),
      workspaceId: optionalString(row.workspaceId, "workspaceId"),
      archived,
      pinned,
      favorite,
      sizeBytes,
      parentSessionId: optionalString(row.parentSessionId, "parentSessionId"),
      missing
    };
  }
};
const trashEntriesResultSchema = {
  parse(input) {
    const value = record(input);
    if (!Array.isArray(value.entries)) throw new TypeError("entries must be an array");
    return { entries: value.entries.map((entry) => trashEntryViewSchema.parse(entry)) };
  }
};
const restoreTrashResultSchema = {
  parse(input) {
    const value = record(input);
    return {
      restoredSessionIds: stringArray(value.restoredSessionIds, "restoredSessionIds"),
      skippedSessionIds: stringArray(value.skippedSessionIds, "skippedSessionIds"),
      failures: failureList(value.failures, "failures")
    };
  }
};
const purgeTrashResultSchema = {
  parse(input) {
    const value = record(input);
    return {
      purgedSessionIds: stringArray(value.purgedSessionIds, "purgedSessionIds"),
      failures: failureList(value.failures, "failures")
    };
  }
};
function trashEntryView(entry, missing) {
  return {
    sessionId: entry.sessionId,
    deletedAt: entry.deletedAt,
    title: entry.title,
    cwd: entry.cwd,
    workspaceId: entry.workspaceId,
    archived: entry.archived,
    pinned: entry.pinned,
    favorite: entry.favorite,
    sizeBytes: entry.sizeBytes,
    parentSessionId: entry.parentSessionId,
    missing
  };
}
function collectTrashFamily(entries, sessionIds) {
  const byId = new Map(entries.map((entry) => [entry.sessionId, entry]));
  const childrenOf = /* @__PURE__ */ new Map();
  for (const entry of entries) {
    if (!entry.parentSessionId) continue;
    const list = childrenOf.get(entry.parentSessionId);
    if (list === void 0) childrenOf.set(entry.parentSessionId, [entry.sessionId]);
    else list.push(entry.sessionId);
  }
  const ordered = [];
  const visited = /* @__PURE__ */ new Set();
  const visit = (id, root) => {
    if (visited.has(id)) return;
    const entry = byId.get(id);
    if (entry === void 0) {
      if (root) ordered.push(id);
      return;
    }
    visited.add(id);
    ordered.push(id);
    for (const child of childrenOf.get(id) ?? []) visit(child, false);
  };
  for (const id of sessionIds) visit(id, true);
  return ordered;
}
function expiredTrashSessionIds(entries, retentionDays, now = Date.now()) {
  if (!Number.isInteger(retentionDays) || retentionDays < 1) return [];
  const cutoff = now - retentionDays * 864e5;
  return entries.filter((entry) => entry.deletedAt <= cutoff).map((entry) => entry.sessionId);
}
function trashInvocations() {
  const codec = (name, schema) => ({
    mode: "strict",
    typeSymbol: `dsh-session-manager/types#${name}`,
    create: () => schema,
    schema
  });
  return [
    {
      method: "trashEntries",
      parameters: [],
      result: codec("TrashEntriesResult", trashEntriesResultSchema)
    },
    {
      method: "restoreTrashedSessions",
      parameters: [
        {
          name: "input",
          wire: "input",
          source: "json",
          codec: codec("RestoreTrashInput", restoreTrashInputSchema)
        }
      ],
      result: codec("RestoreTrashResult", restoreTrashResultSchema)
    },
    {
      method: "purgeTrashedSessions",
      parameters: [
        {
          name: "input",
          wire: "input",
          source: "json",
          codec: codec("PurgeTrashInput", purgeTrashInputSchema)
        }
      ],
      result: codec("PurgeTrashResult", purgeTrashResultSchema)
    }
  ].map(({ method, ...rest }) => ({
    id: `dsh-session-manager#workspaceRegistry/${method}`,
    service: "workspaceRegistry",
    namespace: "workspaceRegistry",
    method,
    invocation: { kind: "direct" },
    ...rest,
    sourceLocation: { file: "dsh-session-manager/lib/workspace.js", line: 1, column: 1 }
  }));
}
export {
  collectTrashFamily,
  expiredTrashSessionIds,
  purgeTrashInputSchema,
  purgeTrashResultSchema,
  restoreTrashInputSchema,
  restoreTrashResultSchema,
  trashEntriesResultSchema,
  trashEntryView,
  trashEntryViewSchema,
  trashInvocations,
  trashStateSchema
};
