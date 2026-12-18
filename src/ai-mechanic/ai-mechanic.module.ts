import { Module } from '@nestjs/common';
import { AiMechanicController } from './ai-mechanic.controller';
import { AiMechanicService } from './ai-mechanic.service';

@Module({
  providers: [AiMechanicService],
  controllers: [AiMechanicController],
})
export class AiMechanicModule {}
