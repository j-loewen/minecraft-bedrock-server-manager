import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AllowlistAddInput, AllowlistRemoveInput, BackupSettings, ConnectionReport, CreateWorldInput, LogLine, PlayerLevel, PlayersDto, ReplaceSettingsInput, ServerStatus, SettingsDto, SetupInput, UpdateSettingsInput, WorldsDto } from '@bedrock/shared';
import { api, upload } from './api';
import { useCan } from './auth';
import { notifyError } from './lib/notify';

export const keys = {
  server: ['server'] as const,
  connection: ['connection'] as const,
  log: ['log'] as const,
  settings: ['settings'] as const,
  players: ['players'] as const,
  worlds: ['worlds'] as const,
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

export function useSettings() {
  const can = useCan();
  return useQuery({ queryKey: keys.settings, queryFn: () => api<SettingsDto>('/api/settings'), enabled: can('settings') });
}

/** A change that answers with the new data of a query. */
function useSaving<Input, Data>(key: readonly string[], save: (input: Input) => Promise<Data>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: save, onSuccess: (data) => qc.setQueryData(key, data), onError: notifyError });
}

export const useSaveSettings = () => useSaving(keys.settings, (input: UpdateSettingsInput) => api<SettingsDto>('/api/settings', 'PATCH', input));
export const useSaveSettingsFile = () => useSaving(keys.settings, (input: ReplaceSettingsInput) => api<SettingsDto>('/api/settings/file', 'PUT', input));

export function usePlayers() {
  const can = useCan();
  return useQuery({ queryKey: keys.players, queryFn: () => api<PlayersDto>('/api/players'), enabled: can('players') });
}

export const useAllowlistAdd = () => useSaving(keys.players, (input: AllowlistAddInput) => api<PlayersDto>('/api/players/allowlist', 'POST', input));
export const useAllowlistRemove = () => useSaving(keys.players, (input: AllowlistRemoveInput) => api<PlayersDto>('/api/players/allowlist/remove', 'POST', input));
export const usePlayerLevel = () =>
  useSaving(keys.players, ({ xuid, level }: { xuid: string; level: PlayerLevel | null }) => api<PlayersDto>(`/api/players/${xuid}/level`, 'PUT', { level }));
export const useKick = () =>
  useMutation({ mutationFn: ({ xuid, reason }: { xuid: string; reason: string }) => api<void>(`/api/players/${xuid}/kick`, 'POST', { reason }), onError: notifyError });

export function useWorlds() {
  const can = useCan();
  return useQuery({ queryKey: keys.worlds, queryFn: () => api<WorldsDto>('/api/worlds'), enabled: can('worlds') });
}

export const worldUrl = (name: string) => `/api/worlds/${encodeURIComponent(name)}`;
export const backupUrl = (id: string) => `/api/backups/${encodeURIComponent(id)}`;

/** Work on worlds and backups. It can take a while, and answers when it is done. */
function useWorldWork<Input, Result>(work: (input: Input) => Promise<Result>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: work, onSettled: () => qc.invalidateQueries({ queryKey: keys.worlds }), onError: notifyError });
}

export const useCreateWorld = () => useWorldWork((input: CreateWorldInput) => api('/api/worlds', 'POST', input));
export const useWorldAction = () =>
  useWorldWork(({ world, action, name }: { world: string; action: 'activate' | 'backup' | 'rename' | 'duplicate'; name?: string }) =>
    api(`${worldUrl(world)}/${action}`, 'POST', name === undefined ? undefined : { name }));
export const useDeleteWorld = () => useWorldWork((world: string) => api(worldUrl(world), 'DELETE'));
export const useUploadWorld = () =>
  useWorldWork(({ file, replace, onProgress }: { file: File; replace?: string; onProgress: (share: number) => void }) =>
    upload<{ name: string }>(`/api/worlds/upload?${new URLSearchParams({ file: file.name, ...(replace !== undefined && { replace }) })}`, file, onProgress));
export const useBackupSettings = () => useWorldWork((input: BackupSettings) => api('/api/backups/settings', 'PUT', input));
export const useRestoreBackup = () => useWorldWork((id: string) => api(`${backupUrl(id)}/restore`, 'POST'));
export const useDeleteBackup = () => useWorldWork((id: string) => api(backupUrl(id), 'DELETE'));
