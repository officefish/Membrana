<!-- Сгенерировано: 2026-12-03T07:33:50.169Z (yarn standup@bb9b94fe) -->
<!-- Тип: ежедневный стендап виртуальной команды (daily standup / daily sync) -->
<!-- Входы: VIRTUAL_TEAM_PROMPT, docs/prompts/FFT_METRICS_POTENTIAL_AND_LIMITS.md, STRATEGY_DAY, DAILY_CODE_REVIEW, GitHub Issues (25), packages/temp (0 файлов) -->
<!-- Issues: gh CLI -->
<!-- Источник фокуса: нет (магистраль владельцем не выбрана) -->
<!-- angelina {"author":"tarasov","guard":"angelina","readAt":{"STRATEGY_DAY":{"version":"4e6b260aea7e2441e3b5cdbbf9f5e8844fca4c63","digest":"0146d985bc5446ea4e780f6cd22686db87331db9f13bc9e37cd3bb514fdef871","versionAt":"2026-12-02T10:54:52+03:00"}}} -->

## Фокус дня

- Магистраль владельцем ещё не выбрана (owner-choice отсутствует на 2026-12-03); стендап фокус не назначает

## Что сознательно не делаем

- Не назначаем магистраль за владельца и не разворачиваем параллельно top-3 (`assets-container` · `chart-list-plugin` · `detection-alarm-loop-refactor`) до owner-choice.
- Не открываем c1-контур прибора и форму p2, пока в `docs/local-sprint/recording-sessions/OPEN.md` нет явного контракта `sessionCleanup` (writer=m3 → reader=c1; до m3 — null).
- Не включаем `RECORDING_SESSIONS_TICK_ENABLED` / `SESSION_PURGE_LIVE` и не считаем MERGED s0/p1a/m2.1/m3 (#2738, #2740, #2746, #2748) принятыми без построчного oversized-прохода с зубами unique `(deviceId,seq)`, `sessionEnabledAt` только сервер, flags default false.
- Не ставим в фокус «Этап 1.A» / benchmark harmonic+cepstral+flux / повтор free-v1 DSP и не читаем `STRATEGIC_PLAN_DAY` как план дня (вещдок от 17.07).

---

## Роутинг персон (вычислено из реестра, не моделью)

- **Teamlead** · сила: Нагрузки и связки ролей, вердикты, ритм дня, приоритизация эпиков, приёмка исполнения · ведёт: `mfcc-compare-sprint` · последняя запись журнала: 2026-12-02
- **Архитектор** · сила: Границы модулей и пакетов, контракты, форма решения, цена альтернатив, ADR · ведёт: `recording-sessions` (ещё 24) · последняя запись журнала: 2026-12-02
- **Структурщик** · сила: Сервисы, хуки, сторы, фасады, слабая связанность · ведёт: `firebat-node-device` (ещё 10) · последняя запись журнала: 2026-12-02
- **Математик** · сила: FFT, вейвлеты, спектр — чистые функции · ведёт: `frames-alive-dynin` (ещё 11) · последняя запись журнала: 2026-12-02
- **Музыкант** · сила: Эффекты, Web Audio, 24 bit / 48 kHz · ведёт: `node-duty-ready-predicate` · последняя запись журнала: 2026-12-02
- **Верстальщик** · сила: Презентационный UI по `DESIGN.md`, React/TS, a11y, адаптив · ведёт: `session-digest-library-face` (ещё 7) · последняя запись журнала: 2026-12-02

> Сила — из таблицы ролей `VIRTUAL_TEAM_PROMPT.md`; задача — из `registry.json`
> (`leadPersona`/`supportPersonas`); provenance — дата последней записи журнала персоны.
> Самооценка полезности во вход НЕ входит: вход роутинга — только объективный факт.

<details><summary>Нормы команды (дисциплина, честность, код-стайл, таланты)</summary>

Канон — [`docs/virtual-team/STANDUP_NORMS.md`](../virtual-team/STANDUP_NORMS.md). Стендап на него **ссылается, не копирует**.

</details>