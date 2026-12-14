import { useEffect, useState } from 'react';
import { CircleNotch, MagnifyingGlass } from '@phosphor-icons/react';
import { api, apiError } from '../api';
import { useStore } from '../store';
import { chatLabel, timeAgo } from '@/lib/labels';
import type { ChatSearchHit, ChatSearchResponse, ProjectInfo, SessionSummary } from '../types';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

export default function ChatSearchDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<ChatSearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setResult(null); setError(null); setLoading(false); return; }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    setLoading(true);
    const fetchResults = async () => {
      try {
        const scope = useStore.getState().workMode ? '&scope=work' : '';
        const next = await api.get<ChatSearchResponse>(`/api/chat-search?q=${encodeURIComponent(q)}${scope}`);
        if (cancelled) return;
        setResult(next);
        setError(null);
        setLoading(false);
        if (next.indexing) timer = setTimeout(fetchResults, 1000);
      } catch (e) {
        if (!cancelled) { setError(apiError(e)); setLoading(false); }
      }
    };
    timer = setTimeout(fetchResults, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query]);

  async function openHit(hit: ChatSearchHit) {
    if (!hit.cwd) return;
    const state = useStore.getState();
    // a console chat — including one whose transcript Claude Code has deleted — opens as itself
    if (hit.chatId && (await state.openChatById(hit.chatId))) {
      state.setChatSearchTarget(hit.chatId, hit.matchText);
      onClose();
      return;
    }
    if (!hit.projectId || !hit.sessionId) return;
    const existing = Object.values(state.chats).find((c) => c.sessionId === hit.sessionId);
    if (existing) {
      state.setActiveChat(existing.chatId);
      state.setChatSearchTarget(existing.chatId, hit.matchText);
      onClose();
      return;
    }
    const stored = state.recentChats.find((c) => c.session_id === hit.sessionId);
    if (stored) {
      await state.openStoredChat(stored);
      state.setChatSearchTarget(stored.chat_id, hit.matchText);
      onClose();
      return;
    }
    const project: ProjectInfo = { id: hit.projectId, path: hit.cwd, sessionCount: 1, lastActivity: hit.mtime };
    const session: SessionSummary = { id: hit.sessionId, projectId: hit.projectId,
      title: hit.title, lastPrompt: hit.lastPrompt, mtime: hit.mtime, sizeBytes: 0 };
    const chatId = await state.resumeChat(project, session);
    state.setChatSearchTarget(chatId, hit.matchText);
    onClose();
  }

  const hits = result?.hits ?? [];
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-describedby={undefined} className="sm:max-w-[620px]">
        <DialogHeader><DialogTitle>Search chats</DialogTitle></DialogHeader>
        <div className="relative">
          <MagnifyingGlass size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]?.cwd) void openHit(hits[0]); }}
            placeholder="Search messages, titles, or projects" className="pl-9" />
        </div>
        <div className="max-h-[min(60dvh,500px)] min-h-32 space-y-1 overflow-y-auto" aria-live="polite">
          {error && <p className="px-2 py-3 text-sm text-destructive">Search failed: {error}</p>}
          {query.trim().length < 2 && <p className="px-2 py-3 text-sm text-muted-foreground">Type at least two characters to search every console chat and every Claude Code session on this machine.</p>}
          {result?.indexing && <p className="flex items-center gap-2 px-2 py-2 text-xs text-muted-foreground"><CircleNotch size={14} className="animate-spin" /> Indexing conversations {result.progress.total ? `${result.progress.done} of ${result.progress.total}` : '…'} — results appear as they are found</p>}
          {loading && !result && <p className="px-2 py-3 text-sm text-muted-foreground">Searching…</p>}
          {result && !result.indexing && hits.length === 0 && <p className="px-2 py-3 text-sm text-muted-foreground">No conversations match “{query.trim()}”.</p>}
          {hits.map((hit) => (
            <button key={hit.chatId ?? `${hit.projectId}/${hit.sessionId}`} disabled={!hit.cwd} onClick={() => void openHit(hit)}
              className="w-full rounded-md px-3 py-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:opacity-50">
              <div className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium">{chatLabel({ title: hit.title, prompt: hit.lastPrompt, when: hit.mtime })}</span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{timeAgo(hit.mtime)}</span>
              </div>
              <div className="truncate text-[11px] text-muted-foreground">{hit.cwd ?? hit.projectId}</div>
              <div className="mt-1 line-clamp-2 text-xs text-foreground/80">{hit.role === 'title' ? 'Title · ' : hit.role === 'user' ? 'You · ' : 'Claude · '}{hit.snippet}</div>
              {!hit.cwd && <div className="text-[11px] text-muted-foreground">Working directory unavailable</div>}
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
