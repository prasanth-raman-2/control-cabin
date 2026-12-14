import { useRef, useState } from 'react';
import { CircleNotch, Eye, EyeSlash, SignIn, Warning } from '@phosphor-icons/react';
import { api } from '../api';
import { useStore } from '../store';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import Robo from './Robo';

export default function Login() {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  /** L1: a wrong password shakes the card once — cleared on animationend so it can replay. */
  const [shake, setShake] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const setAuthed = useStore((s) => s.setAuthed);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.send('POST', '/api/login', { password: pw });
      setAuthed(true);
    } catch {
      setErr('Wrong password');
      setShake(true);
      inputRef.current?.focus();
      inputRef.current?.select();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid h-app place-items-center p-4">
      {/* L1: the card arrives rather than appearing — 320ms fade-up, off under reduced motion */}
      <div className="motion-slow animate-in fade-in-0 slide-in-from-bottom-2">
        <form
          onSubmit={submit}
          onAnimationEnd={() => setShake(false)}
          // w-80 alone overflows a 320px phone once the page padding is counted
          className={cn('w-full max-w-80 space-y-5 rounded-xl border border-border bg-card p-6 sm:p-7', shake && 'shake')}
        >
          <div>
            <Robo size={64} className="mx-auto mb-2" />
            <h1 className="serif text-2xl font-semibold tracking-tight">Control Cabin</h1>
            <p className="mt-1 text-sm text-muted-foreground">Home-server control panel</p>
          </div>
          <div className="relative">
            <Input
              ref={inputRef}
              type={show ? 'text' : 'password'}
              autoFocus
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              placeholder="Password"
              className="bg-background pr-9"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => setShow(!show)}
              aria-label={show ? 'Hide password' : 'Show password'}
              className="absolute top-1 right-1"
            >
              {show ? <EyeSlash size={16} /> : <Eye size={16} />}
            </Button>
          </div>
          {err && (
            <Alert variant="destructive" className="py-2">
              <Warning />
              <div className="text-sm">{err}</div>
            </Alert>
          )}
          <Button type="submit" disabled={busy} className="w-full font-semibold">
            {busy ? <CircleNotch size={16} className="animate-spin" /> : <SignIn size={16} />}
            Sign in
          </Button>
        </form>
      </div>
    </div>
  );
}
