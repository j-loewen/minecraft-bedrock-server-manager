import { count, eq, sql } from 'drizzle-orm';
import {
  DEFAULT_PREFS,
  type AdminCreateUserInput,
  type AdminUpdateUserInput,
  type Permission,
  type RegisterInput,
  type Role,
  type UpdatePrefsInput,
  type UserDto,
} from '@bedrock/shared';
import type { Db } from '../db';
import { users, type UserRow } from '../db/schema';
import { hashPassword } from '../auth/password';
import { conflict, forbidden, notFound } from '../lib/errors';
import type { AppConfig } from '../config';
import { getSetting } from './settings';

export function toUserDto(row: UserRow): UserDto {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
    permissions: row.permissions,
    prefs: { ...DEFAULT_PREFS, ...row.prefs },
    createdAt: row.createdAt.toISOString(),
  };
}

export const countUsers = (db: Db) => db.select({ n: count() }).from(users).get()?.n ?? 0;
const countAdmins = (db: Db) => db.select({ n: count() }).from(users).where(eq(users.role, 'admin')).get()?.n ?? 0;

export const findUserByUsername = (db: Db, username: string) =>
  db
    .select()
    .from(users)
    .where(sql`lower(${users.username}) = lower(${username})`)
    .get();

export const findUserById = (db: Db, id: string) => db.select().from(users).where(eq(users.id, id)).get();
export const listUsers = (db: Db) => db.select().from(users).orderBy(users.createdAt).all();

/** What an admin chose in the web app, else ALLOW_REGISTRATION. */
export const isRegistrationOpen = (db: Db, config: AppConfig) => getSetting(db, 'registrationOpen') ?? config.allowRegistration;

function insertUser(db: Db, input: { username: string; displayName?: string; passwordHash: string; role: Role; permissions?: Permission[] }) {
  if (findUserByUsername(db, input.username)) throw conflict('Username is already taken', 'username_taken');
  return db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      username: input.username,
      displayName: input.displayName || input.username,
      passwordHash: input.passwordHash,
      role: input.role,
      permissions: input.permissions ?? [],
    })
    .returning()
    .get();
}

/**
 * Public sign-up. The first account ever created becomes admin; later ones are users who can only
 * look until an admin gives them permissions. Count + insert run in one transaction so two
 * simultaneous first sign-ups cannot both become admin.
 */
export async function registerUser(db: Db, input: RegisterInput, config: AppConfig) {
  const passwordHash = await hashPassword(input.password);
  return db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const isFirst = countUsers(t) === 0;
      if (!isFirst && !isRegistrationOpen(t, config)) throw forbidden('Registration is disabled', 'registration_disabled');
      return insertUser(t, { ...input, passwordHash, role: isFirst ? 'admin' : 'user' });
    },
    { behavior: 'immediate' },
  );
}

export async function adminCreateUser(db: Db, input: AdminCreateUserInput) {
  const passwordHash = await hashPassword(input.password);
  return insertUser(db, { ...input, passwordHash });
}

/** Guard used by demote and delete: there must always be at least one admin left. */
function assertNotLastAdmin(db: Db, target: UserRow) {
  if (target.role === 'admin' && countAdmins(db) <= 1) {
    throw conflict('The last remaining admin cannot be demoted or deleted', 'last_admin');
  }
}

export async function adminUpdateUser(db: Db, id: string, patch: AdminUpdateUserInput) {
  // Hashed first: from the admin check to the update nothing may come in between.
  const passwordHash = patch.password ? await hashPassword(patch.password) : undefined;
  const target = findUserById(db, id);
  if (!target) throw notFound('User not found', 'user_not_found');
  if (patch.role === 'user') assertNotLastAdmin(db, target);
  return db
    .update(users)
    .set({
      ...(patch.role && { role: patch.role }),
      ...(patch.permissions && { permissions: patch.permissions }),
      ...(patch.displayName && { displayName: patch.displayName }),
      ...(passwordHash && { passwordHash }),
      updatedAt: new Date(),
    })
    .where(eq(users.id, id))
    .returning()
    .get();
}

export function adminDeleteUser(db: Db, id: string, actingUserId: string) {
  if (id === actingUserId) throw forbidden('You cannot delete your own account here', 'delete_self');
  const target = findUserById(db, id);
  if (!target) throw notFound('User not found', 'user_not_found');
  assertNotLastAdmin(db, target);
  db.delete(users).where(eq(users.id, id)).run();
}

export function updatePrefs(db: Db, user: UserRow, patch: UpdatePrefsInput) {
  return db
    .update(users)
    .set({ prefs: { ...user.prefs, ...patch }, updatedAt: new Date() })
    .where(eq(users.id, user.id))
    .returning()
    .get();
}

export async function changePassword(db: Db, userId: string, newPassword: string) {
  const passwordHash = await hashPassword(newPassword);
  db.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, userId)).run();
}
