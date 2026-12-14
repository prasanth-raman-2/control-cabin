/**
 * Telling someone in another tab or app that Claude needs them: the tab title counts
 * what happened while the console was hidden, and — once the browser has been allowed
 * to — a desktop notification says what. Both stop the moment the tab is looked at.
 */
let unseen = 0;
let baseTitle = typeof document !== 'undefined' ? document.title : 'Control Cabin';

function paint(): void {
  document.title = unseen > 0 ? `(${unseen}) ${baseTitle}` : baseTitle;
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && unseen) {
      unseen = 0;
      paint();
    }
  });
}

export function notificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  return notificationsSupported() ? Notification.permission : 'unsupported';
}

export async function askNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!notificationsSupported()) return 'unsupported';
  return Notification.requestPermission();
}

/** Only while the console is not being looked at. `tag` collapses repeats per chat. */
export function notifyIfHidden(title: string, body: string, tag: string, onClick?: () => void): void {
  if (typeof document === 'undefined' || !document.hidden) return;
  if (!unseen) baseTitle = document.title.replace(/^\(\d+\) /, '');
  unseen += 1;
  paint();
  if (notificationPermission() !== 'granted') return;
  try {
    const n = new Notification(title, { body, tag });
    n.onclick = () => {
      window.focus();
      onClick?.();
      n.close();
    };
  } catch {
    /* some mobile browsers only notify from a service worker — the title count still works */
  }
}
