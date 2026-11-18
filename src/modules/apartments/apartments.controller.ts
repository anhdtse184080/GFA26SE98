import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Roles } from '../../common/auth/decorators.js';
import { ApartmentsService } from './apartments.service.js';
import { ListApartmentsQueryDto } from './dto/apartments.dto.js';
import {
  ApartmentPageResponseDto,
  ApartmentResponseDto,
  FloorResponseDto,
  RoomResponseDto,
} from './dto/apartments.response.dto.js';

/**
 * `/apartments` (Customer: căn của mình; Staff/Admin: mọi căn; Designer: căn có dự án được giao), chỉ đọc.
 * Không có POST / PATCH (v12): căn hộ, tầng, phòng tạo khi customer xác nhận kết quả khảo sát (`/site-surveys`)
 * hoặc khi Designer upload bản vẽ.
 */
@ApiTags('apartments')
@Controller('apartments')
export class ApartmentsController {
  constructor(private readonly apartments: ApartmentsService) {}

  /** Danh sách căn hộ (Customer chỉ thấy căn của mình), lọc theo từ khóa và chủ căn; có phân trang. */
  @Roles('CUSTOMER', 'STAFF', 'ADMIN')
  @Get()
  async list(
    @Query() query: ListApartmentsQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ApartmentPageResponseDto> {
    const page = await this.apartments.list(actor, {
      page: query.page,
      limit: query.limit,
      ownerId: query.ownerId,
      keyword: query.q,
    });
    return ApartmentPageResponseDto.from(page);
  }

  /** Chi tiết căn hộ (căn của người khác với Customer, căn không có dự án được giao với Designer → 404). */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Get(':id')
  async detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ApartmentResponseDto> {
    return ApartmentResponseDto.from(await this.apartments.get(id, actor));
  }

  /** Các tầng của căn, xếp theo `level` (cùng quyền xem với `GET /apartments/:id`). */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Get(':id/floors')
  async listFloors(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<FloorResponseDto[]> {
    const floors = await this.apartments.listFloors(id, actor);
    return floors.map((f) => FloorResponseDto.from(f));
  }

  @Roles('CUSTOMER', 'STAFF', 'ADMIN')
  @Get(':id/rooms')
  async listRooms(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<RoomResponseDto[]> {
    const rooms = await this.apartments.listRooms(id, actor);
    return rooms.map((r) => RoomResponseDto.from(r));
  }
}
