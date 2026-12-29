import { useEffect, useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { LOG_LIMIT, type LiveEvent, type LogLine, type ServerStatus } from '@bedrock/shared';
import { TAB_ID } from './api';
import { meKey } from './auth';
import { keys } from './data';

export type LiveStatus = 'connecting' | 'live' | 'offline';

/** After connecting again: events were missed, and the app may have been restarted. */
function refreshAll(qc: QueryClient) {
  for (const key of [meKey, keys.server, keys.connection, keys.log, keys.users, keys.settings, keys.players, keys.worlds, keys.worldOptions, keys.pictures, keys.plans, keys.addons, keys.updates, keys.activity, keys.schedule]) void qc.invalidateQueries({ queryKey: key });
}

function handle(qc: QueryClient, event: LiveEvent) {
  switch (event.kind) {
    case 'status': {
      const before = qc.getQueryData<ServerStatus>(keys.server);
      qc.setQueryData(keys.server, event.status);
      if (before?.state !== event.status.state) void qc.invalidateQueries({ queryKey: keys.connection });
      break;
    }
    case 'log':
      // Not loaded yet: the console page fetches everything.
      qc.setQueryData<LogLine[]>(keys.log, (old) => {
        if (!old) return old;
        const last = old.at(-1)?.id ?? 0;
        return [...old, ...event.lines.filter((l) => l.id > last)].slice(-LOG_LIMIT);
      });
      break;
    case 'changed':
      void qc.invalidateQueries({ queryKey: keys[event.area] });
      if (event.area === 'worlds') {
        void qc.invalidateQueries({ queryKey: keys.worldOptions });
        void qc.invalidateQueries({ queryKey: keys.pictures });
        void qc.invalidateQueries({ queryKey: keys.plans });
      }
      break;
    case 'me':
      void qc.invalidateQueries({ queryKey: meKey });
      break;
  }
}

/**
 * Keeps this tab up to date over a Server-Sent Events stream. Hidden tabs disconnect (browsers
 * allow only a few connections per server) and catch up when they are shown again.
 */
export function useLiveUpdates(enabled: boolean): LiveStatus {
  const qc = useQueryClient();
  const [status, setStatus] = useState<LiveStatus>('connecting');

  useEffect(() => {
    if (!enabled) return;
    let source: EventSource | null = null;
    const connect = () => {
      if (source) return;
      source = new EventSource(`/api/events?tab=${encodeURIComponent(TAB_ID)}`);
      source.onopen = () => {
        setStatus('live');
        refreshAll(qc);
      };
      source.onmessage = (msg) => handle(qc, JSON.parse(msg.data as string) as LiveEvent);
      // The browser reconnects by itself; a closed source (e.g. logged out) stays closed.
      source.onerror = () => {
        const closed = source?.readyState === EventSource.CLOSED;
        setStatus(closed ? 'offline' : 'connecting');
        if (closed) void qc.invalidateQueries({ queryKey: meKey });
      };
    };
    const disconnect = () => {
      source?.close();
      source = null;
    };
    const onVisibility = () => (document.hidden ? disconnect() : connect());
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      disconnect();
    };
  }, [enabled, qc]);

  return status;
}
