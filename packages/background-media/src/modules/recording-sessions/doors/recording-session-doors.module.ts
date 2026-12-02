import { Module } from '@nestjs/common';
import { DevicesModule } from '../../devices/devices.module';
import { RecordingSessionDoorsController } from './recording-session-doors.controller';
import { RecordingSessionDoorsService } from './recording-session-doors.service';

/** Двери сессии записи (#2736 m3): `current` и `resolve`; охрана прибора приходит из `DevicesModule`. */
@Module({
  imports: [DevicesModule],
  controllers: [RecordingSessionDoorsController],
  providers: [RecordingSessionDoorsService],
})
export class RecordingSessionDoorsModule {}
