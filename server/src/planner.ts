/**
 * Todos and calendar events. Small on purpose: the value is that the morning
 * briefing can read them, so a personal list stops being decoration.
 *
 * Every mutation broadcasts `planner.changed` so open clients refetch — the
 * lists are tiny and a refetch is simpler than reconciling patches.
 */
import type { FastifyInstance } from 'fastify';
import { askAi } from './ai.js';
import * as store from './db.js';
import { broadcast } from './ws.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/;

function id(params: unknown): number | null {
  const n = Number((params as { id?: string })?.id);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function str(v: unknown, max = 2000): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
}

/** Local YYYY-MM-DD, optionally shifted by whole days. */
export function localDate(offsetDays = 0, timeZone?: string): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || undefined,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function registerPlannerRoutes(app: FastifyInstance): void {
  // ---- todos --------------------------------------------------------------
  app.get('/api/todos', async () => store.listTodos());

  app.post('/api/todos', async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const text = str(b.text);
    if (!text) return reply.code(400).send({ error: 'text is required' });
    const due = typeof b.due === 'string' && ISO_DATE.test(b.due) ? b.due : null;
    const priority = [0, 1, 2].includes(Number(b.priority)) ? Number(b.priority) : 1;
    const repeat = store.REPEATS.includes(b.repeat as store.Repeat) ? (b.repeat as store.Repeat) : 'none';
    const row = store.addTodo({ text, due, priority, repeat, source: b.source === 'briefing' ? 'briefing' : 'user' });
    broadcast({ type: 'planner.changed', kind: 'todos' });
    return row;
  });

  app.patch('/api/todos/:id', async (req, reply) => {
    const todoId = id(req.params);
    if (!todoId) return reply.code(400).send({ error: 'bad id' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const patch: Parameters<typeof store.updateTodo>[1] = {};
    if (b.text !== undefined) {
      const text = str(b.text);
      if (!text) return reply.code(400).send({ error: 'text cannot be empty' });
      patch.text = text;
    }
    if (b.done !== undefined) patch.done = b.done ? 1 : 0;
    if (b.due !== undefined) patch.due = typeof b.due === 'string' && ISO_DATE.test(b.due) ? b.due : null;
    if (b.priority !== undefined && [0, 1, 2].includes(Number(b.priority))) patch.priority = Number(b.priority);
    if (b.repeat !== undefined && store.REPEATS.includes(b.repeat as store.Repeat)) patch.repeat = b.repeat as store.Repeat;
    const row = store.updateTodo(todoId, patch);
    if (!row) return reply.code(404).send({ error: 'no such todo' });
    broadcast({ type: 'planner.changed', kind: 'todos' });
    return row;
  });

  app.delete('/api/todos/:id', async (req, reply) => {
    const todoId = id(req.params);
    if (!todoId) return reply.code(400).send({ error: 'bad id' });
    if (!store.deleteTodo(todoId)) return reply.code(404).send({ error: 'no such todo' });
    broadcast({ type: 'planner.changed', kind: 'todos' });
    return { ok: true };
  });

  /**
   * Turn one todo into steps.
   *
   * The same move the briefing's quest makes, available on anything you wrote
   * yourself — "ship the v1 release" becomes six things you can actually start.
   */
  app.post('/api/todos/:id/breakdown', async (req, reply) => {
    const todoId = id(req.params);
    if (!todoId) return reply.code(400).send({ error: 'bad id' });
    const todo = store.listTodos().find((t) => t.id === todoId);
    if (!todo) return reply.code(404).send({ error: 'no such todo' });
    if (todo.step_of) return reply.code(400).send({ error: 'a step cannot be broken down further' });

    const context = store.getPref<{ about?: string; goals?: string }>('briefing', {});
    try {
      const result = await askAi({
        json: true,
        timeoutMs: 90_000,
        prompt: `Break this task into 3-6 concrete steps: "${todo.text}"
${context.about ? `\nAbout the person: ${context.about}` : ''}${context.goals ? `\nWhat they are working toward: ${context.goals}` : ''}

Each step is one action they can start without deciding anything first — "open
the framework's changelog and list the breaking changes", not "research the upgrade".
Order them. Give each an honest minute estimate. Return JSON only:
{"steps": [{"text": "…", "minutes": 15}]}`,
      });
      const raw = (result.json as { steps?: unknown })?.steps;
      const steps = Array.isArray(raw)
        ? raw
            .filter((st): st is { text: string; minutes?: number } => !!st && typeof (st as { text?: string }).text === 'string')
            .map((st) => ({
              text: String(st.text).trim().slice(0, 200),
              minutes: Number.isFinite(Number(st.minutes)) ? Math.min(180, Math.max(1, Number(st.minutes))) : undefined,
            }))
            .filter((st) => st.text)
            .slice(0, 8)
        : [];
      if (!steps.length) return reply.code(502).send({ error: 'the model did not return usable steps' });
      store.setSteps(todoId, steps, todo.due);
      broadcast({ type: 'planner.changed', kind: 'todos' });
      return { steps: store.stepsOf(todoId) };
    } catch (e: any) {
      return reply.code(502).send({ error: String(e?.message ?? e).slice(0, 200) });
    }
  });

  // ---- events -------------------------------------------------------------
  app.get('/api/events', async (req) => {
    const q = (req.query ?? {}) as Record<string, string>;
    const from = ISO_DATE.test(q.from ?? '') ? q.from : localDate(-1);
    const to = ISO_DATE.test(q.to ?? '') ? q.to : localDate(30);
    return store.listEvents(from, to + 'T23:59:59');
  });

  app.post('/api/events', async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const title = str(b.title, 300);
    const start = typeof b.start === 'string' && ISO_DATETIME.test(b.start) ? b.start : undefined;
    if (!title || !start) return reply.code(400).send({ error: 'title and an ISO start are required' });
    const end = typeof b.end === 'string' && ISO_DATETIME.test(b.end) ? b.end : null;
    const row = store.addEvent({ title, start, end, allDay: !!b.allDay, notes: str(b.notes) ?? null });
    broadcast({ type: 'planner.changed', kind: 'events' });
    return row;
  });

  app.patch('/api/events/:id', async (req, reply) => {
    const eventId = id(req.params);
    if (!eventId) return reply.code(400).send({ error: 'bad id' });
    // Subscribed events are a mirror of the feed; an edit here would be undone
    // by the next refresh, which is worse than refusing it.
    const existing = store.getEvent(eventId);
    if (existing && existing.source !== 'local') {
      return reply.code(409).send({ error: 'This event comes from a subscribed calendar — change it there.' });
    }
    const b = (req.body ?? {}) as Record<string, unknown>;
    const patch: Parameters<typeof store.updateEvent>[1] = {};
    if (b.title !== undefined) {
      const title = str(b.title, 300);
      if (!title) return reply.code(400).send({ error: 'title cannot be empty' });
      patch.title = title;
    }
    if (typeof b.start === 'string' && ISO_DATETIME.test(b.start)) patch.start = b.start;
    if (b.end !== undefined) patch.end = typeof b.end === 'string' && ISO_DATETIME.test(b.end) ? b.end : null;
    if (b.allDay !== undefined) patch.allDay = !!b.allDay;
    if (b.notes !== undefined) patch.notes = str(b.notes) ?? null;
    const row = store.updateEvent(eventId, patch);
    if (!row) return reply.code(404).send({ error: 'no such event' });
    broadcast({ type: 'planner.changed', kind: 'events' });
    return row;
  });

  app.delete('/api/events/:id', async (req, reply) => {
    const eventId = id(req.params);
    if (!eventId) return reply.code(400).send({ error: 'bad id' });
    const existing = store.getEvent(eventId);
    if (existing && existing.source !== 'local') {
      return reply.code(409).send({ error: 'This event comes from a subscribed calendar — remove it there.' });
    }
    if (!store.deleteEvent(eventId)) return reply.code(404).send({ error: 'no such event' });
    broadcast({ type: 'planner.changed', kind: 'events' });
    return { ok: true };
  });
}
