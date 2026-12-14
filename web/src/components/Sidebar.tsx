import { useEffect, useState } from 'react';
import {
  Archive,
  ArrowUUpLeft,
  ChatCircle,
  Circle,
  FolderOpen,
  GearSix,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  PushPin,
  PushPinSlash,
  SidebarSimple,
  Trash,
  X,
} from '@phosphor-icons/react';
import { apiError } from '../api';
import { useStore } from '../store';
import CollapseCaret from './CollapseCaret';
import EmptyState from './EmptyState';
import NewSessionDialog from './NewSessionDialog';
import ChatSearchDialog from './ChatSearchDialog';
import WorkspaceBar from './WorkspaceBar';
import { ConfirmDialog, TextPromptDialog } from './ui-dialogs';
import type { ProjectInfo, StoredChat } from '../types';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { chatLabel, timeAgo } from '@/lib/labels';
import { BREAKPOINTS, matches, useMediaQuery } from '@/lib/useMediaQuery';
import { cn } from '@/lib/utils';
import Robo from './Robo';
import { isPrivateCwd } from '@/lib/privacy';

const COLLAPSE_KEY = 'cc.sidebar.collapsed';
const PROJECTS_KEY = 'cc.sidebar.projects.open';

/** S1: hover-only affordances, faded in — and permanently half-visible on touch. */
const HOVER_ACTION =
  'hover-actions size-6 touch:size-8 opacity-0 transition-opacity duration-[var(--motion-fast)] ease-[var(--motion-ease)] group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100';

/** §14b: below md there is no rail at all (the header's menu button opens a drawer),
 *  so the stored collapse preference is a desktop-only concern. */
function readCollapsed(): boolean {
  if (!matches(BREAKPOINTS.md)) return true;
  try {
    return localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeCollapsed(v: boolean): void {
  try {
    localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0');
  } catch {}
}

/** The CLI-session browser is secondary to chats — closed unless the user opened it. */
function readProjectsOpen(): boolean {
  try {
    return localStorage.getItem(PROJECTS_KEY) === '1';
  } catch {
    return false;
  }
}

function shortPath(p: string | null, fallback: string): string {
  if (!p) return fallback;
  return p.replace(/^\/home\/[^/]+/, '~');
}

/** S3: one header pattern for every list — caps label left, muted count right. */
function SectionHeader({ label, count }: { label: string; count?: number }) {
  return (
    <div className="flex items-center gap-2 px-3 py-1 text-[11px] tracking-widest text-muted-foreground uppercase">
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && <span className="shrink-0 tabular-nums">{count}</span>}
    </div>
  );
}

/** Placeholder rows while a list is still being fetched. */
function SkeletonRows({ count = 3, className }: { count?: number; className?: string }) {
  return (
    <div className={cn('space-y-1.5 px-3 py-1.5', className)}>
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className="h-4" style={{ width: `${88 - i * 14}%` }} />
      ))}
    </div>
  );
}

function ProjectRow({ p }: { p: ProjectInfo }) {
  const { sessions, loadSessions, resumeChat, chats, setActiveChat } = useStore();
  const [open, setOpen] = useState(false);
  const list = sessions[p.id];
  /** No real path → the session cannot be resumed anywhere. Say so on the row
   *  instead of letting the tap fail silently. */
  const resumable = !!p.path;

  return (
    <div>
      <button
        onClick={() => {
          setOpen(!open);
          if (!open) void loadSessions(p.id);
        }}
        // S7: the label truncates constantly at 288px — the full path is one hover away
        title={p.path ?? p.id}
        aria-expanded={open}
        className="tap-row flex w-full items-center rounded-md px-3 py-1.5 text-left"
      >
        <div className="flex w-full items-center gap-2">
          {/* M4: the one caret, rotating */}
          <CollapseCaret open={open} className="text-muted-foreground" />
          <span className="flex-1 truncate text-sm">{shortPath(p.path, p.id)}</span>
          <span className="text-[11px] tabular-nums text-muted-foreground">{p.sessionCount}</span>
        </div>
      </button>
      {open && (
        <div className="ml-4 border-l border-border">
          {!resumable && (
            <div className="px-3 py-1.5 text-[11px] text-muted-foreground">
              the real directory of this project could not be resolved — these sessions can only be resumed from
              the Terminal tab
            </div>
          )}
          {(list ?? []).map((sess) => {
            const openChat = Object.values(chats).find((c) => c.sessionId === sess.id);
            // S2: title → first prompt → "Untitled · 9m ago". Never the raw id.
            const label = chatLabel({ title: sess.title, prompt: sess.lastPrompt, when: sess.mtime });
            return (
              <button
                key={sess.id}
                onClick={() => {
                  if (openChat) setActiveChat(openChat.chatId);
                  else void resumeChat(p, sess);
                }}
                disabled={!resumable && !openChat}
                className="tap-row flex w-full flex-col justify-center px-3 py-1.5 text-left disabled:opacity-45"
                title={sess.lastPrompt ?? label}
              >
                <div className="flex w-full items-center gap-1.5 text-[13px]">
                  {openChat && <Circle weight="fill" className="size-2 shrink-0 text-primary" />}
                  <span className="truncate">{label}</span>
                </div>
                <div className="text-[11px] text-muted-foreground">{timeAgo(sess.mtime)}</div>
              </button>
            );
          })}
          {list && list.length === 0 && <div className="px-3 py-1 text-xs text-muted-foreground">no sessions</div>}
          {!list && <SkeletonRows count={3} className="pl-3" />}
        </div>
      )}
    </div>
  );
}

/** One chat, one row — open or stored, same anatomy. Open chats float to the top
 *  of the single Chats list with a live status dot instead of living in their own section. */
interface ChatRow {
  id: string;
  label: string;
  sub: string;
  fullPath: string;
  open: boolean;
  running: boolean;
  errored: boolean;
  pinned: boolean;
  title: string | null;
  stored: StoredChat | null;
}

export default function Sidebar() {
  const {
    projects,
    loadProjects,
    loadedProjects,
    chats,
    activeChatId,
    setActiveChat,
    closeChat,
    recentChats,
    moreChats,
    loadMoreChats,
    archivedChats,
    setArchived,
    loadRecentChats,
    loadedRecentChats,
    openStoredChat,
    renameChat,
    togglePin,
    deleteChat,
    setView,
    navOpen,
    setNavOpen,
    workMode,
    privateFolders,
    workspaces,
    activeWorkspaceId,
  } = useStore();
  const [showNew, setShowNew] = useState(false);
  /** the folder a "New chat here" asked for; otherwise the active workspace */
  const [newPath, setNewPath] = useState<string | undefined>(undefined);
  const workspace = workspaces.find((w) => w.id === activeWorkspaceId) ?? null;
  const [showSearch, setShowSearch] = useState(false);
  const [collapsed, setCollapsedState] = useState<boolean>(readCollapsed);
  const [projectsOpen, setProjectsOpenState] = useState<boolean>(readProjectsOpen);
  /** S6: one rename dialog for the whole list — `prompt()` is gone. */
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  /** …and one delete confirmation, for the same reason. Deleting is irreversible. */
  const [deleting, setDeleting] = useState<{ id: string; label: string } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  /** How many stored chats the list shows. It starts short so Projects stays in reach. */
  const [shown, setShown] = useState(12);
  const [loadingMore, setLoadingMore] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  /** §14b: from md up the sidebar is a column (full or rail). Below md it is a
   *  drawer over the content, opened from the header — never a 56px rail eating
   *  a sixth of a 375px screen. */
  const isMdUp = useMediaQuery(BREAKPOINTS.md);
  const drawer = !isMdUp;
  const drawerOpen = drawer && navOpen;

  const byId = new Map(recentChats.map((r) => [r.chat_id, r]));
  // work mode: an open private chat leaves the list too (the server already drops stored ones)
  // a workspace: only chats under its folder (the server scopes the stored list the same way)
  const shownChats = Object.values(chats).filter(
    (c) =>
      !(workMode && isPrivateCwd(c.cwd, privateFolders)) &&
      (!workspace || c.cwd === workspace.path || c.cwd.startsWith(workspace.path + '/')),
  );
  const openRows: ChatRow[] = shownChats.map((c) => {
    const r = byId.get(c.chatId);
    return {
      id: c.chatId,
      label: chatLabel({ title: c.title }),
      sub: shortPath(c.cwd, c.cwd),
      fullPath: c.cwd,
      open: true,
      running: c.running,
      errored: !!c.error,
      pinned: !!r?.pinned,
      title: c.title ?? null,
      stored: r ?? null,
    };
  });
  const storedRow = (r: StoredChat): ChatRow => ({
    id: r.chat_id,
    label: chatLabel({ title: r.title, when: r.updated_at }),
    // "history only": Claude Code has deleted the session — the next message continues from what is stored here
    sub: `${timeAgo(r.updated_at)} · ${r.transcript === 'missing' ? 'history only · ' : ''}${shortPath(r.cwd, r.cwd)}`,
    fullPath: r.cwd,
    open: false,
    running: false,
    errored: r.status === 'error',
    pinned: !!r.pinned,
    title: r.title,
    stored: r,
  });
  const closedChats = recentChats.filter((r) => !chats[r.chat_id]);
  const storedRows: ChatRow[] = closedChats.slice(0, shown).map(storedRow);
  const hasMore = closedChats.length > shown || moreChats;
  const archivedRows: ChatRow[] = archivedChats.filter((r) => !chats[r.chat_id]).map(storedRow);

  async function showMore(): Promise<void> {
    const next = shown + 25;
    setShown(next);
    if (next > closedChats.length && moreChats) {
      setLoadingMore(true);
      await loadMoreChats();
      setLoadingMore(false);
    }
  }
  // open chats first (that IS the "open" indicator's home), then the server's
  // pinned-first / recency order carries the rest
  const rows = [...openRows, ...storedRows];
  const chatsLoading = !loadedRecentChats && rows.length === 0;
  const projectsLoading = !loadedProjects && projects.length === 0;

  useEffect(() => {
    const t = setInterval(() => {
      // a backgrounded tab (phone locked, app switched away) refreshes nothing —
      // the WS reconnect handler reloads the list the moment it comes back
      if (document.visibilityState !== 'visible') return;
      void loadProjects();
      void loadRecentChats();
    }, 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const openSearch = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setShowSearch(true);
      }
    };
    window.addEventListener('keydown', openSearch);
    return () => window.removeEventListener('keydown', openSearch);
  }, []);

  /** Persist on deliberate toggles only — a narrow viewport must not overwrite the desktop preference. */
  function setCollapsed(v: boolean): void {
    setCollapsedState(v);
    writeCollapsed(v);
  }

  function setProjectsOpen(v: boolean): void {
    setProjectsOpenState(v);
    try {
      localStorage.setItem(PROJECTS_KEY, v ? '1' : '0');
    } catch {}
  }

  const dialogs = (
    <>
      {showNew && (
        <NewSessionDialog
          initialPath={newPath ?? workspace?.path}
          onClose={() => {
            setShowNew(false);
            setNewPath(undefined);
          }}
        />
      )}
      {showSearch && <ChatSearchDialog onClose={() => setShowSearch(false)} />}
      <TextPromptDialog
        open={renaming !== null}
        title="Rename chat"
        label="Title"
        placeholder="A name you will recognise later"
        initialValue={renaming?.title ?? ''}
        confirmLabel="Rename"
        onConfirm={(t) => renaming && void renameChat(renaming.id, t)}
        onOpenChange={(o) => {
          if (!o) setRenaming(null);
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        title="Delete chat"
        description={
          <>
            <span className="text-foreground">{deleting?.label}</span> and its whole message history leave the console
            for good. The Claude CLI transcript under <span className="mono">~/.claude</span> is not touched.
          </>
        }
        confirmLabel="Delete"
        onConfirm={() => {
          if (!deleting) return;
          setDeleteError(null);
          void deleteChat(deleting.id).catch((e) => setDeleteError(apiError(e)));
        }}
        onOpenChange={(o) => {
          if (!o) setDeleting(null);
        }}
      />
    </>
  );

  // S5: one <aside> whose width animates; the two content trees swap behind the
  // clip and fade in, so collapsing is a slide rather than a teleport.
  const rail = (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" onClick={() => setCollapsed(false)} aria-label="Expand sidebar">
            <SidebarSimple size={16} />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="right">Expand sidebar</TooltipContent>
      </Tooltip>

      <div className="my-1 h-px w-7 bg-border" />

      <Tooltip>
        <TooltipTrigger asChild>
          <Button size="icon-sm" onClick={() => setShowNew(true)} aria-label="New chat">
            <Plus size={16} weight="bold" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="right">New chat</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" onClick={() => setShowSearch(true)} aria-label="Search chats">
            <MagnifyingGlass size={16} />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="right">Search all chats</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" onClick={() => setCollapsed(false)} aria-label="Chats">
            <ChatCircle size={16} weight={openRows.length > 0 ? 'fill' : 'regular'} />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="right">
          {openRows.length > 0 ? `${openRows.length} open chat${openRows.length > 1 ? 's' : ''}` : 'Chats'}
        </TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" onClick={() => setView('settings')} aria-label="Settings">
            <GearSix size={16} />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="right">Settings</TooltipContent>
      </Tooltip>
    </>
  );

  const renderRow = (row: ChatRow, archived = false) => (
    <div
      key={row.id}
      className={cn(
        'group relative flex items-stretch transition-colors duration-[var(--motion-fast)] ease-[var(--motion-ease)]',
        // the open chat: tinted, with a primary bar on its leading edge
        activeChatId === row.id && 'bg-accent before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-primary',
      )}
    >
      <button
        onClick={() => {
          if (row.open) setActiveChat(row.id);
          else if (row.stored) void openStoredChat(row.stored);
        }}
        className="tap-row min-w-0 flex-1 flex-col justify-center px-3 py-1.5 text-left"
        // S7: title AND working directory both truncate here
        title={`${row.label}\n${row.fullPath}`}
      >
        <div className="flex items-center gap-1.5 text-[13px]">
          <Circle
            weight={row.open ? 'fill' : 'regular'}
            className={cn(
              'size-2 shrink-0',
              row.errored
                ? 'text-destructive'
                : row.open
                  ? row.running
                    ? 'text-highlight'
                    : 'text-primary'
                  : 'text-muted-foreground',
            )}
          />
          <span className="truncate">{row.label}</span>
          {row.pinned && <PushPin size={11} weight="fill" className="shrink-0 text-highlight" />}
        </div>
        <div className="truncate text-[11px] text-muted-foreground">{row.open ? `open · ${row.sub}` : row.sub}</div>
      </button>
      <div className="flex shrink-0 items-center gap-0.5 pr-1.5">
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={() => setRenaming({ id: row.id, title: row.title ?? '' })}
          className={HOVER_ACTION}
          aria-label="Rename chat"
        >
          <PencilSimple size={14} />
        </Button>
        {!archived && (
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => void togglePin(row.id, !row.pinned)}
            className={cn(HOVER_ACTION, 'hover:text-highlight')}
            aria-label={row.pinned ? 'Unpin chat' : 'Pin chat'}
          >
            {row.pinned ? <PushPinSlash size={14} /> : <PushPin size={14} />}
          </Button>
        )}
        {!row.open && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => void setArchived(row.id, !archived)}
                className={HOVER_ACTION}
                aria-label={archived ? 'Move back to Chats' : 'Archive chat'}
              >
                {archived ? <ArrowUUpLeft size={14} /> : <Archive size={14} />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{archived ? 'Move back to Chats' : 'Archive (keeps history, stays searchable)'}</TooltipContent>
          </Tooltip>
        )}
        {row.open && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => closeChat(row.id)}
                className={cn(HOVER_ACTION, 'hover:text-destructive')}
                aria-label="Close chat"
              >
                <X size={14} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Close (stays in history)</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => setDeleting({ id: row.id, label: row.label })}
              className={cn(HOVER_ACTION, 'hover:text-destructive')}
              aria-label="Delete chat"
            >
              <Trash size={14} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Delete permanently</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );

  const full = (
    <>
      <div className="flex items-center gap-2 border-b border-border p-3">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => (drawer ? setNavOpen(false) : setCollapsed(true))}
              aria-label={drawer ? 'Close chats' : 'Collapse sidebar'}
              className="touch:size-9"
            >
              {drawer ? <X size={16} /> : <SidebarSimple size={16} />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">{drawer ? 'Close' : 'Collapse sidebar'}</TooltipContent>
        </Tooltip>
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <Robo size={22} className="shrink-0" />
          <span className="serif truncate text-[14px] font-semibold tracking-tight">Control Cabin</span>
        </span>
        <Button variant="ghost" size="icon-sm" onClick={() => setShowSearch(true)} aria-label="Search chats" className="touch:size-9">
          <MagnifyingGlass size={17} />
        </Button>
        <Button size="xs" onClick={() => setShowNew(true)} className="touch:h-9 touch:px-3 rounded-lg font-semibold shadow-glow">
          <Plus size={14} weight="bold" />
          New
        </Button>
      </div>

      <WorkspaceBar
        onNewChat={(p) => {
          setNewPath(p);
          setShowNew(true);
        }}
      />

      {/* One list. Open chats sort to the top and carry the live dot; everything
          else follows in pinned-then-recent order. No more three-section scan. */}
      <div className="flex-1 overflow-y-auto py-1">
        <SectionHeader label="Chats" count={chatsLoading ? undefined : rows.length} />
        {deleteError && (
          <button
            onClick={() => setDeleteError(null)}
            className="mx-2 mb-1 block w-[calc(100%-1rem)] rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1 text-left text-[11px] text-destructive"
            title="Dismiss"
          >
            could not delete: {deleteError}
          </button>
        )}
        {chatsLoading ? (
          <SkeletonRows count={4} />
        ) : (
          rows.map((row) => renderRow(row))
        )}
        {!chatsLoading && hasMore && (
          <button
            onClick={() => void showMore()}
            disabled={loadingMore}
            className="tap-row w-full px-3 py-1.5 text-left text-[12px] text-muted-foreground hover:text-foreground disabled:opacity-60"
          >
            {loadingMore ? 'Loading…' : 'Show more chats'}
          </button>
        )}
        {archivedRows.length > 0 && (
          <>
            <button
              onClick={() => setArchiveOpen(!archiveOpen)}
              className="tap-row mt-1 flex w-full items-center gap-2 px-3 py-1 text-left text-[11px] tracking-widest text-muted-foreground uppercase hover:text-foreground"
              aria-expanded={archiveOpen}
            >
              <CollapseCaret open={archiveOpen} />
              <span className="min-w-0 flex-1 truncate">Archived</span>
              <span className="shrink-0 tabular-nums">{archivedRows.length}</span>
            </button>
            {archiveOpen && archivedRows.map((row) => renderRow(row, true))}
          </>
        )}
        {!chatsLoading && rows.length === 0 && (
          <EmptyState compact icon={<ChatCircle size={20} />} title="no chats yet" />
        )}
      </div>

      {/* The CLI-session browser: a different animal (filesystem history from
          ~/.claude), so it keeps its own section — collapsed until wanted. */}
      <div className={cn('border-t border-border py-1', projectsOpen && 'max-h-[45%] overflow-y-auto')}>
        <button
          onClick={() => setProjectsOpen(!projectsOpen)}
          className="tap-row flex w-full items-center gap-2 px-3 py-1 text-left text-[11px] tracking-widest text-muted-foreground uppercase hover:text-foreground"
          aria-expanded={projectsOpen}
        >
          <CollapseCaret open={projectsOpen} />
          <span className="min-w-0 flex-1 truncate">Projects & sessions</span>
          {!projectsLoading && <span className="shrink-0 tabular-nums">{projects.length}</span>}
        </button>
        {projectsOpen &&
          (projectsLoading ? (
            <SkeletonRows count={3} />
          ) : projects.length === 0 ? (
            <EmptyState compact icon={<FolderOpen size={20} />} title="no projects yet" />
          ) : (
            projects.map((p) => <ProjectRow key={p.id} p={p} />)
          ))}
      </div>
    </>
  );

  // §14b: two shapes, one component. From md up an <aside> in the row whose width
  // animates between rail and full. Below md nothing sits in the row at all — the
  // list arrives as a drawer over the content, dismissed by the scrim or a pick.
  if (drawer) {
    return (
      <>
        {drawerOpen && (
          <div
            onClick={() => setNavOpen(false)}
            aria-hidden
            className="motion-fast fixed inset-0 z-40 bg-black/60 animate-in fade-in-0"
          />
        )}
        <aside
          // React 19 passes `inert` through: a closed drawer keeps its slide-out
          // animation but leaves the tab order and the accessibility tree
          inert={!drawerOpen}
          className={cn(
            'safe-t fixed inset-y-0 left-0 z-40 flex w-[min(20rem,86vw)] flex-col overflow-hidden border-r border-border bg-card shadow-2xl',
            'transition-transform duration-[var(--motion-base)] ease-[var(--motion-ease)]',
            drawerOpen ? 'translate-x-0' : '-translate-x-full',
          )}
        >
          {/* the drawer is always the full tree — a rail inside a drawer means nothing */}
          <div className="flex h-full min-h-0 w-full flex-col">{full}</div>
          {dialogs}
        </aside>
        {/* dialogs live in the drawer, but "+ New" can also be triggered from a
            closed drawer's dialog state — keep them reachable either way */}
      </>
    );
  }

  return (
    <aside
      className={cn(
        'flex shrink-0 flex-col overflow-hidden border-r border-border bg-card/40',
        'transition-[width] duration-[var(--motion-base)] ease-[var(--motion-ease)]',
        collapsed ? 'w-14' : 'w-72',
      )}
    >
      {/* keyed so the incoming tree fades in while the shell slides to its new width */}
      <div
        key={collapsed ? 'rail' : 'full'}
        className={cn(
          'motion-base flex h-full min-h-0 flex-col animate-in fade-in-0',
          collapsed ? 'w-14 items-center gap-1 py-2' : 'w-72',
        )}
      >
        {collapsed ? rail : full}
      </div>
      {dialogs}
    </aside>
  );
}
