import { z } from 'zod';
import { passwordSchema, usernameSchema } from './auth';

export const ROLES = ['admin', 'user'] as const;
export type Role = (typeof ROLES)[number];

/**
 * What a user may do besides looking (status and players online). Admins may do everything, and
 * only they manage users. Stored in the database: never rename one.
 */
export const PERMISSIONS = ['power', 'players', 'settings', 'console', 'worlds', 'updates'] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const can = (user: { role: Role; permissions: readonly Permission[] }, permission: Permission) =>
  user.role === 'admin' || user.permissions.includes(permission);

export const THEMES = ['light', 'dark', 'system'] as const;
export type Theme = (typeof THEMES)[number];

const prefFields = {
  theme: z.enum(THEMES),
  /** Language of the web app, e.g. "en"; "auto" follows the browser. */
  language: z.string().min(1).max(16),
};

export const userPrefsSchema = z.object({
  theme: prefFields.theme.default('system'),
  language: prefFields.language.default('auto'),
});
export type UserPrefs = z.infer<typeof userPrefsSchema>;
export const DEFAULT_PREFS: UserPrefs = userPrefsSchema.parse({});

// Built from the fields without defaults: zod 4 fills defaults into missing keys even after
// .partial(), so a patch of one preference would reset the others.
export const updatePrefsSchema = z.object(prefFields).partial();
export type UpdatePrefsInput = z.infer<typeof updatePrefsSchema>;

export interface UserDto {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  /** Given by an admin. Admins have every permission, whatever is listed here. */
  permissions: Permission[];
  prefs: UserPrefs;
  createdAt: string;
}

const permissionsSchema = z.array(z.enum(PERMISSIONS)).transform((list) => PERMISSIONS.filter((p) => list.includes(p)));

export const adminCreateUserSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  displayName: z.string().trim().max(64).optional(),
  role: z.enum(ROLES).default('user'),
  permissions: permissionsSchema.default(() => []),
});
export type AdminCreateUserInput = z.infer<typeof adminCreateUserSchema>;

export const adminUpdateUserSchema = z.object({
  role: z.enum(ROLES).optional(),
  permissions: permissionsSchema.optional(),
  displayName: z.string().trim().min(1).max(64).optional(),
  /** Admin password reset; logs the user out everywhere. */
  password: passwordSchema.optional(),
});
export type AdminUpdateUserInput = z.infer<typeof adminUpdateUserSchema>;

export const changePasswordSchema = z.object({
  currentPassword: z.string(),
  newPassword: passwordSchema,
});
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const updateProfileSchema = z.object({ displayName: z.string().trim().min(1).max(64) });

export const registrationSchema = z.object({ open: z.boolean() });
export type RegistrationDto = z.infer<typeof registrationSchema>;
