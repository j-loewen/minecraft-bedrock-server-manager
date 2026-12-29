import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ActivityPage, AddonsDto, AllowlistAddInput, AllowlistRemoveInput, BackupSettings, ConnectionReport, CreateWorldInput, LogLine, PackLinkInput, PicturesDto, PlanContentsDto, PlansDto, PlayerLevel, PlayersDto, QuickActionsDto, ReplaceSettingsInput, RestartSchedule, RestartScheduleDto, ServerStatus, SettingsDto, SetupInput, ScriptConfigInput, UpdateSettings, UpdateSettingsInput, UpdatesDto, WorldOptionsDto, WorldOptionsInput, WorldPacksInput, WorldsDto } from '@bedrock/shared';
import { api, upload } from './api';
import { useCan } from './auth';
import { pictureName, preparePicture } from './lib/image';
import { notifyError } from './lib/notify';

export const keys = {
  server: ['server'] as const,
  connection: ['connection'] as const,
  log: ['log'] as const,
  quick: ['quick'] as const,
  settings: ['settings'] as const,
  players: ['players'] as const,
  worlds: ['worlds'] as const,
  worldOptions: ['world-options'] as const,
  pictures: ['pictures'] as const,
  plans: ['plans'] as const,
  addons: ['addons'] as const,
  updates: ['updates'] as const,
  activity: ['activity'] as const,
  schedule: ['schedule'] as const,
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

export const picturesUrl = (world: string) => `${worldUrl(world)}/pictures`;
export const usePictures = (world: string) =>
  useQuery({ queryKey: [...keys.pictures, world], queryFn: () => api<PicturesDto>(picturesUrl(world)) });

/** A change of a feature that answers with everything it has in the world. */
function useFeatureWork<Input extends { world: string }, Data>(key: readonly string[], work: (input: Input) => Promise<Data>, onError?: (err: unknown) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: work,
    onSuccess: (data, { world }) => {
      // An answer from before the change must not come after it.
      void qc.cancelQueries({ queryKey: key });
      qc.setQueryData([...key, world], data);
    },
    onError,
  });
}

export const useSetPictures = () => useFeatureWork(keys.pictures, ({ world, on }: { world: string; on: boolean }) => api<PicturesDto>(picturesUrl(world), 'PUT', { on }), notifyError);
/** Errors are left to the caller, which sends several files. */
export const useAddPicture = () =>
  useFeatureWork(keys.pictures, async ({ world, file }: { world: string; file: File }) =>
    upload<PicturesDto>(`${picturesUrl(world)}/upload?${new URLSearchParams({ name: pictureName(file) })}`, await preparePicture(file), () => undefined));
export const useRenamePicture = () =>
  useFeatureWork(keys.pictures, ({ world, id, name }: { world: string; id: number; name: string }) => api<PicturesDto>(`${picturesUrl(world)}/${id}`, 'PATCH', { name }), notifyError);
export const useDeletePicture = () => useFeatureWork(keys.pictures, ({ world, id }: { world: string; id: number }) => api<PicturesDto>(`${picturesUrl(world)}/${id}`, 'DELETE'), notifyError);

const plansUrl = (world: string) => `${worldUrl(world)}/plans`;
export const usePlans = (world: string) => useQuery({ queryKey: [...keys.plans, world], queryFn: () => api<PlansDto>(plansUrl(world)) });
export const usePlanContents = (world: string, id: number) =>
  useQuery({ queryKey: [...keys.plans, world, id], queryFn: () => api<PlanContentsDto>(`${plansUrl(world)}/${id}/contents`), staleTime: Infinity });
export const useSetPlans = () => useFeatureWork(keys.plans, ({ world, on }: { world: string; on: boolean }) => api<PlansDto>(plansUrl(world), 'PUT', { on }), notifyError);
/** Errors are left to the caller, which sends several files. */
export const useAddPlan = () =>
  useFeatureWork(keys.plans, ({ world, file }: { world: string; file: File }) =>
    upload<PlansDto>(`${plansUrl(world)}/upload?${new URLSearchParams({ name: pictureName(file) })}`, file, () => undefined));
export const useRenamePlan = () =>
  useFeatureWork(keys.plans, ({ world, id, name }: { world: string; id: number; name: string }) => api<PlansDto>(`${plansUrl(world)}/${id}`, 'PATCH', { name }), notifyError);
export const useDeletePlan = () => useFeatureWork(keys.plans, ({ world, id }: { world: string; id: number }) => api<PlansDto>(`${plansUrl(world)}/${id}`, 'DELETE'), notifyError);

export function useAddons() {
  const can = useCan();
  return useQuery({ queryKey: keys.addons, queryFn: () => api<AddonsDto>('/api/addons'), enabled: can('worlds') });
}

export const packUrl = (id: string) => `/api/addons/packs/${encodeURIComponent(id)}`;

export function useUploadAddon() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ file, world, onProgress }: { file: File; world?: string; onProgress: (share: number) => void }) =>
      upload<{ names: string[] }>(`/api/addons/upload${world === undefined ? '' : `?${new URLSearchParams({ world })}`}`, file, onProgress),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.addons }),
    onError: notifyError,
  });
}
export const useWorldPacks = () =>
  useSaving(keys.addons, ({ world, ...packs }: WorldPacksInput & { world: string }) => api<AddonsDto>(`/api/addons/worlds/${encodeURIComponent(world)}`, 'PUT', packs));
export const usePackLink = () => useSaving(keys.addons, ({ id, link }: PackLinkInput & { id: string }) => api<AddonsDto>(`${packUrl(id)}/link`, 'PUT', { link }));
export const useDeletePack = () => useSaving(keys.addons, (id: string) => api<AddonsDto>(packUrl(id), 'DELETE'));
export const useScriptConfig = () => useSaving(keys.addons, (input: ScriptConfigInput) => api<AddonsDto>('/api/addons/scripts', 'PUT', input));

export function useUpdates() {
  const can = useCan();
  return useQuery({ queryKey: keys.updates, queryFn: () => api<UpdatesDto>('/api/updates'), enabled: can('updates') });
}
export const useCheckUpdates = () => useSaving(keys.updates, () => api<UpdatesDto>('/api/updates/check', 'POST'));
export const useInstallUpdate = () => useSaving(keys.updates, (version: string | undefined) => api<UpdatesDto>('/api/updates/install', 'POST', { version }));
export const useUpdatePolicy = () => useSaving(keys.updates, (input: UpdateSettings) => api<UpdatesDto>('/api/updates/settings', 'PUT', input));

export function useSchedule() {
  const can = useCan();
  return useQuery({ queryKey: keys.schedule, queryFn: () => api<RestartScheduleDto>('/api/server/schedule'), enabled: can('power'), refetchInterval: 60_000 });
}
export const useSaveSchedule = () => useSaving(keys.schedule, (input: RestartSchedule) => api<RestartScheduleDto>('/api/server/schedule', 'PUT', input));

/** Admins only. */
export const useActivity = () =>
  useInfiniteQuery({
    queryKey: keys.activity,
    queryFn: ({ pageParam }) => api<ActivityPage>(`/api/activity${pageParam === null ? '' : `?before=${pageParam}`}`),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => (last.more ? (last.entries.at(-1)?.id ?? null) : null),
  });

/** Asks the running server, so only while the quick actions are open. */
export const useQuickActions = (enabled: boolean) =>
  useQuery({ queryKey: keys.quick, queryFn: () => api<QuickActionsDto>('/api/console/quick'), enabled, staleTime: 0 });

/** Refreshed with the worlds; the page keeps edits apart from it. */
export const useWorldOptions = (world: string) =>
  useQuery({ queryKey: [...keys.worldOptions, world], queryFn: () => api<WorldOptionsDto>(`${worldUrl(world)}/options`), gcTime: 0 });
export function useSaveWorldOptions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ world, ...changes }: WorldOptionsInput & { world: string }) => api<WorldOptionsDto>(`${worldUrl(world)}/options`, 'PATCH', changes),
    onSuccess: (data, { world }) => {
      // An answer from before the change must not come after it.
      void qc.cancelQueries({ queryKey: keys.worldOptions });
      qc.setQueryData([...keys.worldOptions, world], data);
    },
    onError: notifyError,
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.worlds }),
  });
}
