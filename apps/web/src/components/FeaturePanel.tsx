import type { ReactNode } from 'react';
import { Accordion, Group, Switch, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';

interface Props {
  id: string;
  icon: ReactNode;
  title: string;
  hint: string;
  on: boolean;
  saving: boolean;
  onSwitch: () => void;
  children: ReactNode;
}

/** The switch is beside the button that opens the panel: one can't contain the other. */
export function FeaturePanel({ id, icon, title, hint, on, saving, onSwitch, children }: Props) {
  const { t } = useTranslation();
  return (
    <Accordion.Item value={id}>
      <Group gap={0} wrap="nowrap" pl="md">
        <Switch checked={on} disabled={saving} aria-label={t('features.switch', { name: title })} onChange={onSwitch} />
        <Accordion.Control icon={icon}>
          <Text fw={500}>{title}</Text>
          <Text size="sm" c="dimmed">{hint}</Text>
        </Accordion.Control>
      </Group>
      <Accordion.Panel>{children}</Accordion.Panel>
    </Accordion.Item>
  );
}
