import { beforeEach, describe, expect, it } from 'vitest';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../src/common/errors/index.js';
import { ApartmentsRepository } from '../../../src/modules/apartments/apartments.repository.js';
import { ApartmentsService } from '../../../src/modules/apartments/apartments.service.js';
import { Apartment } from '../../../src/modules/apartments/entities/apartment.entity.js';
import { Floor } from '../../../src/modules/apartments/entities/floor.entity.js';
import { Room } from '../../../src/modules/apartments/entities/room.entity.js';
import {
  build,
  caught,
  makeAuthUser,
  mockOf,
  uuid,
} from '../../helpers/index.js';

const makeApartment = (overrides: Partial<Apartment> = {}) =>
  build(Apartment, {
    id: uuid(),
    ownerId: uuid(),
    propertyType: 'APARTMENT',
    buildingName: 'Vinhomes Central Park',
    address: '208 Nguyễn Hữu Cảnh',
    tower: 'L1',
    unitNo: '12.05',
    floorNo: 12,
    layoutCode: null,
    netArea: '75.50',
    bedroomCount: 2,
    bathroomCount: 2,
    ...overrides,
  });

describe('UT_Apartments', () => {
  let repo: ReturnType<typeof mockOf<ApartmentsRepository>>;
  let service: ApartmentsService;

  beforeEach(() => {
    repo = mockOf(ApartmentsRepository);
    service = new ApartmentsService(repo);
  });

  it('UT_Apartments UTCID01 - Customer sở hữu căn → trả căn kèm tầng và phòng', async () => {
    const customer = makeAuthUser('CUSTOMER');
    const floor = build(Floor, { id: uuid(), level: 1, name: 'Tầng 1', floorHeightMm: 3000 });
    const apartment = makeApartment({ ownerId: customer.id, floors: [floor] });
    floor.apartmentId = apartment.id;
    const room = build(Room, {
      id: uuid(),
      apartmentId: apartment.id,
      floorId: floor.id,
      name: 'Phòng khách',
      roomType: 'LIVING_ROOM',
      area: '25.00',
      purpose: null,
    });
    repo.findById.mockResolvedValue(apartment);
    repo.findRooms.mockResolvedValue([room]);

    const got = await service.get(apartment.id, customer);
    const rooms = await service.listRooms(apartment.id, customer);

    expect(got.id).toBe(apartment.id);
    expect(got.floors).toEqual([floor]);
    expect(rooms).toEqual([room]);
    expect(repo.findRooms).toHaveBeenCalledWith(apartment.id);
  });

  it('UT_Apartments UTCID02 - Customer xem căn của người khác → bị chặn (code thật NotFoundError APARTMENT_NOT_FOUND)', async () => {
    const customer = makeAuthUser('CUSTOMER');
    const apartment = makeApartment(); // chủ khác
    repo.findById.mockResolvedValue(apartment);

    const error = await caught(service.get(apartment.id, customer));
    // Excel ghi ForbiddenError; code thật trả 404 để không lộ căn tồn tại.
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('APARTMENT_NOT_FOUND');
  });

  it('UT_Apartments UTCID03 - upsertFromSurvey với tầng và phòng → tạo căn, tầng, phòng', async () => {
    const ownerId = uuid();
    const apartmentId = uuid();
    repo.findSameUnit.mockResolvedValue(null);
    repo.create.mockImplementation((a) =>
      Promise.resolve(makeApartment({ ...a, id: apartmentId })),
    );
    repo.findFloors.mockResolvedValue([]);
    repo.createFloors.mockImplementation((floors) =>
      Promise.resolve(floors.map((f) => build(Floor, { ...f, id: uuid() }))),
    );
    repo.findFloorRooms.mockResolvedValue([]);
    repo.createRoom.mockImplementation((r) =>
      Promise.resolve(build(Room, { ...r, id: uuid() })),
    );

    const id = await service.upsertFromSurvey(ownerId, {
      propertyType: 'APARTMENT',
      buildingName: 'Vinhomes',
      address: 'HCM',
      tower: 'L1',
      unitNo: '12.05',
      floorNo: 12,
      layoutCode: null,
      netArea: '75.50',
      bedroomCount: 2,
      bathroomCount: 1,
      floors: [
        {
          level: 1,
          name: 'Tầng 1',
          floorHeightMm: 3000,
          rooms: [
            { name: 'Phòng khách', roomType: 'LIVING_ROOM', area: '25.00' },
            { name: 'Phòng ngủ', roomType: 'BEDROOM', area: '15.00' },
          ],
        },
      ],
    } as never);

    expect(id).toBe(apartmentId);
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId, unitNo: '12.05' }),
    );
    expect(repo.createFloors).toHaveBeenCalledWith([
      { level: 1, name: 'Tầng 1', floorHeightMm: 3000, apartmentId },
    ]);
    expect(repo.createRoom).toHaveBeenCalledTimes(2);
    expect(repo.createRoom).toHaveBeenCalledWith(
      expect.objectContaining({ apartmentId, name: 'Phòng khách', area: '25.00' }),
    );
  });

  it('UT_Apartments UTCID04 - id căn không tồn tại → NotFoundError APARTMENT_NOT_FOUND', async () => {
    repo.findById.mockResolvedValue(null);
    const error = await caught(service.get(uuid(), makeAuthUser('ADMIN')));
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('APARTMENT_NOT_FOUND');
  });

  // ---------- UTCID bổ sung (tăng coverage) ----------

  it('UT_Apartments UTCID05 - Customer xem danh sách, gửi ownerId người khác → luôn lọc theo chính mình', async () => {
    const customer = makeAuthUser('CUSTOMER');
    repo.search.mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 });

    await service.list(customer, { page: 1, limit: 20, ownerId: uuid(), keyword: '' });

    expect(repo.search).toHaveBeenCalledWith(
      { ownerId: customer.id, keyword: undefined },
      { page: 1, limit: 20 },
    );
  });

  it('UT_Apartments UTCID06 - Staff xem danh sách theo ownerId + từ khóa → lọc đúng tham số', async () => {
    const staff = makeAuthUser('STAFF');
    const ownerId = uuid();
    const apt = makeApartment({ ownerId });
    repo.search.mockResolvedValue({ items: [apt], total: 1, page: 2, limit: 5 });

    const page = await service.list(staff, { page: 2, limit: 5, ownerId, keyword: 'Vinhomes' });

    expect(page.items).toEqual([apt]);
    expect(repo.search).toHaveBeenCalledWith({ ownerId, keyword: 'Vinhomes' }, { page: 2, limit: 5 });
  });

  it('UT_Apartments UTCID07 - Designer có dự án trên căn → xem được căn và danh sách tầng', async () => {
    const designer = makeAuthUser('DESIGNER');
    const apt = makeApartment();
    const floors = [build(Floor, { id: uuid(), apartmentId: apt.id, level: 1, name: 'Tầng 1', floorHeightMm: 3000 })];
    repo.findById.mockResolvedValue(apt);
    repo.isDesignerOnApartment.mockResolvedValue(true);
    repo.findFloors.mockResolvedValue(floors);

    expect(await service.listFloors(apt.id, designer)).toEqual(floors);
    expect(repo.isDesignerOnApartment).toHaveBeenCalledWith(apt.id, designer.id);
  });

  it('UT_Apartments UTCID08 - Designer không có dự án trên căn → NotFoundError APARTMENT_NOT_FOUND; Supplier → ForbiddenError FORBIDDEN', async () => {
    const apt = makeApartment();
    repo.findById.mockResolvedValue(apt);
    repo.isDesignerOnApartment.mockResolvedValue(false);

    const designer = await caught(service.get(apt.id, makeAuthUser('DESIGNER')));
    expect(designer).toBeInstanceOf(NotFoundError);
    expect(designer.code).toBe('APARTMENT_NOT_FOUND');

    const supplier = await caught(service.get(apt.id, makeAuthUser('SUPPLIER')));
    expect(supplier).toBeInstanceOf(ForbiddenError);
    expect(supplier.code).toBe('FORBIDDEN');
  });

  it('UT_Apartments UTCID09 - thêm tầng trùng level đã có (hoặc trùng trong cùng lần gửi) → ConflictError FLOOR_LEVEL_EXISTS', async () => {
    const aptId = uuid();
    repo.findFloors.mockResolvedValue([build(Floor, { id: uuid(), apartmentId: aptId, level: 1 })]);

    const existing = await caught(service.createFloors(aptId, [{ level: 1, name: 'Tầng 1', floorHeightMm: 3000 }]));
    expect(existing).toBeInstanceOf(ConflictError);
    expect(existing.code).toBe('FLOOR_LEVEL_EXISTS');

    const dup = await caught(
      service.createFloors(aptId, [
        { level: 2, name: 'Tầng 2', floorHeightMm: 3000 },
        { level: 2, name: 'Tầng 2 (b)', floorHeightMm: 3000 },
      ]),
    );
    expect(dup.code).toBe('FLOOR_LEVEL_EXISTS');
    expect(repo.createFloors).not.toHaveBeenCalled();
    // Danh sách rỗng → không gọi DB.
    expect(await service.createFloors(aptId, [])).toEqual([]);
  });

  it('UT_Apartments UTCID10 - thêm tầng mới (level chưa có) → tạo tầng gắn căn', async () => {
    const aptId = uuid();
    repo.findFloors.mockResolvedValue([build(Floor, { id: uuid(), apartmentId: aptId, level: 1 })]);
    repo.createFloors.mockImplementation((floors) =>
      Promise.resolve(floors.map((f) => build(Floor, { ...f, id: uuid() }))),
    );

    const created = await service.createFloors(aptId, [{ level: 2, name: 'Tầng 2', floorHeightMm: 3200 }]);

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ apartmentId: aptId, level: 2, name: 'Tầng 2' });
    expect(await service.getFloors(aptId)).toHaveLength(1); // getFloors không kiểm quyền
  });

  it('UT_Apartments UTCID11 - khảo sát lại căn trùng (không có dự án mở) → cập nhật căn, dùng lại tầng theo level và phòng theo tên / reuseRoomId', async () => {
    const ownerId = uuid();
    const apt = makeApartment({ ownerId, netArea: '70.00' });
    const floor = build(Floor, { id: uuid(), apartmentId: apt.id, level: 1, name: 'Tầng cũ', floorHeightMm: 2800 });
    const living = build(Room, { id: uuid(), apartmentId: apt.id, floorId: floor.id, name: 'Phòng khách', roomType: 'LIVING_ROOM', area: '20.00', purpose: 'Tiếp khách' });
    const old = build(Room, { id: uuid(), apartmentId: apt.id, floorId: floor.id, name: 'Kho', roomType: 'OTHER', area: '3.00', purpose: null });
    repo.findSameUnit.mockResolvedValue(apt);
    repo.findProjectRefs.mockResolvedValue([{ id: uuid(), status: 'COMPLETED' } as never]);
    repo.save.mockImplementation((a) => Promise.resolve(a));
    repo.findFloors.mockResolvedValue([floor]);
    repo.saveFloor.mockImplementation((f) => Promise.resolve(f));
    repo.findFloorRooms.mockResolvedValue([living, old]);
    repo.saveRoom.mockImplementation((r) => Promise.resolve(r));

    const id = await service.upsertFromSurvey(ownerId, {
      propertyType: 'APARTMENT',
      buildingName: apt.buildingName,
      address: apt.address,
      tower: apt.tower,
      unitNo: apt.unitNo,
      floorNo: 12,
      layoutCode: null,
      netArea: '75.50',
      bedroomCount: 2,
      bathroomCount: 2,
      floors: [
        {
          level: 1,
          name: 'Tầng 1',
          floorHeightMm: 3000,
          rooms: [
            { name: 'Phòng khách', roomType: 'LIVING_ROOM', area: '25.00' },
            { name: 'Phòng làm việc', roomType: 'OTHER', area: '6.00', purpose: 'Làm việc', reuseRoomId: old.id },
          ],
        },
      ],
    } as never);

    expect(id).toBe(apt.id);
    expect(repo.create).not.toHaveBeenCalled();
    expect(apt.netArea).toBe('75.50');
    expect(floor).toMatchObject({ name: 'Tầng 1', floorHeightMm: 3000 });
    expect(repo.createFloors).not.toHaveBeenCalled();
    expect(living).toMatchObject({ area: '25.00', purpose: 'Tiếp khách' }); // purpose không gửi → giữ
    expect(old).toMatchObject({ name: 'Phòng làm việc', purpose: 'Làm việc' });
    expect(repo.createRoom).not.toHaveBeenCalled();
  });

  it('UT_Apartments UTCID12 - khảo sát lại căn đang có dự án chưa kết thúc → ConflictError APARTMENT_HAS_ACTIVE_PROJECT', async () => {
    const apt = makeApartment();
    const projectId = uuid();
    repo.findSameUnit.mockResolvedValue(apt);
    repo.findProjectRefs.mockResolvedValue([{ id: projectId, status: 'IN_DESIGN' } as never]);

    const error = await caught(
      service.upsertFromSurvey(apt.ownerId, Object.assign({}, apt, { floors: [] }) as never),
    );

    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('APARTMENT_HAS_ACTIVE_PROJECT');
    expect(error.details).toMatchObject({ apartmentId: apt.id, projectId });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('UT_Apartments UTCID13 - lấy căn kèm phòng (dùng cho module projects) → trả căn có rooms; id sai → APARTMENT_NOT_FOUND', async () => {
    const apt = makeApartment();
    const room = build(Room, { id: uuid(), apartmentId: apt.id, name: 'Bếp' });
    repo.findById.mockImplementation((id) => Promise.resolve(id === apt.id ? apt : null));
    repo.findRooms.mockResolvedValue([room]);

    expect((await service.getWithRooms(apt.id)).rooms).toEqual([room]);
    expect((await caught(service.getWithRooms(uuid()))).code).toBe('APARTMENT_NOT_FOUND');
  });
});
