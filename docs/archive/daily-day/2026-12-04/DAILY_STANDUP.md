<!--
  archive-role: archive-snapshot
  archive-day: 2026-12-04
  archived-at: 2026-12-04T19:05:19.983Z
  source: docs/DAILY_STANDUP.md
  canonical: docs/DAILY_STANDUP.md (перезаписывается yarn plan:day / standup / main-day-issue)
  Не использовать как основной документ дня — побочный снимок для ретроспективы и анализа.
-->

<!-- Сгенерировано: 2026-12-04T07:22:25.547Z (yarn standup@76ea7502) -->
<!-- Тип: ежедневный стендап виртуальной команды (daily standup / daily sync) -->
<!-- Входы: VIRTUAL_TEAM_PROMPT, docs/prompts/FFT_METRICS_POTENTIAL_AND_LIMITS.md, STRATEGY_DAY, DAILY_CODE_REVIEW, GitHub Issues (25), packages/temp (0 файлов) -->
<!-- Issues: gh CLI -->
<!-- Источник фокуса: owner-choice@chat/magistral-04-12-manual -->
<!-- angelina {"author":"tarasov","guard":"angelina","readAt":{"STRATEGY_DAY":{"version":"76ea7502fdb28efc897458af901d2903c7b7cfe6","digest":"ecc488276eb9fe11b0914b7daa73bcac5752140d671aa835b982cc5158bf0488","versionAt":"2026-12-04T09:57:04+03:00"}}} -->

## Фокус дня — фокус уже выбран владельцем

Владелец 04.12: магистраль — эпик сессий записи прибора (#2736), ручной выбор вне топ-3 assets-container · chart-list-plugin · detection-alarm-loop-refactor: «Сессии: долг + следующий этап».

Спринт закрыт 03.12 (CLOSURE в стволе, гейт 10/10), но флаги tick/purge выключены, на прод ничего не выкачено, а фазы move/delete/verify ещё без исполнителей — без долга проверки и нарезки второго этапа кольцо остаётся предохранителем. Главный риск: принять ритуал/CLOSURE за продуктовую приёмку или включить live-флаги до доказанной тишины tick и ратификации нарезки. Критерий к вечеру: решение владельца 03.12 о записях при выкл→вкл — в коде и эпике; smoke «tick=false → тишина» с зубом записан; форма политики p2 принята глазами; нарезка move/delete/verify (PR ≤400, не «блоки») — на ратификации; оба live-флага false. Архитектор держит контракт cleanup и границы второго этапа; Верстальщик — глазную приёмку p2 по DESIGN; Структурщик/Математик — smoke media/office/cabinet и сверку швов без побочных эффектов; Teamlead — ритм долга vs нарезки и стоп на выкатку; Музыкант не трогает DSP в этом фокусе.

## Что сознательно не делаем

- Не поднимаем top-3 (`assets-container`, `chart-list-plugin`, `detection-alarm-loop-refactor`) и не читаем STRATEGIC_PLAN_DAY (17.07) как план дня.
- Не включаем `RECORDING_SESSIONS_TICK_ENABLED` / `SESSION_PURGE_LIVE_ENABLED` и не выкатываем lifecycle сессий на прод до ратификации второго этапа и показа сухого прогона.
- Не делаем магистралью FFT/DSP-бенчмарки, harmonic+cepstral+flux stage-gate или «разведку» yamnet — эшелон 0/2 вне фокуса 04.12.
- Не чиним вслепую хвосты #2727/#2726/#2725/#2724, deps-watch `tar`, #2611 migrate-from-scratch и `blobsFailed: 1` сверх одного read-only прохода журнала.

---

## Роутинг персон (вычислено из реестра, не моделью)

- **Teamlead** · сила: Нагрузки и связки ролей, вердикты, ритм дня, приоритизация эпиков, приёмка исполнения · ведёт: `mfcc-compare-sprint` · последняя запись журнала: 2026-12-03
- **Архитектор** · сила: Границы модулей и пакетов, контракты, форма решения, цена альтернатив, ADR · ведёт: `recording-sessions` (ещё 24) · последняя запись журнала: 2026-12-03
- **Структурщик** · сила: Сервисы, хуки, сторы, фасады, слабая связанность · ведёт: `firebat-node-device` (ещё 10) · последняя запись журнала: 2026-12-03
- **Математик** · сила: FFT, вейвлеты, спектр — чистые функции · ведёт: `frames-alive-dynin` (ещё 11) · последняя запись журнала: 2026-12-03
- **Музыкант** · сила: Эффекты, Web Audio, 24 bit / 48 kHz · ведёт: `node-duty-ready-predicate` · последняя запись журнала: 2026-12-03
- **Верстальщик** · сила: Презентационный UI по `DESIGN.md`, React/TS, a11y, адаптив · ведёт: `session-digest-library-face` (ещё 7) · последняя запись журнала: 2026-12-03

> Сила — из таблицы ролей `VIRTUAL_TEAM_PROMPT.md`; задача — из `registry.json`
> (`leadPersona`/`supportPersonas`); provenance — дата последней записи журнала персоны.
> Самооценка полезности во вход НЕ входит: вход роутинга — только объективный факт.

<details><summary>Нормы команды (дисциплина, честность, код-стайл, таланты)</summary>

Канон — [`docs/virtual-team/STANDUP_NORMS.md`](../virtual-team/STANDUP_NORMS.md). Стендап на него **ссылается, не копирует**.

</details>