import { Module } from '@nestjs/common';

import { PrismaModule } from '../../../prisma/prisma.module';
import { DevicesModule } from '../../devices/devices.module';
import { BufferFullCloseRequester } from './buffer-full-close';

/** Просьба закрытия сессии по порогу буфера (#2736 m2): шаг тика, привязывается при старте модуля. */
@Module({
  imports: [PrismaModule, DevicesModule],
  providers: [BufferFullCloseRequester],
})
export class BufferFullCloseModule {}
