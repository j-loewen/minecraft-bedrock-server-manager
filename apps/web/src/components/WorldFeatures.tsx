import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Accordion, Alert, Anchor, Loader, Stack, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import type { PicturesDto, PlansDto } from '@bedrock/shared';
import { errorMessage } from '../api';
import { useAddons, usePictures, usePlans } from '../data';
import { RestartNotice } from './RestartNotice';
import { WorldPictures } from './WorldPictures';
import { WorldPlans } from './WorldPlans';

/** The script modules that the features use in the game. */
const MODULES = ['@minecraft/server', '@minecraft/server-ui'];

/** What the app itself can add to a world. Each feature is a panel with its own switch; changes are saved at once. */
export function WorldFeatures({ name }: { name: string }) {
  const pictures = usePictures(name);
  const plans = usePlans(name);
  const error = pictures.error ?? plans.error;
  if (!pictures.data || !plans.data) return error ? <Alert color="red">{errorMessage(error)}</Alert> : <Loader />;
  return <Features key={name} world={name} pictures={pictures.data} plans={plans.data} />;
}

function Features({ world, pictures, plans }: { world: string; pictures: PicturesDto; plans: PlansDto }) {
  const { t } = useTranslation();
  const addons = useAddons().data;
  const [opened, setOpened] = useState<string[]>([...(pictures.on ? ['pictures'] : []), ...(plans.on ? ['plans'] : [])]);
  const open = (id: string) => setOpened((ids) => [...new Set([...ids, id])]);
  const active = addons?.worlds.some((w) => w.world === world && w.active);
  const missing = addons ? MODULES.filter((m) => !addons.allowedModules.includes(m)) : [];
  return (
    <Stack>
      {active && <RestartNotice />}
      <Text size="sm" c="dimmed">{t('features.packHint')}</Text>
      {(pictures.on || plans.on) && missing.length > 0 && (
        <Text size="sm" c="orange">{t('addons.needsModules', { names: missing.join(', ') })} <Anchor component={Link} to="/addons" size="sm">{t('addons.toScripts')}</Anchor></Text>
      )}
      <Accordion multiple variant="separated" value={opened} onChange={setOpened}>
        <WorldPictures world={world} data={pictures} onOpen={() => open('pictures')} />
        <WorldPlans world={world} data={plans} onOpen={() => open('plans')} />
      </Accordion>
    </Stack>
  );
}
