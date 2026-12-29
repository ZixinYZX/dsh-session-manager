<div align="center">

# DSH Session Manager

**Project and session management for DeepSeek Harness: multi-folder project editing, orphan relinking, hover error card, plus archive search, restore, favorites, cross-workspace move, Trash and idle auto-archive**

[简体中文](README.md) · [Apache-2.0](LICENSE)
[![DSH supported through 0.4.0-rc.1](https://img.shields.io/badge/DSH-up%20to%200.4.0--rc.1-2563eb.svg)](#install)


</div>

## Features

### Projects & sidebar

- **Edit project…** (workspace context menu): add several source folders to one project, pick any of them as the primary folder (switching the primary recreates the project and keeps grants), add/remove folders with project write access; rename, remove the project or keep it local.
- **Multi-folder @file completion**: other source folders of a project also feed the composer's `@file` search (fuzzy matching and directory drill-down), and picked candidates are referenced by absolute path.
- **Source-folder shortcuts** (workspace menu): other source folders of a multi-folder project can be revealed in the file manager or turned into their own project with a fresh session.
- **Relink ungrouped sessions**: a button on the 「未分组」 row moves stranded sessions back to a project or folder (detaches from the old workspace and rewrites the session header).
- **Session hover card**: adds the working directory and the last-turn error row (copy the full message in one click); toggled by `hoverError`.
- **Session context menu**: copy working directory, reveal in Finder / File Explorer, favorite / unfavorite, move to workspace.
- **Quick delete**: trash button on archived rows and a bulk delete button in the archived-view header.

### Archive management

- **Two entries**: 「设置 → 归档会话」and an optional sidebar entry opening a main-area panel (`entryLocation`: settings / sidebar / both).
- **Archived / Unarchived / Workspaces / Trash tabs**: search (title + message body, with sidebar search supplement), filter by project / favorites / date, sort, quick preview, restore & open, favorites with "favorites only".
- **Batch operations**: archive / restore / delete with retry-failed-only, archive-by-project, idle-days preview & archive (protects running, pending and favorited sessions), undo the last archive.
- **Auto-archive idle sessions**: archives ordinary sessions idle for longer than `autoArchiveIdleDays` (0 disables; favorites, pinned, archived, subagents and retained sessions are skipped).
- **Move across workspaces** from the session context menu or the relink dialog.
- **Workspace archive**: hide a project from the sidebar without deleting its record, restore it from the Workspaces tab.
- **Cleanup tools**: orphan subagent cleanup, deleted-workspace residue cleanup, session list cache diagnosis & rebuild, reattach history / rebuild workspace from a local folder.
- **Trash (soft delete)**: deleting a session moves its log into Trash first; restore it from the Trash tab (back to its workspace, archive, pin and favorite state) or delete it permanently. Entries older than `trashRetentionDays` (default 30) are purged automatically. Permanent delete and Trash cleanup cascade to subagent sessions.
- **Favorite star** on sidebar rows: all / favorites / none (`sidebarFavoriteStar`).
- **Languages**: 8 built-in languages (简体中文, English, 日本語, Español, Français, Deutsch, Русский, Português); new strings ship in Simplified Chinese / English (others fall back to English).

## Usage

### Where to find things

- **Settings → Archived sessions**: archive management, cleanup and diagnostics.
- **Sidebar navigation icon** (optional): opens the full archive panel in the main area. Switch 「入口展示位置」(entry location) to both / sidebar / settings on the 「侧边栏 → 插件 → DSH Session Manager」 details page.
- **Sidebar & context menus**: session row right-click / 「…」 menu offers favorite, move to workspace, copy working directory, reveal in file manager; workspace right-click offers 「编辑项目…」, 「归档工作区」 and the multi-folder shortcuts.
- **Hover card**: hover a sidebar session row to see the working directory and last error (with a copy button).

### Editing a project

1. Right-click a workspace row and choose 「编辑项目…」.
2. Change the project name; use 「添加文件夹」 to pick another folder through the Host's native directory chooser (this also grants project write access).
3. On each folder you can set it as the primary folder (recreates the project and keeps existing grants) or remove it; at the bottom you can switch between removing the project and keeping it local.
4. Save. Other source folders of a multi-folder project show up in the workspace context menu: reveal them in the file manager, or turn one into its own project with a fresh session.

### Archiving, restoring and undo

- In the 「未归档」 tab, select sessions and archive them from the toolbar, or archive a whole group from the group header. Sorting and filters (project / favorites / date) apply to the current tab.
- **Idle archive**: enter the idle days, click preview, deselect any candidates you want to keep, then confirm. Favorites, the current session, running sessions and sessions waiting for input are skipped automatically. You can also set 「闲置自动归档」 (`autoArchiveIdleDays`) in the plugin settings to let the Host run the same rules periodically (0 disables).
- In the 「已归档」 tab, click a session title to restore & open; use the row button for single restore or select several for batch restore. The last batch archive can be rolled back with 「撤回本次归档」.
- Archiving a session with active work asks for confirmation first (the task is stopped and archived).

### Search and quick preview

- Search matches titles and message bodies (content is searched in batches over the current tab's sessions, with progress and scope shown when there are many sessions).
- A matching snippet appears under the row — click it to open a read-only quick preview (formatted / raw with highlight). Previewing keeps the session archived; 「打开完整会话」 opens it in full.

### Favorites

- Favorite from the hover star on a sidebar row, the session context menu 「收藏 / 取消收藏」, or the star in the archive panel. Star visibility is controlled by `sidebarFavoriteStar` (all / favorites / none).
- 「只看收藏」 in the sidebar view options filters the sidebar to favorited sessions only.

### Moving across workspaces

- Sidebar session right-click / 「…」 menu → 「移动到工作区」 → pick a workspace. Running sessions must finish first; idle retained sessions are released and re-attached automatically.
- The relink button on the 「未分组」 row moves stranded sessions back to a project or folder in one go.

### Archiving a workspace & restoring history

- Workspace right-click → 「归档工作区」: the project is hidden from the sidebar without deleting its record or changing its sessions' archive state. If tasks are still running or waiting for approval, a confirmation notes that they keep running in the background.
- Restore from 「设置 → 归档会话 → 工作区」or by adding a workspace for the same folder again.
- The history section on the same tab lists sessions that were left unlinked after a workspace was removed or rebuilt. When the folder still exists, use 「重新关联会话」 or 「恢复工作区」; when the folder is gone, clean the residue from the cleanup cards (DSH data only — local folders are never touched).

### Cleanup and diagnostics

The organizer cards in 「设置 → 归档会话」 appear as needed: orphan subagents, deleted-workspace residue, sessions missing a list cache, and unlinked history folders. Each has a confirmation dialog and failure details; cleanup only touches DSH session logs, caches and bookkeeping, never local project folders, and is blocked while active sessions are detected.

### Delete and Trash

- Entry points: session context menu 「删除会话」, the trash button on archived rows, and batch delete in the archive panel.
- The confirmation states the scope (including child agents). Confirming moves the session log into Trash first (kept for 30 days by default, adjustable via `trashRetentionDays`; 0 keeps forever) and cleans workspace accounting, archive/pin markers, favorites and projection cache.
- In 「设置 → 归档会话 → 回收站」 you can review deleted sessions: 「恢复」 moves the files back and restores the original workspace, archive/pin and favorite state; 「彻底删除」 / 「清空回收站」 permanently removes the files in Trash (with confirmation, irreversible). Deleting a parent session brings its subagent sessions into Trash too, and they follow the parent when restored or purged.
- The Host periodically purges Trash entries older than the retention period.

## Settings

Open 「侧边栏 → 插件 → DSH Session Manager」 or edit the plugin config in the Host:

- `entryLocation`: `settings` (default) / `sidebar` / `both`
- `sidebarFavoriteStar`: `all` (default) / `favorites` / `none`
- `hoverError`: default on; when off the hover card no longer shows or queries the last error
- `autoArchiveIdleDays`: periodically auto-archive ordinary sessions idle for more than this many days; default `0` (off), range `0`–`36500`
- `trashRetentionDays`: permanently delete Trash entries older than this many days; default `30`, `0` keeps them forever

## Install

```powershell
dsh plugin --profile web add github:ZixinYZX/dsh-session-manager
```

Restart DSH and hard-refresh the browser (`Ctrl+Shift+R`).

- Host range: `engines.dsh: >=0.2.2-rc.1` (no upper bound; development baseline `0.4.0-rc.1`).
- Verified milestone hosts: `0.2.2-rc.1`, `0.2.2-rc.5`, `0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0-rc.3`, `0.3.0-rc.4`, `0.3.0-rc.5`, `0.4.0-rc.1`.

## Development

```powershell
pnpm install --frozen-lockfile
pnpm build        # tsc --noEmit + esbuild -> lib/ + package check
pnpm test         # build + node --import tsx --test test/*.test.mjs
```

- `src/`: host and client TypeScript sources (strict typecheck, no `any`).
- `scripts/`: build, release, and version-matrix scripts (TypeScript, run natively by Node, covered by `pnpm typecheck`).
- `src/legacy/`: legacy compatibility code (`// @ts-nocheck`, excluded from the strict type gate).
- The browser half uses official `contextMenus` / `slots` / `remote.desktopFiles`; no custom HTTP routes.

## Known trade-offs

- No custom HTTP routes: opening paths and copying go through the kernel `remote.desktopFiles` and official `contextMenus`.
- Plugin settings are limited to the 5 native plugin config fields above.
- Low-frequency diagnostics stay on demand; idle auto-archive and Trash expiry run on the Host's periodic maintenance task (reading live config every round).
- Trash files live in a `session-manager-trash` folder next to the persistence storage root; restoring requires the original location to be free, and conflicts or missing files are reported in the Trash tab.
- Features without an official Host API yet (project edit dialog, relink button, hover card extras, sidebar favorite star, workspace hiding) are implemented through page DOM adaptation and may need updates when the Host UI changes significantly.

## License

[Apache License 2.0](LICENSE) © big-head-pigeon (third-party notices in `NOTICE`)