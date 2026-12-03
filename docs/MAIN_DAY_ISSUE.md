<!-- Сгенерировано: 2026-12-03T07:34:45.436Z (yarn main-day-issue@bb9b94fe) -->
<!-- Тип: центральная задача дня (MAIN_DAY_ISSUE) — обязательный фокус для человека и агентов -->
<!-- Входы: DAILY_STANDUP, STRATEGY_DAY, DAILY_CODE_REVIEW, registry, активные промпты -->
<!-- angelina {"author":"human","guard":"angelina","readAt":{"STRATEGY_DAY":{"version":"4e6b260aea7e2441e3b5cdbbf9f5e8844fca4c63","digest":"0146d985bc5446ea4e780f6cd22686db87331db9f13bc9e37cd3bb514fdef871","versionAt":"2026-12-02T10:54:52+03:00"},"DAILY_STANDUP":{"version":"4e6b260aea7e2441e3b5cdbbf9f5e8844fca4c63","digest":"e4f5101c22d42c73dd76a7b80571d3be7c6051c44d97f1c9f6fcdcdcbf385032","versionAt":"2026-12-02T10:54:52+03:00"}}} -->
<!-- Звено канала: provider=xai model=grok-4.5 source=overlay generations=1 -->
<!-- CURRENT_TASK — только вспомогательный буфер, не канон -->
<!-- active в реестре: recording-sessions, node-duty-ready-predicate, session-digest-library-face, dedup-pairs-show-and-wait, obs-sentry-container, logging-observability-contour, chart-list-plugin, plugin-results-payload-pocket, firebat-node-device, frame-holders-reassign-twenty, workflow-examples-marathon, evening-chain-review-predicate, mfcc-compare-sprint, insight-mandate-for-new, llm-procedure-channels, frames-alive-rodchenko, frames-alive-dynin, frames-alive-ozhegov, assets-container, office-stability-emergency, swallow-format-frame-fix, morning-report-completion, generated-docs-quality-criteria, angelina-orchestrator-prompt, research-query-hygiene, detector-scoreboard, scoreboard-dataset-ladder, scoreboard-neural-ladder, scoreboard-panel-publish, dads-benchmark-bridge, morning-ritual-regulation, truth-graph-contour, mf8-sprint-kind, mf4-teeth-sm2, mf3-commands-vs-flag, membrana-device-build-profile, rt-7-priorities-from-registry, rt-4-closure-chain, rt-3-closure-integrity, rt-2-session-extracts, rt-1-manifest-generator, ritual-trust-contour, grp4-graphify-gated, grp3-research-tree-gated, grp2-grants-owner-matrix, graphify-research-tree-panel-sections, detector-metrics-characterization, root-domain-scenarios-docs, membrane-node-runtime-remote, mp7b-rt7-prod-hardening, device-board-three-hosts-2026-06-26, neural-free-tier-dataset-report, vdr-hard-gate, vdr-hg3-trends-benchmark, vdr-hg4-hard-gate-report, studio-capture-adaptation, pcb-d2-multinode, detection-alarm-loop-refactor -->

# MAIN_DAY_ISSUE — 2026-12-03

## Метаданные

| Поле | Значение |
|------|----------|
| `primaryFocusId` | `recording-sessions` |
| `primaryTitle` | Эпик сессий записи прибора (local-sprint: verify oversized + контракт sessionCleanup) |
| `githubIssue` | #2736 |
| `size` | L |
| `promptPath` | `docs/meeting/device-recording-sessions/EPIC_RECORDING_SESSIONS.md` |
| `сгенерировано` | 2026-12-03 |

## Магистраль

Продолжение эпика **recording-sessions** (#2736) по полной процедуре `membrana-local-sprint` — прямое волеизъявление владельца 02.12 («что не успеем сегодня — продолжаем завтра»). В стволе уже MERGED s0/p1a/m2.1/m3 (#2738, #2740, #2746, #2748), но без построчного oversized-прохода они **не считаются принятыми**. Сегодняшний мандат: (1) построчная сверка четырёх oversized PR с зубами unique `(deviceId,seq)`, `sessionEnabledAt` только сервер, flags default false; (2) явный контракт `sessionCleanup` в `docs/local-sprint/recording-sessions/OPEN.md` (writer=m3 → reader=c1; до m3 — null); (3) smoke «tick при `RECORDING_SESSIONS_TICK_ENABLED=false` → полная тишина» и зелёный `yarn test` m2/m2a без правок тестов. c1-контур прибора и форму p2 **не** открывать. Боевые флаги `RECORDING_SESSIONS_TICK_ENABLED` / `SESSION_PURGE_LIVE` держать выкл.

**Критерий успеха к вечеру (слово владельца 03.12 «Поддерживаю план»):** утром — проверочный проход четырёх крупных PR (#2738, #2740, #2746, #2748) с зафиксированными зубами, контракт `sessionCleanup` записан на странице спринта, молчание тика под выключенным флагом проверено на деле; затем блоки по ратифицированному порядку — форма политики в кабинете (p2), папка сессии (r1a), кольцо в сухом ходе (r1b), прибор (c1; источник `sessionCleanup` из m3 уже в стволе с 02.12, блок разблокирован); к вечеру — запись «прогноз ↔ исход» и гейт исполнения по всему спринту. Что не успеем — переходит на 04.12, окно спринта открыто. Флаги тика и боевого удаления выключены, на прод ничего не выкатывается.

## Подкрепление

- `oversized-verify-4pr` — построчный проход s0 #2738 / p1a #2740 / m2.1 #2746 / m3 #2748 с зубами unique `(deviceId,seq)`, `sessionEnabledAt` только сервер, flags default false: снимает главный риск — неверифицированный ствол после вчерашних oversized-мерджей.
- `sessionCleanup-contract-open` — явный контракт в `docs/local-sprint/recording-sessions/OPEN.md` (тип поля, writer=m3, reader=c1, до m3 — null): фиксирует стрелку s0→m3→c1 и не даёт сорваться в c1-прибор до источника cleanup.

## Перспективные

- Закреплённый контракт `sessionCleanup` из m3 и его ненулевое значение откроют c1-контур прибора и форму политики p2 без переделки двери.
- Прохождение остатка вехи `return-hygiene` (busboy в media, Docker Desktop, недельный план с токеном) откроет следующий горизонт по `RETURN_STRATEGY_2026-11`.
- Построчный oversized-проход по s0/p1a/m2.1/m3 снимет процессный долг и откроет следующие cut’ы `recording-sessions` без утренней сверки вслепую.

## Экспериментальные

- Проба: один проход `session-backup` через парсер секретов на заведомо «грязном» фрагменте транскрипта (без выкладки) — узнаем, режет ли он ключи до архива так же агрессивно, как обещает кристалл `secret-parser-cuts-aggressively`.
- Проба: показать memory процедур числом вовлечённости в одном экране без запроса подтверждения — узнаем, достаточно ли «показано, не спрошено» для решения «продолжать / отложить» без клика-ок.
- Проба: выписать повестку утра как машинную выписку с id посылок (не прозу) на 5 строк — узнаем, держит ли формат «повестка = extract» фокус на `return-hygiene` без расползания в соседние эпики.

## Санитарные

- oversized-долг утра: построчный проход 4 PR без разбора — s0 #2738, p1a #2740, m2.1 #2746, m3 #2748 (зубы s0: unique seq, `sessionEnabledAt` только сервер, flags default false).
- контракт `sessionCleanup` не зафиксирован в `docs/local-sprint/recording-sessions/OPEN.md` (тип / кто пишет m3 / кто читает c1 / до m3 — null).
- smoke на факте: tick при `RECORDING_SESSIONS_TICK_ENABLED=false` → полная тишина; `yarn test` m2/m2a без правок тестов — доказать «поведение не сменилось».
- генераторный хвост: `STRATEGIC_PLAN_DAY` — вещдок от 17.07, ценность нулевая; не читать как план.
- c1-контур прибора: источник `sessionCleanup` из m3 в стволе с 02.12 (#2748) — блок разблокирован; `RECORDING_SESSIONS_TICK_ENABLED` и `SESSION_PURGE_LIVE_ENABLED` держать выкл.
- зелёные `yarn turbo run lint typecheck test --filter=@membrana/background-media --filter=@membrana/background-office --filter=@membrana/background-cabinet`.

## Почему это магистраль (таблица обоснования)

| Утверждение | Происхождение | Первоисточник | Свежесть |
|-------------|---------------|---------------|----------|
| Центральная задача — эпик сессий записи прибора; не успеем — продолжаем завтра | сессия | owner-choice@chat/magistral-02-12-manual (`sources[0].claim`) | 2026-12-02 |
| Гейт утра фиксирует `magistral: recording-sessions`, day=2026-12-02 (не сегодня → не перебивает sources; расхождением с assertions не считается, оба про recording-sessions) | снимок-хардкод | `docs/tasks/morning-gates-state.json` | 2026-12-02 |
| s0/p1a/m2.1/m3 в MERGED, но oversized без построчного аудита — не «принято» | issue / код | DAILY_CODE_REVIEW 02.12 + PR #2738/#2740/#2746/#2748 | 2026-12-02 |
| c1 не начинать до `sessionCleanup` (m3); флаги tick/purge default false | план | cut/OPEN recording-sessions + code-review Vesnin/Tarasov | 2026-12-02 |
| Top-3 плана дня (assets-container · chart-list-plugin · detection-alarm-loop-refactor) — кандидаты, не выбор; стендап магистраль не назначает | план | `docs/DAY_PLAN.md` + `docs/DAILY_STANDUP.md` | 2026-12-03 |
| Веха горизонта `return-hygiene` — контекст фазы, не смена owner-focus | план | `docs/STRATEGY_DAY.md` (gate return-hygiene) | 2026-12-03 |

Счёт независимых голосов: **1 owner-источник** (assertions 02.12 + gate 02.12 = одно волеизъявление recording-sessions, 2 отражения) + **1 факт ствола** (oversized MERGED без audit) + **1 процессный** (cut/OPEN sessionCleanup). Отражения top-3/стендапа «магистраль не выбрана сегодня» **не** отменяют sources[0]: owner-source задан, синтез top-3 запрещён. Свежесть гейта: day ≠ 2026-12-03 → правило У1 «магистраль с гейта» не срабатывает; оба владельческих указателя согласны по предмету (recording-sessions).

## Посылки

| Посылка | Маркер | Вердикт |
|---------|--------|---------|
| Эпик recording-sessions ещё не закрыт как принятый контур | `file:docs/meeting/device-recording-sessions/EPIC_RECORDING_SESSIONS.md` + open #2736 | holds |
| Боевой tick/purge не включены по умолчанию | `symbol:RECORDING_SESSIONS_TICK_ENABLED` / `symbol:SESSION_PURGE_LIVE` (default false) | holds (подтверждать smoke) |
| Контракт `sessionCleanup` ещё не зафиксирован в OPEN как стрелка m3→c1 | `file:docs/local-sprint/recording-sessions/OPEN.md` | unknown → сегодняшняя работа зафиксировать |
| Построчный audit oversized s0/p1a/m2.1/m3 не закрыт daily-ревью | marker: отсутствие развёрнутого diff-audit в `docs/DAILY_CODE_REVIEW.md` 02.12 | holds |

Развилки A/B нет: работа — verify + контракт, не «написать заново уже слитое». При нарушении «символ уже делает cleanup / flags on» — СТОП и пересмотр, не тихий обход.

## Сегодня делаем

1. Построчно пройти diff s0 #2738: unique `(deviceId,seq)`, `sessionEnabledAt` только сервер, flags default false — зафиксировать вердикт в cut/журнале спринта.
2. Построчно пройти p1a #2740, m2.1 #2746, m3 #2748 на соответствие cut и зубам CI/миграций — без «принято по титулу MERGED».
3. Записать в `docs/local-sprint/recording-sessions/OPEN.md` контракт `sessionCleanup`: тип, writer=m3, reader=c1, до m3 — null.
4. Smoke: при `RECORDING_SESSIONS_TICK_ENABLED=false` tick даёт полную тишину (нет побочных side-effect в media/office).
5. `yarn test` (m2/m2a контур) и turbo lint/typecheck/test по `@membrana/background-media|office|cabinet` — зелёные без правок старых тестов «под зелень».
6. Не включать `SESSION_PURGE_LIVE` / tick live; не стартовать c1 и p2.

## Definition of Done (фокус)

- [ ] s0 #2738 пройден построчно; зубы unique seq / `sessionEnabledAt` server-only / flags false подтверждены или заведены блокеры
- [ ] p1a #2740, m2.1 #2746, m3 #2748 пройдены построчно относительно cut
- [ ] `sessionCleanup` контракт внесен в `OPEN.md` (writer=m3, reader=c1, pre-m3 null)
- [ ] smoke: tick + `RECORDING_SESSIONS_TICK_ENABLED=false` → тишина
- [ ] lint/typecheck/test media+office+cabinet зелёные
- [ ] тесты m2/m2a зелёные без «подкраски» эталонов
- [ ] `RECORDING_SESSIONS_TICK_ENABLED` и `SESSION_PURGE_LIVE` остаются false
- [ ] c1/p2 не начаты; нет сюрприза второго источника истины по `sessionPolicy*`

## Сознательно не делаем сегодня

- Не назначаем магистраль из top-3 (`assets-container` · `chart-list-plugin` · `detection-alarm-loop-refactor`) вопреки owner-source recording-sessions.
- Не открываем c1-контур прибора и форму p2 до контракта `sessionCleanup`.
- Не включаем `RECORDING_SESSIONS_TICK_ENABLED` / `SESSION_PURGE_LIVE`.
- Не ставим фокус «Этап 1.A» / benchmark harmonic+cepstral+flux / повтор free-v1 DSP.
- Не читаем `STRATEGIC_PLAN_DAY` (вещдок 17.07) как план дня.
- Не раздуваем m2a/m2/r1* >400 строк без нарезки.
- Не трогаем недельную стратегию (заморожена).

## Вторично (если останется время)

- Точечно сверить хвост oversized #2749 / evening tail 629 только если блокирует зубы s0.
- Статус остатка вехи `return-hygiene` (busboy media / Docker Desktop) — одна строка в журнале, без смены магистрали.

## Зависимости и риски

- **P1:** непросмотренные oversized уже в `main` — ложная уверенность «MERGED = принято».
- **P1:** c1 до `sessionCleanup` ломает стрелку s0→m3→c1.
- **P2:** estimate следующих cut = 400 → снова oversized; нарезать заранее.
- **P2:** #2611 cabinet migrations с нуля всё ещё вне зуба — не маскировать зеленью media-only.

## Ссылки

- `docs/DAILY_STANDUP.md` (2026-12-03)
- `docs/DAY_PLAN.md` (2026-12-03)
- `docs/DAILY_CODE_REVIEW.md` (вечер 2026-12-02)
- `docs/meeting/device-recording-sessions/EPIC_RECORDING_SESSIONS.md`
- `docs/local-sprint/recording-sessions/OPEN.md`
- `docs/tasks/main-day-assertions.json` · sources[0] (owner 02.12)
- `docs/tasks/morning-gates-state.json` (`magistral: recording-sessions`, day 2026-12-02)
- GitHub #2736 (эпик), #2738 #2740 #2746 #2748 (oversized MERGED)