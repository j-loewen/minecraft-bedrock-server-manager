import { useState, type FormEvent } from 'react';
import { Navigate } from '@tanstack/react-router';
import { ActionIcon, Badge, Button, Checkbox, Group, Menu, Modal, PasswordInput, Select, Stack, Switch, Table, Text, TextInput, Title } from '@mantine/core';
import { IconAdjustments, IconDots, IconKey, IconPlus, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { PERMISSIONS, type AdminCreateUserInput, type AdminUpdateUserInput, type Permission, type RegistrationDto, type Role, type UserDto } from '@bedrock/shared';
import { api } from '../api';
import { meKey, useMe } from '../auth';
import { keys } from '../data';
import { shortDate } from '../lib/format';
import { notifyError, notifyOk } from '../lib/notify';

export function AdminUsersPage() {
  const { t } = useTranslation();
  const { data: me } = useMe();
  const qc = useQueryClient();
  const isAdmin = me?.role === 'admin';
  const users = useQuery({ queryKey: keys.users, queryFn: () => api<UserDto[]>('/api/admin/users'), enabled: isAdmin });
  const [createOpen, setCreateOpen] = useState(false);
  const [accessFor, setAccessFor] = useState<UserDto | null>(null);
  const [resetFor, setResetFor] = useState<UserDto | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: keys.users });
  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/api/admin/users/${id}`, 'DELETE'),
    onSuccess: () => {
      void refresh();
      notifyOk(t('users.deleted'));
    },
    onError: notifyError,
  });

  if (me && !isAdmin) return <Navigate to="/" />;

  return (
    <Stack>
      <Group justify="space-between">
        <Title order={2}>{t('nav.users')}</Title>
        <Button leftSection={<IconPlus size={16} />} onClick={() => setCreateOpen(true)}>{t('users.new')}</Button>
      </Group>
      <RegistrationSwitch />
      <Table.ScrollContainer minWidth={560}>
        <Table verticalSpacing="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t('users.user')}</Table.Th>
              <Table.Th>{t('users.access')}</Table.Th>
              <Table.Th>{t('users.created')}</Table.Th>
              <Table.Th w={48} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {users.data?.map((user) => (
              <Table.Tr key={user.id}>
                <Table.Td>
                  <Text size="sm" fw={500}>
                    {user.displayName} {user.id === me?.id && <Text span c="dimmed" size="xs">{t('users.you')}</Text>}
                  </Text>
                  <Text size="xs" c="dimmed">@{user.username}</Text>
                </Table.Td>
                <Table.Td>
                  <Group gap={4}>
                    {user.role === 'admin' ? (
                      <Badge variant="light" color="grape">{t('users.roles.admin')}</Badge>
                    ) : user.permissions.length === 0 ? (
                      <Badge variant="light" color="gray">{t('users.viewOnly')}</Badge>
                    ) : (
                      user.permissions.map((p) => <Badge key={p} variant="light">{t(`permissions.${p}.label`)}</Badge>)
                    )}
                  </Group>
                </Table.Td>
                <Table.Td><Text size="sm">{shortDate(user.createdAt)}</Text></Table.Td>
                <Table.Td>
                  <Menu position="bottom-end">
                    <Menu.Target>
                      <ActionIcon variant="subtle" color="gray" aria-label={t('users.actionsFor', { name: user.username })}><IconDots size={16} /></ActionIcon>
                    </Menu.Target>
                    <Menu.Dropdown>
                      <Menu.Item leftSection={<IconAdjustments size={16} />} onClick={() => setAccessFor(user)}>{t('users.changeAccess')}</Menu.Item>
                      <Menu.Item leftSection={<IconKey size={16} />} onClick={() => setResetFor(user)}>{t('users.resetPassword')}</Menu.Item>
                      {user.id !== me?.id && (
                        <Menu.Item color="red" leftSection={<IconTrash size={16} />} onClick={() => window.confirm(t('users.confirmDelete', { name: user.username })) && remove.mutate(user.id)}>
                          {t('common.delete')}
                        </Menu.Item>
                      )}
                    </Menu.Dropdown>
                  </Menu>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      <Modal opened={createOpen} onClose={() => setCreateOpen(false)} title={t('users.new')}>
        <CreateUserForm onDone={() => { setCreateOpen(false); void refresh(); }} />
      </Modal>
      <Modal opened={accessFor !== null} onClose={() => setAccessFor(null)} title={t('users.accessFor', { name: accessFor?.username })}>
        {accessFor && <AccessForm key={accessFor.id} user={accessFor} onDone={() => { setAccessFor(null); void refresh(); void qc.invalidateQueries({ queryKey: meKey }); }} />}
      </Modal>
      <Modal opened={resetFor !== null} onClose={() => setResetFor(null)} title={t('users.resetPasswordFor', { name: resetFor?.username })}>
        {resetFor && <ResetPasswordForm key={resetFor.id} user={resetFor} onDone={() => setResetFor(null)} />}
      </Modal>
    </Stack>
  );
}

function RegistrationSwitch() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = ['admin', 'registration'];
  const { data } = useQuery({ queryKey: key, queryFn: () => api<RegistrationDto>('/api/admin/registration') });
  const save = useMutation({
    mutationFn: (open: boolean) => api<RegistrationDto>('/api/admin/registration', 'PUT', { open }),
    onSuccess: (result) => {
      qc.setQueryData(key, result);
      void qc.invalidateQueries({ queryKey: ['auth-status'] });
    },
    onError: notifyError,
  });
  return (
    <Switch label={t('users.registration')} description={t('users.registrationHint')} checked={data?.open ?? false} disabled={!data || save.isPending} onChange={(e) => save.mutate(e.currentTarget.checked)} />
  );
}

/** Role and permissions, for new and existing users. */
function AccessFields({ role, permissions, onChange }: { role: Role; permissions: Permission[]; onChange: (value: { role: Role; permissions: Permission[] }) => void }) {
  const { t } = useTranslation();
  return (
    <>
      <Select
        label={t('users.role')}
        data={(['user', 'admin'] as const).map((value) => ({ value, label: t(`users.roles.${value}`) }))}
        value={role}
        allowDeselect={false}
        onChange={(v) => onChange({ role: (v as Role | null) ?? 'user', permissions })}
      />
      {role === 'admin' ? (
        <Text size="sm" c="dimmed">{t('users.adminHint')}</Text>
      ) : (
        <Checkbox.Group label={t('users.permissions')} description={t('users.permissionsHint')} value={permissions} onChange={(v) => onChange({ role, permissions: v as Permission[] })}>
          <Stack gap="xs" mt="xs">
            {PERMISSIONS.map((p) => <Checkbox key={p} value={p} label={t(`permissions.${p}.label`)} description={t(`permissions.${p}.hint`)} />)}
          </Stack>
        </Checkbox.Group>
      )}
    </>
  );
}

function CreateUserForm({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const [form, setForm] = useState<AdminCreateUserInput>({ username: '', password: '', displayName: '', role: 'user', permissions: [] });
  const create = useMutation({
    mutationFn: () => api<UserDto>('/api/admin/users', 'POST', { ...form, displayName: form.displayName || undefined }),
    onSuccess: (user) => {
      notifyOk(t('users.createdUser', { name: user.username }));
      onDone();
    },
    onError: notifyError,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <form onSubmit={submit}>
      <Stack>
        <TextInput label={t('auth.username')} required minLength={3} maxLength={32} value={form.username} onChange={(e) => setForm({ ...form, username: e.currentTarget.value })} />
        <TextInput label={t('auth.displayName')} placeholder={t('auth.optional')} maxLength={64} value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.currentTarget.value })} />
        <PasswordInput label={t('users.initialPassword')} description={t('auth.passwordHint')} autoComplete="new-password" required minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.currentTarget.value })} />
        <AccessFields role={form.role} permissions={form.permissions} onChange={(access) => setForm({ ...form, ...access })} />
        <Group justify="flex-end"><Button type="submit" loading={create.isPending}>{t('common.create')}</Button></Group>
      </Stack>
    </form>
  );
}

const patchUser = (id: string, patch: AdminUpdateUserInput) => api<UserDto>(`/api/admin/users/${id}`, 'PATCH', patch);

function AccessForm({ user, onDone }: { user: UserDto; onDone: () => void }) {
  const { t } = useTranslation();
  const [access, setAccess] = useState({ role: user.role, permissions: user.permissions });
  const save = useMutation({ mutationFn: () => patchUser(user.id, access), onSuccess: onDone, onError: notifyError });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit}>
      <Stack>
        <AccessFields {...access} onChange={setAccess} />
        <Group justify="flex-end"><Button type="submit" loading={save.isPending}>{t('common.save')}</Button></Group>
      </Stack>
    </form>
  );
}

function ResetPasswordForm({ user, onDone }: { user: UserDto; onDone: () => void }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const reset = useMutation({
    mutationFn: () => patchUser(user.id, { password }),
    onSuccess: () => {
      notifyOk(t('users.passwordReset', { name: user.username }));
      onDone();
    },
    onError: notifyError,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    reset.mutate();
  };
  return (
    <form onSubmit={submit}>
      <Stack>
        <PasswordInput label={t('auth.newPassword')} description={t('auth.passwordHint')} autoComplete="new-password" required minLength={8} value={password} onChange={(e) => setPassword(e.currentTarget.value)} />
        <Group justify="flex-end"><Button type="submit" loading={reset.isPending}>{t('users.resetPassword')}</Button></Group>
      </Stack>
    </form>
  );
}
