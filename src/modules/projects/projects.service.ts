import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Decimal } from 'decimal.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/index.js';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { ApartmentsService } from '../apartments/apartments.service.js';
import type { Apartment } from '../apartments/entities/apartment.entity.js';
import type { Room } from '../apartments/entities/room.entity.js';
import { DesignStylesService } from '../design-styles/design-styles.service.js';
import { UsersService } from '../users/users.service.js';
import type { ProjectMember } from './entities/project-member.entity.js';
import type {
  Project,
  ProjectPatch,
  ProjectStatus,
} from './entities/project.entity.js';
import { ProjectMembersRepository } from './project-members.repository.js';
import {
  type ProjectChatLink,
  ProjectsRepository,
} from './projects.repository.js';

export type { ProjectChatLink } from './projects.repository.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_SUFFIX_LENGTH = 4;
const CODE_MAX_ATTEMPTS = 3;
/** Giờ Việt Nam (UTC+7) để mã dự án theo ngày địa phương. */
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DEFAULT_TOLERANCE_PERCENT = '10';
/** UUID không tồn tại, dùng để lọc ra danh sách rỗng cho role không có quyền xem dự án. */
const NO_MATCH_ID = '00000000-0000-0000-0000-000000000000';

/** Tiền và phần trăm là string (NUMERIC), DTO đã kiểm tra định dạng. */
export interface CreateProjectInput {
  /** Email customer đã tự đăng ký và ACTIVE (đã chuẩn hóa). Căn hộ tạo sau, khi customer xác nhận khảo sát. */
  customerEmail: string;
  title: string;
  description: string | null;
  householdSize: number | null;
  preferredStyleId: string | null;
  budgetMin: string;
  budgetMax: string;
  /** `null` = mặc định 10. */
  budgetTolerancePercent: string | null;
}

export interface ListProjectsInput extends PageRequest {
  status?: ProjectStatus;
  keyword?: string;
}

/** Vai của designer trong dự án: Lead = `projects.designer_id`, Member = `project_members`. */
export type ProjectRole = 'LEAD' | 'MEMBER';

export interface ProjectAccess {
  isLead: boolean;
  isMember: boolean;
  /** Các phòng actor được giao. */
  roomIds: string[];
}

export interface ProjectDetail {
  project: Project;
  /** Kèm `owner` và `rooms`; `null` = chưa khảo sát xong. */
  apartment: Apartment | null;
  /** Kèm `designer.user`. */
  members: ProjectMember[];
  myProjectRole: ProjectRole | null;
}

export interface ProjectListItem {
  project: Project;
  myProjectRole: ProjectRole | null;
  myRooms: Room[];
}

/** Bối cảnh dự án cho trợ lý AI. Tiền là chuỗi NUMERIC (VND). */
export interface ProjectAiBrief {
  code: string;
  title: string;
  description: string | null;
  status: ProjectStatus;
  householdSize: number | null;
  budgetMin: string;
  budgetMax: string;
  budgetTolerancePercent: string;
  preferredStyle: { code: string; name: string } | null;
  apartment: {
    propertyType: string;
    buildingName: string;
    netArea: string;
    bedroomCount: number | null;
    bathroomCount: number | null;
    rooms: {
      id: string;
      name: string;
      roomType: string;
      area: string | null;
      purpose: string | null;
    }[];
  } | null;
}

function roleOf(access: ProjectAccess): ProjectRole | null {
  if (access.isLead) return 'LEAD';
  return access.isMember ? 'MEMBER' : null;
}

/**
 * Dự án thiết kế (DB_CONTEXT §4.2, §6). Staff tạo dự án trên căn hộ của customer; `customer_id` = chủ căn hộ.
 * Module khác dùng `getAccessibleProject` (quyền xem, §6 quy tắc 2) và `getManagedProject` (quyền quản lý).
 */
@Injectable()
export class ProjectsService {
  private readonly aiGenerationLimitDefault: number;

  constructor(
    private readonly projects: ProjectsRepository,
    private readonly members: ProjectMembersRepository,
    private readonly apartments: ApartmentsService,
    private readonly users: UsersService,
    private readonly styles: DesignStylesService,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.aiGenerationLimitDefault = config.get('AI_GENERATION_LIMIT_DEFAULT', {
      infer: true,
    });
  }

  // ---------- Đọc ----------

  /** Mỗi role chỉ thấy dự án của mình: Customer, Staff phụ trách, Designer được giao; Admin thấy tất cả. */
  async list(
    actor: AuthUser,
    input: ListProjectsInput,
  ): Promise<Paginated<ProjectListItem>> {
    const page = await this.projects.search(
      {
        ...this.scopeOf(actor),
        status: input.status,
        keyword: input.keyword || undefined,
      },
      { page: input.page, limit: input.limit },
    );
    const ids = page.items.map((p) => p.id);
    const isDesigner = actor.role === 'DESIGNER';
    const memberOf = isDesigner
      ? await this.members.findMemberProjectIds(actor.id, ids)
      : new Set<string>();
    const assignments = isDesigner
      ? await this.members.findAssignmentsOfDesigner(actor.id, ids)
      : [];
    return {
      ...page,
      items: page.items.map((project) => ({
        project,
        myProjectRole: this.isProjectLead(project, actor)
          ? 'LEAD'
          : memberOf.has(project.id)
            ? 'MEMBER'
            : null,
        myRooms: assignments.flatMap((a) =>
          a.projectId === project.id && a.room ? [a.room] : [],
        ),
      })),
    };
  }

  /** @throws NotFoundError `PROJECT_NOT_FOUND` */
  async getDetail(id: string, actor: AuthUser): Promise<ProjectDetail> {
    const project = await this.getAccessibleProject(id, actor);
    const apartment = project.apartmentId
      ? await this.apartments.getWithRooms(project.apartmentId)
      : null;
    const [members, access] = await Promise.all([
      this.members.findMembers(id),
      this.getProjectAccess(project, actor),
    ]);
    return { project, apartment, members, myProjectRole: roleOf(access) };
  }

  // ---------- Ghi ----------

  /**
   * Staff tạo dự án DRAFT cho customer (chưa có căn hộ). Căn hộ do Lead khảo sát và tạo khi customer xác nhận.
   * @throws NotFoundError `USER_NOT_FOUND` | `DESIGN_STYLE_NOT_FOUND`
   * @throws BusinessRuleError `USER_NOT_ACTIVE` | `DESIGN_STYLE_INACTIVE` | `INVALID_BUDGET_RANGE`
   * @throws ConflictError `PROJECT_CODE_GENERATION_FAILED`
   */
  async create(actor: AuthUser, input: CreateProjectInput): Promise<Project> {
    this.assertBudgetRange(input.budgetMin, input.budgetMax);
    const customer = await this.users.findInvitableCustomerByEmail(
      input.customerEmail,
    );
    if (input.preferredStyleId !== null) {
      await this.assertUsableStyle(input.preferredStyleId);
    }

    // Một lệnh INSERT, không bọc transaction: vi phạm UNIQUE trong transaction sẽ làm hỏng cả transaction.
    for (let attempt = 0; attempt < CODE_MAX_ATTEMPTS; attempt++) {
      const created = await this.projects.createIfCodeAvailable({
        code: this.generateCode(),
        customerId: customer.id,
        apartmentId: null,
        preferredStyleId: input.preferredStyleId,
        staffId: actor.id,
        title: input.title,
        description: input.description,
        householdSize: input.householdSize,
        budgetMin: input.budgetMin,
        budgetMax: input.budgetMax,
        budgetTolerancePercent:
          input.budgetTolerancePercent ?? DEFAULT_TOLERANCE_PERCENT,
        aiGenerationLimit: this.aiGenerationLimitDefault,
        status: 'DRAFT',
      });
      if (created) return this.getProjectOrThrow(created.id);
    }
    throw new ConflictError(
      'PROJECT_CODE_GENERATION_FAILED',
      'Không sinh được mã dự án duy nhất, vui lòng thử lại',
    );
  }

  /**
   * Chỉ Staff phụ trách / Admin, chỉ khi DRAFT.
   * @throws NotFoundError `PROJECT_NOT_FOUND` | `DESIGN_STYLE_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_STAFF`
   * @throws BusinessRuleError `PROJECT_NOT_EDITABLE` | `DESIGN_STYLE_INACTIVE` | `INVALID_BUDGET_RANGE`
   */
  async update(
    id: string,
    actor: AuthUser,
    patch: ProjectPatch,
  ): Promise<Project> {
    const project = await this.getManagedProject(id, actor);
    if (project.status !== 'DRAFT') {
      throw new BusinessRuleError(
        'PROJECT_NOT_EDITABLE',
        'Chỉ sửa được dự án đang ở trạng thái DRAFT',
        { status: project.status },
      );
    }
    this.assertBudgetRange(
      patch.budgetMin ?? project.budgetMin,
      patch.budgetMax ?? project.budgetMax,
    );
    if (patch.preferredStyleId) {
      await this.assertUsableStyle(patch.preferredStyleId);
    }
    project.update(patch);
    await this.projects.save(project);
    return this.getProjectOrThrow(id);
  }

  /** Lưu Lead mới (`project.assignDesigner` đã gọi); gọi trong transaction của `ProjectTeamService`. */
  async saveLead(project: Project): Promise<void> {
    await this.projects.save(project);
  }

  // ---------- Dùng chung với module khác ----------

  /**
   * Quyền xem dự án (DB_CONTEXT §6 quy tắc 2): Admin mọi dự án; Staff `staff_id`; Customer `customer_id`;
   * Designer là Lead hoặc Member. Supplier và mọi trường hợp khác → 404 (không lộ dự án tồn tại).
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   */
  async getAccessibleProject(id: string, actor: AuthUser): Promise<Project> {
    const project = await this.getProjectOrThrow(id);
    if (!(await this.canView(project, actor))) throw this.projectNotFound(id);
    return project;
  }

  /** Actor là Lead của dự án (`projects.designer_id`). */
  isProjectLead(project: Project, actor: AuthUser): boolean {
    return actor.role === 'DESIGNER' && project.designerId === actor.id;
  }

  /** Vai của actor trong đội thiết kế và các phòng được giao; không phải designer của dự án → không có quyền nào. */
  async getProjectAccess(
    project: Project,
    actor: AuthUser,
  ): Promise<ProjectAccess> {
    if (actor.role !== 'DESIGNER') {
      return { isLead: false, isMember: false, roomIds: [] };
    }
    const isLead = this.isProjectLead(project, actor);
    const [isMember, roomIds] = await Promise.all([
      isLead ? false : this.members.isMember(project.id, actor.id),
      this.members.findAssignedRoomIds(project.id, actor.id),
    ]);
    return { isLead, isMember, roomIds };
  }

  /**
   * Dự án chưa hủy mà user tham gia (customer, Staff phụ trách, Lead, Member) kèm mọi người tham gia: module chat suy
   * ra cặp được chat và dự án chung (DB_CONTEXT §6 quy tắc 16).
   */
  findChatLinks(userId: string): Promise<ProjectChatLink[]> {
    return this.projects.findChatLinks(userId);
  }

  /** Phòng đang giao cho Member (không tính phòng giao cho Lead). */
  async findRoomIdsAssignedToMembers(project: Project): Promise<Set<string>> {
    return new Set((await this.findMemberRoomAssignments(project)).keys());
  }

  /** Phòng đang giao cho Member (không tính phòng giao cho Lead) → Member phụ trách (id, tên). */
  async findMemberRoomAssignments(
    project: Project,
  ): Promise<Map<string, { designerId: string; designerName: string }>> {
    const assignments = await this.members.findAssignments(project.id);
    return new Map(
      assignments
        .filter((a) => a.designerId !== project.designerId)
        .map((a) => [
          a.roomId,
          {
            designerId: a.designerId,
            designerName: a.designer?.user?.fullName ?? '',
          },
        ]),
    );
  }

  /** @throws ForbiddenError `NOT_PROJECT_DESIGNER` (Member cũng bị chặn) */
  assertProjectLead(project: Project, actor: AuthUser): void {
    if (!this.isProjectLead(project, actor)) {
      throw new ForbiddenError(
        'NOT_PROJECT_DESIGNER',
        'Chỉ Designer chính (Lead) của dự án mới thực hiện được thao tác này',
        { projectId: project.id },
      );
    }
  }

  /**
   * Dự án actor là Lead. Khác `getAccessibleProject`: designer ngoài dự án cũng nhận 403, không phải 404.
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   */
  async getLedProject(id: string, actor: AuthUser): Promise<Project> {
    const project = await this.getProjectOrThrow(id);
    this.assertProjectLead(project, actor);
    return project;
  }

  /**
   * Quyền quản lý dự án: Admin hoặc Staff phụ trách. Người xem được dự án nhưng không phụ trách → 403.
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_STAFF`
   */
  async getManagedProject(id: string, actor: AuthUser): Promise<Project> {
    const project = await this.getAccessibleProject(id, actor);
    if (actor.role !== 'ADMIN' && project.staffId !== actor.id) {
      throw new ForbiddenError(
        'NOT_PROJECT_STAFF',
        'Chỉ Staff phụ trách hoặc Admin mới được thao tác trên dự án này',
        { projectId: id },
      );
    }
    return project;
  }

  /**
   * DRAFT → CONTRACT_PENDING khi Staff tạo hợp đồng. Không kiểm tra quyền (module gọi đã kiểm tra);
   * gọi trong transaction của module hợp đồng.
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws BusinessRuleError `INVALID_PROJECT_STATUS_TRANSITION`
   */
  async markContractPending(id: string): Promise<void> {
    const project = await this.getProjectOrThrow(id);
    project.markContractPending();
    await this.projects.save(project);
  }

  /**
   * CONTRACT_PENDING → IN_DESIGN khi đợt DEPOSIT được thanh toán (không còn bước Staff kickoff). Không kiểm tra quyền
   * (webhook cổng thanh toán); gọi trong transaction của module thanh toán / hợp đồng.
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws BusinessRuleError `INVALID_PROJECT_STATUS_TRANSITION`
   */
  async startDesignAfterDeposit(id: string): Promise<Project> {
    const project = await this.getProjectOrThrow(id);
    project.startDesign();
    await this.projects.save(project);
    return project;
  }

  /**
   * Gắn căn hộ vừa tạo/cập nhật từ kết quả khảo sát (module site-surveys gọi trong transaction của nó, khi customer
   * xác nhận). Không kiểm tra quyền.
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws BusinessRuleError `PROJECT_NOT_EDITABLE` | `PROJECT_ALREADY_SURVEYED`
   */
  async attachSurveyedApartment(
    id: string,
    apartmentId: string,
  ): Promise<void> {
    const project = await this.getProjectOrThrow(id);
    project.attachApartment(apartmentId);
    await this.projects.save(project);
  }

  /**
   * Chuyển giai đoạn dự án theo thiết kế được duyệt (module designs gọi trong transaction của nó):
   * duyệt mặt bằng → PRODUCT_SELECTION, duyệt sản phẩm → QUOTING.
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws BusinessRuleError `INVALID_PROJECT_STATUS_TRANSITION`
   */
  async advanceDesignStage(
    id: string,
    to: 'PRODUCT_SELECTION' | 'QUOTING',
  ): Promise<void> {
    const project = await this.getProjectOrThrow(id);
    if (to === 'PRODUCT_SELECTION') project.startProductSelection();
    else project.startQuoting();
    await this.projects.save(project);
  }

  /**
   * PRODUCT_SELECTION → IN_DESIGN khi khách mở lại một bản mặt bằng 2D (gọi trong transaction của module designs).
   * @throws BusinessRuleError `INVALID_PROJECT_STATUS_TRANSITION`
   */
  async reopenLayoutStage(id: string): Promise<void> {
    const project = await this.getProjectOrThrow(id);
    project.reopenLayout();
    await this.projects.save(project);
  }

  /** QUOTING → PRODUCT_SELECTION khi khách yêu cầu đổi báo giá (gọi trong transaction của module quotations). */
  async reopenProductSelection(id: string): Promise<void> {
    const project = await this.getProjectOrThrow(id);
    project.reopenProductSelection();
    await this.projects.save(project);
  }

  /**
   * QUOTING → COMPLETED khi đợt cuối FINAL_PACKAGE được thanh toán. Không kiểm tra quyền (webhook cổng thanh toán);
   * gọi trong transaction của module hợp đồng / thanh toán.
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws BusinessRuleError `INVALID_PROJECT_STATUS_TRANSITION`
   */
  async completeProject(id: string, now: Date): Promise<Project> {
    const project = await this.getProjectOrThrow(id);
    project.complete(now);
    await this.projects.save(project);
    return project;
  }

  // ---------- Hạn mức AI, bối cảnh cho trợ lý AI (module ai) ----------

  /**
   * Giữ 1 lượt gọi AI (DB_CONTEXT §6 quy tắc 11): tăng `ai_generation_used`, hết hạn mức thì chặn.
   * @throws BusinessRuleError `AI_QUOTA_EXCEEDED`
   */
  async reserveAiGeneration(
    project: Project,
  ): Promise<{ used: number; limit: number }> {
    const quota = await this.projects.incrementAiGenerationUsed(project.id);
    if (!quota) {
      throw new BusinessRuleError(
        'AI_QUOTA_EXCEEDED',
        'Dự án đã dùng hết lượt gọi AI. Liên hệ Staff phụ trách để xin tăng hạn mức',
        {
          projectId: project.id,
          limit: project.aiGenerationLimit,
          used: project.aiGenerationUsed,
        },
      );
    }
    return quota;
  }

  /**
   * Kiểm còn lượt AI trước khi làm việc tốn thời gian (chưa giữ lượt; giữ thật bằng `reserveAiGeneration`).
   * @throws BusinessRuleError `AI_QUOTA_EXCEEDED`
   */
  assertAiQuotaAvailable(project: Project): void {
    if (project.aiGenerationUsed >= project.aiGenerationLimit) {
      throw new BusinessRuleError(
        'AI_QUOTA_EXCEEDED',
        'Dự án đã dùng hết lượt gọi AI. Liên hệ Staff phụ trách để xin tăng hạn mức',
        {
          projectId: project.id,
          limit: project.aiGenerationLimit,
          used: project.aiGenerationUsed,
        },
      );
    }
  }

  /** Trả lại lượt đã giữ khi lượt gọi AI lỗi phía provider (không tính lượt). */
  releaseAiGeneration(projectId: string): Promise<void> {
    return this.projects.decrementAiGenerationUsed(projectId);
  }

  /** Thông tin dự án đưa vào prompt của trợ lý AI (không có dữ liệu cá nhân của khách). */
  async getAiBrief(project: Project): Promise<ProjectAiBrief> {
    const apartment = project.apartmentId
      ? await this.apartments.getWithRooms(project.apartmentId)
      : null;
    return {
      code: project.code,
      title: project.title,
      description: project.description,
      status: project.status,
      householdSize: project.householdSize,
      budgetMin: project.budgetMin,
      budgetMax: project.budgetMax,
      budgetTolerancePercent: project.budgetTolerancePercent,
      preferredStyle: project.preferredStyle
        ? {
            code: project.preferredStyle.code,
            name: project.preferredStyle.name,
          }
        : null,
      apartment: apartment
        ? {
            propertyType: apartment.propertyType,
            buildingName: apartment.buildingName,
            netArea: apartment.netArea,
            bedroomCount: apartment.bedroomCount,
            bathroomCount: apartment.bathroomCount,
            rooms: (apartment.rooms ?? []).map((r) => ({
              id: r.id,
              name: r.name,
              roomType: r.roomType,
              area: r.area,
              purpose: r.purpose,
            })),
          }
        : null,
    };
  }

  // ---------- Private ----------

  /** Không kiểm tra quyền: chỉ dùng cho thao tác hệ thống (webhook thanh toán, email). @throws NotFoundError `PROJECT_NOT_FOUND` */
  async getProjectOrThrow(id: string): Promise<Project> {
    const project = await this.projects.findById(id);
    if (!project) throw this.projectNotFound(id);
    return project;
  }

  private projectNotFound(id: string): NotFoundError {
    return new NotFoundError('PROJECT_NOT_FOUND', 'Không tìm thấy dự án', {
      projectId: id,
    });
  }

  private async canView(project: Project, actor: AuthUser): Promise<boolean> {
    switch (actor.role) {
      case 'ADMIN':
        return true;
      case 'STAFF':
        return project.staffId === actor.id;
      case 'CUSTOMER':
        return project.customerId === actor.id;
      case 'DESIGNER':
        return (
          this.isProjectLead(project, actor) ||
          this.members.isMember(project.id, actor.id)
        );
      default:
        return false;
    }
  }

  /** Điều kiện lọc danh sách theo role; Supplier không có quyền nào → không khớp dự án nào. */
  private scopeOf(actor: AuthUser): {
    customerId?: string;
    staffId?: string;
    designerOrMemberId?: string;
  } {
    switch (actor.role) {
      case 'ADMIN':
        return {};
      case 'STAFF':
        return { staffId: actor.id };
      case 'CUSTOMER':
        return { customerId: actor.id };
      case 'DESIGNER':
        return { designerOrMemberId: actor.id };
      default:
        return { customerId: NO_MATCH_ID };
    }
  }

  /** @throws BusinessRuleError `INVALID_BUDGET_RANGE` */
  private assertBudgetRange(budgetMin: string, budgetMax: string): void {
    const min = new Decimal(budgetMin);
    if (min.lte(0) || min.gt(budgetMax)) {
      throw new BusinessRuleError(
        'INVALID_BUDGET_RANGE',
        'Ngân sách tối thiểu phải > 0 và không lớn hơn ngân sách tối đa',
        { budgetMin, budgetMax },
      );
    }
  }

  /** @throws NotFoundError `DESIGN_STYLE_NOT_FOUND` @throws BusinessRuleError `DESIGN_STYLE_INACTIVE` */
  private async assertUsableStyle(styleId: string): Promise<void> {
    const style = await this.styles.get(styleId);
    if (!style.isActive) {
      throw new BusinessRuleError(
        'DESIGN_STYLE_INACTIVE',
        'Phong cách thiết kế đang bị ẩn',
        { styleId },
      );
    }
  }

  /** `PRJ-YYMMDD-XXXX`, ngày theo giờ Việt Nam. */
  private generateCode(): string {
    const local = new Date(this.clock.now().getTime() + VN_OFFSET_MS);
    const yy = String(local.getUTCFullYear() % 100).padStart(2, '0');
    const mm = String(local.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(local.getUTCDate()).padStart(2, '0');
    let suffix = '';
    for (let i = 0; i < CODE_SUFFIX_LENGTH; i++) {
      suffix += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    }
    return `PRJ-${yy}${mm}${dd}-${suffix}`;
  }

  // ---------- thống kê (dashboard Admin) ----------

  /** Số dự án theo trạng thái (trạng thái không có dòng thì vắng mặt), số tạo / hoàn thành từ `since`. */
  async getProjectStats(since: Date): Promise<{
    byStatus: Partial<Record<ProjectStatus, number>>;
    createdSince: number;
    completedSince: number;
  }> {
    const [byStatus, createdSince, completedSince] = await Promise.all([
      this.projects.countByStatus(),
      this.projects.countCreatedSince(since),
      this.projects.countCompletedSince(since),
    ]);
    return { byStatus, createdSince, completedSince };
  }

  /** `limit` dự án cập nhật gần nhất, kèm customer và Staff phụ trách. */
  listRecentlyUpdated(limit: number): Promise<Project[]> {
    return this.projects.findRecentlyUpdated(limit);
  }
}
