<!-- Сгенерировано: 2026-12-04T19:07:50.463Z (yarn code-review; daily, llm-xai) -->

> Контур ревью (rt-8):
> Режим: работа дня
> Precision: exact
> Период: 76ea7502fdb28efc897458af901d2903c7b7cfe6^..4885bc81ec79631d778de82d1c1556bb1312c2de (12 коммит(ов))
> ⚠ Oversized (>400 строк, дифф не развёрнут — ревьюить отдельно): 4885bc81 (628)

---

Tier: T1

[vesnin]: Ведущий. Diff дня: ритуал 04.12 (#2766/#2767), зуб границы окна `sessionLowerBound` (#2768), ратификация cut `recording-sessions-live` (#2769). Антипаттерны: B3 не всплыл в коде — CLOSURE спринта не выдаётся за live; B9 — cut/OPEN с машинным JSON, не голая проза; B6 — trail journal closed pass с evidence. Oversized `4885bc81` (+628) **вне развёрнутого diff** → findings только cut/журнал, не «сдано». Вердикт ведущего: **пропуск** на влитое; блок только если утром нет зелёного media и записи smoke tick=false.

[Teamlead]: День держал магистраль #2736 «долг + второй этап»: решение 03.12 о записях при выкл→вкл в коде, cut live ратифицирован, флаги tick/purge false. Риски на завтра: (1) исполнение t1/v1 без зуба Postgres и без «ключ выкл → фазы молчат»; (2) принять ритуал за продуктовую приёмку p2; (3) oversized-хвост без cut. Утро: прочитать этот review + `MAIN_DAY_ISSUE` + `recording-sessions-live/OPEN.md`; не включать live-флаги. Команды: `yarn turbo run lint typecheck test --filter=@membrana/background-media --filter=@membrana/background-office --filter=@membrana/background-cabinet`; при t1 — `yarn test:integration` media только после migrate, не смешивать с обычным `yarn test`.

[Архитектор]: `sessionLowerBound(prevClosed, enabledAt, startedAt)` — верная форма границы: первая сессия → `startedAt`; иначе max(prevClosed, enabledAt≤startedAt). Шов m3→c1 и контракт cleanup не трогались. Cut live: t1→v1→v2… порядок верный; v1 не должен привязывать move→delete (переход в v2) — иначе кольцо с ключом без второй половины. Прибор/sessionCleanup на этапе live — out-of-scope или явный блок; иначе скрытый долг M3/П13.

[Структурщик]: Продуктовый diff только `@membrana/background-media` close-plan/runner + тесты; `device.findUnique` для `sessionEnabledAt` — тонкий read, без React и без прямого store. Интеграционные зубы t1 — отдельный vitest project / `test:integration`, вне turbo cache обычных unit. Имя purge сверено в каноне дня: `SESSION_PURGE_LIVE_ENABLED`. C4/C7: тесты рядом, красные кейсы «off → remainder / pinned» есть.

[Математик]: Чистая `sessionLowerBound` + `splitSessionBuffer`: off-by-one по `createdAt` закрыт unit-зубами (enabled после startedAt окно не двигает; null enabled → prevClosed). `pickSelection` не менялся. NaN/пустой candidates — прежние ветки. Для t1: детерминизм по `pg_locks`/`pg_stat_activity`, не sleep.

[Музыкант]: DSP/Web Audio не в diff. Не смешивать lifecycle/close с audio-engine. —

[Верстальщик]: Product UI в развёрнутом diff нет; глазная приёмка p2 (форма политики, warning) — долг дня, не закрыт этим evening-diff. DESIGN/a11y — завтра глазами, не «по CLOSURE».

Итоговый артефакт: `docs/DAILY_CODE_REVIEW.md` (вечер 2026-12-04)

Definition of Done (утро):
- `yarn turbo run lint typecheck test --filter=@membrana/background-media --filter=@membrana/background-office --filter=@membrana/background-cabinet`
- запись/повтор smoke: `RECORDING_SESSIONS_TICK_ENABLED=false` → тишина tick (media+office)
- оба live-флага = false; cut `recording-sessions-live` — только ратифицированные PR ≤400
- p2 — глазная приёмка или список дефектов; не стартовать v1 без t1-формы на реальном Postgres

Риски:
- **P1:** старт move/delete под ключом до t1 и до явного «ключ false → no write»
- **P1:** ложная закрытость эпика по ритуалу/CLOSURE при выключенном live (B3)
- **P2:** oversized `4885bc81` без построчного/cut-журнала; `blobsFailed: 1`; #2611; #2724 size-reason