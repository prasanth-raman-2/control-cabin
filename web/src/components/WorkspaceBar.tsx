import { useState, type ReactNode } from 'react';
import {
  Brain,
  ChatCircleText,
  Code,
  DotsThree,
  FolderOpen,
  GitDiff,
  MagnifyingGlass,
  Plus,
  TerminalWindow,
} from '@phosphor-icons/react';
import { useStore } from '../store';
import type { Workspace } from '../types';
import { ConfirmDialog, TextPromptDialog } from './ui-dialogs';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * The few folders someone actually works in, one tap away. Picking one scopes the
 * chat list to chats under it and puts that folder behind every action below it:
 * a new chat, a terminal, the file browser, Review (git changes) and Memory.
 * "All" lifts the scope. The list lives on the server; the choice is per device.
 */
export default function WorkspaceBar({ onNewChat }: { onNewChat: (path: string) => void }) {
  const workspaces = useStore((s) => s.workspaces);
  const activeId = useStore((s) => s.activeWorkspaceId);
  const setActive = useStore((s) => s.setActiveWorkspace);
  const save = useStore((s) => s.saveWorkspaces);
  const projects = useStore((s) => s.projects);
  const home = useStore((s) => s.home);
  const active = workspaces.find((w) => w.id === activeId) ?? null;

  const [adding, setAdding] = useState<'path' | { path: string } | null>(null);
  const [renaming, setRenaming] = useState<Workspace | null>(null);
  const [removing, setRemoving] = useState<Workspace | null>(null);

  // folders Claude Code has sessions in, not yet pinned — the likeliest next workspace
  const suggestions = projects
    .map((p) => p.path)
    .filter((p): p is string => !!p && !workspaces.some((w) => w.path === p))
    .slice(0, 6);

  async function add(path: string, name: string) {
    const before = new Set(workspaces.map((w) => w.id));
    if (await save([...workspaces, { id: '', name, path }])) {
      // the server normalises paths (~, symlinks), so find the new one by its id
      const added = useStore.getState().workspaces.find((w) => !before.has(w.id));
      if (added) setActive(added.id);
    }
  }

  const chip = (label: string, on: boolean, onClick: () => void, title?: string) => (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={on}
      className={cn(
        'shrink-0 rounded-md border px-2 py-1 text-[12px] leading-none transition-colors touch:py-1.5',
        on
          ? 'border-primary/50 bg-primary/15 font-semibold text-foreground'
          : 'border-border text-muted-foreground hover:bg-accent hover:text-accent-foreground',
      )}
    >
      {label}
    </button>
  );

  const action = (label: string, icon: ReactNode, onClick: () => void) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" className="touch:size-8" onClick={onClick} aria-label={label}>
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );

  return (
    <div className="border-b border-border px-2 pt-2 pb-1.5">
      <div className="flex flex-wrap items-center gap-1">
        {chip('All', !active, () => setActive(null), 'Every chat')}
        {workspaces.map((w) => chip(w.name, w.id === activeId, () => setActive(w.id), w.path))}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-xs" className="touch:size-8" aria-label="Add a workspace">
              <Plus size={13} weight="bold" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-72">
            {suggestions.map((p) => (
              <DropdownMenuItem key={p} onSelect={() => setAdding({ path: p })}>
                <FolderOpen />
                <span className="truncate">{home && p.startsWith(home) ? '~' + p.slice(home.length) : p}</span>
              </DropdownMenuItem>
            ))}
            {suggestions.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem onSelect={() => setAdding('path')}>
              <Plus />
              Another folder…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {active && (
        <div className="mt-1.5 flex items-center gap-0.5">
          {action('New chat here', <ChatCircleText size={15} />, () => onNewChat(active.path))}
          {action('Terminal here', <TerminalWindow size={15} />, () => useStore.getState().openTerminalAt(active.path, 'shell', active.name))}
          {action('Find a file', <MagnifyingGlass size={15} />, () => useStore.getState().openFileFinder(active.path))}
          {action('Browse files', <FolderOpen size={15} />, () => void useStore.getState().openFile(active.path))}
          {useStore.getState().vscode.available &&
            action('Open in VS Code', <Code size={15} />, () => useStore.getState().openCode(active.path))}
          {action('Review changes', <GitDiff size={15} />, () => useStore.getState().openReview(active.path))}
          {action('Claude setup: memory, skills, agents, MCP', <Brain size={15} />, () => useStore.getState().openMemory(active.path))}
          <span className="flex-1" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-xs" className="touch:size-8" aria-label={`Manage ${active.name}`}>
                <DotsThree size={16} weight="bold" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setRenaming(active)}>Rename</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(active)}>
                Remove from workspaces
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      <TextPromptDialog
        open={adding === 'path'}
        title="Add a workspace"
        description="A folder you work in. It may hold one repo or several."
        label="Folder"
        placeholder="~/projects/my-project"
        confirmLabel="Next"
        // the dialog closes itself after onConfirm — only clear when it is still this step,
        // or the folder just entered would be dropped before the name step opens
        onOpenChange={(o) => !o && setAdding((a) => (a === 'path' ? null : a))}
        onConfirm={(path) => setAdding({ path: path.trim() })}
      />
      <TextPromptDialog
        open={typeof adding === 'object' && adding !== null}
        title="Name this workspace"
        description={typeof adding === 'object' && adding ? adding.path : undefined}
        label="Name"
        initialValue={
          typeof adding === 'object' && adding
            ? (adding.path.split('/').filter(Boolean).pop() ?? '').replace(/^\w/, (c) => c.toUpperCase())
            : ''
        }
        confirmLabel="Add"
        onOpenChange={(o) => !o && setAdding(null)}
        onConfirm={(name) => {
          if (typeof adding === 'object' && adding) void add(adding.path, name.trim() || adding.path);
          setAdding(null);
        }}
      />
      <TextPromptDialog
        open={!!renaming}
        title="Rename workspace"
        label="Name"
        initialValue={renaming?.name ?? ''}
        confirmLabel="Rename"
        onOpenChange={(o) => !o && setRenaming(null)}
        onConfirm={(name) => {
          if (renaming && name.trim()) void save(workspaces.map((w) => (w.id === renaming.id ? { ...w, name: name.trim() } : w)));
          setRenaming(null);
        }}
      />
      <ConfirmDialog
        open={!!removing}
        title={`Remove “${removing?.name ?? ''}”?`}
        description="Only the shortcut goes. The folder, its files and its chats are not touched."
        confirmLabel="Remove"
        destructive
        onOpenChange={(o) => !o && setRemoving(null)}
        onConfirm={() => {
          if (removing) void save(workspaces.filter((w) => w.id !== removing.id));
          setRemoving(null);
        }}
      />
    </div>
  );
}
