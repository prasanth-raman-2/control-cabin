/**
 * The live tasks (subagents, background shells, workflows) of ONE CLI process.
 *
 * The SDK reports them two ways: edge events (`task_started` → `task_progress`… →
 * `task_updated`/`task_notification`) for every task, foreground or background, and a
 * level signal (`background_tasks_changed`, REPLACE semantics) for background tasks
 * only. A client that reloads, or opens the chat on another device, replays history
 * and cannot tell which of those tasks are still alive — so the session keeps the
 * set here and `sync.state` hands it out. It dies with the process (the SDK says the
 * level is per-process), which is exactly the lifetime of a ChatSession.
 */
export interface LiveTask {
  taskId: string;
  /** local_agent | local_bash | local_workflow | … */
  type: string;
  subagentType?: string;
  description: string;
  /** the Agent tool call that launched it — its subagent events carry this as parent_tool_use_id */
  toolUseId?: string;
  /** false while the launching tool call blocks on it */
  background: boolean;
  /** what the agent was asked, trimmed */
  prompt?: string;
  startedAt: number;
  toolUses?: number;
  lastTool?: string;
  activity?: string;
}

const END = new Set(['completed', 'failed', 'killed', 'stopped']);
const PROMPT_MAX = 4000;

export class TaskTracker {
  private tasks = new Map<string, LiveTask>();

  /** Feed every SDK message through; non-task messages are ignored. */
  observe(m: any): void {
    if (m?.type !== 'system' || typeof m.subtype !== 'string') return;
    const id: string | undefined = typeof m.task_id === 'string' ? m.task_id : undefined;
    switch (m.subtype) {
      case 'task_started': {
        if (!id || m.ambient || m.skip_transcript) return;
        const prev = this.tasks.get(id);
        this.tasks.set(id, {
          ...prev,
          taskId: id,
          type: m.task_type ?? prev?.type ?? 'task',
          subagentType: m.subagent_type ?? prev?.subagentType,
          description: m.description ?? prev?.description ?? '',
          toolUseId: m.tool_use_id ?? prev?.toolUseId,
          background: m.is_backgrounded ?? prev?.background ?? false,
          // a resumed run may come without a prompt: keep the earlier one
          prompt: typeof m.prompt === 'string' ? m.prompt.slice(0, PROMPT_MAX) : prev?.prompt,
          startedAt: prev?.startedAt ?? Date.now(),
        });
        return;
      }
      case 'task_progress': {
        const t = id && this.tasks.get(id);
        if (!t) return;
        t.toolUses = m.usage?.tool_uses ?? t.toolUses;
        t.lastTool = m.last_tool_name ?? t.lastTool;
        t.activity = m.summary || t.activity;
        return;
      }
      case 'task_updated': {
        if (!id) return;
        const patch = m.patch ?? {};
        if (END.has(patch.status)) {
          this.tasks.delete(id);
          return;
        }
        const t = this.tasks.get(id);
        if (!t) return;
        if (typeof patch.is_backgrounded === 'boolean') t.background = patch.is_backgrounded;
        if (typeof patch.description === 'string') t.description = patch.description;
        return;
      }
      case 'task_notification':
        if (id) this.tasks.delete(id);
        return;
      case 'background_tasks_changed': {
        const list: any[] = Array.isArray(m.tasks) ? m.tasks : [];
        const live = new Set<string>();
        for (const e of list) {
          if (typeof e?.task_id !== 'string' || e.ambient) continue;
          live.add(e.task_id);
          const prev = this.tasks.get(e.task_id);
          this.tasks.set(e.task_id, {
            ...prev,
            taskId: e.task_id,
            type: e.task_type ?? prev?.type ?? 'task',
            subagentType: e.subagent_type ?? prev?.subagentType,
            description: e.description ?? prev?.description ?? '',
            background: true,
            startedAt: prev?.startedAt ?? Date.now(),
          });
        }
        // REPLACE semantics for the background set; foreground tasks are not in it
        for (const [tid, t] of this.tasks) if (t.background && !live.has(tid)) this.tasks.delete(tid);
        return;
      }
    }
  }

  list(): LiveTask[] {
    return [...this.tasks.values()].map((t) => ({ ...t }));
  }

  clear(): void {
    this.tasks.clear();
  }
}
