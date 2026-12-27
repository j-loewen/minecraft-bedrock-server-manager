import { z } from 'zod';
import { rule } from './errors';

/** behavior: changes how the game works; resource: how it looks and sounds. */
export const PACK_TYPES = ['behavior', 'resource'] as const;
export type PackType = (typeof PACK_TYPES)[number];

export interface PackDto {
  /** The pack's own UUID. */
  id: string;
  type: PackType;
  name: string;
  description: string;
  version: string;
  size: number;
  hasIcon: boolean;
  /** Web page it comes from, as a user saved it. */
  link: string | null;
  /** Set if the pack is part of this world, and only there. */
  world: string | null;
  /** Other packs it needs (without Minecraft's own). */
  needs: string[];
  /** Script modules it uses, e.g. "@minecraft/server". */
  modules: string[];
  /** Uses a beta version of one, which needs the experiment "Beta APIs" in the world. */
  beta: boolean;
}

export interface WorldPacksDto {
  world: string;
  active: boolean;
  /** Ids of the packs in use; the first one wins where packs change the same thing. */
  behavior: string[];
  resource: string[];
  /** The experiment "Beta APIs" is on; null: unknown. */
  betaApis: boolean | null;
}

export interface AddonsDto {
  packs: PackDto[];
  worlds: WorldPacksDto[];
  /** Script modules that packs may use (config/default/permissions.json). */
  allowedModules: string[];
  /** Values for scripts (config/default/variables.json), as text. */
  variables: string;
}

const packIds = z.array(z.string().min(1).max(100)).max(500).refine((ids) => new Set(ids).size === ids.length);
export const worldPacksSchema = z.object({ behavior: packIds, resource: packIds });
export type WorldPacksInput = z.infer<typeof worldPacksSchema>;

/** Shown as a link to other users, so nothing but web pages. */
const isWebPage = (text: string) => {
  try {
    const { protocol, username, password } = new URL(text);
    return (protocol === 'https:' || protocol === 'http:') && !username && !password;
  } catch {
    return false;
  }
};
export const packLinkSchema = z.object({
  /** null: remove it. */
  link: z.string().trim().max(2000).refine(isWebPage, rule('This is not the address of a web page', 'link_format')).nullable(),
});
export type PackLinkInput = z.infer<typeof packLinkSchema>;

export const uploadAddonSchema = z.object({
  /** Switch the packs on in this world. */
  world: z.string().min(1).optional(),
});

/** Modules Mojang offers. All but the network one are allowed in the file it ships. */
export const SCRIPT_MODULES = [
  '@minecraft/common', '@minecraft/server', '@minecraft/server-ui', '@minecraft/server-gametest', '@minecraft/server-admin',
  '@minecraft/server-editor', '@minecraft/debug-utilities', '@minecraft/server-graphics', '@minecraft/server-net',
] as const;

export const scriptConfigSchema = z.object({
  allowedModules: z.array(z.string().regex(/^@[a-z0-9-]+\/[a-z0-9-]+$/)).max(100),
  variables: z.string().max(100_000),
});
export type ScriptConfigInput = z.infer<typeof scriptConfigSchema>;
