import { z } from 'zod';

export const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  APP_VERSION: z.string().optional(),
  API_INTERNAL_TOKEN: z.string().min(1, 'API_INTERNAL_TOKEN is required'),
  ANTHROPIC_API_KEY: z.string().min(1, 'ANTHROPIC_API_KEY is required'),
  ANTHROPIC_MODEL: z.string().optional(),
  /**
   * Deprecated on office: GraphQL to api.linear.app is disabled (K1).
   * Optional so deploys without the key still boot; value is ignored if present.
   */
  LINEAR_API_KEY: z.string().min(1).optional(),
  /** Webhook signature secret (inbound). Not used for office→Linear GraphQL. */
  LINEAR_WEBHOOK_SECRET: z.string().min(1).optional(),
  /** Base URL of media (NL) for snapshot trigger, e.g. https://media… or http://localhost:3010 */
  MEDIA_API_URL: z.string().url().optional(),
  /** Optional override; defaults to API_INTERNAL_TOKEN (same X-Membrana-Token class). */
  MEDIA_API_TOKEN: z.string().min(1).optional(),
  /**
   * Кабинет (#2588 b3, ADR-0031 п.3): адрес и ключ служебной двери `/v1/internal/office/*`.
   * Пара опциональна и без умолчаний: нет любого из двух — ручки «Пользователи кабинета» отвечают
   * 503 `cabinet_not_configured` с именами недостающих переменных. Ключ — тот же, что
   * `CABINET_OFFICE_TOKEN` в env кабинета; отдельный от API_INTERNAL_TOKEN/MEDIA_API_TOKEN.
   */
  CABINET_API_URL: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().url().optional()),
  CABINET_OFFICE_TOKEN: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().min(1).optional()),
  /**
   * Уборка холодного архива понижения (#2588 b6; ADR-0031 п.4): ежечасный cron office →
   * `POST {MEDIA_API_URL}/v1/internal/downgrade-archive/purge-expired {dryRun}`.
   * ENABLED выключен (умолчание) = тишина: media не зовём вовсе. DRY_RUN включён (умолчание) =
   * cron только показывает кандидатов; боевая уборка — ТОЛЬКО при ENABLED=true и DRY_RUN=false явно.
   */
  COLD_ARCHIVE_SWEEP_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  COLD_ARCHIVE_SWEEP_DRY_RUN: z
    .string()
    .optional()
    .transform((v) => !(v === 'false' || v === '0')),
  /**
   * Тик сессий записи (#2736, M3 П1): cron office раз в минуту →
   * `POST {MEDIA_API_URL}/v1/internal/recording-sessions/tick`. Выключен (умолчание) = media не зовём.
   */
  RECORDING_SESSIONS_TICK_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  GITHUB_TOKEN: z.string().min(1, 'GITHUB_TOKEN is required'),
  GITHUB_OWNER: z.string().min(1, 'GITHUB_OWNER is required'),
  GITHUB_REPO: z.string().min(1, 'GITHUB_REPO is required'),
  HTTPS_PROXY: z.string().optional(),
  HTTP_PROXY: z.string().optional(),
  RAG_REPO_ROOT: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  /** Night Hunt: optional scheduled proxy jobs → GitHub PR */
  NIGHT_HUNT_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_MODEL: z.string().optional(),
  /** Dreams NB2: Perplexity sonar via HTTPS_PROXY */
  PERPLEXITY_API_KEY: z.string().optional(),
  /** OpenRouter model overrides for grok/gemini dream routes */
  DREAMS_GROK_MODEL: z.string().optional(),
  DREAMS_GEMINI_MODEL: z.string().optional(),
  /** DeepSeek direct: fallback-канал нарратива ночных агентов (ADR 0005) */
  DEEPSEEK_API_KEY: z.string().optional(),
  DEEPSEEK_MODEL: z.string().optional(),
  /** Panel auth (OP2, эпик #438): stateless-авторизация панели panel.mmbrn.tech */
  PANEL_SESSION_SECRET: z.string().optional(),
  PANEL_INVITE_SECRET: z.string().optional(),
  PANEL_GITHUB_CLIENT_ID: z.string().optional(),
  PANEL_GITHUB_CLIENT_SECRET: z.string().optional(),
  PANEL_GITHUB_ALLOWLIST: z.string().optional(),
  PANEL_PUBLIC_URL: z.string().optional(),
  PANEL_RATE_LIMIT_PER_MIN: z.string().optional(),
  /** PU1 (#463, ADR 0005): путь JSON-store реестра партнёров (docker volume) */
  PANEL_USERS_STORE_PATH: z.string().optional(),
  NIGHT_HUNT_BASE_BRANCH: z.string().optional(),
  /** Telegram ally reports (#428): дайджесты ритуалов в приватную группу союзников */
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_ALLY_CHAT_ID: z.string().optional(),
  /** Night Triage: детерминированный триаж реестра → draft PR (#380) */
  NIGHT_TRIAGE_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  NIGHT_TRIAGE_BASE_BRANCH: z.string().optional(),
  NIGHT_TRIAGE_STALE_DAYS: z.string().optional(),
  /**
   * Ночей молчания после PR, закрытого без мерджа (порог публикации,
   * `#night-triage-yield-zero`). По умолчанию 7; `0` снимает карантин.
   */
  NIGHT_TRIAGE_REJECT_COOLDOWN_NIGHTS: z.string().optional(),
  /** Сны v2 (M5): почасовой cron + append-only volume */
  DREAMS_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  /** Корень volume: `<root>/dreams/<day>.jsonl` */
  DREAMS_VOLUME_PATH: z.string().optional(),
  /** LPC C: overlay процедура→chain (JSON на volume, без секретов) */
  LLM_PROCEDURE_OVERLAY_STORE_PATH: z.string().optional(),
  /** LPC C: usage events JSONL volume (`<root>/YYYY-MM-DD.jsonl`, retention 30d) */
  LLM_USAGE_VOLUME_PATH: z.string().optional(),
  /** Archivarius (#1330): sessions archive MongoDB store, local compose only until owner-gated prod migration. */
  ARCHIVARIUS_MONGO_URI: z.string().optional(),
  ARCHIVARIUS_MONGO_DB: z.string().optional(),
  /** Plugin results (#1961): defaults to Archivarius Mongo, override when storage splits. */
  PLUGIN_RESULTS_MONGO_URI: z.string().optional(),
  PLUGIN_RESULTS_MONGO_DB: z.string().optional(),
  /** Task archive cold store: MongoDB is canonical; repo carries checkpoints/exports only. */
  TASK_ARCHIVE_MONGO_URI: z.string().optional(),
  TASK_ARCHIVE_MONGO_DB: z.string().optional(),
});

export type AppConfig = z.infer<typeof envSchema>;

export function parseEnv(env: NodeJS.ProcessEnv): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors);
    process.exit(1);
  }
  return parsed.data;
}
