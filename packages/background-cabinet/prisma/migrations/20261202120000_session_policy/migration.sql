-- p1 #2736, вердикт M1 21.11: политика сессии записи — своя у прибора, общая у мембраны с привязкой.
--
-- СНИМОК SQL НАПИСАН РУКОЙ ПО ОБРАЗЦУ СОСЕДЕЙ ("MembraneDowngradePolicy", 20261006120000);
-- `prisma migrate dev` локально не гонялся (живой БД в дереве нет) — первый `migrate deploy` на
-- стенде сверит снимок со схемой. Миграция только добавляет: ни одна существующая колонка не тронута.

-- "Device" — живая таблица: не ждать её блокировку дольше 5 с, упасть быстро, а не повесить приборы.
SET lock_timeout = '5s';

-- Прибор: четыре колонки с умолчаниями вердикта (выкл., 240 мин, 200 записей, «превышение над фоном»).
-- Постоянный DEFAULT — без перезаписи строк; все существующие приборы получают «сессии выключены».
ALTER TABLE "Device"
    ADD COLUMN "sessionPolicyEnabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "sessionPolicyDurationMinutes" INTEGER NOT NULL DEFAULT 240,
    ADD COLUMN "sessionPolicySelectionLimit" INTEGER NOT NULL DEFAULT 200,
    ADD COLUMN "sessionPolicyCriterion" TEXT NOT NULL DEFAULT 'loudness-over-floor',
    ADD CONSTRAINT "Device_sessionPolicyDurationMinutes_check" CHECK ("sessionPolicyDurationMinutes" BETWEEN 30 AND 600),
    ADD CONSTRAINT "Device_sessionPolicySelectionLimit_check" CHECK ("sessionPolicySelectionLimit" BETWEEN 1 AND 10000),
    ADD CONSTRAINT "Device_sessionPolicyCriterion_check" CHECK ("sessionPolicyCriterion" IN ('loudness-over-floor', 'spectral-variety', 'drone-likeness'));

-- Мембрана: ОТДЕЛЬНОЙ ТАБЛИЦЕЙ, не колонками "Membrane" — та же причина, что у "MembraneBufferPolicy"
-- (скалярная колонка "Membrane" рушит перегрузки requireOwnedMembrane в sample-library, TS2394).
--
-- БЕЗ BACKFILL — сознательно (вердикт M1): нет строки = привязка снята, действует политика прибора.
-- Строка рождается только движением пользователя в кабинете.
--
-- CHECK — первый пояс границ и закрытого списка; домен (session-policy.ts) — второй.
CREATE TABLE "MembraneSessionPolicy" (
    "id" UUID NOT NULL,
    "membraneId" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "durationMinutes" INTEGER NOT NULL DEFAULT 240,
    "selectionLimit" INTEGER NOT NULL DEFAULT 200,
    "criterion" TEXT NOT NULL DEFAULT 'loudness-over-floor',
    "binding" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MembraneSessionPolicy_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MembraneSessionPolicy_durationMinutes_check" CHECK ("durationMinutes" BETWEEN 30 AND 600),
    CONSTRAINT "MembraneSessionPolicy_selectionLimit_check" CHECK ("selectionLimit" BETWEEN 1 AND 10000),
    CONSTRAINT "MembraneSessionPolicy_criterion_check" CHECK ("criterion" IN ('loudness-over-floor', 'spectral-variety', 'drone-likeness'))
);

-- Одна строка на мембрану — держит схема, а не порядок вызовов upsert.
CREATE UNIQUE INDEX "MembraneSessionPolicy_membraneId_key" ON "MembraneSessionPolicy"("membraneId");
