import { defineConfig } from 'vitest/config';

import base from './vitest.config';

/**
 * ЗУБЫ НА НАСТОЯЩЕМ POSTGRES (#2736 t1a) — отдельный прогон, обычный `yarn test` их не видит.
 *
 * Обычный набор (`src/**\/*.test.ts`) живёт на подставной памяти, где замков нет вовсе. Здесь — `test/integration`,
 * которому нужна живая база по `DATABASE_URL`. Без базы зубы ПРОПУСКАЮТСЯ (локальный прогон честно говорит
 * «skipped»); в CI шаг ставит `MEDIA_INTEGRATION_REQUIRED=1`, и отсутствие базы там — красный, а не тихий пропуск.
 * Псевдоним соседнего пакета наследуется из `vitest.config.ts` — по той же причине, что там.
 */
// Не `mergeConfig`: он СКЛЕИВАЕТ массивы, и `include` унаследовал бы `src/**` — обычный набор поехал бы сюда же.
export default defineConfig({
  ...base,
  test: { ...base.test, include: ['test/integration/**/*.test.ts'], fileParallelism: false, testTimeout: 60_000, hookTimeout: 120_000 },
});
