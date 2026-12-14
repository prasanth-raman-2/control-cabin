import { useEffect, useState } from 'react';
import { ArrowClockwise, Circle } from '@phosphor-icons/react';
import { wsc } from '../ws';
import { useStore } from '../store';
import type { ChatState } from '../types';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * The chat's MCP servers and whether each is connected — they connect in the
 * background, so "the tool isn't there" is often "the server failed". Asked for when
 * the menu opens; only a live session can answer (none is started just to look).
 */
export default function McpStatus({ chat }: { chat: ChatState }) {
  const [asked, setAsked] = useState(0);
  const [reconnecting, setReconnecting] = useState<string | null>(null);
  useEffect(() => {
    wsc.send({ type: 'chat.mcp_status', chatId: chat.chatId });
  }, [chat.chatId, asked]);
  useEffect(() => setReconnecting(null), [chat.mcp?.at]);

  const mcp = chat.mcp;
  if (!mcp) return <div className="px-2 pb-1.5 text-xs text-muted-foreground">checking…</div>;
  if (!mcp.servers)
    return (
      <div className="px-2 pb-1.5 text-xs text-muted-foreground">
        {/no running chat/i.test(mcp.error ?? '') ? 'Starts with the next message.' : mcp.error || 'Not available.'}
      </div>
    );
  if (!mcp.servers.length) return <div className="px-2 pb-1.5 text-xs text-muted-foreground">none configured</div>;
  return (
    <div className="space-y-1 px-2 pb-1.5">
      {mcp.servers.map((s) => (
        <div key={s.name} className="flex items-center gap-2 text-xs">
          <Circle
            weight="fill"
            className={cn(
              'size-2 shrink-0',
              s.status === 'connected' ? 'text-primary' : s.status === 'pending' ? 'text-highlight' : s.status === 'disabled' ? 'text-muted-foreground' : 'text-destructive',
            )}
          />
          <span className="min-w-0 flex-1 truncate" title={s.error}>
            {s.name}
            <span className="text-muted-foreground"> · {s.status === 'needs-auth' ? 'needs sign-in' : s.status}{s.tools != null ? ` · ${s.tools} tools` : ''}</span>
          </span>
          {(s.status === 'failed' || s.status === 'needs-auth') && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Reconnect ${s.name}`}
              disabled={reconnecting === s.name}
              onClick={(e) => {
                e.preventDefault();
                setReconnecting(s.name);
                wsc.send({ type: 'chat.mcp_reconnect', chatId: chat.chatId, name: s.name });
              }}
            >
              <ArrowClockwise className={cn(reconnecting === s.name && 'animate-spin')} />
            </Button>
          )}
        </div>
      ))}
      <div className="flex gap-3">
        <button type="button" className="text-[11px] text-muted-foreground hover:text-foreground" onClick={(e) => (e.preventDefault(), setAsked((n) => n + 1))}>
          refresh
        </button>
        <button type="button" className="text-[11px] text-muted-foreground hover:text-foreground" onClick={() => useStore.getState().openMemory(chat.cwd, 'mcp')}>
          manage…
        </button>
      </div>
    </div>
  );
}
