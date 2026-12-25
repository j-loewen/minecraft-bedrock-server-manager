import { useState, type FormEvent } from 'react';
import { Button, Card, Group, PasswordInput, Stack, TextInput, Title } from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ChangePasswordInput, UserDto } from '@bedrock/shared';
import { api } from '../api';
import { meKey, useMe } from '../auth';
import { notifyError, notifyOk } from '../lib/notify';

export function AccountPage() {
  const { t } = useTranslation();
  return (
    <Stack maw={480}>
      <Title order={2}>{t('nav.account')}</Title>
      <ProfileCard />
      <PasswordCard />
    </Stack>
  );
}

function ProfileCard() {
  const { t } = useTranslation();
  const { data: me } = useMe();
  const qc = useQueryClient();
  const [name, setName] = useState(me?.displayName ?? '');
  const save = useMutation({
    mutationFn: () => api<UserDto>('/api/me/profile', 'PATCH', { displayName: name }),
    onSuccess: (user) => {
      qc.setQueryData(meKey, user);
      notifyOk(t('account.saved'));
    },
    onError: notifyError,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Card withBorder component="form" onSubmit={submit}>
      <Stack>
        <TextInput label={t('auth.displayName')} required maxLength={64} value={name} onChange={(e) => setName(e.currentTarget.value)} />
        <Group justify="flex-end">
          <Button type="submit" loading={save.isPending} disabled={name.trim() === me?.displayName}>{t('common.save')}</Button>
        </Group>
      </Stack>
    </Card>
  );
}

const EMPTY: ChangePasswordInput = { currentPassword: '', newPassword: '' };

function PasswordCard() {
  const { t } = useTranslation();
  const [form, setForm] = useState(EMPTY);
  const change = useMutation({
    mutationFn: () => api<void>('/api/me/password', 'POST', form),
    onSuccess: () => {
      setForm(EMPTY);
      notifyOk(t('account.passwordChanged'));
    },
    onError: notifyError,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    change.mutate();
  };
  return (
    <Card withBorder component="form" onSubmit={submit}>
      <Stack>
        <Title order={3} size="h4">{t('account.changePassword')}</Title>
        <PasswordInput label={t('account.currentPassword')} autoComplete="current-password" required value={form.currentPassword} onChange={(e) => setForm({ ...form, currentPassword: e.currentTarget.value })} />
        <PasswordInput label={t('auth.newPassword')} description={t('auth.passwordHint')} autoComplete="new-password" required minLength={8} value={form.newPassword} onChange={(e) => setForm({ ...form, newPassword: e.currentTarget.value })} />
        <Group justify="flex-end">
          <Button type="submit" loading={change.isPending}>{t('account.changePassword')}</Button>
        </Group>
      </Stack>
    </Card>
  );
}
