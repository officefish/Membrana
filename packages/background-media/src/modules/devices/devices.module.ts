import { Module } from '@nestjs/common';
import { DeviceGuard } from '../../common/guards/device.guard';
import { MediaDeviceAccessGuard } from '../../common/guards/media-device-access.guard';
import { NodeKeyService } from '../firebat-node/node-key.service';
import { SessionCleanupSource } from '../recording-sessions/doors/session-cleanup.source';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';

@Module({
  controllers: [DevicesController],
  providers: [DevicesService, DeviceGuard, MediaDeviceAccessGuard, NodeKeyService, SessionCleanupSource],
  exports: [DevicesService, DeviceGuard, MediaDeviceAccessGuard, NodeKeyService],
})
export class DevicesModule {}
