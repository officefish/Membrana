<!--
  archive-role: archive-snapshot
  archive-day: 2026-12-03
  archived-at: 2026-12-03T15:21:24.109Z
  source: docs/DAILY_STANDUP.md
  canonical: docs/DAILY_STANDUP.md (перезаписывается yarn plan:day / standup / main-day-issue)
  Не использовать как основной документ дня — побочный снимок для ретроспективы и анализа.
-->

<!-- Сгенерировано: 2026-12-03T07:47:42.950Z (yarn standup@60c0e6b2) -->
<!-- Тип: ежедневный стендап виртуальной команды (daily standup / daily sync) -->
<!-- Входы: VIRTUAL_TEAM_PROMPT, docs/prompts/FFT_METRICS_POTENTIAL_AND_LIMITS.md, STRATEGY_DAY, DAILY_CODE_REVIEW, GitHub Issues (25), packages/temp (0 файлов) -->
<!-- Issues: gh CLI -->
<!-- Источник фокуса: owner-choice@chat/magistral-03-12-manual -->
<!-- angelina {"author":"tarasov","guard":"angelina","readAt":{"STRATEGY_DAY":{"version":"60c0e6b2dd1d2ca221bc02d1db00bef8685a6fbc","digest":"0146d985bc5446ea4e780f6cd22686db87331db9f13bc9e37cd3bb514fdef871","versionAt":"2026-12-03T10:43:19+03:00"}}} -->

## Фокус дня — фокус уже выбран владельцем

Владелец 03.12: магистраль прежняя — эпик сессий записи прибора (ручной выбор вне топ-3 assets-container · chart-list-plugin · detection-alarm-loop-refactor); полноценный рабочий день по спринту recording-sessions.

Сегодня это продолжение owner-choice 02–03.12 по #2736: s0/p1a/m2.1/m3 уже в `main`, но без построчного oversized-прохода и явного контракта `sessionCleanup` в `OPEN.md` ствол не считается принятым; c1 и p2 открываются только после стрелки m3→c1. Главный риск — ложная уверенность «MERGED = принято» и старт прибора/формы до зафиксированного cleanup при выключенных `RECORDING_SESSIONS_TICK_ENABLED` / `SESSION_PURGE_LIVE`. К вечеру: вердикты по #2738/#2740/#2746/#2748 с зубами unique `(deviceId,seq)`, `sessionEnabledAt` только сервер, flags default false; контракт cleanup записан; smoke «tick=false → тишина» и зелёные lint/typecheck/test media·office·cabinet + m2/m2a без подкраски тестов; затем по cut — p2, r1a, r1b, c1 в сухом ходе, без выкладки. Архитектор держит границы и контракт на `recording-sessions`; Teamlead — ритм cut/приёмку и запрет раздува >400; Структурщик — швы media/office/cabinet и двери; Математик — чистые выборки/срок без смены поведения; Музыкант не смешивает DSP с lifecycle/c1; Верстальщик — p2 строго по DESIGN (предупреждение про остаток буфера, без бизнес-логики в JSX).

## Что сознательно не делаем

- Не сменяем магистраль на top-3 (`assets-container` · `chart-list-plugin` · `detection-alarm-loop-refactor`) и не уходим в `return-hygiene` как в новый фокус.
- Не включаем боевой tick/purge и не выкатываем на прод; не маскируем #2611 «зеленью media-only».
- Не ставим «Этап 1.A» / benchmark harmonic+cepstral+flux / повтор free-v1 DSP и не читаем `STRATEGIC_PLAN_DAY` (17.07) как план.
- Не раздуваем следующие cut (m2a/m2/r1*) сверх ~400 строк без нарезки; хвост #2749/evening 629 — только если блокирует зубы s0.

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