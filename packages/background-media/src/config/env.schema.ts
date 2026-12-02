import { z } from 'zod';

const corsOrigins = z
  .string()
  .transform((s) =>
    s
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.string().min(1)));

const mimeList = z
  .string()
  .transform((s) =>
    s
      .split(',')
      .map((m) => m.trim().toLowerCase())
      .filter(Boolean),
  )
  .pipe(z.array(z.string().min(1)).min(1));

export const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3010),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  APP_VERSION: z.string().optional(),
  API_INTERNAL_TOKEN: z.string().min(1, 'API_INTERNAL_TOKEN is required'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  MEDIA_BLOB_DIR: z.string().min(1).default('./data/blobs'),
  /** @deprecated Use MEDIA_USER_STORAGE_QUOTA_BYTES_PER_DEVICE. Kept for existing deploy env files. */
  MEDIA_QUOTA_BYTES_PER_DEVICE: z.coerce.number().int().positive().optional(),
  MEDIA_USER_STORAGE_QUOTA_BYTES_PER_DEVICE: z.coerce.number().int().positive().optional(),
  MEDIA_BUFFER_QUOTA_BYTES_PER_DEVICE: z.coerce
    .number()
    .int()
    .positive()
    .default(1_073_741_824),
  MEDIA_DEFAULT_DATASET_CATALOG_ID: z.string().min(1).default('free-v1-catalog'),
  MEDIA_DEFAULT_MAX_USER_WORKSPACES: z.coerce.number().int().positive().default(3),
  /** Absolute path to catalog dir (manifest.json + wav tree). Default: repo data/detectors-benchmark/v0.2 */
  MEDIA_CATALOG_ROOT: z.string().min(1).optional(),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(52_428_800),
  MEDIA_ALLOWED_MIME: mimeList.default(
    'audio/wav,audio/wave,audio/mpeg,audio/flac,audio/ogg',
  ),
  SWAGGER_ENABLED: z
    .union([z.literal('true'), z.literal('false'), z.literal('1'), z.literal('0')])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true' || v === '1')),
  /** Browser origins: apps/client paired mode + apps/cabinet sample library (MP3/CSL2). */
  CLIENT_CORS_ORIGINS: corsOrigins.default(
    'http://localhost:5173,http://localhost:4173,http://localhost:5174,https://cabinet.membrana.space',
  ),
  /**
   * Linear GraphQL key — только media-NL (вердикт M2). Optional at boot so media
   * starts without egress; capture fails with 503 until the key is set.
   */
  LINEAR_API_KEY: z.string().min(1).optional(),
  /** Directory for persisted linear-snapshot@1 artifacts. */
  LINEAR_SNAPSHOT_DIR: z.string().min(1).default('./data/linear-snapshots'),
  /**
   * Мост media → office для результатов плагинов (#1961, docs/plugins/results-bridge-form.md):
   * базовый URL офиса и ключ класса X-Membrana-Token. Оба optional: без них media стартует, а мост
   * отвечает именованным `office-not-configured` — «провода нет» не маскируется под отправку.
   */
  OFFICE_API_URL: z.string().url().optional(),
  OFFICE_API_TOKEN: z.string().min(1).optional(),
  /**
   * Второй ключ боевой уборки холодного архива (#2632, долг Д3 ADR-0032): `POST purge-expired`
   * с `dryRun:false` исполняется ТОЛЬКО при `true`/`1`; иначе 403 `purge_live_disabled`. Флаги office
   * решают «будить ли», этот — «можно ли удалять» на стороне media. Умолчание — выключено; неизвестное
   * значение — тоже выключено (опечатка не включает удаление и не роняет media на старте).
   */
  PURGE_LIVE_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  /**
   * Боевой ключ закрытия сессий записи (#2736, M3 П11): выключен — сухой ход (выборка и снимок в
   * задание, переноса и удаления нет). Свой ключ, не `PURGE_LIVE_ENABLED`; разбор тот же.
   */
  SESSION_PURGE_LIVE_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),
});

const envSchemaWithDefaults = envSchema.transform((data) => ({
  ...data,
  SWAGGER_ENABLED: data.SWAGGER_ENABLED ?? data.NODE_ENV !== 'production',
  MEDIA_USER_STORAGE_QUOTA_BYTES_PER_DEVICE:
    data.MEDIA_USER_STORAGE_QUOTA_BYTES_PER_DEVICE ??
    data.MEDIA_QUOTA_BYTES_PER_DEVICE ??
    1_073_741_824,
}));

export type AppConfig = z.infer<typeof envSchemaWithDefaults>;

export function parseEnv(env: NodeJS.ProcessEnv): AppConfig {
  const parsed = envSchemaWithDefaults.safeParse(env);
  if (!parsed.success) {
    console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors);
    process.exit(1);
  }
  return parsed.data;
}
