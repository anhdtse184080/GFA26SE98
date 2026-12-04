import { Injectable } from '@nestjs/common';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import { escapeLike } from '../../database/postgres/escape-like.js';
import { isUniqueViolation } from '../../database/postgres/unique-violation.js';
import { TransactionContext } from '../../database/transaction-context.js';
import { Project, type ProjectStatus } from './entities/project.entity.js';

export type NewProject = Pick<
  Project,
  | 'code'
  | 'customerId'
  | 'apartmentId'
  | 'preferredStyleId'
  | 'staffId'
  | 'title'
  | 'description'
  | 'householdSize'
  | 'budgetMin'
  | 'budgetMax'
  | 'budgetTolerancePercent'
  | 'aiGenerationLimit'
  | 'status'
>;

export interface ProjectSearchFilter {
  customerId?: string;
  staffId?: string;
  /** Dự án designer là Lead hoặc Member. */
  designerOrMemberId?: string;
  status?: ProjectStatus;
  /** Tìm trong mã hoặc tiêu đề dự án (không phân biệt hoa thường). */
  keyword?: string;
}

/** Người tham gia một dự án (để suy ra cặp được chat, DB_CONTEXT §6 quy tắc 16). */
export interface ProjectChatLink {
  projectId: string;
  code: string;
  title: string;
  customerId: string;
  staffId: string;
  /** Lead (`projects.designer_id`). */
  leadId: string | null;
  memberIds: string[];
}

/** `projects`. Không có `delete`: dự án kết thúc bằng `CANCELLED`/`COMPLETED`. */
@Injectable()
export class ProjectsRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(Project);
  }

  findById(id: string): Promise<Project | null> {
    return this.repo.findOne({
      where: { id },
      relations: {
        apartment: true,
        customer: true,
        staff: true,
        preferredStyle: true,
        designer: { user: true },
      },
    });
  }

  async search(
    filter: ProjectSearchFilter,
    page: PageRequest,
  ): Promise<Paginated<Project>> {
    const qb = this.repo
      .createQueryBuilder('p')
      .leftJoinAndSelect('p.apartment', 'a')
      .innerJoinAndSelect('p.customer', 'c')
      .innerJoinAndSelect('p.staff', 's')
      .leftJoinAndSelect('p.preferredStyle', 'st')
      .leftJoinAndSelect('p.designer', 'd')
      .leftJoinAndSelect('d.user', 'du');
    if (filter.customerId !== undefined) {
      qb.andWhere('p.customerId = :customerId', {
        customerId: filter.customerId,
      });
    }
    if (filter.staffId !== undefined) {
      qb.andWhere('p.staffId = :staffId', { staffId: filter.staffId });
    }
    if (filter.designerOrMemberId !== undefined) {
      qb.andWhere(
        `(p.designerId = :designerId OR EXISTS (
           SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.designer_id = :designerId
         ))`,
        { designerId: filter.designerOrMemberId },
      );
    }
    if (filter.status !== undefined) {
      qb.andWhere('p.status = :status', { status: filter.status });
    }
    if (filter.keyword) {
      qb.andWhere('(p.code ILIKE :keyword OR p.title ILIKE :keyword)', {
        keyword: `%${escapeLike(filter.keyword)}%`,
      });
    }
    const [items, total] = await qb
      .orderBy('p.createdAt', 'DESC')
      .addOrderBy('p.id', 'ASC')
      .skip((page.page - 1) * page.limit)
      .take(page.limit)
      .getManyAndCount();
    return { items, page: page.page, limit: page.limit, total };
  }

  /**
   * Dự án chưa hủy mà user tham gia (customer, Staff phụ trách, Lead hoặc Member), kèm toàn bộ người tham gia.
   * Mới tạo trước.
   */
  async findChatLinks(userId: string): Promise<ProjectChatLink[]> {
    const rows: {
      id: string;
      code: string;
      title: string;
      customer_id: string;
      staff_id: string;
      designer_id: string | null;
      member_ids: string[];
    }[] = await this.tx.manager.query(
      `SELECT p.id, p.code, p.title, p.customer_id, p.staff_id, p.designer_id,
              COALESCE(array_agg(pm.designer_id) FILTER (WHERE pm.designer_id IS NOT NULL), '{}')::text[] AS member_ids
       FROM projects p
       LEFT JOIN project_members pm ON pm.project_id = p.id
       WHERE p.status <> 'CANCELLED'
         AND (p.customer_id = $1 OR p.staff_id = $1 OR p.designer_id = $1
              OR EXISTS (SELECT 1 FROM project_members x WHERE x.project_id = p.id AND x.designer_id = $1))
       GROUP BY p.id
       ORDER BY p.created_at DESC, p.id`,
      [userId],
    );
    return rows.map((r) => ({
      projectId: r.id,
      code: r.code,
      title: r.title,
      customerId: r.customer_id,
      staffId: r.staff_id,
      leadId: r.designer_id,
      memberIds: r.member_ids,
    }));
  }

  /** Trùng `code` (`uq_projects_code`) → `null`. */
  async createIfCodeAvailable(project: NewProject): Promise<Project | null> {
    try {
      return await this.repo.save(this.repo.create(project));
    } catch (error) {
      if (isUniqueViolation(error, 'uq_projects_code')) return null;
      throw error;
    }
  }

  /**
   * Tăng `ai_generation_used` thêm 1 nếu còn hạn mức (một câu UPDATE có điều kiện: hai request đồng thời không cùng
   * vượt). Hết hạn mức / không có dự án → `null`.
   */
  async incrementAiGenerationUsed(
    id: string,
  ): Promise<{ used: number; limit: number } | null> {
    // UPDATE qua `query()` (Postgres) trả `[rows, rowCount]`, không phải `rows`.
    const [rows]: [{ used: number; limit: number }[], number] =
      await this.tx.manager.query(
        `UPDATE projects
       SET ai_generation_used = ai_generation_used + 1
       WHERE id = $1 AND ai_generation_used < ai_generation_limit
       RETURNING ai_generation_used AS used, ai_generation_limit AS "limit"`,
        [id],
      );
    return rows[0] ?? null;
  }

  /** Trả lại 1 lượt đã giữ (không xuống dưới 0). */
  async decrementAiGenerationUsed(id: string): Promise<void> {
    await this.tx.manager.query(
      `UPDATE projects
       SET ai_generation_used = ai_generation_used - 1
       WHERE id = $1 AND ai_generation_used > 0`,
      [id],
    );
  }

  /** Bỏ quan hệ `designer` đã tải (chỉ để đọc tên) để `designer_id` luôn lấy theo cột, không theo object cũ. */
  save(project: Project): Promise<Project> {
    return this.repo.save(
      Object.assign(new Project(), project, { designer: undefined }),
    );
  }

  // ---------- thống kê (dashboard Admin) ----------

  /** Số dự án theo trạng thái; trạng thái không có dự án thì vắng mặt. */
  async countByStatus(): Promise<Partial<Record<ProjectStatus, number>>> {
    const rows = await this.repo
      .createQueryBuilder('p')
      .select('p.status', 'key')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('p.status')
      .getRawMany<{ key: ProjectStatus; count: number }>();
    return Object.fromEntries(rows.map((r) => [r.key, Number(r.count)]));
  }

  countCreatedSince(since: Date): Promise<number> {
    return this.repo
      .createQueryBuilder('p')
      .where('p.createdAt >= :since', { since })
      .getCount();
  }

  countCompletedSince(since: Date): Promise<number> {
    return this.repo
      .createQueryBuilder('p')
      .where('p.completedAt >= :since', { since })
      .getCount();
  }

  /** Cập nhật gần nhất trước, kèm customer và Staff phụ trách. */
  findRecentlyUpdated(limit: number): Promise<Project[]> {
    return this.repo.find({
      relations: { customer: true, staff: true },
      order: { updatedAt: 'DESC', id: 'ASC' },
      take: limit,
    });
  }
}
