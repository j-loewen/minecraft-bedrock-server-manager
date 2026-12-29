import { useState } from 'react';
import { ActionIcon, Alert, Badge, Button, FileButton, Group, Loader, Modal, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconCube, IconListDetails, IconTrash, IconUpload } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { PLANS_MAX_SIDES, type PlanDto, type PlansDto } from '@bedrock/shared';
import { errorMessage } from '../api';
import { useAddPlan, useDeletePlan, usePlanContents, useRenamePlan, useSetPlans } from '../data';
import { notifyError, notifyOk } from '../lib/notify';
import { FeaturePanel } from './FeaturePanel';
import { ask } from './RestartNotice';

/** Builds that players see as a preview in this world. Saved at once. */
export function WorldPlans({ world, data: { on, plans }, onOpen }: { world: string; data: PlansDto; onOpen: () => void }) {
  const { t } = useTranslation();
  const setOn = useSetPlans();
  const add = useAddPlan();
  const [left, setLeft] = useState(0);
  const [shown, setShown] = useState<PlanDto | null>(null);
  const used = Math.ceil((plans.reduce((sum, p) => sum + p.sides, 0) / PLANS_MAX_SIDES) * 100);

  const send = async (files: File[]) => {
    if (!files.length) return;
    let added = 0;
    for (const [i, file] of files.entries()) {
      setLeft(files.length - i);
      // One that doesn't work says so, and the others go on.
      await add.mutateAsync({ world, file }).then(() => added++, notifyError);
    }
    setLeft(0);
    if (added) notifyOk(t('plans.added', { count: added }));
  };

  return (
    <FeaturePanel
      id="plans"
      icon={<IconCube size={22} />}
      title={t('plans.title')}
      hint={t('plans.onHint')}
      on={on}
      saving={setOn.isPending}
      onSwitch={() => setOn.mutate({ world, on: !on }, { onSuccess: () => !on && onOpen() })}
    >
      <Text size="sm" mb="md">{t('plans.howTo')}</Text>
      <Group justify="space-between" wrap="nowrap" mb="md">
        <Text size="sm" c="dimmed">{t('plans.hint')}</Text>
        <FileButton multiple accept=".mcstructure,.litematic,.schem,.schematic" onChange={(files) => void send(files)}>
          {(props) => <Button {...props} style={{ flexShrink: 0 }} leftSection={<IconUpload size={16} />} loading={left > 0}>{t('plans.add')}</Button>}
        </FileButton>
      </Group>
      {left > 0 && <Text size="sm" mb="md">{t('plans.uploading', { count: left })}</Text>}
      {plans.length === 0 ? (
        <Text size="sm">{t('plans.none')}</Text>
      ) : (
        <Stack gap="sm">
          {plans.map((plan) => <PlanRow key={plan.id} world={world} plan={plan} onShow={() => setShown(plan)} />)}
          <Badge variant="light" color={used > 90 ? 'orange' : 'gray'}>{t('plans.space', { percent: used })}</Badge>
        </Stack>
      )}
      <Modal opened={shown !== null} onClose={() => setShown(null)} title={shown?.name}>
        {shown && <Contents world={world} id={shown.id} />}
      </Modal>
    </FeaturePanel>
  );
}

function PlanRow({ world, plan: { id, name, size, blocks }, onShow }: { world: string; plan: PlanDto; onShow: () => void }) {
  const { t } = useTranslation();
  const rename = useRenamePlan();
  const remove = useDeletePlan();
  /** null: not being edited. */
  const [text, setText] = useState<string | null>(null);
  const save = () => {
    const next = text?.trim();
    if (next && next !== name) rename.mutate({ world, id, name: next }, { onSettled: () => setText(null) });
    else setText(null);
  };
  return (
    <Stack gap={2}>
      <Group gap="xs" wrap="nowrap">
        <TextInput
          size="xs"
          style={{ flex: 1, minWidth: 0 }}
          aria-label={t('plans.name', { name })}
          maxLength={64}
          value={text ?? name}
          disabled={rename.isPending}
          onChange={(e) => setText(e.currentTarget.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
        <ActionIcon variant="subtle" aria-label={t('plans.materialsOf', { name })} onClick={onShow}>
          <IconListDetails size={18} />
        </ActionIcon>
        <ActionIcon variant="subtle" color="red" loading={remove.isPending} aria-label={t('plans.delete', { name })} onClick={() => ask(t('plans.confirmDelete', { name })) && remove.mutate({ world, id })}>
          <IconTrash size={18} />
        </ActionIcon>
      </Group>
      <Text size="xs" c="dimmed">{size.join(' × ')}, {t('plans.blocks', { count: blocks })}</Text>
    </Stack>
  );
}

function Contents({ world, id }: { world: string; id: number }) {
  const { t } = useTranslation();
  const contents = usePlanContents(world, id);
  if (!contents.data) return contents.isError ? <Alert color="red">{errorMessage(contents.error)}</Alert> : <Loader />;
  const { materials, untranslated } = contents.data;
  return (
    <Stack>
      {untranslated.length > 0 && (
        <Alert color="orange" title={t('plans.untranslated')}>
          <Text size="sm">{untranslated.map(({ name, count }) => `${name} (${count})`).join(', ')}</Text>
        </Alert>
      )}
      <Table>
        <Table.Tbody>
          {materials.map(({ name, count }) => (
            <Table.Tr key={name}>
              <Table.Td>{name}</Table.Td>
              <Table.Td ta="right">{count}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Stack>
  );
}
