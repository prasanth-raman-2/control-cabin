import { useStore } from '../store';
import ChangesView from './ChangesView';
import { cn } from '@/lib/utils';

/** True when `a` is `b` or lives under it. */
function within(a: string, b: string): boolean {
  return a === b || a.startsWith(b + '/');
}

/**
 * Review: uncommitted git changes under one folder — a workspace (often a folder of
 * several repos) or a chat's own folder. "Ask Claude to review" goes to the open chat
 * when it works in the repo being reviewed, otherwise to a new chat started at that repo.
 */
export default function ReviewView() {
  const reviewRoot = useStore((s) => s.reviewRoot);
  const workspaces = useStore((s) => s.workspaces);
  const activeWorkspace = useStore((s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId) ?? null);
  const home = useStore((s) => s.home);
  const activeChat = useStore((s) => (s.activeChatId ? s.chats[s.activeChatId] ?? null : null));
  const root = reviewRoot ?? activeWorkspace?.path ?? activeChat?.cwd ?? home;
  const short = (p: string) => (home && p.startsWith(home) ? '~' + p.slice(home.length) : p);

  const choices = [
    ...workspaces.map((w) => ({ label: w.name, path: w.path })),
    ...(activeChat && !workspaces.some((w) => w.path === activeChat.cwd) ? [{ label: 'This chat’s folder', path: activeChat.cwd }] : []),
  ];

  /** `repoRoot` is the repo being reviewed — under a folder of repos it is not the review root. */
  function ask(text: string, repoRoot: string) {
    const s = useStore.getState();
    const chat = s.activeChatId ? s.chats[s.activeChatId] : null;
    const trim = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);
    const repo = trim(repoRoot);
    const cwd = chat ? trim(chat.cwd) : '';
    if (chat && (within(cwd, repo) || within(repo, cwd))) {
      s.setActiveChat(chat.chatId);
      s.setView('chat');
      s.sendMessage(chat.chatId, text);
      return;
    }
    const id = s.newChat(repo);
    s.sendMessage(id, text);
  }

  if (!root) return null;
  return (
    <div className="flex h-full flex-col">
      {/* ChangesView titles itself; this row only switches between folders worth reviewing */}
      {choices.length > 1 && (
        <div className="safe-x flex flex-wrap items-center justify-end gap-1.5 border-b border-border px-3 py-1.5">
          <span className="mr-auto text-[11px] text-muted-foreground">Review</span>
          {choices.map((c) => (
            <button
              key={c.path}
              type="button"
              onClick={() => s().openReview(c.path)}
              title={short(c.path)}
              className={cn(
                'rounded-md border px-2 py-1 text-[12px] leading-none',
                c.path === root ? 'border-primary/50 bg-primary/15 font-semibold' : 'border-border text-muted-foreground hover:bg-accent',
              )}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1">
        <ChangesView key={root} root={root} onAsk={ask} />
      </div>
    </div>
  );
}

function s() {
  return useStore.getState();
}
