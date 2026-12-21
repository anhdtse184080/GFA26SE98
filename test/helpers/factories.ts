import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../../src/common/auth/auth-user.js';
import { ROLE_IDS, type RoleCode } from '../../src/common/auth/role-code.js';
import { Contract } from '../../src/modules/contracts/entities/contract.entity.js';
import {
  type MilestoneStageType,
  PaymentMilestone,
} from '../../src/modules/contracts/entities/payment-milestone.entity.js';
import { DesignVersion } from '../../src/modules/designs/entities/design-version.entity.js';
import { Product } from '../../src/modules/products/entities/product.entity.js';
import {
  Project,
  type ProjectStatus,
} from '../../src/modules/projects/entities/project.entity.js';
import { QuotationItem } from '../../src/modules/quotations/entities/quotation-item.entity.js';
import { Quotation } from '../../src/modules/quotations/entities/quotation.entity.js';
import { DesignerProfile } from '../../src/modules/users/entities/designer-profile.entity.js';
import { SupplierProfile } from '../../src/modules/users/entities/supplier-profile.entity.js';
import { User } from '../../src/modules/users/entities/user.entity.js';

/** Thời điểm mặc định của dữ liệu mẫu (khớp `FakeClock` mặc định). */
export const T0 = new Date('2026-12-01T03:00:00.000Z');

let seq = 0;
/** Số tăng dần để email / mã không trùng giữa các bản ghi trong một test. */
export function nextSeq(): number {
  seq += 1;
  return seq;
}

export const uuid = (): string => randomUUID();

/** Tạo instance entity thật (có method chuyển trạng thái) với giá trị cho sẵn. */
export function build<T extends object>(
  cls: new () => T,
  values: Partial<T>,
): T {
  return Object.assign(new cls(), values);
}

// ---------------------------------------------------------------------------
// Users (5 role)
// ---------------------------------------------------------------------------

export function makeUser(
  role: RoleCode = 'CUSTOMER',
  overrides: Partial<User> = {},
): User {
  const n = nextSeq();
  const user = build(User, {
    id: uuid(),
    roleId: ROLE_IDS[role],
    email: `${role.toLowerCase()}${n}@example.test`,
    passwordHash: 'hashed:Password@123',
    fullName: `${role} User ${n}`,
    phone: '0900000000',
    status: 'ACTIVE',
    createdById: null,
    activatedAt: T0,
    lastLoginAt: null,
    sessionId: null,
    refreshTokenHash: null,
    createdAt: T0,
    updatedAt: T0,
    designerProfile: null,
    supplierProfile: null,
    ...overrides,
  });
  if (role === 'DESIGNER' && overrides.designerProfile === undefined) {
    user.designerProfile = makeDesignerProfile({ userId: user.id });
  }
  if (role === 'SUPPLIER' && overrides.supplierProfile === undefined) {
    user.supplierProfile = makeSupplierProfile({ userId: user.id });
  }
  return user;
}

export function makeDesignerProfile(
  overrides: Partial<DesignerProfile> = {},
): DesignerProfile {
  const n = nextSeq();
  return build(DesignerProfile, {
    userId: uuid(),
    employeeCode: `DS${String(n).padStart(4, '0')}`,
    title: 'Designer',
    specialization: 'Hiện đại',
    yearsOfExperience: 3,
    bio: null,
    isAvailable: true,
    ratingAvg: '0.00',
    ratingCount: 0,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
}

export function makeSupplierProfile(
  overrides: Partial<SupplierProfile> = {},
): SupplierProfile {
  const n = nextSeq();
  return build(SupplierProfile, {
    userId: uuid(),
    companyName: `Supplier ${n}`,
    taxCode: `0${String(100000000 + n)}`,
    businessAddress: '1 Lê Lợi, TP.HCM',
    contactName: null,
    contactPhone: null,
    website: null,
    partnershipStatus: 'ACTIVE',
    partnerSince: '2026-01-01',
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
}

/** `request.user` sau JwtAuthGuard. */
export function makeAuthUser(
  role: RoleCode = 'CUSTOMER',
  overrides: Partial<AuthUser> = {},
): AuthUser {
  return {
    id: uuid(),
    email: `${role.toLowerCase()}${nextSeq()}@example.test`,
    role,
    ...overrides,
  };
}

/** AuthUser của một `User` có sẵn. */
export function authOf(user: User, role?: RoleCode): AuthUser {
  const roleCode =
    role ??
    ((Object.keys(ROLE_IDS) as RoleCode[]).find(
      (r) => ROLE_IDS[r] === user.roleId,
    ) as RoleCode);
  return { id: user.id, email: user.email, role: roleCode };
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export function makeProject(
  status: ProjectStatus = 'DRAFT',
  overrides: Partial<Project> = {},
): Project {
  const n = nextSeq();
  const hasDesigner = status !== 'DRAFT';
  return build(Project, {
    id: uuid(),
    code: `PRJ-${String(n).padStart(4, '0')}`,
    customerId: uuid(),
    apartmentId: status === 'DRAFT' ? null : uuid(),
    preferredStyleId: null,
    staffId: uuid(),
    designerId: hasDesigner ? uuid() : null,
    designerAssignedAt: hasDesigner ? T0 : null,
    title: `Dự án ${n}`,
    description: null,
    householdSize: 3,
    budgetMin: '400000000.00',
    budgetMax: '500000000.00',
    budgetTolerancePercent: '10.00',
    aiGenerationLimit: 50,
    aiGenerationUsed: 0,
    status,
    createdAt: T0,
    updatedAt: T0,
    completedAt: status === 'COMPLETED' ? T0 : null,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Contracts + payment milestones
// ---------------------------------------------------------------------------

export function makeMilestone(
  overrides: Partial<PaymentMilestone> = {},
): PaymentMilestone {
  return build(PaymentMilestone, {
    id: uuid(),
    contractId: uuid(),
    seqNo: 1,
    name: 'Đặt cọc',
    stageType: 'DEPOSIT',
    amount: '30000000.00',
    dueTrigger: 'ON_CONTRACT_ACTIVE',
    status: 'PENDING',
    approvedVersionId: null,
    reviewDeadline: null,
    autoApproved: false,
    approvedAt: null,
    invoicedAt: null,
    dueDate: null,
    paidAt: null,
    ...overrides,
  });
}

/** Lịch thanh toán chuẩn 4 đợt (30/20/30/20 % của 100.000.000). */
export function makeStandardMilestones(
  contractId: string,
  overrides: Partial<Record<MilestoneStageType, Partial<PaymentMilestone>>> = {},
): PaymentMilestone[] {
  const plan: [MilestoneStageType, string, string][] = [
    ['DEPOSIT', 'Đặt cọc', '30000000.00'],
    ['LAYOUT_2D', 'Duyệt mặt bằng 2D', '20000000.00'],
    ['RENDER_3D', 'Duyệt phối cảnh 3D', '30000000.00'],
    ['FINAL_PACKAGE', 'Bàn giao hồ sơ', '20000000.00'],
  ];
  return plan.map(([stageType, name, amount], i) =>
    makeMilestone({
      contractId,
      seqNo: i + 1,
      name,
      stageType,
      amount,
      dueTrigger: i === 0 ? 'ON_CONTRACT_ACTIVE' : 'ON_STAGE_APPROVED',
      ...overrides[stageType],
    }),
  );
}

export function makeContract(
  status: Contract['status'] = 'DRAFT',
  overrides: Partial<Contract> = {},
): Contract {
  const n = nextSeq();
  const id = overrides.id ?? uuid();
  const signed = status !== 'DRAFT';
  return build(Contract, {
    id,
    projectId: uuid(),
    contractNo: `HD-${String(n).padStart(4, '0')}`,
    totalDesignFee: '100000000.00',
    maxRevisionsPerStage: 3,
    reviewWindowDays: 7,
    unsignedFileKey: null,
    unsignedFileName: null,
    unsignedFileHash: null,
    signedFileKey: signed ? `contracts/${id}/signed.pdf` : null,
    signedFileName: signed ? 'signed.pdf' : null,
    signedFileHash: null,
    signedDate: signed ? '2026-12-01' : null,
    status,
    note: null,
    createdById: uuid(),
    activatedAt: signed ? T0 : null,
    completedAt: status === 'COMPLETED' ? T0 : null,
    cancelledAt: status === 'CANCELLED' ? T0 : null,
    cancelReason: status === 'CANCELLED' ? 'Khách hủy' : null,
    esignStatus: signed ? 'SIGNED' : 'NOT_SENT',
    esignSentAt: signed ? T0 : null,
    esignCompletedAt: signed ? T0 : null,
    createdAt: T0,
    updatedAt: T0,
    milestones: makeStandardMilestones(id),
    signatures: [],
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Design versions
// ---------------------------------------------------------------------------

export function makeDesignVersion(
  overrides: Partial<DesignVersion> = {},
): DesignVersion {
  return build(DesignVersion, {
    id: uuid(),
    projectId: uuid(),
    milestoneId: null,
    parentVersionId: null,
    versionType: 'LAYOUT_2D',
    versionNo: 1,
    revisionType: null,
    sourceType: 'UPLOAD',
    sceneJson: null,
    title: 'Mặt bằng v1',
    description: null,
    status: 'DRAFT',
    sourceGenerationId: null,
    createdById: uuid(),
    submittedAt: null,
    approvedAt: null,
    createdAt: T0,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

export function makeProduct(overrides: Partial<Product> = {}): Product {
  const n = nextSeq();
  return build(Product, {
    id: uuid(),
    supplierId: uuid(),
    categoryId: uuid(),
    sku: `SKU-${n}`,
    blockCode: `P${String(n).padStart(5, '0')}`,
    name: `Sản phẩm ${n}`,
    description: null,
    brand: null,
    material: null,
    colorName: null,
    colorCode: null,
    widthMm: 1000,
    depthMm: 500,
    heightMm: 800,
    unit: 'PIECE',
    price: '5000000.00',
    stockStatus: 'IN_STOCK',
    thumbnailKey: null,
    model3dKey: null,
    specifications: null,
    status: 'ACTIVE',
    priceUpdatedAt: null,
    createdAt: T0,
    updatedAt: T0,
    styles: [],
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Quotations
// ---------------------------------------------------------------------------

export function makeQuotationItem(
  overrides: Partial<QuotationItem> = {},
): QuotationItem {
  return build(QuotationItem, {
    id: uuid(),
    quotationId: uuid(),
    productSelectionId: uuid(),
    productId: uuid(),
    supplierId: uuid(),
    productNameSnapshot: 'Sofa',
    costCategory: 'FURNITURE',
    unit: 'PIECE',
    quantity: '1.00',
    unitPrice: '5000000.00',
    lineTotal: '5000000.00',
    ...overrides,
  });
}

export function makeQuotation(
  status: Quotation['status'] = 'DRAFT',
  overrides: Partial<Quotation> = {},
): Quotation {
  const id = overrides.id ?? uuid();
  return build(Quotation, {
    id,
    designVersionId: uuid(),
    quotationNo: 'Q-PRJ-0001-1',
    revisionNo: 1,
    productsSubtotal: '5000000.00',
    designFee: '100000000.00',
    totalAmount: '105000000.00',
    costBreakdown: {
      FURNITURE: '5000000.00',
      FINISHING: '0.00',
      LIGHTING: '0.00',
      DECOR: '0.00',
      DESIGN_FEE: '100000000.00',
      OTHER: '0.00',
    },
    budgetMinSnapshot: '400000000.00',
    budgetMaxSnapshot: '500000000.00',
    tolerancePercentSnapshot: '10.00',
    withinBudget: true,
    status,
    validUntil: status === 'DRAFT' ? null : '2026-12-15',
    pdfUrl: null,
    createdById: uuid(),
    createdAt: T0,
    acceptedAt: status === 'ACCEPTED' ? T0 : null,
    items: [makeQuotationItem({ quotationId: id })],
    ...overrides,
  });
}
