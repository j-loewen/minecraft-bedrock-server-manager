import { useState, type FormEvent } from 'react';
import { Link, Navigate } from '@tanstack/react-router';
import { ActionIcon, Alert, Anchor, Button, Card, Checkbox, Group, Loader, Modal, SimpleGrid, Stack, Text, Textarea, TextInput, Title, Tooltip } from '@mantine/core';
import { IconExternalLink, IconLink, IconTrash } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { PACK_TYPES, SCRIPT_MODULES, type AddonsDto, type PackDto } from '@bedrock/shared';
import { errorMessage } from '../api';
import { useCan } from '../auth';
import { AddonUpload } from '../components/AddonUpload';
import { PackInfo } from '../components/PackInfo';
import { ask, restartNote, RestartNotice } from '../components/RestartNotice';
import { useAddons, useDeletePack, usePackLink, useScriptConfig, useServer } from '../data';
import { notifyOk } from '../lib/notify';

/** The packs on the server, for all worlds. Which of them a world uses is in its options. */
export function AddonsPage() {
  const { t } = useTranslation();
  const can = useCan();
  const { data: server } = useServer();
  const addons = useAddons();
  if (!can('worlds') || server?.state === 'not_installed') return <Navigate to="/" />;
  if (addons.isError) return <Alert color="red">{errorMessage(addons.error)}</Alert>;
  if (!addons.data) return <Loader />;
  const { data } = addons;
  // Packs that are part of a world are shown there.
  const installed = data.packs.filter((p) => p.world === null);
  return (
    <Stack maw={1000}>
      <Title order={2}>{t('nav.addons')}</Title>
      <RestartNotice />
      <AddonUpload />
      {installed.length === 0 && <Card withBorder><Text size="sm">{t('addons.none')}</Text></Card>}
      {PACK_TYPES.map((type) => {
        const packs = installed.filter((p) => p.type === type);
        return packs.length > 0 && (
          <Card key={type} withBorder>
            <Title order={3} size="h4" mb="md">{t(`addons.${type}`)}</Title>
            <Stack gap="md">{packs.map((pack) => <PackRow key={pack.id} pack={pack} data={data} />)}</Stack>
          </Card>
        );
      })}
      <Scripts data={data} />
    </Stack>
  );
}

function PackRow({ pack, data }: { pack: PackDto; data: AddonsDto }) {
  const { t } = useTranslation();
  const { data: server } = useServer();
  const remove = useDeletePack();
  const [editing, setEditing] = useState(false);
  const { id, name } = pack;
  const users = data.worlds.filter((w) => w[pack.type].includes(id));
  return (
    <Group justify="space-between" wrap="nowrap" align="flex-start">
      <Group gap="sm" wrap="nowrap" align="flex-start" style={{ minWidth: 0 }}>
        <PackInfo id={id} pack={pack}>
          {users.length === 0 ? (
            <Text size="xs" c="dimmed">{t('addons.unused')}</Text>
          ) : (
            <Group gap={6}>
              <Text size="xs" c="dimmed">{t('addons.usedBy')}</Text>
              {users.map((w) => <Anchor key={w.world} size="xs" renderRoot={(props) => <Link {...props} to="/worlds/$name" params={{ name: w.world }} search={{ tab: 'addons' }} />}>{w.world}</Anchor>)}
            </Group>
          )}
        </PackInfo>
      </Group>
      <Group gap={2} wrap="nowrap">
        {pack.link && (
          <Button component="a" href={pack.link} target="_blank" rel="noopener noreferrer" size="compact-xs" variant="light" mr={4} title={pack.link} aria-label={t('addons.openPageOf', { name })} leftSection={<IconExternalLink size={14} />}>
            {t('addons.openPage')}
          </Button>
        )}
        <Tooltip label={t(pack.link ? 'addons.editLink' : 'addons.addLink')}>
          <ActionIcon variant="subtle" color="gray" aria-label={t('addons.linkOf', { name })} onClick={() => setEditing(true)}><IconLink size={16} /></ActionIcon>
        </Tooltip>
        <Tooltip label={t('common.delete')}>
          <ActionIcon
            variant="subtle"
            color="red"
            aria-label={t('addons.delete', { name })}
            loading={remove.isPending}
            onClick={() => {
              const question = users.length ? t('addons.confirmDeleteUsed', { name, worlds: users.map((w) => w.world).join(', ') }) : t('addons.confirmDelete', { name });
              if (ask(question, users.some((w) => w.active) ? restartNote(server) : '')) remove.mutate(id, { onSuccess: () => notifyOk(t('addons.deleted', { name })) });
            }}
          >
            <IconTrash size={16} />
          </ActionIcon>
        </Tooltip>
      </Group>
      <Modal opened={editing} onClose={() => setEditing(false)} title={t('addons.linkOf', { name })}>
        <LinkForm pack={pack} onDone={() => setEditing(false)} />
      </Modal>
    </Group>
  );
}

function LinkForm({ pack, onDone }: { pack: PackDto; onDone: () => void }) {
  const { t } = useTranslation();
  const save = usePackLink();
  const [link, setLink] = useState(pack.link ?? '');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = link.trim();
    // Copied without its beginning, as some browsers show it.
    const full = !text ? null : /^[a-z]+:/i.test(text) ? text : `https://${text}`;
    save.mutate({ id: pack.id, link: full }, { onSuccess: () => { notifyOk(t('addons.linkSaved')); onDone(); } });
  };
  return (
    <form onSubmit={submit}>
      <Stack>
        <TextInput label={t('addons.link')} description={t('addons.linkHint')} placeholder="https://www.curseforge.com/minecraft-bedrock/…" maxLength={2000} data-autofocus value={link} onChange={(e) => setLink(e.currentTarget.value)} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onDone}>{t('common.cancel')}</Button>
          <Button type="submit" loading={save.isPending}>{t('common.save')}</Button>
        </Group>
      </Stack>
    </form>
  );
}

function Scripts({ data }: { data: AddonsDto }) {
  const { t } = useTranslation();
  const save = useScriptConfig();
  const [draft, setDraft] = useState<{ modules: string[]; variables: string } | null>(null);
  const { modules, variables } = draft ?? { modules: data.allowedModules, variables: data.variables };
  const known = [...new Set([...SCRIPT_MODULES, ...data.allowedModules])];
  return (
    <Card withBorder>
      <Title order={3} size="h4">{t('addons.scripts')}</Title>
      <Text size="sm" c="dimmed" mb="md">{t('addons.scriptsHint')}</Text>
      <Stack>
        <Checkbox.Group label={t('addons.modules')} description={t('addons.netHint')} value={modules} onChange={(next) => setDraft({ modules: next, variables })}>
          <SimpleGrid cols={{ base: 1, xs: 2, md: 3 }} spacing="xs" mt="xs">
            {known.map((m) => <Checkbox key={m} value={m} label={m} />)}
          </SimpleGrid>
        </Checkbox.Group>
        <Textarea
          label={t('addons.variables')}
          description={t('addons.variablesHint')}
          autosize
          minRows={2}
          maxRows={16}
          spellCheck={false}
          styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
          value={variables}
          onChange={(e) => setDraft({ modules, variables: e.currentTarget.value })}
        />
        {draft && (
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setDraft(null)}>{t('common.cancel')}</Button>
            <Button loading={save.isPending} onClick={() => save.mutate({ allowedModules: modules, variables }, { onSuccess: () => { setDraft(null); notifyOk(t('addons.saved')); } })}>{t('common.save')}</Button>
          </Group>
        )}
      </Stack>
    </Card>
  );
}
