import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/index.js';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import {
  type ApartmentSearchFilter,
  ApartmentsRepository,
  type NewApartment,
  type NewFloor,
} from './apartments.repository.js';
import type { Apartment } from './entities/apartment.entity.js';
import type { Floor } from './entities/floor.entity.js';
import type { Room } from './entities/room.entity.js';

export type CreateFloorInput = Omit<NewFloor, 'apartmentId'>;

/** Phòng đọc từ bản vẽ; `reuseRoomId`: dòng `rooms` cũ phải dùng lại (phòng đổi tên giữa các lần upload). */
export interface DrawingRoomInput extends Pick<Room, 'name' | 'roomType'> {
  area: string | null;
  purpose?: string | null;
  reuseRoomId?: string;
}

/** Kết quả khảo sát hiện trạng đã được customer xác nhận (module site-surveys). */
export interface SurveyedApartmentInput extends Omit<NewApartment, 'ownerId'> {
  floors: (CreateFloorInput & { rooms: DrawingRoomInput[] })[];
}

/** Dự án chưa kết thúc: căn đang có dự án ở các trạng thái này thì không gắn được vào dự án khác. */
const OPEN_PROJECT_STATUSES: readonly string[] = [
  'DRAFT',
  'CONTRACT_PENDING',
  'REQUIREMENT_ANALYSIS',
  'IN_DESIGN',
  'PRODUCT_SELECTION',
  'QUOTING',
];

export interface ListApartmentsInput extends PageRequest {
  /** Chỉ có tác dụng với Staff/Admin; Customer luôn bị giới hạn vào căn của mình. */
  ownerId?: string;
  keyword?: string;
}

/**
 * Căn nhà, tầng và phòng (DB_CONTEXT §4.2). **Không ai tạo / sửa căn qua API** (v12): căn chỉ sinh ra hoặc cập nhật
 * khi customer xác nhận kết quả khảo sát của Lead (`upsertFromSurvey`), cộng tầng/phòng Designer upload bản vẽ.
 * Customer xem căn của mình; Staff/Admin xem mọi căn; Designer xem căn có dự án được giao.
 * Module `projects` dùng `getApartmentOrThrow`, `getWithRooms`; `designs` dùng `getFloors`, `createFloors`,
 * `findOrCreateRooms`; `site-surveys` dùng `upsertFromSurvey`.
 */
@Injectable()
export class ApartmentsService {
  constructor(private readonly apartments: ApartmentsRepository) {}

  // ---------- Căn hộ ----------

  list(
    actor: AuthUser,
    input: ListApartmentsInput,
  ): Promise<Paginated<Apartment>> {
    const filter: ApartmentSearchFilter = {
      ownerId: actor.role === 'CUSTOMER' ? actor.id : input.ownerId,
      keyword: input.keyword || undefined,
    };
    return this.apartments.search(filter, {
      page: input.page,
      limit: input.limit,
    });
  }

  /** @throws NotFoundError `APARTMENT_NOT_FOUND` (cả khi customer xem căn của người khác, designer xem căn không có dự án được giao) */
  async get(id: string, actor: AuthUser): Promise<Apartment> {
    const apartment = await this.getApartmentOrThrow(id);
    await this.assertCanAccess(apartment, actor);
    return apartment;
  }

  /**
   * Tạo căn mới, hoặc cập nhật căn của chủ trùng (tên chung cư, tòa, mã căn), theo kết quả khảo sát đã xác nhận.
   * Tầng: upsert theo `level` (không xóa tầng cũ). Phòng: mỗi tầng tìm theo tên / tạo mới (không xóa phòng cũ).
   * Không kiểm tra quyền; caller mở transaction. Trả id căn.
   * @throws ConflictError `APARTMENT_HAS_ACTIVE_PROJECT` (căn trùng đang có dự án khác chưa kết thúc)
   */
  async upsertFromSurvey(
    ownerId: string,
    input: SurveyedApartmentInput,
  ): Promise<string> {
    const { floors, ...fields } = input;
    const existing = await this.apartments.findSameUnit(ownerId, fields);
    let apartmentId: string;
    if (existing) {
      const open = (await this.apartments.findProjectRefs(existing.id)).find(
        (p) => OPEN_PROJECT_STATUSES.includes(p.status),
      );
      if (open) {
        throw new ConflictError(
          'APARTMENT_HAS_ACTIVE_PROJECT',
          'Căn hộ đang có dự án khác chưa kết thúc',
          { apartmentId: existing.id, projectId: open.id },
        );
      }
      existing.update(fields);
      existing.owner = undefined;
      existing.floors = undefined;
      await this.apartments.save(existing);
      apartmentId = existing.id;
    } else {
      apartmentId = (await this.apartments.create({ ...fields, ownerId })).id;
    }

    const current = await this.apartments.findFloors(apartmentId);
    for (const { rooms, ...floorInput } of floors) {
      let floor = current.find((f) => f.level === floorInput.level);
      if (floor) {
        floor.name = floorInput.name;
        floor.floorHeightMm = floorInput.floorHeightMm;
        floor = await this.apartments.saveFloor(floor);
      } else {
        [floor] = await this.apartments.createFloors([
          { ...floorInput, apartmentId },
        ]);
      }
      await this.findOrCreateRooms(apartmentId, floor.id, rooms);
    }
    return apartmentId;
  }

  // ---------- Phòng ----------

  /** @throws NotFoundError `APARTMENT_NOT_FOUND` */
  async listRooms(apartmentId: string, actor: AuthUser): Promise<Room[]> {
    await this.get(apartmentId, actor);
    return this.apartments.findRooms(apartmentId);
  }

  // ---------- Tầng ----------

  /** @throws NotFoundError `APARTMENT_NOT_FOUND` */
  async listFloors(apartmentId: string, actor: AuthUser): Promise<Floor[]> {
    await this.get(apartmentId, actor);
    return this.apartments.findFloors(apartmentId);
  }

  /** Các tầng của căn (xếp theo `level`), không kiểm tra quyền; dùng cho module designs. */
  getFloors(apartmentId: string): Promise<Floor[]> {
    return this.apartments.findFloors(apartmentId);
  }

  /**
   * Thêm tầng khi Designer upload bản vẽ cho tầng chưa có. Không kiểm tra quyền (đây là một phần của thiết kế);
   * caller tự phân quyền và mở transaction.
   * @throws ConflictError `FLOOR_LEVEL_EXISTS`
   */
  async createFloors(
    apartmentId: string,
    inputs: readonly CreateFloorInput[],
  ): Promise<Floor[]> {
    if (!inputs.length) return [];
    const existing = await this.apartments.findFloors(apartmentId);
    const levels = new Set(existing.map((f) => f.level));
    for (const input of inputs) {
      if (levels.has(input.level)) {
        throw new ConflictError(
          'FLOOR_LEVEL_EXISTS',
          'Căn đã có tầng này, chọn tầng có sẵn thay vì tạo mới',
          { apartmentId, level: input.level },
        );
      }
      levels.add(input.level);
    }
    return this.apartments.createFloors(
      inputs.map((input) => ({ ...input, apartmentId })),
    );
  }

  /**
   * Dòng `rooms` cho các phòng của một tầng (đọc từ bản vẽ hoặc từ khảo sát), cùng thứ tự với `inputs`. Có `reuseRoomId`
   * → dùng lại dòng đó (cập nhật tên, loại, diện tích); không thì tìm theo tên trong các dòng chưa được dùng, không có
   * thì tạo mới. `purpose` không gửi = giữ nguyên. Không kiểm tra quyền; caller mở transaction.
   */
  async findOrCreateRooms(
    apartmentId: string,
    floorId: string,
    inputs: readonly DrawingRoomInput[],
  ): Promise<Room[]> {
    const existing = await this.apartments.findFloorRooms(apartmentId, floorId);
    const claimed = new Set(inputs.flatMap((i) => i.reuseRoomId ?? []));
    const rooms: Room[] = [];
    for (const { reuseRoomId, name, roomType, area, purpose } of inputs) {
      const found = reuseRoomId
        ? existing.find((r) => r.id === reuseRoomId)
        : existing.find((r) => r.name === name && !claimed.has(r.id));
      if (found) {
        claimed.add(found.id);
        Object.assign(found, { name, roomType, area });
        if (purpose !== undefined) found.purpose = purpose;
        rooms.push(await this.apartments.saveRoom(found));
      } else {
        rooms.push(
          await this.apartments.createRoom({
            apartmentId,
            floorId,
            name,
            roomType,
            area,
            purpose: purpose ?? null,
          }),
        );
      }
    }
    return rooms;
  }

  // ---------- Dùng chung với module projects ----------

  /**
   * Căn hộ không kiểm tra quyền xem; caller tự phân quyền.
   * @throws NotFoundError `APARTMENT_NOT_FOUND`
   */
  async getApartmentOrThrow(id: string): Promise<Apartment> {
    const apartment = await this.apartments.findById(id);
    if (!apartment) {
      throw new NotFoundError('APARTMENT_NOT_FOUND', 'Không tìm thấy căn hộ', {
        apartmentId: id,
      });
    }
    return apartment;
  }

  /** Căn hộ kèm danh sách phòng, không kiểm tra quyền xem. @throws NotFoundError `APARTMENT_NOT_FOUND` */
  async getWithRooms(id: string): Promise<Apartment> {
    const apartment = await this.getApartmentOrThrow(id);
    apartment.rooms = await this.apartments.findRooms(id);
    return apartment;
  }

  // ---------- Private ----------

  /**
   * Customer chỉ truy cập căn của mình; Designer chỉ căn có dự án mình được giao (không thì → 404, không lộ căn tồn tại);
   * Staff/Admin truy cập mọi căn.
   */
  private async assertCanAccess(
    apartment: Apartment,
    actor: AuthUser,
  ): Promise<void> {
    if (actor.role === 'ADMIN' || actor.role === 'STAFF') return;
    if (actor.role === 'CUSTOMER' && apartment.ownerId === actor.id) return;
    if (
      actor.role === 'DESIGNER' &&
      (await this.apartments.isDesignerOnApartment(apartment.id, actor.id))
    ) {
      return;
    }
    if (actor.role === 'CUSTOMER' || actor.role === 'DESIGNER') {
      throw new NotFoundError('APARTMENT_NOT_FOUND', 'Không tìm thấy căn hộ', {
        apartmentId: apartment.id,
      });
    }
    throw new ForbiddenError('FORBIDDEN', 'Không đủ quyền truy cập căn hộ');
  }
}
