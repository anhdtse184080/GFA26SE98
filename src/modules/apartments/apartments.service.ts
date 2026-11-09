import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RequestValidationError,
} from '../../common/errors/index.js';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { UsersService } from '../users/users.service.js';
import {
  type ApartmentSearchFilter,
  ApartmentsRepository,
  type NewApartment,
  type NewFloor,
  type NewRoom,
} from './apartments.repository.js';
import type { Apartment, ApartmentPatch } from './entities/apartment.entity.js';
import { DEFAULT_FLOOR_HEIGHT_MM, Floor } from './entities/floor.entity.js';
import type { Room } from './entities/room.entity.js';

export interface CreateApartmentInput extends Omit<NewApartment, 'ownerId'> {
  /** Đã chuẩn hóa (trim + lowercase). Bắt buộc với Staff/Admin, cấm với Customer. */
  ownerEmail?: string;
}

export interface CreateRoomInput extends Omit<
  NewRoom,
  'apartmentId' | 'floorId'
> {
  /** Không gửi → tầng thấp nhất của căn. */
  floorId?: string;
}

export type CreateFloorInput = Omit<NewFloor, 'apartmentId'>;

/** Phòng đọc từ bản vẽ; `reuseRoomId`: dòng `rooms` cũ phải dùng lại (phòng đổi tên giữa các lần upload). */
export interface DrawingRoomInput extends Pick<Room, 'name' | 'roomType'> {
  area: string;
  reuseRoomId?: string;
}

/**
 * Dự án ở các trạng thái này khóa căn hộ (không sửa thông tin, không thêm phòng): hợp đồng, thiết kế,
 * báo giá đã dựa trên dữ liệu căn. DRAFT còn sửa được; COMPLETED/CANCELLED đã kết thúc.
 */
const LOCKING_PROJECT_STATUSES: readonly string[] = [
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
 * Căn nhà, tầng và phòng (DB_CONTEXT §4.2). Customer tạo/xem/sửa căn của mình;
 * Staff/Admin xem/sửa mọi căn và tạo hộ customer theo email. Không xóa, không đổi chủ căn.
 * Module `projects` dùng `getApartmentOrThrow`, `getWithRooms`; module `designs` dùng `getFloors`, `createFloors`.
 */
@Injectable()
export class ApartmentsService {
  constructor(
    private readonly apartments: ApartmentsRepository,
    private readonly users: UsersService,
    private readonly uow: UnitOfWork,
  ) {}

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
   * @throws RequestValidationError `ownerEmail` (Customer gửi ownerEmail, Staff/Admin thiếu ownerEmail)
   * @throws NotFoundError `USER_NOT_FOUND`
   * @throws BusinessRuleError `USER_NOT_ACTIVE`
   * @throws ConflictError `APARTMENT_ALREADY_EXISTS`
   */
  async create(
    actor: AuthUser,
    input: CreateApartmentInput,
  ): Promise<Apartment> {
    const { ownerEmail, ...fields } = input;
    const ownerId = await this.resolveOwnerId(actor, ownerEmail);
    await this.assertNotDuplicate(ownerId, fields);
    // căn mới luôn có Tầng 1; nhà nhiều tầng thêm tầng khi Designer upload bản vẽ
    const apartment = await this.uow.run(async () => {
      const created = await this.apartments.create({ ...fields, ownerId });
      await this.apartments.createFloors([
        {
          apartmentId: created.id,
          level: 1,
          name: 'Tầng 1',
          floorHeightMm: DEFAULT_FLOOR_HEIGHT_MM,
        },
      ]);
      return created;
    });
    return this.getApartmentOrThrow(apartment.id);
  }

  /**
   * Không đổi chủ căn.
   * @throws NotFoundError `APARTMENT_NOT_FOUND`
   * @throws ForbiddenError `NOT_APARTMENT_STAFF`
   * @throws BusinessRuleError `APARTMENT_LOCKED`
   * @throws ConflictError `APARTMENT_ALREADY_EXISTS`
   */
  async update(
    id: string,
    actor: AuthUser,
    patch: ApartmentPatch,
  ): Promise<Apartment> {
    const apartment = await this.getEditableApartment(id, actor);
    apartment.update(patch);
    await this.assertNotDuplicate(apartment.ownerId, apartment, apartment.id);
    await this.apartments.save(apartment);
    return this.getApartmentOrThrow(id);
  }

  // ---------- Phòng ----------

  /** @throws NotFoundError `APARTMENT_NOT_FOUND` */
  async listRooms(apartmentId: string, actor: AuthUser): Promise<Room[]> {
    await this.get(apartmentId, actor);
    return this.apartments.findRooms(apartmentId);
  }

  /**
   * @throws NotFoundError `APARTMENT_NOT_FOUND`
   * @throws ForbiddenError `NOT_APARTMENT_STAFF`
   * @throws BusinessRuleError `APARTMENT_LOCKED`, `FLOOR_NOT_IN_APARTMENT`
   */
  async addRoom(
    apartmentId: string,
    actor: AuthUser,
    input: CreateRoomInput,
  ): Promise<Room> {
    const apartment = await this.getEditableApartment(apartmentId, actor);
    const { floorId, ...fields } = input;
    const floor = this.floorOfApartment(apartment, floorId);
    return this.apartments.createRoom({
      ...fields,
      apartmentId,
      floorId: floor.id,
    });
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
   * Thêm tầng khi Designer upload bản vẽ cho tầng chưa có. Không kiểm tra quyền và không chặn theo
   * `APARTMENT_LOCKED` (đây là một phần của thiết kế); caller tự phân quyền và mở transaction.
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
   * Dòng `rooms` cho các phòng đọc từ bản vẽ của một tầng, cùng thứ tự với `inputs`. Có `reuseRoomId` → dùng lại dòng đó
   * (cập nhật tên, loại, diện tích); không thì tìm theo tên trong các dòng chưa được dùng, không có thì tạo mới.
   * Không kiểm tra quyền và không chặn theo `APARTMENT_LOCKED` (một phần của thiết kế); caller mở transaction.
   */
  async findOrCreateRooms(
    apartmentId: string,
    floorId: string,
    inputs: readonly DrawingRoomInput[],
  ): Promise<Room[]> {
    const existing = await this.apartments.findFloorRooms(apartmentId, floorId);
    const claimed = new Set(inputs.flatMap((i) => i.reuseRoomId ?? []));
    const rooms: Room[] = [];
    for (const { reuseRoomId, name, roomType, area } of inputs) {
      const found = reuseRoomId
        ? existing.find((r) => r.id === reuseRoomId)
        : existing.find((r) => r.name === name && !claimed.has(r.id));
      if (found) {
        claimed.add(found.id);
        Object.assign(found, { name, roomType, area });
        rooms.push(await this.apartments.saveRoom(found));
      } else {
        rooms.push(
          await this.apartments.createRoom({
            apartmentId,
            floorId,
            name,
            roomType,
            area,
            purpose: null,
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
   * Tầng `floorId` của căn; không gửi → tầng thấp nhất. `apartment` phải tải kèm `floors`.
   * @throws BusinessRuleError `FLOOR_NOT_IN_APARTMENT`
   */
  private floorOfApartment(apartment: Apartment, floorId?: string): Floor {
    const floors = apartment.floors ?? [];
    const floor =
      floorId === undefined
        ? Floor.lowest(floors)
        : (floors.find((f) => f.id === floorId) ?? null);
    if (!floor) {
      throw new BusinessRuleError(
        'FLOOR_NOT_IN_APARTMENT',
        'Tầng không thuộc căn nhà này',
        { apartmentId: apartment.id, floorId: floorId ?? null },
      );
    }
    return floor;
  }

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

  /**
   * Quyền sửa căn hộ / thêm phòng: Customer căn của mình, Admin mọi căn, Staff chỉ căn có dự án mình phụ trách.
   * Căn đang có dự án ở trạng thái khóa (LOCKING_PROJECT_STATUSES) thì không ai sửa được.
   */
  private async getEditableApartment(
    id: string,
    actor: AuthUser,
  ): Promise<Apartment> {
    const apartment = await this.get(id, actor);
    const projects = await this.apartments.findProjectRefs(id);
    if (
      actor.role === 'STAFF' &&
      !projects.some((p) => p.staffId === actor.id)
    ) {
      throw new ForbiddenError(
        'NOT_APARTMENT_STAFF',
        'Staff chỉ sửa được căn hộ có dự án mình phụ trách',
        { apartmentId: id },
      );
    }
    const locking = projects.find((p) =>
      LOCKING_PROJECT_STATUSES.includes(p.status),
    );
    if (locking) {
      throw new BusinessRuleError(
        'APARTMENT_LOCKED',
        'Căn hộ đang có dự án đã vào giai đoạn hợp đồng/thiết kế, không sửa được',
        { projectId: locking.id, projectStatus: locking.status },
      );
    }
    return apartment;
  }

  /**
   * Một chủ căn không có hai căn trùng (tên chung cư, tòa, mã căn), không phân biệt hoa thường.
   * Chỉ kiểm tra ở ứng dụng (DB_CONTEXT không có UQ).
   * @throws ConflictError `APARTMENT_ALREADY_EXISTS`
   */
  private async assertNotDuplicate(
    ownerId: string,
    unit: Pick<Apartment, 'buildingName' | 'tower' | 'unitNo'>,
    excludeId?: string,
  ): Promise<void> {
    const existing = await this.apartments.findSameUnit(
      ownerId,
      unit,
      excludeId,
    );
    if (existing) {
      throw new ConflictError(
        'APARTMENT_ALREADY_EXISTS',
        'Chủ căn đã có căn hộ trùng tên chung cư, tòa và mã căn',
        { apartmentId: existing.id },
      );
    }
  }

  private async resolveOwnerId(
    actor: AuthUser,
    ownerEmail: string | undefined,
  ): Promise<string> {
    if (actor.role === 'CUSTOMER') {
      if (ownerEmail != null) {
        throw new RequestValidationError([
          {
            field: 'ownerEmail',
            errors: [
              'Customer chỉ tạo căn hộ cho chính mình, không gửi ownerEmail',
            ],
          },
        ]);
      }
      return actor.id;
    }
    if (actor.role !== 'ADMIN' && actor.role !== 'STAFF') {
      throw new ForbiddenError('FORBIDDEN', 'Không đủ quyền tạo căn hộ');
    }
    if (ownerEmail == null) {
      throw new RequestValidationError([
        {
          field: 'ownerEmail',
          errors: [
            'ownerEmail là bắt buộc khi Staff/Admin tạo căn hộ hộ customer',
          ],
        },
      ]);
    }
    return (await this.users.findInvitableCustomerByEmail(ownerEmail)).id;
  }
}
