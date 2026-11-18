import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ApartmentsController } from './apartments.controller.js';
import { ApartmentsRepository } from './apartments.repository.js';
import { ApartmentsService } from './apartments.service.js';
import { Apartment } from './entities/apartment.entity.js';
import { Floor } from './entities/floor.entity.js';
import { Room } from './entities/room.entity.js';

/** `apartments` + `rooms` + `floors`. Căn chỉ tạo / cập nhật qua khảo sát hiện trạng (module site-surveys). */
@Module({
  imports: [TypeOrmModule.forFeature([Apartment, Room, Floor])],
  controllers: [ApartmentsController],
  providers: [ApartmentsService, ApartmentsRepository],
  exports: [ApartmentsService],
})
export class ApartmentsModule {}
