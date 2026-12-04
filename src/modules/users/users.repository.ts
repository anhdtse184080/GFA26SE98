import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { ROLE_IDS, type RoleCode } from '../../common/auth/role-code.js';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import { escapeLike } from '../../database/postgres/escape-like.js';
import { isUniqueViolation } from '../../database/postgres/unique-violation.js';
import { TransactionContext } from '../../database/transaction-context.js';
import { DesignerProfile } from './entities/designer-profile.entity.js';
import { SupplierProfile } from './entities/supplier-profile.entity.js';
import { User, type UserStatus } from './entities/user.entity.js';

export type NewUser = Pick<
  User,
  | 'roleId'
  | 'email'
  | 'passwordHash'
  | 'fullName'
  | 'phone'
  | 'status'
  | 'createdById'
>;

export type NewDesignerProfile = Pick<
  DesignerProfile,
  | 'userId'
  | 'employeeCode'
  | 'title'
  | 'specialization'
  | 'yearsOfExperience'
  | 'bio'
>;

export type NewSupplierProfile = Pick<
  SupplierProfile,
  | 'userId'
  | 'companyName'
  | 'taxCode'
  | 'businessAddress'
  | 'contactName'
  | 'contactPhone'
  | 'website'
  | 'partnershipStatus'
  | 'partnerSince'
>;

export interface DesignerSearchFilter {
  /** `true` = chỉ designer đang sẵn sàng nhận dự án; `false` = chỉ đang bận; không gửi = tất cả. */
  isAvailable?: boolean;
  /** Tìm trong email hoặc họ tên, không phân biệt hoa thường. */
  keyword?: string;
  /** Loại các designer này khỏi kết quả. */
  excludeIds?: readonly string[];
}

export interface UserSearchFilter {
  roleId?: number;
  status?: UserStatus;
  /** Tìm trong email hoặc họ tên, không phân biệt hoa thường. */
  keyword?: string;
}

/** `users` + `designer_profiles`, `supplier_profiles` (ghi cùng user). Không có `delete`: không xóa cứng tài khoản. */
@Injectable()
export class UsersRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(User);
  }

  findById(id: string) {
    return this.repo.findOne({ where: { id } });
  }

  findByEmail(email: string) {
    return this.repo.findOne({ where: { email } });
  }

  findByIdWithProfiles(id: string) {
    return this.repo.findOne({
      where: { id },
      relations: { designerProfile: true, supplierProfile: true },
    });
  }

  /** Kèm hồ sơ designer / supplier; id không tồn tại thì không có trong kết quả. */
  findByIdsWithProfiles(ids: readonly string[]): Promise<User[]> {
    if (!ids.length) return Promise.resolve([]);
    return this.repo.find({
      where: { id: In([...ids]) },
      relations: { designerProfile: true, supplierProfile: true },
    });
  }

  /**
   * User `ACTIVE` của một role, theo họ tên; supplier chỉ khi `partnership_status = ACTIVE`.
   * Kèm hồ sơ (designer / supplier).
   */
  async searchActiveByRole(
    filter: { roleId: number; keyword?: string; partnersOnly?: boolean },
    skip: number,
    take: number,
  ): Promise<{ items: User[]; total: number }> {
    const qb = this.repo
      .createQueryBuilder('u')
      .leftJoinAndSelect('u.designerProfile', 'dp')
      .leftJoinAndSelect('u.supplierProfile', 'sp')
      .where('u.roleId = :roleId', { roleId: filter.roleId })
      .andWhere(`u.status = 'ACTIVE'`);
    if (filter.partnersOnly) {
      qb.andWhere(`sp.partnershipStatus = 'ACTIVE'`);
    }
    if (filter.keyword) {
      qb.andWhere(
        '(u.email ILIKE :keyword OR u.fullName ILIKE :keyword OR sp.companyName ILIKE :keyword)',
        { keyword: `%${escapeLike(filter.keyword)}%` },
      );
    }
    const [items, total] = await qb
      .orderBy('u.fullName', 'ASC')
      .addOrderBy('u.id', 'ASC')
      .skip(skip)
      .take(take)
      .getManyAndCount();
    return { items, total };
  }

  async createIfEmailAvailable(user: NewUser): Promise<User | null> {
    const result = await this.repo
      .createQueryBuilder()
      .insert()
      .into(User)
      .values(user)
      .orIgnore()
      .returning(['id'])
      .execute();
    const rows = result.raw as { id: string }[];
    return rows.length > 0 ? this.findById(rows[0].id) : null;
  }

  async createDesignerProfileIfCodeAvailable(
    profile: NewDesignerProfile,
  ): Promise<DesignerProfile | null> {
    const repo = this.tx.manager.getRepository(DesignerProfile);
    const result = await repo
      .createQueryBuilder()
      .insert()
      .values(profile)
      .orIgnore()
      .returning(['user_id'])
      .execute();
    return (result.raw as unknown[]).length > 0
      ? repo.findOne({ where: { userId: profile.userId } })
      : null;
  }

  async createSupplierProfileIfTaxCodeAvailable(
    profile: NewSupplierProfile,
  ): Promise<SupplierProfile | null> {
    const repo = this.tx.manager.getRepository(SupplierProfile);
    const result = await repo
      .createQueryBuilder()
      .insert()
      .values(profile)
      .orIgnore()
      .returning(['user_id'])
      .execute();
    return (result.raw as unknown[]).length > 0
      ? repo.findOne({ where: { userId: profile.userId } })
      : null;
  }

  async countActiveAdminsForUpdate(): Promise<number> {
    // Postgres không cho FOR UPDATE cùng COUNT(*): khóa từng dòng rồi đếm.
    const rows = await this.repo
      .createQueryBuilder('u')
      .select('u.id')
      .where('u.roleId = :roleId', { roleId: ROLE_IDS.ADMIN })
      .andWhere('u.status = :status', { status: 'ACTIVE' })
      .setLock('pessimistic_write')
      .getMany();
    return rows.length;
  }

  /** Designer `ACTIVE` kèm `designerProfile`, theo họ tên. */
  async searchActiveDesigners(
    filter: DesignerSearchFilter,
    page: PageRequest,
  ): Promise<Paginated<User>> {
    const qb = this.repo
      .createQueryBuilder('u')
      .innerJoinAndSelect('u.designerProfile', 'dp')
      .where('u.roleId = :roleId', { roleId: ROLE_IDS.DESIGNER })
      .andWhere(`u.status = 'ACTIVE'`);
    if (filter.isAvailable !== undefined) {
      qb.andWhere('dp.isAvailable = :isAvailable', {
        isAvailable: filter.isAvailable,
      });
    }
    if (filter.keyword) {
      qb.andWhere('(u.email ILIKE :keyword OR u.fullName ILIKE :keyword)', {
        keyword: `%${escapeLike(filter.keyword)}%`,
      });
    }
    if (filter.excludeIds?.length) {
      qb.andWhere('u.id NOT IN (:...excludeIds)', {
        excludeIds: [...filter.excludeIds],
      });
    }
    const [items, total] = await qb
      .orderBy('u.fullName', 'ASC')
      .addOrderBy('u.id', 'ASC')
      .skip((page.page - 1) * page.limit)
      .take(page.limit)
      .getManyAndCount();
    return { items, page: page.page, limit: page.limit, total };
  }

  /**
   * Số dự án chưa kết thúc mỗi designer đang làm (Lead hoặc Member). Đọc bảng `projects` / `project_members` theo tên
   * bảng vì module projects phụ thuộc users, không được phụ thuộc ngược. Designer không có dự án → không có trong Map.
   */
  async countOpenProjectsOfDesigners(
    designerIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (!designerIds.length) return new Map();
    const rows: { designer_id: string; n: number }[] =
      await this.tx.manager.query(
        `SELECT d.id AS designer_id, count(DISTINCT p.id)::int AS n
         FROM unnest($1::uuid[]) AS d(id)
         JOIN projects p ON p.status NOT IN ('COMPLETED', 'CANCELLED')
           AND (p.designer_id = d.id
             OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.designer_id = d.id))
         GROUP BY d.id`,
        [[...designerIds]],
      );
    return new Map(rows.map((r) => [r.designer_id, r.n]));
  }

  async search(
    filter: UserSearchFilter,
    page: PageRequest,
  ): Promise<Paginated<User>> {
    const qb = this.repo.createQueryBuilder('u');
    if (filter.roleId !== undefined) {
      qb.andWhere('u.roleId = :roleId', { roleId: filter.roleId });
    }
    if (filter.status !== undefined) {
      qb.andWhere('u.status = :status', { status: filter.status });
    }
    if (filter.keyword) {
      qb.andWhere('(u.email ILIKE :keyword OR u.fullName ILIKE :keyword)', {
        keyword: `%${escapeLike(filter.keyword)}%`,
      });
    }
    const [items, total] = await qb
      .orderBy('u.createdAt', 'DESC')
      .addOrderBy('u.id', 'ASC')
      .skip((page.page - 1) * page.limit)
      .take(page.limit)
      .getManyAndCount();
    return { items, page: page.page, limit: page.limit, total };
  }

  async saveDesignerProfileIfCodeAvailable(
    profile: DesignerProfile,
  ): Promise<DesignerProfile | null> {
    try {
      return await this.tx.manager.getRepository(DesignerProfile).save(profile);
    } catch (error) {
      if (isUniqueViolation(error, 'uq_designer_profiles_employee_code')) {
        return null;
      }
      throw error;
    }
  }

  async saveSupplierProfileIfTaxCodeAvailable(
    profile: SupplierProfile,
  ): Promise<SupplierProfile | null> {
    try {
      return await this.tx.manager.getRepository(SupplierProfile).save(profile);
    } catch (error) {
      if (isUniqueViolation(error, 'uq_supplier_profiles_tax_code')) {
        return null;
      }
      throw error;
    }
  }

  async rotateRefreshTokenHash(
    userId: string,
    sessionId: string,
    expectedHash: string,
    newHash: string,
  ): Promise<boolean> {
    const result = await this.repo.update(
      { id: userId, sessionId, refreshTokenHash: expectedHash },
      { refreshTokenHash: newHash },
    );
    return (result.affected ?? 0) > 0;
  }

  save(user: User): Promise<User> {
    return this.repo.save(user);
  }

  // ---------- thống kê (dashboard Admin) ----------

  /** Số tài khoản theo role code; role không có tài khoản thì vắng mặt. */
  async countByRoleCode(): Promise<Partial<Record<RoleCode, number>>> {
    const rows = await this.repo
      .createQueryBuilder('u')
      .innerJoin('u.role', 'r')
      .select('r.code', 'key')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('r.code')
      .getRawMany<{ key: RoleCode; count: number }>();
    return Object.fromEntries(rows.map((r) => [r.key, Number(r.count)]));
  }

  /** Số tài khoản theo trạng thái; trạng thái không có tài khoản thì vắng mặt. */
  async countByStatus(): Promise<Partial<Record<UserStatus, number>>> {
    const rows = await this.repo
      .createQueryBuilder('u')
      .select('u.status', 'key')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('u.status')
      .getRawMany<{ key: UserStatus; count: number }>();
    return Object.fromEntries(rows.map((r) => [r.key, Number(r.count)]));
  }

  countCreatedSince(since: Date): Promise<number> {
    return this.repo
      .createQueryBuilder('u')
      .where('u.createdAt >= :since', { since })
      .getCount();
  }
}
