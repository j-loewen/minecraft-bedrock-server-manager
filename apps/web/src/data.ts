import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ConnectionReport, LogLine, ServerStatus, SetupInput } from '@bedrock/shared';
import { api } from './api';
import { useCan } from './auth';
import { notifyError } from './lib/notify';

export const keys = {
  server: ['server'] as const,
  connection: ['connection'] as const,
  log: ['log'] as const,
  users: ['admin', 'users'] as const,
};

/** Kept up to date by the live stream (live.ts). */
export const useServer = () => useQuery({ queryKey: keys.server, queryFn: () => api<ServerStatus>('/api/server') });

export const useConnection = (enabled: boolean) =>
  useQuery({ queryKey: keys.connection, queryFn: () => api<ConnectionReport>('/api/server/connection'), enabled });

export function useLog() {
  const can = useCan();
  return useQuery({ queryKey: keys.log, queryFn: () => api<LogLine[]>('/api/console'), enabled: can('console'), staleTime: Infinity });
}

export function useServerAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (action: 'start' | 'stop' | 'restart') => api<ServerStatus>(`/api/server/${action}`, 'POST'),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.server }),
    onError: notifyError,
  });
}

export function useSetup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SetupInput) => api<ServerStatus>('/api/server/setup', 'POST', input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.server }),
    onError: notifyError,
  });
}

export const useCommand = () =>
  useMutation({ mutationFn: (command: string) => api<void>('/api/console', 'POST', { command }), onError: notifyError });
