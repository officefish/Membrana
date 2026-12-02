/**
 * Двери сессии записи (#2736 блок m3; M3 П10) под охраной дверей прибора: служебный токен или ключ прибора.
 * Отказ `resolve` — доменный `200 { ok:false, reason, message }` по образцу `PATCH v1/devices/:deviceId/membrane`.
 * Тело не типизировано нарочно: незнакомое действие и пустое тело — это `invalid_action`, а не 400.
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { MediaDeviceAccessGuard } from '../../../common/guards/media-device-access.guard';
import { API_TOKEN_SECURITY } from '../../../common/swagger/openapi.constants';
import { RecordingSessionDoorsService } from './recording-session-doors.service';

@ApiTags('recording-sessions')
@Controller('v1/devices/:deviceId/recording-sessions')
@UseGuards(MediaDeviceAccessGuard)
@ApiSecurity(API_TOKEN_SECURITY)
@ApiHeader({ name: 'X-Membrana-Token', required: true })
@ApiParam({ name: 'deviceId', format: 'uuid' })
export class RecordingSessionDoorsController {
  constructor(private readonly doors: RecordingSessionDoorsService) {}

  @Get('current')
  @ApiOperation({ summary: 'Latest recording session of the device: machine codes plus one human sentence' })
  current(@Param('deviceId') deviceId: string) {
    return this.doors.current(deviceId, new Date());
  }

  @Post(':id/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Manual way out of a pause: { action: retry | drop_unplaced }; refusal is 200 { ok:false, reason, message }' })
  resolve(@Param('deviceId') deviceId: string, @Param('id') id: string, @Body() body: unknown) {
    const action = typeof body === 'object' && body !== null ? (body as { action?: unknown }).action : undefined;
    return this.doors.resolve(deviceId, id, action, new Date());
  }
}
