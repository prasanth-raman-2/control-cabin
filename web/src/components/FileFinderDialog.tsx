import { useEffect, useRef, useState } from 'react';
import { CircleNotch, File as FileIcon, MagnifyingGlass } from '@phosphor-icons/react';
import { api, apiError } from '../api';
import { useStore } from '../store';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

interface FindResponse {
  root: string;
  total: number;
  truncated: boolean;
  results: { rel: string; path: string }[];
}

/**
 * Find a file in a workspace (or a chat's folder) by typing part of its name, then
 * open it in the code view. Arrow keys work, but a tap on a result is all it needs.
 */
export default function FileFinderDialog() {
  const root = useStore((s) => s.fileFinderRoot);
  const close = () => useStore.getState().openFileFinder(null);
  const home = useStore((s) => s.home);
  const [q, setQ] = useState('');
  const [res, setRes] = useState<FindResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    // a path chip that matched several files opens this with the path already typed
    setQ(useStore.getState().fileFinderQuery);
    setRes(null);
    setSel(0);
    setError(null);
  }, [root]);

  useEffect(() => {
    if (!root || !q.trim()) {
      // retire any search still in flight: its results must not land under an empty query
      seq.current++;
      setRes(null);
      setLoading(false);
      setError(null);
      return;
    }
    const mine = ++seq.current;
    setLoading(true);
    const t = setTimeout(() => {
      api
        .get<FindResponse>(`/api/files/find?root=${encodeURIComponent(root)}&q=${encodeURIComponent(q)}&limit=60`)
        .then((r) => {
          if (mine !== seq.current) return;
          setRes(r);
          setSel(0);
          setError(null);
        })
        .catch((e) => mine === seq.current && setError(apiError(e)))
        .finally(() => mine === seq.current && setLoading(false));
    }, 120);
    return () => clearTimeout(t);
  }, [q, root]);

  function open(path: string) {
    const line = useStore.getState().fileFinderLine;
    close();
    void useStore.getState().openFile(path, line ? { line } : undefined);
  }

  const results = res?.results ?? [];
  const short = (p: string) => (home && p.startsWith(home) ? '~' + p.slice(home.length) : p);

  return (
    <Dialog open={!!root} onOpenChange={(o) => !o && close()}>
      <DialogContent className="top-[12vh] flex max-h-[76vh] translate-y-0 flex-col gap-3 p-4 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="serif">Find a file</DialogTitle>
          <DialogDescription className="mono truncate text-xs">{root ? short(root) : ''}</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <MagnifyingGlass size={15} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), setSel((i) => Math.min(results.length - 1, i + 1)));
              else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((i) => Math.max(0, i - 1)));
              else if (e.key === 'Enter') {
                e.preventDefault();
                // while a search is running the list still belongs to the previous query
                if (!loading && results[sel]) open(results[sel].path);
              }
            }}
            placeholder="part of a file name, e.g. views.py or chat app config"
            className="pl-8"
          />
          {loading && <CircleNotch size={14} className="absolute top-1/2 right-2.5 -translate-y-1/2 animate-spin text-muted-foreground" />}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {error && <div className="px-1 text-sm text-destructive">{error}</div>}
          {!q.trim() && <div className="px-1 py-6 text-center text-sm text-muted-foreground">Type to search file names in this folder.</div>}
          {q.trim() && res && results.length === 0 && !loading && (
            <div className="px-1 py-6 text-center text-sm text-muted-foreground">No file names match.</div>
          )}
          {results.map((r, i) => {
            const slash = r.rel.lastIndexOf('/');
            return (
              <button
                key={r.path}
                type="button"
                onClick={() => open(r.path)}
                onMouseEnter={() => setSel(i)}
                className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left', i === sel && 'bg-accent text-accent-foreground')}
              >
                <FileIcon size={14} className="shrink-0 text-muted-foreground" />
                <span className="min-w-0">
                  <span className="block truncate text-[13px]">{r.rel.slice(slash + 1)}</span>
                  {slash > 0 && <span className="mono block truncate text-[11px] text-muted-foreground">{r.rel.slice(0, slash)}</span>}
                </span>
              </button>
            );
          })}
          {res?.truncated && (
            <div className="px-1 pt-2 text-[11px] text-muted-foreground">
              This folder is very large — only the first {res.total.toLocaleString()} files are searched.
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
