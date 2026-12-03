/**
 * Зубы папки сессии в библиотеке (recording-sessions c1, M4 К7). Предмет —
 * `recording-session-folder.ts` и закрытый список признаков в `server-storage-backend.ts`.
 * Порчи → красный: бэкенд снова отбрасывает `recording-session` либо пропускает любой чужой
 * признак; папка подписана «системный датасет»; вынос из неё запрещён либо разрешён из
 * тарифного набора; хвост имени не переведён либо переведён у чужого имени.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createServerStorageBackend } from '../src/backends/server-storage-backend.js';
import { isReadOnlyCollection } from '../src/buffer-cleanup.js';
import { RECORDING_SESSION_SYSTEM_KEY, TARIFF_DATASET_SYSTEM_KEY } from '../src/constants.js';
import {
  canMoveSamplesOut,
  collectionDisplayName,
  isRecordingSessionFolder,
  sessionFolderDisplayName,
  systemCollectionBadge,
} from '../src/recording-session-folder.js';
import type { Collection } from '../src/types.js';

const CRITERIA = [
  { id: 'loudness-over-floor', label: 'Превышение над фоном' },
  { id: 'spectral-variety', label: 'Разнообразие звука' },
  { id: 'drone-likeness', label: 'Похожесть на дрон' },
] as const;

const HEAD = 'Сессия №7 · 01.12 08:00–01.12 20:00 UTC · 60 из 412 · ';
const FOLDER = { kind: 'system', systemKey: 'recording-session' } as const;
const TARIFF = { kind: 'system', systemKey: 'tariff-dataset' } as const;

describe('бэкенд: закрытый список признаков', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('папка сессии и тарифный набор проходят, любой другой признак отброшен', async () => {
    const dto = (id: string, systemKey?: string) => ({
      id,
      name: id,
      kind: 'system',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      ...(systemKey ? { systemKey } : {}),
    });
    const body = [dto('folder', 'recording-session'), dto('tariff', 'tariff-dataset'), dto('alien', 'night-hunt'), dto('bare')];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    const backend = createServerStorageBackend({ baseUrl: 'https://media.test', deviceId: 'd1', mediaToken: 't' });

    const keys: Array<Collection['systemKey']> = (await backend.listCollections()).map((c) => c.systemKey);

    expect(keys).toEqual([RECORDING_SESSION_SYSTEM_KEY, TARIFF_DATASET_SYSTEM_KEY, undefined, undefined]);
    expect(RECORDING_SESSION_SYSTEM_KEY).toBe('recording-session');
  });

  it('признак папки — та же строка, что у сервера записей (статическая сверка исходника)', () => {
    // Импорта через границу пакетов нет, поэтому сверяется текст: разойдутся строки — сервер
    // создаст папку, а библиотека молча отбросит признак и подпишет её «системный датасет».
    const server = readFileSync(
      fileURLToPath(new URL('../../../background-media/src/modules/recording-sessions/close/buffer-full-close.ts', import.meta.url)),
      'utf8',
    );
    const declared = /export const RECORDING_SESSION_SYSTEM_KEY = '([^']+)';/u.exec(server)?.[1];
    expect(declared, 'сервер записей больше не объявляет признак этой строкой').toBeDefined();
    expect(declared).toBe(RECORDING_SESSION_SYSTEM_KEY);
  });
});

describe('правило папки сессии — одно на оба дома', () => {
  it('подпись: «Папка сессии», тарифный набор — «системный датасет», свой набор — без значка', () => {
    expect(systemCollectionBadge(FOLDER)).toBe('Папка сессии');
    expect(systemCollectionBadge(TARIFF)).toBe('системный датасет');
    expect(systemCollectionBadge({ kind: 'system' })).toBe('системный датасет');
    expect(systemCollectionBadge({ kind: 'user' })).toBeNull();
    expect(systemCollectionBadge(null)).toBeNull();
  });

  it('папка остаётся только для чтения, но пробы из неё выносить можно; из тарифного — нельзя', () => {
    expect(isReadOnlyCollection(FOLDER)).toBe(true);
    expect(canMoveSamplesOut(FOLDER)).toBe(true);
    expect(canMoveSamplesOut(TARIFF)).toBe(false);
    expect(canMoveSamplesOut({ kind: 'system' })).toBe(false);
    expect(canMoveSamplesOut({ kind: 'user' })).toBe(true);
    expect(canMoveSamplesOut({ kind: 'buffer' })).toBe(true);
    expect(canMoveSamplesOut(null)).toBe(false);
    // Признак без `kind = system` папкой не делает: судит пара, а не одна строка.
    expect(isRecordingSessionFolder({ kind: 'user', systemKey: 'recording-session' })).toBe(false);
  });

  it('системный набор без признака и с чужим признаком (после бэкенда — undefined) — не папка сессии', () => {
    for (const alien of [{ kind: 'system' }, { kind: 'system', systemKey: undefined }] as const) {
      expect(systemCollectionBadge(alien)).toBe('системный датасет');
      expect(canMoveSamplesOut(alien)).toBe(false);
      expect(isRecordingSessionFolder(alien)).toBe(false);
    }
  });

  it('имя набора для показа: хвост переводится только у папки сессии, набор человека — как есть', () => {
    const name = HEAD + 'drone-likeness';
    expect(collectionDisplayName({ ...FOLDER, name }, CRITERIA)).toBe(HEAD + 'Похожесть на дрон');
    expect(collectionDisplayName({ kind: 'user', name }, CRITERIA)).toBe(name);
    expect(collectionDisplayName({ kind: 'buffer', name }, CRITERIA)).toBe(name);
    expect(collectionDisplayName({ ...TARIFF, name }, CRITERIA)).toBe(name);
    expect(collectionDisplayName({ kind: 'user', name: HEAD + 'rms' }, CRITERIA)).toBe(HEAD + 'rms');
  });

  it.each(CRITERIA)('критерий $id в хвосте имени показан словами', ({ id, label }) => {
    expect(sessionFolderDisplayName(HEAD + id, CRITERIA)).toBe(HEAD + label);
  });

  it('незнакомый критерий и имя другой формы — без изменений', () => {
    for (const name of [HEAD + 'brand-new', HEAD + '?', 'Мой набор', 'Улов · drone-likeness', 'drone-likeness', '']) {
      expect(sessionFolderDisplayName(name, CRITERIA), name).toBe(name);
    }
  });
});
