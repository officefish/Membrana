# Обсуждение: recording-sessions-s0-tarasov-context

<!-- Автогенерация yarn ask. Каждый блок ниже — одно обращение к персонажу. -->

## 2026-12-02 07:59 UTC · tarasov

**Контекст:** C:/Users/user190825/AppData/Local/Temp/claude/268664cd37923d2d/76cd8a36-7385-4879-9883-c88a7c362917/scratchpad/s0-ticket.md
**Вопрос:** Ты ведёшь блок s0. До кода: (1) назови точный состав схемы — таблицы, поля, типы, индексы и уникальные ключи для сессий, задания закрытия и журнала вытеснения папок, чтобы блокам m1–r1b не пришлось править схему; (2) какие поля политики и в каком виде принимает PATCH контекста мембраны, как ставится sessionEnabledAt; (3) риски миграции на живой базе; (4) какие зубы с красным входом обязательны в этом блоке. Коротко и конкретно.

**Ответ:**

**Положение.** Зона s0 — только несущее; машины нет. Планка: схема обязана покрыть m1–r1b без правок, иначе блок переделывать.

**1. Схема (prisma).**
- `Device` +: `sessionPolicyEnabled Boolean @default(false)`, `sessionDurationMinutes Int @default(240)`, `sessionSelectionLimit Int @default(200)`, `sessionCriterion String @default("loudness-over-floor")`, `sessionEnabledAt DateTime?`.
- `RecordingSession`: `id`, `deviceId`, `seq Int`, `state` (enum: `idle|running|closed|closed_early|pause`), `startedAt`, `closedAt?`, `closeReason?`, `pauseReason?`, `selectionMode?`, `policySnapshot Json`, `@@unique([deviceId, seq])`, индекс `[deviceId, state]`.
- `RecordingSessionCloseJob`: `id`, `sessionId` (unique), `phase`, `selected Json`, `pinned Json`, `paths Json`, `attempts Int`, `leaseUntil DateTime?`, `lastError?`.
- `SessionFolderEviction`: `id`, `deviceId`, `collectionId`, `jobId?`, `probeIds Json`, `paths Json`, `status`, `attempts`, `leaseUntil?`, `outcomes Json?`.
- `Device.folderCollectionId String?`.
Индексы — по `deviceId` (+`status`/`state`), не больше.

**2. PATCH контекста мембраны.** Принимает `sessionEnabled?`, `sessionDurationMinutes?`, `sessionSelectionLimit?`, `sessionCriterion?` — валидация диапазонов [30,600] и enum; поля опциональны, частичный PATCH. `sessionEnabledAt` ставит **сервер**, не клиент: при переходе `false → true` — `now()`, при выключении — не сбрасывается. `/quota` — только `sessionCleanup: null`.

**3. Риски.** Аддитивные миграции на живой базе: `@default` на больших таблицах, лок на `ALTER`; nullable-поля и backfill — отдельными шагами. Уникальный ключ `(deviceId, seq)` может ловить гонку — ставить индекс, не логику. Оба флага — `false` по умолчанию, иначе миграция включит машину.

**4. Зубы (красный вход).** Обязательны: PATCH отвергает `durationMinutes` вне [30,600]; PATCH не принимает `sessionEnabledAt` от клиента; `@@unique([deviceId,seq])` реально стреляет; флаги читаются выключенными; `/quota` отдаёт `sessionCleanup: null`. Всё — тестами в этом блоке, не «потом».

**Нужно от тебя:** (а) enum `state` — замораживаем ровно пять значений M2? (б) `SessionFolderEviction.deviceId` держим как денормализацию или только через `jobId`?

---
