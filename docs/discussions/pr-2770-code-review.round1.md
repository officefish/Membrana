<!-- Сгенерировано: 2026-12-04T11:08:35.098Z (yarn code-review; pr, pr-2770, llm-xai) -->

<!-- review-lead: out-of-convention -->
> ⚠ **ВНЕ КОНВЕНЦИИ:** карта скоупов не покрывает пути этого диффа — ведущий (tarasov) назначен умолчанием, а не по предмету. Это заявка на правило в `SCOPE_TO_PERSONA` (#2491).

<!-- review-verdict sha:88beca976b6f9b45e5d6051277c2b8464538adcc base:e0d472e53e7dd56dd0c294e19539cf1d7063ee60 verdict:BLOCK lead:tarasov at:2026-12-04T11:08:35.098Z -->

<!-- review-source
  source: gh-compare
  base_ref: main
  merge_base: e0d472e53e7dd56dd0c294e19539cf1d7063ee60
  head_sha: 88beca976b6f9b45e5d6051277c2b8464538adcc
  head_match: false
  files: 4
  truncated: false
-->

Tier: T2

[Teamlead]: PR #2770 (OPEN), ~235 lines — **PR size: OK**. Блок t1a #2736: зуб замка папки сессии на живом Postgres без правки боевого `ring-evict` — по MAIN_DAY_ISSUE это как раз «зуб на настоящем Postgres для замков вытеснения», флаги/прод не трогает. CI: `MEDIA_INTEGRATION_REQUIRED=1` бьёт B6 (молчаливый skip); мутанты (a)(b) держат красный на виду; гонка через `pg_stat_activity`/`pg_blocking_pids`, не sleep. **P0:** в `seed()` id набора человека зашит как `'user-own'` — при `@id` на `Collection.id` второй и следующие `seed()` в том же прогоне получают unique violation (между тестами device не сносится, only `afterAll`). **Вердикт: BLOCK** до уникального id набора (например `user-${deviceId}` / `randomUUID()`) и зелёного `Media migrations` на head. Вне конвенции скоупа: `background-media` · `recording-sessions/ring` + `test/integration` — в `SCOPE_TO_PERSONA` нет хозяина, заявка на правило (#2491), контур media/sessions-ring.

[Структурщик]: Граница верная: integration вынесен из `yarn test` (`vitest.integration.config` + `test:integration`), без `mergeConfig` — `include` не склеится с `src/**`. Боевой порт не менялся; обёртки только в тесте. Триггер workflow на `ring/**` и `test/integration/**` — уместен. После фикса id — перепроверить каскад cleanup в `afterAll` (device → collections/samples).

[Математик]: Инварианты (1)(2)(3)(3b) сформулированы жёстко: wait→FK P2003/23503, порядок RowShareLock Collection→Sample, snapshot_mismatch не каскадит лишнее. Детерминизм гонки — наблюдение, таймаут 10s только сетка. P0 по фикстуре id ломает саму воспроизводимость набора, не математику замка.

[Музыкант]: —

[Верстальщик]: —

Итоговый артефакт: `docs/discussions/pr-2770-code-review.md`  
Definition of Done: уникальный id user-collection в `seed`; `yarn turbo run typecheck lint test --filter=@membrana/background-media`; зелёный job «Зубы замка…» в `Media migrations` на head `88beca97`  
Риски: P0 фикстура `'user-own'`; P2 — подтвердить, что schema cascade при `device.deleteMany` достаточен после падений мутантов  
Вердикт: **BLOCK**
## Закрытие: вопрос → решение → зуб (ведущая, 04.12)

1. **P0 «`'user-own'` — unique violation во втором `seed()`».** Сверено со схемой: ключ `Collection` составной — `@@id([deviceId, id])` (`packages/background-media/prisma/schema.prisma`, model Collection); каждый `seed()` заводит новый `deviceId = randomUUID()`, пары не совпадают. Зуб: CI Media migrations на `88beca97` — 6 тестов, 6 вызовов `seed()` в одном прогоне, 6 passed. **Посылка ложна → правки нет.**
2. **P2 «каскад при `device.deleteMany` после падений мутантов».** Снос — в `afterAll` по списку `devices`, наполняемому в `seed()` до любых проверок; мутанты падают внутри `evict`, транзакция A откатывается, B дожидается в `finally`. Каскад прибора на наборы и пробы — схема. **Не блок.**

Итог: BLOCK снят ведущей по сверке со схемой и логом CI; находок к правке нет.
