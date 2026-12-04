import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';
import { AppConfigModule } from './config/config.module';
import type { AppConfig } from './config/env.schema';
import { APP_CONFIG } from './config/config.tokens';
import { HealthController } from './health.controller';
import { PrismaModule } from './prisma/prisma.module';
import { CollectionsModule } from './modules/collections/collections.module';
import { DevicesModule } from './modules/devices/devices.module';
import { LibraryOpenApiModule } from './modules/library-open-api/library-open-api.module';
import { TrackKeysModule } from './modules/track-keys/track-keys.module';
import { SamplesModule } from './modules/samples/samples.module';
import { BufferCleanupModule } from './modules/buffer-cleanup/buffer-cleanup.module';
import { TrendsTemplatesModule } from './modules/trends-templates/trends-templates.module';
import { DeviceScenariosModule } from './modules/device-scenarios/device-scenarios.module';
import { DeviceWorkspacesModule } from './modules/device-workspaces/device-workspaces.module';
import { LinearSnapshotModule } from './linear-snapshot/linear-snapshot.module';
import { FirebatNodeModule } from './modules/firebat-node';
import { PluginResultsBridgeModule } from './modules/plugin-results-bridge/plugin-results-bridge.module';
import { DeployPreflightModule } from './modules/deploy-preflight/deploy-preflight.module';
import { BufferFullCloseModule } from './modules/recording-sessions/close/buffer-full-close.module';
import { DowngradeArchiveModule } from './modules/downgrade-archive/downgrade-archive.module';
import { RecordingSessionLifecycleModule } from './modules/recording-sessions/lifecycle/recording-session-lifecycle.module';
import { RecordingSessionCloseModule } from './modules/recording-sessions/close/recording-session-close.module';
import { RecordingSessionDoorsModule } from './modules/recording-sessions/doors/recording-session-doors.module';
import { SessionFolderModule } from './modules/recording-sessions/folder/session-folder.phase';
import { SessionRingModule } from './modules/recording-sessions/ring/ring-dry.step';
import { SessionRingLiveModule } from './modules/recording-sessions/ring/ring.phase';
import { SessionMoveLiveModule } from './modules/recording-sessions/move/move.phase';
import { SessionDeleteRowsLiveModule } from './modules/recording-sessions/delete/rows/delete-rows.phase';
import { SessionDeleteFilesLiveModule } from './modules/recording-sessions/delete/files/delete-files.phase';
import { SessionVerifyLiveModule } from './modules/recording-sessions/verify/verify.phase';

const testImports =
  process.env.NODE_ENV === 'test'
    ? []
    : [
        LoggerModule.forRootAsync({
          inject: [APP_CONFIG],
          useFactory: (config: AppConfig) => ({
            pinoHttp: {
              level: config.LOG_LEVEL,
              genReqId: (req) => {
                const h = req.headers['x-request-id'];
                return (typeof h === 'string' && h) || randomUUID();
              },
              customProps: (req) => {
                const traceId = req.headers['x-membrana-trace-id'];
                if (typeof traceId === 'string' && traceId.length > 0) {
                  return { traceId };
                }
                return {};
              },
              redact: {
                paths: [
                  'req.headers["x-membrana-token"]',
                  'req.headers["X-Membrana-Token"]',
                  // ключ узла (ADR-0027 Р3) — секрет того же класса; в лог попадал открытым (Firebat 19.08)
                  'req.headers["x-membrana-node-key"]',
                  'req.headers["X-Membrana-Node-Key"]',
                ],
                censor: '[Redacted]',
              },
            },
          }),
        }),
      ];

@Module({
  imports: [
    AppConfigModule,
    PrismaModule,
    ...testImports,
    DevicesModule,
    CollectionsModule,
    SamplesModule,
    // Дверь открытого API библиотеки (#2271). Носитель, которого не было в резке коворка.
    LibraryOpenApiModule,
    // Мембранный выключатель срока ключей (#2271): пишет кабинет, читает media.
    TrackKeysModule,
    BufferCleanupModule,
    TrendsTemplatesModule,
    DeviceScenariosModule,
    DeviceWorkspacesModule,
    LinearSnapshotModule,
    PluginResultsBridgeModule,
    DeployPreflightModule,
    FirebatNodeModule,
    BufferFullCloseModule,
    DowngradeArchiveModule,
    RecordingSessionLifecycleModule,
    RecordingSessionCloseModule,
    SessionFolderModule,
    SessionRingModule,
    SessionRingLiveModule,
    SessionMoveLiveModule,
    SessionDeleteRowsLiveModule,
    SessionDeleteFilesLiveModule,
    SessionVerifyLiveModule,
    RecordingSessionDoorsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
