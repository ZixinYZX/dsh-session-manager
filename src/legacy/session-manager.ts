// @ts-nocheck
/**
 * Host half of the project / session-menu features ported from dsh-session-menu:
 * - the `sessionMenuStatus` session projection (last-turn outcome for the sidebar hover card);
 * - `ProjectDirectoryAccess`: per-project multi-folder grants with owner-only tickets, backed by the
 *   host's storageDomain / sandboxPolicy / native directory picker;
 * - `SessionManagerService`: the Remote entries `hostPlatform`, `projectDirectoryAccess`,
 *   `pickProjectDirectory` and `saveProjectEdit` (namespace `sessionManager`).
 */
import { randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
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

function isDirectoryPath(value) {
  return typeof value === "string" && isAbsolute(value) && !value.includes("\0");
}const PROJECT_TICKET_TTL_MS = 15 * 60 * 1000;
const PROJECT_TICKET_LIMIT = 256;

function projectEditFailure(code, error) {
  return { ok: false, code, error };
}

function sameProjectPaths(left, right) {
  return left.length === right.length && left.every((path, index) => path === right[index]);
}

const projectAccessDomain = {
  name: "session_menu_project_access",
  version: 1,
  tables: {
    projects: {
      // The storage domain's durable read boundary uses parse(), like the status projection above.
      valueSchema: {
        parse(value) {
          if (!Array.isArray(value) || !value.every(isDirectoryPath)) {
            throw new TypeError("project directory access must contain absolute directory paths");
          }
          return [...new Set(value)];
        }
      }
    }
  }
};

/** Accept a physical directory and retain its canonical spelling. Reject a selected leaf symlink. */
async function physicalDirectory(path) {
  if (!isDirectoryPath(path)) throw new Error("An absolute directory is required.");
  const normalized = resolve(path);
  if (!(await lstat(normalized)).isDirectory()) {
    throw new Error("Choose an existing directory that is not a symbolic link.");
  }
  return realpath(normalized);
}

/** Project directory policy grants only to accounted, local Session instances. */
class ProjectDirectoryAccess {
  constructor(ctx) {
    this.ctx = ctx;
    this.active = true;
    this.lifetime = new AbortController();
    this.agents = new Map();
    this.tickets = new Map();
    this.editing = new Set();
    this.writeTail = Promise.resolve();
    if (typeof ctx.on !== "function" || typeof ctx.effect !== "function") return;

    ctx.effect(() => async () => {
      this.active = false;
      this.lifetime.abort();
      this.tickets.clear();
      clearImmediate(this.reconcileTask);
      for (const agent of this.agents.keys()) this.release(agent, true);
      await this.writeTail;
      const domain = await this.opening?.catch(() => undefined);
      await domain?.close();
    });
    ctx.on("agent/created", async ({ agent, signal }) => {
      await this.reconcile(agent, signal);
      return undefined;
    });
    ctx.on("agent/disposed", ({ agent }) => this.release(agent, true));
    ctx.on("agent/pre-step", async ({ agent, signal }, next) => {
      // Web creates the Agent before attaching the Session to the Workspace ledger.
      await this.reconcile(agent, signal);
      return next();
    });
    ctx.on("session/event", (session, event) => {
      if (event.type !== "workspace-root/change") return;
      if (event.data.host === undefined) {
        this.scheduleReconcile();
      } else {
        for (const agent of this.agents.keys()) {
          if (agent.session === session) this.release(agent);
        }
      }
    }, { prepend: true });
    ctx.on("domain/changed", (change) => {
      if (change.domain !== "workspace") return;
      // The durable event fires before the entity swaps its snapshot. Revoke immediately and
      // apply new grants only after the registry itself confirms membership.
      for (const [agent, entry] of this.agents) {
        if (entry.workspaceId === undefined) continue;
        if (change.table === "workspaces" && change.key === entry.workspaceId) {
          if (change.operation === "deleted" || !change.value?.sessionIds?.includes(agent.session.id)) this.release(agent);
        } else if (change.table === "" && change.operation === "put" &&
          !change.value?.workspaceIds?.includes(entry.workspaceId)) {
          this.release(agent);
        }
      }
      this.scheduleReconcile();
    });
  }

  supported() {
    return this.active && typeof this.ctx.get?.("sandboxPolicy")?.registerWritableRoot === "function" &&
      typeof this.ctx.get?.("storageDomain")?.open === "function" &&
      typeof this.ctx.get?.("workingDirectory")?.host === "function";
  }

  picker() {
    const capability = this.ctx.get?.("directoryPicker")?.capability?.();
    return capability?.kind === "native" && typeof capability.pick === "function" ? capability : undefined;
  }

  async table() {
    if (!this.supported()) throw new Error("Project directory access is unavailable on this Host.");
    this.opening ??= this.ctx.get("storageDomain").open(projectAccessDomain).catch((error) => {
      this.opening = undefined;
      throw error;
    });
    return (await this.opening).table("projects");
  }

  serial(operation) {
    const result = this.writeTail.then(operation);
    this.writeTail = result.then(() => {}, () => {});
    return result;
  }

  release(agent, forget = false) {
    const entry = this.agents.get(agent);
    if (entry === undefined) return;
    entry.revision++;
    for (const dispose of entry.grants.values()) dispose();
    entry.grants.clear();
    entry.workspaceId = undefined;
    if (forget) this.agents.delete(agent);
  }

  scheduleReconcile() {
    if (!this.active || this.reconcileTask !== undefined) return;
    this.reconcileTask = setImmediate(() => {
      this.reconcileTask = undefined;
      void this.reconcileAll().catch(error => {
        this.ctx.logger?.warn(`session-menu: could not refresh project directory access: ${String(error)}`);
      });
    });
  }

  async reconcileAll() {
    const live = this.ctx.get?.("agents")?.list?.() ?? [];
    await Promise.all([...new Set([...this.agents.keys(), ...live])].map(agent => this.reconcile(agent)));
  }

  /** A path match alone also admits loose Sessions created by cwd. Require ledger membership. */
  ownerOf(session) {
    const owners = this.ctx.workspaceRegistry.list().filter(workspace => workspace.sessionIds.includes(session.id));
    return owners.length === 1 ? owners[0] : undefined;
  }

  /**
   * Extra source folders of the project owning an Agent's Session, for the host's `@file` completion.
   * Only accounted local Sessions of an idle project qualify, mirroring {@link reconcile}'s grant rules.
   */
  async extraDirectories(agent) {
    const session = agent?.session;
    if (session === undefined || session === null || !this.supported()) return [];
    try {
      if (this.ctx.get("workingDirectory").host(session) !== undefined) return [];
      const workspace = this.ownerOf(session);
      if (workspace === undefined || this.editing.has(workspace.id)) return [];
      const record = (await this.table()).get(workspace.id);
      return Array.isArray(record) ? [...record] : [];
    } catch (_error) {
      return [];
    }
  }

  async reconcile(agent, signal) {
    if (!this.supported() || signal?.aborted) return;
    const session = agent.session;
    const workingDirectory = this.ctx.get("workingDirectory");
    let entry = this.agents.get(agent);
    if (entry === undefined) {
      entry = { revision: 0, grants: new Map(), workspaceId: undefined };
      this.agents.set(agent, entry);
    }
    let revision = entry.revision;
    const current = () => this.active && !signal?.aborted && this.agents.get(agent) === entry && entry.revision === revision;
    try {
      const workspace = workingDirectory.host(session) === undefined ? this.ownerOf(session) : undefined;
      if (workspace?.id !== entry.workspaceId) {
        this.release(agent);
        revision = entry.revision;
        entry.workspaceId = workspace?.id;
      }
      if (workspace === undefined) return;
        const table = await this.table();
      if (!current() || this.editing.has(workspace.id)) return;
      const record = table.get(workspace.id);
      const paths = record ?? [];
      for (const [path, dispose] of entry.grants) {
        if (paths.includes(path)) continue;
        dispose();
        entry.grants.delete(path);
      }
      const physicalPaths = await Promise.all(paths.map(async path => {
        try { return await physicalDirectory(path) === path ? path : undefined; }
        catch (_error) { return undefined; }
      }));
      if (!current() || this.editing.has(workspace.id) || table.get(workspace.id) !== record) return;
      if (workingDirectory.host(session) !== undefined || this.ownerOf(session)?.id !== workspace.id) {
        this.release(agent);
        return;
      }
      const valid = new Set(physicalPaths.filter(path => path !== undefined));
      for (const [path, dispose] of entry.grants) {
        if (valid.has(path)) continue;
        dispose();
        entry.grants.delete(path);
      }
      for (const path of valid) {
        if (!entry.grants.has(path)) entry.grants.set(path, this.ctx.get("sandboxPolicy").registerWritableRoot(session, path));
      }
    } catch (error) {
      if (!current()) return;
      this.release(agent);
      this.ctx.logger?.warn(`session-menu: could not apply project directory access: ${String(error)}`);
    }
  }

  async request(invocation, workspaceId, action, edit) {
    const peer = invocation?.peer;
    if (peer?.principal?.kind !== "owner") {
      return projectEditFailure("not-authorized", "Only the Host owner can edit projects.");
    }
    const registry = this.ctx.workspaceRegistry;
    if (!this.supported() || ["create", "delete", "insertBefore"].some(method => typeof registry?.[method] !== "function")) {
      return projectEditFailure("unsupported", "Project directory access is unavailable on this Host.");
    }
    try {
      const workspace = typeof workspaceId === "string" ? registry.get(workspaceId) : undefined;
      if (workspace === undefined) return projectEditFailure("not-found", "Project not found.");
      const signal = AbortSignal.any([invocation.signal, this.lifetime.signal]);
      signal.throwIfAborted();
      const picker = this.picker();
      if (action === "pick") return await this.pick(workspace, peer, picker, signal);
      return await this.serial(async () => {
        const table = await this.table();
        signal.throwIfAborted();
        if (registry.get(workspaceId) !== workspace) return projectEditFailure("not-found", "Project no longer exists.");
        const paths = [...table.get(workspaceId) ?? []];
        if (action === "list") return { ok: true, paths, canAdd: picker !== undefined };
        return this.save(registry, workspace, table, paths, edit, peer, picker !== undefined, signal);
      });
    } catch (error) {
      return projectEditFailure("operation-failed", String(error?.message ?? error));
    }
  }

  async pick(workspace, peer, picker, signal) {
    if (picker === undefined) {
      return projectEditFailure("unsupported", "Adding directory access requires the Host's native folder chooser.");
    }
    if (this.picking) return projectEditFailure("conflict", "The Host folder chooser is already open.");
    this.picking = true;
    try {
      const chosen = await picker.pick(signal);
      signal.throwIfAborted();
      if (chosen === null) return { ok: true, path: null, ticket: null };
      const path = await physicalDirectory(chosen);
      const identity = await lstat(path, { bigint: true });
      signal.throwIfAborted();
      if (!identity.isDirectory()) return projectEditFailure("invalid-edit", "The selected folder is no longer available.");
      if (this.ctx.workspaceRegistry.get(workspace.id) !== workspace) return projectEditFailure("not-found", "Project no longer exists.");
      this.pruneTickets();
      if (this.tickets.size >= PROJECT_TICKET_LIMIT) this.tickets.delete(this.tickets.keys().next().value);
      const ticket = randomUUID();
      this.tickets.set(ticket, { peer, workspace, path, identity, expires: Date.now() + PROJECT_TICKET_TTL_MS });
      return { ok: true, path, ticket };
    } finally {
      this.picking = false;
    }
  }

  pruneTickets() {
    const now = Date.now();
    const registry = this.ctx.workspaceRegistry;
    for (const [ticket, approval] of this.tickets) {
      if (approval.expires <= now || approval.peer.signal?.aborted || registry.get(approval.workspace.id) !== approval.workspace) {
        this.tickets.delete(ticket);
      }
    }
  }

  async save(registry, workspace, table, paths, edit, peer, canAdd, signal) {
    const id = workspace.id;
    if (edit === null || typeof edit !== "object" || Array.isArray(edit) || typeof edit.remove !== "boolean" ||
      !Array.isArray(edit.baselinePaths) || !edit.baselinePaths.every(isDirectoryPath) ||
      !Array.isArray(edit.tickets) || edit.tickets.length > PROJECT_TICKET_LIMIT || !edit.tickets.every(ticket => typeof ticket === "string")) {
      return projectEditFailure("invalid-edit", "Project edit is invalid.");
    }
    if (!sameProjectPaths(paths, edit.baselinePaths)) {
      return projectEditFailure("conflict", "The project's authorized folders changed. Reopen the editor before saving.");
    }

    this.pruneTickets();
    const approvals = new Map();
    for (const ticket of edit.tickets) {
      const approval = this.tickets.get(ticket);
      if (approval?.peer === peer && approval.workspace === workspace) approvals.set(ticket, approval);
    }
    const consume = () => {
      for (const ticket of approvals.keys()) this.tickets.delete(ticket);
    };
    if (edit.remove) {
      const result = await this.commitProjectEdit(id, async () => {
        if (!await registry.delete(id)) return projectEditFailure("not-found", "Project no longer exists.");
        await this.bestEffort(() => this.writeProjectPaths(table, id, paths, []));
        return { ok: true, workspaceId: null, paths: [], canAdd, removed: true };
      });
      if (result.ok) consume();
      return result;
    }

    if (typeof edit.name !== "string" || edit.name.trim() === "" || !isDirectoryPath(edit.primary) ||
      !Array.isArray(edit.paths) || !edit.paths.every(isDirectoryPath) || edit.paths.includes(edit.primary)) {
      return projectEditFailure("invalid-edit", "A project name, primary folder, and valid additional folders are required.");
    }
    const nameBefore = workspace.title;
    const name = edit.name.trim() === nameBefore.trim() ? nameBefore : edit.name.trim();
    const primary = edit.primary;
    const switching = primary !== workspace.path;
    const desired = [...new Set(edit.paths)];
    const picked = new Map([...approvals.values()].map(approval => [approval.path, approval]));
    const allowed = new Set([workspace.path, ...paths]);
    for (const path of [primary, ...desired]) {
      if (allowed.has(path)) continue;
      const approval = picked.get(path);
      if (approval === undefined || !await this.verifyTicket(approval)) {
        return projectEditFailure("path-not-authorized", "Use the Host folder chooser to approve the selected folder.");
      }
    }

    // Revalidate paths becoming roots, including the original primary if explicitly retained as an extra.
    const newRoots = desired.filter(path => !paths.includes(path) && allowed.has(path));
    if (switching && allowed.has(primary)) newRoots.push(primary);
    for (const path of newRoots) {
      if (await physicalDirectory(path).catch(() => undefined) !== path) {
        return projectEditFailure("invalid-edit", "A selected folder is no longer available at its original path.");
      }
    }
    signal.throwIfAborted();
    if (registry.get(id) !== workspace) return projectEditFailure("not-found", "Project no longer exists.");
    if (workspace.title !== nameBefore) return projectEditFailure("conflict", "The project name changed. Reopen the editor before saving.");
    const projects = registry.list();
    if (switching && projects.some(candidate => candidate.id !== id && candidate.path === primary)) {
      return projectEditFailure("conflict", "The primary folder is already registered as another project.");
    }
    if (name !== nameBefore && projects.some(candidate => candidate.id !== id && candidate.title === name)) {
      return projectEditFailure("conflict", "The project name is already in use.");
    }

    let workspaceId = id;
    if (switching) {
      const replacement = await this.switchPrimary(registry, workspace, table, paths, desired, primary, name);
      if (!replacement.ok) return replacement;
      workspaceId = replacement.workspaceId;
    } else if (!sameProjectPaths(paths, desired)) {
      await this.commitProjectEdit(id, async () => {
        if (name !== nameBefore) await workspace.setTitle(name);
        try {
          await this.writeProjectPaths(table, id, paths, desired);
        } catch (error) {
          if (name !== nameBefore && workspace.title === name) await this.bestEffort(() => workspace.setTitle(nameBefore));
          throw error;
        }
      });
    } else if (name !== nameBefore) {
      await workspace.setTitle(name);
    }
    consume();
    return { ok: true, workspaceId, paths: desired, canAdd, removed: false };
  }

  async verifyTicket(approval) {
    try {
      if (await physicalDirectory(approval.path) !== approval.path) return false;
      const info = await lstat(approval.path, { bigint: true });
      return approval.expires > Date.now() && info.isDirectory() &&
        info.dev === approval.identity.dev && info.ino === approval.identity.ino;
    } catch (_error) {
      return false;
    }
  }

  async writeProjectPaths(table, id, before, after) {
    if (sameProjectPaths(before, after)) return;
    if (after.length === 0) await table.delete(id);
    else await table.put(id, after);
  }

  async bestEffort(operation) {
    try { await operation(); }
    catch (error) {
      this.ctx.logger?.warn(`session-menu: could not finish project edit cleanup: ${String(error)}`);
    }
  }

  async commitProjectEdit(id, operation) {
    this.editing.add(id);
    try {
      for (const [agent, entry] of this.agents) {
        if (entry.workspaceId === id) this.release(agent);
      }
      return await operation();
    } finally {
      this.editing.delete(id);
      await this.bestEffort(() => this.reconcileAll());
    }
  }

  async switchPrimary(registry, workspace, table, paths, desired, primary, name) {
    return this.commitProjectEdit(workspace.id, async () => {
      // Registry create can reuse a project registered concurrently. Prove ownership before renaming or deleting it.
      const marker = `${name} (${randomUUID()})`;
      const replacement = await registry.create(primary, marker);
      if (replacement.title !== marker) return projectEditFailure("conflict", "The primary folder is already registered as another project.");
      const id = replacement.id;
      this.editing.add(id);
      try {
        if (replacement.path !== primary) throw new Error("The primary folder resolved to a different directory.");
        await registry.insertBefore(id, workspace.id);
        await replacement.setTitle(name);
        await this.writeProjectPaths(table, id, [], desired);
        if (!await registry.delete(workspace.id)) throw new Error("The original project no longer exists.");
      } catch (error) {
        // The source is still available on normal registry failures. Leave its grants intact.
        await this.bestEffort(() => this.writeProjectPaths(table, id, table.get(id) ?? [], []));
        if (registry.get(id) === replacement && replacement.sessionIds.length === 0 &&
          (replacement.title === name || replacement.title === marker)) {
          await this.bestEffort(() => registry.delete(id));
        }
        throw error;
      } finally {
        this.editing.delete(id);
      }
      await this.bestEffort(() => this.writeProjectPaths(table, workspace.id, paths, []));
      return { ok: true, workspaceId: id };
    });
  }
}

class SessionManagerService extends TypertRemoteService {
  static inject = ["workspaceRegistry"];

  constructor(ctx) {
    super(ctx, "sessionManager");
    this.projectAccess = new ProjectDirectoryAccess(ctx);
  }

  projectDirectoryAccess(workspaceId) {
    return this.projectAccess.request(this.ctx.invocation, workspaceId, "list");
  }

  pickProjectDirectory(workspaceId) {
    return this.projectAccess.request(this.ctx.invocation, workspaceId, "pick");
  }

  saveProjectEdit(workspaceId, edit) {
    return this.projectAccess.request(this.ctx.invocation, workspaceId, "save", edit);
  }

  /** `process.platform` of the host (darwin / win32 / linux): decides the "Reveal in Finder" wording. */
  hostPlatform() {
    return process.platform;
  }
}

markRemoteMethod(SessionManagerService.prototype, "hostPlatform");
markRemoteMethod(SessionManagerService.prototype, "projectDirectoryAccess");
markRemoteMethod(SessionManagerService.prototype, "pickProjectDirectory");
markRemoteMethod(SessionManagerService.prototype, "saveProjectEdit");

export { SessionManagerService, sessionMenuStatusProjection, ProjectDirectoryAccess };
