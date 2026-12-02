-- Эпик #2736, блок s0 «носители сессий записи»: колонки политики сессии у прибора (M1), таблицы
-- машины (M3: "RecordingSession", "RecordingSessionCloseJob") и кольца (M4: "SessionFolderEviction").
-- ТОЛЬКО ДОБАВЛЕНИЕ: ни одна существующая колонка, тип или строка не меняются; все приборы после
-- миграции — с выключенной политикой сессий. Логики машины здесь нет — следующие блоки схему не правят.
--
-- SQL написан рукой по образцу соседей (`20261008140100_cold_archive_purge_journal`) и сверен с
-- `prisma migrate diff --from-schema-datamodel <ствол> --to-schema-datamodel <эта схема> --script` (без БД).

-- ALTER TABLE "Device" берёт ACCESS EXCLUSIVE на живой таблице: занята — миграция падает через 5 с,
-- а не встаёт в очередь блокировок и не запирает за собой приём проб. Повторить выкатку — безопасно.
-- На уровне сессии (не LOCAL): действует независимо от того, обёрнут ли файл в транзакцию.
SET lock_timeout = '5s';

-- Состояния сессии — ровно пять (вердикт M2); причины — отдельные поля.
CREATE TYPE "RecordingSessionState" AS ENUM ('idle', 'running', 'closed', 'closed_early', 'pause');

-- "sessionEnabledAt" ставит сервер при включении политики (M3 П14); backfill не нужен — NULL.
ALTER TABLE "Device"
  ADD COLUMN "sessionPolicyEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "sessionPolicyDurationMinutes" INTEGER NOT NULL DEFAULT 240,
  ADD COLUMN "sessionPolicySelectionLimit" INTEGER NOT NULL DEFAULT 200,
  ADD COLUMN "sessionPolicyCriterion" TEXT NOT NULL DEFAULT 'loudness-over-floor',
  ADD COLUMN "sessionEnabledAt" TIMESTAMP(3);

CREATE TABLE "RecordingSession" (
    "id" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "state" "RecordingSessionState" NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "closeReason" TEXT,
    "closeRequestReason" TEXT,
    "closeRequestedAt" TIMESTAMP(3),
    "pauseReason" TEXT,
    "selectionMode" TEXT,
    "policySnapshot" JSONB NOT NULL,
    "releaseConfirmedAt" TIMESTAMP(3),
    "cleanupSeq" INTEGER,
    "folderCollectionId" TEXT,
    "folderEvictedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecordingSession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RecordingSessionCloseJob" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "phase" TEXT NOT NULL DEFAULT 'select',
    "selectedIds" JSONB NOT NULL DEFAULT '[]',
    "pinnedIds" JSONB NOT NULL DEFAULT '[]',
    "storageRefs" JSONB NOT NULL DEFAULT '[]',
    "ringSkipped" JSONB,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "outcomes" JSONB,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecordingSessionCloseJob_pkey" PRIMARY KEY ("id")
);

-- "deviceId", "victimSessionId", "closeJobId" — снимки, не внешние ключи: след сноса папки
-- переживает сессию и прибор.
CREATE TABLE "SessionFolderEviction" (
    "id" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "victimSessionId" UUID NOT NULL,
    "closeJobId" UUID,
    "collectionId" TEXT NOT NULL,
    "sampleIds" JSONB NOT NULL DEFAULT '[]',
    "storageRefs" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "outcomes" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SessionFolderEviction_pkey" PRIMARY KEY ("id")
);

-- Открытие следующей сессии — вставка seq = last + 1 под этим ключом (П8).
CREATE UNIQUE INDEX "RecordingSession_deviceId_seq_key" ON "RecordingSession"("deviceId", "seq");
-- Один номер подтверждённого освобождения — одна сессия прибора (NULL различны).
CREATE UNIQUE INDEX "RecordingSession_deviceId_cleanupSeq_key" ON "RecordingSession"("deviceId", "cleanupSeq");
CREATE INDEX "RecordingSession_deviceId_state_idx" ON "RecordingSession"("deviceId", "state");

CREATE UNIQUE INDEX "RecordingSessionCloseJob_sessionId_key" ON "RecordingSessionCloseJob"("sessionId");
CREATE INDEX "RecordingSessionCloseJob_status_nextAttemptAt_idx" ON "RecordingSessionCloseJob"("status", "nextAttemptAt");

CREATE INDEX "SessionFolderEviction_deviceId_idx" ON "SessionFolderEviction"("deviceId");
CREATE INDEX "SessionFolderEviction_status_nextAttemptAt_idx" ON "SessionFolderEviction"("status", "nextAttemptAt");
CREATE INDEX "SessionFolderEviction_victimSessionId_idx" ON "SessionFolderEviction"("victimSessionId");

ALTER TABLE "RecordingSession" ADD CONSTRAINT "RecordingSession_deviceId_fkey"
    FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecordingSessionCloseJob" ADD CONSTRAINT "RecordingSessionCloseJob_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "RecordingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
