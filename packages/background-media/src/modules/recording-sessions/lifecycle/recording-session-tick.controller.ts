/**
 * Служебная дверь тика сессий записи (#2736 m1; M3 П1): `POST /v1/internal/recording-sessions/tick`.
 * Охрана — `ApiTokenGuard`, как у двери уборки архива; будит только office (ADR-0032 Р2). Тела у двери
 * нет: время берёт сервер, подменить его запросом нельзя. Ответ 200 — только счётчики и причины пропуска.
 */
import { Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { ApiTokenGuard } from '../../../common/guards/api-token.guard';
import { API_TOKEN_SECURITY } from '../../../common/swagger/openapi.constants';
import { RecordingSessionLifecycleService, type TickReport } from './recording-session-lifecycle.service';

export const TICK_ROUTE_PREFIX = 'v1/internal/recording-sessions';

@ApiTags('recording-sessions')
@Controller(TICK_ROUTE_PREFIX)
@UseGuards(ApiTokenGuard)
@ApiSecurity(API_TOKEN_SECURITY)
@ApiHeader({ name: 'X-Membrana-Token', required: true })
export class RecordingSessionTickController {
  constructor(private readonly lifecycle: RecordingSessionLifecycleService) {}

  @Post('tick')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Recording sessions lifecycle tick: open, request close, capture, create close job (counters only)' })
  async tick(): Promise<TickReport> {
    return this.lifecycle.tick(new Date());
  }
}
