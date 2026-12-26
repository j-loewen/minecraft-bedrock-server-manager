import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACTIVITY_ACTIONS, BACKUP_KINDS, CHECK_IDS, ERROR_CODES } from '@bedrock/shared';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const LOCALES = path.join(ROOT, 'apps/web/src/locales');
const SOURCES = ['apps/web/src'].map((dir) => path.join(ROOT, dir));

type Texts = { [key: string]: string | Texts };
const flatten = (texts: Texts, prefix = ''): [string, string][] =>
  Object.entries(texts).flatMap(([k, v]) => (typeof v === 'string' ? [[prefix + k, v] as [string, string]] : flatten(v, `${prefix}${k}.`)));
const readLocale = (file: string) => new Map(flatten(JSON.parse(fs.readFileSync(path.join(LOCALES, file), 'utf8')) as Texts));

const PLURAL = /_(zero|one|two|few|many|other)$/;
const en = readLocale('en.json');
const enKeys = new Set([...en.keys()].map((k) => k.replace(PLURAL, '')));

const source = SOURCES.flatMap((dir) =>
  fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8')),
).join('\n');

/**
 * Keys written out in the code: t('a.b'), and 'a.b' in conditions like t(x ? 'a.b' : 'a.c').
 * Not browser storage keys, which look the same (`key: 'notes.code.wrap'`, `…_KEY = '…'`).
 */
const groups = [...new Set([...enKeys].map((k) => k.split('.')[0]!))];
const literal = new Set([...source.matchAll(new RegExp(`(?<!key: |_KEY = )'((?:${groups.join('|')})(?:\\.[\\w-]+)+)'`, 'g'))].map((m) => m[1]!));
/** Keys with a variable part, t(`a.${x}.b`), as patterns. */
const dynamic = [...new Set([...source.matchAll(/\bt\(\s*`([^`]+)`|key = `(errors\.[^`]+)`/g)].map((m) => (m[1] ?? m[2])!))].map(
  (key) => new RegExp(`^${key.replace(/\./g, '\\.').replace(/\$\{[^}]+\}/g, '[\\w-]+')}$`),
);

describe('English texts', () => {
  it('has every text the code uses', () => {
    expect(literal.size).toBeGreaterThan(80);
    expect([...literal].filter((k) => !enKeys.has(k))).toEqual([]);
    expect(dynamic.filter((re) => ![...enKeys].some((k) => re.test(k)))).toEqual([]);
  });

  it('has no texts the code does not use', () => {
    expect([...enKeys].filter((k) => !literal.has(k) && !dynamic.some((re) => re.test(k)))).toEqual([]);
  });

  it('has both plural forms', () => {
    const plural = [...en.keys()].filter((k) => PLURAL.test(k)).map((k) => k.replace(PLURAL, ''));
    expect(plural.filter((k) => !en.has(`${k}_one`) || !en.has(`${k}_other`))).toEqual([]);
  });

  it('has every error code, action, kind of backup and connection check', () => {
    expect(ACTIVITY_ACTIONS.filter((action) => !enKeys.has(`activity.actions.${action}`))).toEqual([]);
    expect(BACKUP_KINDS.filter((kind) => !enKeys.has(`backups.kinds.${kind}`))).toEqual([]);
    expect(ERROR_CODES.filter((code) => !enKeys.has(`errors.${code}`))).toEqual([]);
    const source = fs.readFileSync(path.join(ROOT, 'apps/server/src/bedrock/network-check.ts'), 'utf8');
    const ids = [...new Set([...source.matchAll(/id: '(\w+)'/g)].map((m) => m[1]!))];
    expect(ids.sort()).toEqual([...CHECK_IDS].sort());
  });
});

describe('other languages', () => {
  it('only translate texts that exist, with the same values in them', () => {
    const values = (text: string) => [...new Set(text.match(/\{\{\w+\}\}/g) ?? [])].sort();
    for (const file of fs.readdirSync(LOCALES).filter((f) => f !== 'en.json')) {
      for (const [key, text] of readLocale(file)) {
        const base = key.replace(PLURAL, '');
        expect(enKeys, `${file}: ${key}`).toContain(base);
        // Plural forms may leave the number out ("one item").
        if (!PLURAL.test(key)) expect(values(text), `${file}: ${key}`).toEqual(values(en.get(base)!));
      }
    }
  });
});
