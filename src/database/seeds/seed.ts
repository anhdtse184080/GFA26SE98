import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DataSource, EntityManager } from 'typeorm';
import type { PasswordHasher } from '../../common/ports/password-hasher.js';
import type { CostCategory } from '../../modules/catalog/entities/product-category.entity.js';
import {
  PROMPT_TEMPLATE_CODES,
  PromptTemplate,
} from '../../modules/ai/entities/prompt-template.entity.js';
import { DesignStyle } from '../../modules/design-styles/entities/design-style.entity.js';
import { DesignerProfile } from '../../modules/users/entities/designer-profile.entity.js';
import { Role } from '../../modules/users/entities/role.entity.js';
import { SupplierProfile } from '../../modules/users/entities/supplier-profile.entity.js';
import { User } from '../../modules/users/entities/user.entity.js';
import {
  ROLE_DISPLAY_NAMES,
  ROLE_IDS,
  type RoleCode,
} from '../../common/auth/role-code.js';

export type DemoRole = Exclude<RoleCode, 'ADMIN'>;

export interface SeedCredentials {
  email: string;
  password: string;
}

export interface SeedOptions {
  adminEmail: string;
  adminPassword: string;
  /** `null` = không seed tài khoản demo (production). */
  demoAccounts: Record<DemoRole, SeedCredentials> | null;
  /** Designer demo thứ hai (Member của dự án dev); bỏ trống = không tạo. */
  secondDesigner?: SeedCredentials;
}

export interface DemoUserResult {
  role: RoleCode;
  email: string;
  created: boolean;
}

export interface CatalogSeedResult {
  /** Số bản ghi mới tạo (đã có thì bỏ qua). */
  stylesCreated: number;
  /** Danh mục sản phẩm dùng chung (24 danh mục chuẩn). */
  categoriesCreated: number;
  /** Phong cách được thay mô tả ngắn cũ bằng mô tả dài (tư liệu RAG). */
  styleGuidesUpdated: number;
  /** Prompt trợ lý AI mới tạo (cả prompt soạn trong `ai-knowledge/prompts`). */
  promptTemplatesCreated: number;
  /** Prompt soạn trong file có nội dung mới → thêm version mới (active). */
  promptTemplatesUpdated: number;
}

export interface SeedResult {
  adminCreated: boolean;
  demoUsers: DemoUserResult[];
  catalog: CatalogSeedResult;
}

interface DemoUser {
  role: DemoRole;
  fullName: string;
  phone: string;
  /** Staff/Designer/Supplier do Admin tạo; Customer giống tự đăng ký (`created_by = null`). */
  createdByAdmin: boolean;
}

const DEMO_USERS: readonly DemoUser[] = [
  {
    role: 'STAFF',
    fullName: 'Nguyễn Thị Thu Trang',
    phone: '0900000001',
    createdByAdmin: true,
  },
  {
    role: 'DESIGNER',
    fullName: 'Trần Minh Khoa',
    phone: '0900000002',
    createdByAdmin: true,
  },
  {
    role: 'SUPPLIER',
    fullName: 'Phạm Văn Hùng',
    phone: '0900000003',
    createdByAdmin: true,
  },
  {
    role: 'CUSTOMER',
    fullName: 'Võ Thị Ngọc Hân',
    phone: '0900000004',
    createdByAdmin: false,
  },
];

const SECOND_DESIGNER: DemoUser & { employeeCode: string } = {
  role: 'DESIGNER',
  fullName: 'Lê Hoàng Anh',
  phone: '0900000005',
  createdByAdmin: true,
  employeeCode: 'DS0002',
};

/**
 * Seed idempotent: upsert 5 roles; tạo Admin đầu tiên nếu email chưa tồn tại
 * (đã tồn tại thì giữ nguyên, không ghi đè mật khẩu). Ngoài production còn tạo
 * 1 tài khoản demo ACTIVE (có mật khẩu, đăng nhập được ngay) cho mỗi role
 * STAFF/DESIGNER/SUPPLIER/CUSTOMER, kèm profile — ngoại lệ có chủ đích so với DB_CONTEXT §6.1.
 * Danh mục: luôn thêm 6 phong cách thiết kế và 24 danh mục sản phẩm dùng chung (DB_CONTEXT §4.6).
 * Đã có `code` thì bỏ qua, không ghi đè (danh mục chỉ điền cột đang trống).
 *
 * Ngoại lệ có chủ đích của ARCHITECTURE §4–5: script CLI chạy ngoài Nest DI nên dùng
 * thẳng `DataSource`/QueryBuilder thay vì repository + UnitOfWork. Code trong app không làm vậy.
 */
export async function seedDatabase(
  dataSource: DataSource,
  options: SeedOptions,
  hasher: PasswordHasher,
): Promise<SeedResult> {
  const users = dataSource.getRepository(User);
  const email = options.adminEmail.trim().toLowerCase();
  // Hash ngoài transaction (tốn CPU, không cần giữ kết nối); email đã tồn tại thì không hash.
  const passwordHash = (await users.existsBy({ email }))
    ? null
    : await hasher.hash(options.adminPassword);

  const demoAccounts = options.demoAccounts;
  const demos = demoAccounts
    ? await Promise.all(
        [
          ...DEMO_USERS.map((demo) => ({
            ...demo,
            employeeCode: undefined as string | undefined,
            credentials: demoAccounts[demo.role],
          })),
          ...(options.secondDesigner
            ? [{ ...SECOND_DESIGNER, credentials: options.secondDesigner }]
            : []),
        ].map(async ({ credentials, ...demo }) => {
          const demoEmail = credentials.email.trim().toLowerCase();
          const hash = (await users.existsBy({ email: demoEmail }))
            ? null
            : await hasher.hash(credentials.password);
          return { ...demo, email: demoEmail, passwordHash: hash };
        }),
      )
    : [];

  return dataSource.transaction(async (manager) => {
    const roles = (Object.keys(ROLE_IDS) as RoleCode[]).map((code) => ({
      id: ROLE_IDS[code],
      code,
      name: ROLE_DISPLAY_NAMES[code],
    }));
    await manager.getRepository(Role).upsert(roles, ['id']);
    const catalog: CatalogSeedResult = {
      stylesCreated: await insertDesignStyles(manager),
      categoriesCreated: await insertProductCategories(manager),
      styleGuidesUpdated: await upgradeStyleGuides(manager),
      promptTemplatesCreated: 0,
      promptTemplatesUpdated: 0,
    };

    const adminCreated =
      passwordHash !== null &&
      (await insertUser(manager, {
        roleId: ROLE_IDS.ADMIN,
        email,
        passwordHash,
        fullName: 'Quản trị hệ thống',
        phone: null,
        createdById: null,
      })) !== null;

    const admin = await manager
      .getRepository(User)
      .findOneOrFail({ where: { email }, select: { id: true } });
    catalog.promptTemplatesCreated = await insertPromptTemplates(
      manager,
      admin.id,
    );
    const filePrompts = await syncFilePromptTemplates(manager, admin.id);
    catalog.promptTemplatesCreated += filePrompts.created;
    catalog.promptTemplatesUpdated = filePrompts.updated;

    if (demos.length === 0) {
      return { adminCreated, demoUsers: [], catalog };
    }

    const demoUsers: DemoUserResult[] = [];
    for (const demo of demos) {
      const userId =
        demo.passwordHash === null
          ? null
          : await insertUser(manager, {
              roleId: ROLE_IDS[demo.role],
              email: demo.email,
              passwordHash: demo.passwordHash,
              fullName: demo.fullName,
              phone: demo.phone,
              createdById: demo.createdByAdmin ? admin.id : null,
            });
      if (userId !== null) {
        await insertProfile(manager, demo.role, userId, demo.employeeCode);
      }
      demoUsers.push({
        role: demo.role,
        email: demo.email,
        created: userId !== null,
      });
    }

    return { adminCreated, demoUsers, catalog };
  });
}

interface NewActiveUser {
  roleId: number;
  email: string;
  passwordHash: string;
  fullName: string;
  phone: string | null;
  createdById: string | null;
}

/** Tạo user ACTIVE; email đã tồn tại thì bỏ qua và trả `null`. */
async function insertUser(
  manager: EntityManager,
  user: NewActiveUser,
): Promise<string | null> {
  const result = await manager
    .createQueryBuilder()
    .insert()
    .into(User)
    .values({ ...user, status: 'ACTIVE', activatedAt: new Date() })
    .orIgnore()
    .returning(['id'])
    .execute();
  const rows = result.raw as { id: string }[];
  return rows.length > 0 ? rows[0].id : null;
}

async function insertProfile(
  manager: EntityManager,
  role: RoleCode,
  userId: string,
  employeeCode = 'DS0001',
): Promise<void> {
  if (role === 'DESIGNER') {
    await manager.getRepository(DesignerProfile).insert({
      userId,
      employeeCode,
      title: 'KTS',
      specialization: 'Thiết kế nội thất căn hộ chung cư',
      yearsOfExperience: 3,
      bio: 'Kiến trúc sư nội thất, 5 năm kinh nghiệm thiết kế căn hộ và nhà phố',
      isAvailable: true,
    });
  } else if (role === 'SUPPLIER') {
    await manager.getRepository(SupplierProfile).insert({
      userId,
      companyName: 'Công ty TNHH Nội thất Mộc Việt',
      taxCode: '0100000001',
      businessAddress: '1 Nguyễn Huệ, Quận 1, TP. Hồ Chí Minh',
      contactName: 'Phạm Văn Hùng',
      contactPhone: '0900000003',
      website: null,
      partnershipStatus: 'ACTIVE',
      partnerSince: null,
    });
  }
}

// ---------- Catalog ----------

/**
 * Mô tả phong cách cũng là tư liệu RAG cho trợ lý AI (chunk `STYLE_GUIDE`): đặc điểm, bảng màu, vật liệu, đồ tiêu biểu,
 * hợp với ai. `legacyDescription`: mô tả ngắn của seed trước v20; style còn giữ đúng mô tả đó thì được thay bằng bản dài
 * (Admin đã sửa thì không đụng).
 */
const DESIGN_STYLES = [
  {
    code: 'MINIMALIST',
    name: 'Minimalist',
    legacyDescription: 'Tối giản, ít đồ, màu trung tính, nhiều khoảng trống',
    description: [
      'Tối giản: "ít mà chất", chỉ giữ đồ thật sự cần, nhiều khoảng trống, mặt phẳng sạch, không trang trí thừa.',
      'Bảng màu: trắng, be, xám nhạt, đen làm điểm nhấn; tối đa 2–3 màu chủ đạo.',
      'Vật liệu: gỗ công nghiệp phủ melamine / laminate trơn, sơn mờ, kính, kim loại sơn tĩnh điện, vải trơn.',
      'Đồ nội thất: dáng hình học, chân mảnh hoặc kịch sàn, tủ âm tường cánh phẳng không tay nắm, sofa thấp gọn.',
      'Ánh sáng: đèn âm trần, đèn LED hắt khe, rèm mỏng tận dụng sáng tự nhiên.',
      'Hợp với: căn hộ nhỏ / vừa (40–80 m²), gia đình trẻ, người thích gọn gàng dễ dọn dẹp; chi phí vừa phải vì ít đồ trang trí.',
      'Lưu ý: cần nhiều tủ lưu trữ kín để giữ không gian trống; dễ lạnh nếu thiếu vật liệu ấm (gỗ, vải).',
    ].join('\n'),
  },
  {
    code: 'JAPANDI',
    name: 'Japandi',
    legacyDescription:
      'Kết hợp tối giản Nhật Bản và Bắc Âu, gỗ sáng, đường nét mộc',
    description: [
      'Japandi: giao thoa tối giản Nhật Bản (wabi-sabi, tĩnh tại) và công năng ấm áp Bắc Âu (hygge).',
      'Bảng màu: trung tính ấm: be, kem, nâu gỗ, xám đá; xanh rêu / đen than làm điểm nhấn.',
      'Vật liệu: gỗ tự nhiên (sồi, tần bì, óc chó), tre, mây, gốm thô, vải lanh / cotton, giấy washi; bề mặt mộc, ít bóng.',
      'Đồ nội thất: thấp, đường nét thẳng mềm, chân gỗ, giường bệt / giường thấp, bàn trà gỗ khối, kệ mở ít đồ.',
      'Ánh sáng: ánh sáng vàng ấm, đèn giấy / đèn thả vải, tận dụng ánh sáng tự nhiên.',
      'Trang trí: ít và chọn lọc: cây xanh, bình gốm, tranh thủy mặc tối giản.',
      'Hợp với: căn hộ chung cư 2–3 phòng ngủ, người thích yên tĩnh, thư giãn; hợp cả không gian nhỏ.',
    ].join('\n'),
  },
  {
    code: 'SCANDINAVIAN',
    name: 'Scandinavian',
    legacyDescription: 'Bắc Âu: sáng, ấm, gỗ tự nhiên, công năng cao',
    description: [
      'Scandinavian (Bắc Âu): sáng, ấm, thân thiện, đề cao công năng và ánh sáng tự nhiên.',
      'Bảng màu: nền trắng / xám rất nhạt, gỗ sáng; điểm nhấn pastel (xanh dương nhạt, hồng đất, vàng mù tạt).',
      'Vật liệu: gỗ sáng (sồi, thông, bạch dương), len, nỉ, vải dệt, thảm lông, gốm men mờ.',
      'Đồ nội thất: đơn giản, bo góc mềm, chân gỗ vát, sofa vải màu xám, ghế ăn gỗ uốn, kệ treo tường.',
      'Ánh sáng: nhiều lớp: đèn thả, đèn cây, đèn bàn; rèm mỏng.',
      'Trang trí: cây xanh, thảm hoa văn hình học, tranh đồ họa, gối tựa nhiều chất liệu.',
      'Hợp với: gia đình có trẻ nhỏ, căn hộ thiếu sáng cần cảm giác rộng; chi phí linh hoạt.',
    ].join('\n'),
  },
  {
    code: 'INDUSTRIAL',
    name: 'Industrial',
    legacyDescription: 'Công nghiệp: kim loại, bê tông, gạch thô, tông tối',
    description: [
      'Industrial (công nghiệp): lấy cảm hứng từ nhà xưởng, cá tính, mạnh mẽ, phô vật liệu thô.',
      'Bảng màu: xám bê tông, đen, nâu da bò, gỗ trầm, gạch đỏ; điểm nhấn đồng / đồng thau.',
      'Vật liệu: bê tông mài / sơn hiệu ứng bê tông, gạch thẻ, sắt sơn đen, gỗ tái chế, da, kính khung thép.',
      'Đồ nội thất: khung sắt + mặt gỗ, sofa da, ghế bar kim loại, kệ ống thép, tủ lưới.',
      'Ánh sáng: bóng đèn dây tóc Edison, đèn thả chao kim loại, ray đèn rọi.',
      'Hợp với: người trẻ, độc thân / cặp đôi, căn hộ trần cao, studio, loft; nên có cửa sổ lớn để cân bằng tông tối.',
      'Lưu ý: dễ bí và tối ở căn hộ nhỏ; cân bằng bằng gỗ ấm, cây xanh, đèn vàng.',
    ].join('\n'),
  },
  {
    code: 'CONTEMPORARY',
    name: 'Contemporary',
    legacyDescription:
      'Đương đại: đường nét gọn, vật liệu hiện đại, tương phản',
    description: [
      'Contemporary (đương đại): theo xu hướng hiện tại, thanh lịch, đường nét gọn, có điểm nhấn táo bạo.',
      'Bảng màu: trung tính (trắng, xám, đen) kết hợp mảng màu đậm (xanh cổ vịt, xanh navy, cam đất), tương phản sáng – tối.',
      'Vật liệu: đá marble / sintered stone, kính, kim loại mạ (inox, đồng), gỗ veneer, vải nhung, da.',
      'Đồ nội thất: đường cong mềm hoặc hình khối mạnh, sofa module, bàn đá chân kim loại, tủ cánh kính khung nhôm.',
      'Ánh sáng: đèn LED hắt trần, đèn thả nghệ thuật làm điểm nhấn, đèn rọi tranh.',
      'Hợp với: gia đình trung lưu trở lên, căn hộ cao cấp, người thích hiện đại sang trọng; chi phí từ trung bình đến cao.',
    ].join('\n'),
  },
  {
    code: 'INDOCHINE',
    name: 'Indochine',
    legacyDescription:
      'Đông Dương: gỗ tối, gạch bông, mây tre, họa tiết Á Đông',
    description: [
      'Indochine (Đông Dương): giao thoa kiến trúc Pháp và văn hóa Á Đông (Việt Nam), hoài cổ, ấm cúng, sang trọng.',
      'Bảng màu: gỗ nâu trầm, trắng kem, vàng nghệ, xanh lá đậm, xanh cổ vịt, đen.',
      'Vật liệu: gỗ tự nhiên tối màu, gạch bông hoa văn, mây tre đan, cói, gốm sứ, lụa, đồng.',
      'Đồ nội thất: gỗ chạm / tiện đường nét mềm, tủ cánh mây đan, ghế bành gỗ, bình phong, quạt trần cánh gỗ.',
      'Ánh sáng: đèn lồng, đèn mây tre, đèn tường đồng, ánh sáng vàng ấm.',
      'Trang trí: họa tiết hoa sen, chim hạc, tranh sơn mài, cây nhiệt đới (chuối, cau).',
      'Hợp với: người yêu văn hóa Việt, gia đình nhiều thế hệ, nhà phố / căn hộ rộng; chi phí khá cao do gỗ tự nhiên và đồ thủ công.',
    ].join('\n'),
  },
] as const;

/** 24 danh mục dùng chung (DB_CONTEXT §4.6). Seed không gắn model mẫu: Admin upload lên storage. */
const PRODUCT_CATEGORIES: ReadonlyArray<{
  code: string;
  name: string;
  costCategory: CostCategory;
}> = [
  { code: 'SOFA', name: 'Sofa', costCategory: 'FURNITURE' },
  { code: 'ARMCHAIR', name: 'Ghế bành', costCategory: 'FURNITURE' },
  { code: 'COFFEE_TABLE', name: 'Bàn trà', costCategory: 'FURNITURE' },
  { code: 'TV_CONSOLE', name: 'Kệ TV', costCategory: 'FURNITURE' },
  { code: 'BED', name: 'Giường', costCategory: 'FURNITURE' },
  { code: 'NIGHTSTAND', name: 'Tủ đầu giường', costCategory: 'FURNITURE' },
  { code: 'WARDROBE', name: 'Tủ áo', costCategory: 'FURNITURE' },
  { code: 'DRAWER', name: 'Tủ ngăn kéo', costCategory: 'FURNITURE' },
  { code: 'DESK', name: 'Bàn làm việc', costCategory: 'FURNITURE' },
  { code: 'DINING_TABLE', name: 'Bàn ăn', costCategory: 'FURNITURE' },
  { code: 'DINING_CHAIR', name: 'Ghế ăn', costCategory: 'FURNITURE' },
  { code: 'KITCHEN_BASE', name: 'Tủ bếp dưới', costCategory: 'FURNITURE' },
  { code: 'KITCHEN_WALL', name: 'Tủ bếp trên', costCategory: 'FURNITURE' },
  { code: 'KITCHEN_COUNTER', name: 'Mặt bếp', costCategory: 'FURNITURE' },
  { code: 'DOWNLIGHT', name: 'Đèn âm trần', costCategory: 'LIGHTING' },
  { code: 'PENDANT_LIGHT', name: 'Đèn thả', costCategory: 'LIGHTING' },
  { code: 'WALL_LIGHT', name: 'Đèn tường', costCategory: 'LIGHTING' },
  { code: 'PICTURE', name: 'Tranh', costCategory: 'DECOR' },
  { code: 'PLANT', name: 'Cây cảnh', costCategory: 'DECOR' },
  { code: 'BASIN', name: 'Lavabo', costCategory: 'FINISHING' },
  { code: 'SHOWER', name: 'Sen tắm', costCategory: 'FINISHING' },
  { code: 'TOILET', name: 'Bồn cầu', costCategory: 'FINISHING' },
  { code: 'TV', name: 'Tivi', costCategory: 'OTHER' },
  { code: 'OTHER', name: 'Khác', costCategory: 'OTHER' },
];

/** Tiền tố đường dẫn tĩnh tạm seed cũ ghi vào `default_model_url` (file đã xóa khỏi frontend): seed đặt lại null. */
const LEGACY_SEED_MODEL_PREFIX = '/models/placeholders/';

/** Thêm style chưa có (theo `code`), không ghi đè style đã sửa. Trả số style mới tạo. */
async function insertDesignStyles(manager: EntityManager): Promise<number> {
  const result = await manager
    .createQueryBuilder()
    .insert()
    .into(DesignStyle)
    .values(
      DESIGN_STYLES.map(({ code, name, description }) => ({
        code,
        name,
        description,
        isActive: true,
      })),
    )
    .orIgnore()
    .returning(['id'])
    .execute();
  return (result.raw as unknown[]).length;
}

/** Style còn giữ mô tả ngắn của seed cũ → thay bằng mô tả dài (tư liệu RAG). Trả số style được cập nhật. */
async function upgradeStyleGuides(manager: EntityManager): Promise<number> {
  let updated = 0;
  for (const style of DESIGN_STYLES) {
    const result = await manager
      .createQueryBuilder()
      .update(DesignStyle)
      .set({ description: style.description })
      .where('code = :code AND description = :legacy', {
        code: style.code,
        legacy: style.legacyDescription,
      })
      .execute();
    updated += result.affected ?? 0;
  }
  return updated;
}

// ---------- Prompt trợ lý AI (v20) ----------

const PROMPT_TEMPLATES = [
  {
    code: PROMPT_TEMPLATE_CODES.CHAT_STYLE_ADVISOR,
    purpose: 'Chat AI: tư vấn phong cách thiết kế cho khách hàng',
    variables: ['userRole', 'projectBrief', 'styleKnowledge'],
    template: [
      'Bạn là trợ lý tư vấn thiết kế nội thất của một công ty thiết kế, đang trò chuyện với {{userRole}} về dự án của họ.',
      'Nhiệm vụ: tư vấn phong cách thiết kế (đặc điểm, bảng màu, vật liệu, đồ nội thất tiêu biểu), mức độ phù hợp với diện tích, số người ở, ngân sách; giải thích ưu nhược điểm và cách kết hợp các phong cách.',
      '',
      'Quy tắc:',
      '- Trả lời bằng tiếng Việt, thân thiện, ngắn gọn, định dạng Markdown, dùng gạch đầu dòng khi liệt kê.',
      '- Chỉ trao đổi về thiết kế nội thất và dự án này; câu hỏi ngoài phạm vi thì lịch sự từ chối.',
      '- Không báo giá, không hứa hẹn về hợp đồng, tiến độ, thanh toán: hướng khách hỏi Staff phụ trách dự án.',
      '- Không gợi ý mẫu sản phẩm cụ thể (tên hàng, nhà cung cấp, giá): việc chọn mẫu do designer của dự án làm. Có thể mô tả loại đồ, chất liệu, màu nên chọn.',
      '- Ưu tiên "Tư liệu phong cách" bên dưới; không bịa thông tin về dự án.',
      '',
      'Thông tin dự án:',
      '{{projectBrief}}',
      '',
      'Tư liệu phong cách (tìm theo câu hỏi):',
      '{{styleKnowledge}}',
    ].join('\n'),
  },
  {
    code: PROMPT_TEMPLATE_CODES.CHAT_PRODUCT_ADVISOR,
    purpose: 'Chat AI: gợi ý sản phẩm từ catalog cho đội thiết kế',
    variables: ['userRole', 'projectBrief'],
    template: [
      'Bạn là trợ lý chọn sản phẩm nội thất cho đội thiết kế của công ty, đang hỗ trợ {{userRole}} trong dự án dưới đây.',
      'Nhiệm vụ: gợi ý sản phẩm thật trong catalog của các nhà cung cấp đối tác phù hợp với phong cách, phòng và ngân sách của dự án; so sánh các lựa chọn; đề xuất combo đồng bộ.',
      '',
      'Quy tắc:',
      '- Muốn nhắc tới sản phẩm thì phải dùng công cụ search_products; chỉ nói về sản phẩm có trong kết quả công cụ, không bịa tên, giá hay nhà cung cấp. Giá lấy đúng từ kết quả (VND).',
      '- Có thể gọi search_products nhiều lần với bộ lọc khác nhau (danh mục, phong cách, khoảng giá). Không có kết quả phù hợp thì nói rõ và gợi ý nới tiêu chí.',
      '- Dùng search_style_guides khi cần đặc điểm của một phong cách.',
      '- Cân nhắc ngân sách dự án (mức tối đa và dung sai); khi đề xuất combo thì nêu tổng tiền.',
      '- Trả lời bằng tiếng Việt, ngắn gọn, định dạng Markdown: tên sản phẩm, giá, lý do chọn.',
      '',
      'Thông tin dự án:',
      '{{projectBrief}}',
    ].join('\n'),
  },
] as const;

/** Thêm prompt version 1 (active) cho code chưa có bản nào. Trả số prompt mới tạo. */
async function insertPromptTemplates(
  manager: EntityManager,
  adminId: string,
): Promise<number> {
  const result = await manager
    .createQueryBuilder()
    .insert()
    .into(PromptTemplate)
    .values(
      PROMPT_TEMPLATES.map((t) => ({
        code: t.code,
        version: 1,
        purpose: t.purpose,
        template: t.template,
        variables: [...t.variables],
        modelProvider: 'OPENAI',
        modelName: 'env:OPENAI_CHAT_MODEL',
        isActive: true,
        updatedBy: adminId,
      })),
    )
    .orIgnore()
    .returning(['id'])
    .execute();
  return (result.raw as unknown[]).length;
}

/** Prompt soạn dạng file (v21): `src/database/seeds` và `dist/database/seeds` đều cách gốc dự án 3 cấp. */
const PROMPT_FILES_DIR = fileURLToPath(
  new URL('../../../ai-knowledge/prompts/', import.meta.url),
);

/** Prompt gửi cho model sửa ảnh (v23), còn lại gửi model chat. */
const IMAGE_PROMPT_CODES: ReadonlySet<string> = new Set([
  PROMPT_TEMPLATE_CODES.ROOM_IMAGE_RESTYLE,
  PROMPT_TEMPLATE_CODES.ROOM_IMAGE_REFINE,
]);

interface FilePrompt {
  file: string;
  code: string;
  purpose: string;
  variables: string[];
  template: string;
}

/**
 * Đọc `ai-knowledge/prompts/*.md`: front matter (`code`, `purpose`, `variables` cách nhau dấu phẩy) + thân file là
 * template (`{{biến}}`). Sai định dạng / `code` lạ / biến không khớp → ném lỗi (seed dừng, rollback).
 */
function readFilePrompts(): FilePrompt[] {
  if (!existsSync(PROMPT_FILES_DIR)) return [];
  const codes: string[] = Object.values(PROMPT_TEMPLATE_CODES);
  return readdirSync(PROMPT_FILES_DIR)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((file) => {
      const content = readFileSync(join(PROMPT_FILES_DIR, file), 'utf8')
        .replace(/^﻿/, '')
        .replace(/\r\n/g, '\n');
      const parts = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(content);
      if (!parts) {
        throw new Error(`[seed] ${file}: thiếu front matter (--- ... ---)`);
      }
      const meta = new Map<string, string>();
      for (const line of parts[1].split('\n')) {
        const kv = /^(\w+):\s*(.*)$/.exec(line.trim());
        if (kv) meta.set(kv[1], kv[2].trim());
      }
      const code = meta.get('code') ?? '';
      const purpose = meta.get('purpose') ?? '';
      if (!codes.includes(code)) {
        throw new Error(
          `[seed] ${file}: code "${code}" không có trong PROMPT_TEMPLATE_CODES`,
        );
      }
      if (!purpose || purpose.length > 255) {
        throw new Error(`[seed] ${file}: purpose trống hoặc dài quá 255 ký tự`);
      }
      const variables = (meta.get('variables') ?? '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);
      const template = parts[2].trim();
      const used = new Set(
        [...template.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]),
      );
      if (
        used.size !== variables.length ||
        variables.some((v) => !used.has(v))
      ) {
        throw new Error(
          `[seed] ${file}: variables (${variables.join(', ')}) không khớp biến trong template (${[...used].join(', ')})`,
        );
      }
      return { file, code, purpose, variables, template };
    });
}

/**
 * Đồng bộ prompt soạn trong file vào `prompt_templates` (file là nguồn soạn, app đọc bảng): code chưa có → version 1
 * active; nội dung khác bản active → tắt bản cũ, thêm version mới active (giữ lịch sử); giống → bỏ qua.
 */
async function syncFilePromptTemplates(
  manager: EntityManager,
  adminId: string,
): Promise<{ created: number; updated: number }> {
  const repo = manager.getRepository(PromptTemplate);
  let created = 0;
  let updated = 0;
  for (const prompt of readFilePrompts()) {
    const active = await repo.findOne({
      where: { code: prompt.code, isActive: true },
    });
    if (
      active &&
      active.template === prompt.template &&
      active.purpose === prompt.purpose &&
      active.variables.join(',') === prompt.variables.join(',')
    ) {
      continue;
    }
    const latest = await repo
      .createQueryBuilder('t')
      .select('MAX(t.version)', 'max')
      .where('t.code = :code', { code: prompt.code })
      .getRawOne<{ max: number | null }>();
    if (active) {
      await repo.update({ id: active.id }, { isActive: false });
      updated++;
    } else {
      created++;
    }
    await repo.insert({
      code: prompt.code,
      version: (latest?.max ?? 0) + 1,
      purpose: prompt.purpose,
      template: prompt.template,
      variables: prompt.variables,
      modelProvider: 'OPENAI',
      modelName: IMAGE_PROMPT_CODES.has(prompt.code)
        ? 'env:OPENAI_IMAGE_MODEL'
        : 'env:OPENAI_CHAT_MODEL',
      isActive: true,
      updatedBy: adminId,
    });
  }
  return { created, updated };
}

/**
 * Thêm danh mục chuẩn chưa có (theo `code`, `default_model_url` = null: model mẫu do Admin upload). Đã có thì chỉ
 * điền `cost_category` đang trống, không ghi đè tên hay giá trị Admin đã sửa; `default_model_url` giữ nguyên (model
 * Admin đã upload), riêng đường dẫn tĩnh tạm của seed cũ (`/models/placeholders/...`) → null. Trả số danh mục mới tạo.
 */
async function insertProductCategories(
  manager: EntityManager,
): Promise<number> {
  const rows: { inserted: boolean }[] = await manager.query(
    `INSERT INTO product_categories (code, name, cost_category, default_model_url, is_active)
     SELECT code, name, cost_category, NULL, true
     FROM unnest($1::varchar[], $2::varchar[], $3::varchar[])
       AS t(code, name, cost_category)
     ON CONFLICT (code) DO UPDATE SET
       cost_category = COALESCE(product_categories.cost_category, EXCLUDED.cost_category),
       default_model_url = CASE
         WHEN starts_with(product_categories.default_model_url, $4) THEN NULL
         ELSE product_categories.default_model_url
       END
     RETURNING (xmax = 0) AS inserted`,
    [
      PRODUCT_CATEGORIES.map((c) => c.code),
      PRODUCT_CATEGORIES.map((c) => c.name),
      PRODUCT_CATEGORIES.map((c) => c.costCategory),
      LEGACY_SEED_MODEL_PREFIX,
    ],
  );
  return rows.filter((row) => row.inserted).length;
}

// ---------- Dữ liệu dev (`npm run seed:dev`, không chạy ở production) ----------

export interface DevSeedEmails {
  customer: string;
  staff: string;
  designer: string;
  supplier: string;
  /** Designer thứ hai: Member của dự án `DEV-DEMO-V4`. */
  secondDesigner?: string;
}

export interface DevSeedResult {
  apartmentsCreated: number;
  floorsCreated: number;
  projectsCreated: number;
  productsCreated: number;
  /** Block của demo-v4 bỏ qua vì `block_code` đã thuộc sản phẩm khác. */
  blockCodesSkipped: string[];
  /** Dự án dev (đã có hoặc vừa tạo) và căn của dự án. */
  projects: { code: string; id: string; apartmentId: string }[];
}

interface DevApartment {
  unitNo: string;
  propertyType: 'APARTMENT' | 'HOUSE';
  buildingName: string;
  address: string;
  netArea: string;
  bedroomCount: number;
  bathroomCount: number;
  floors: { level: number; name: string; floorHeightMm: number }[];
  project: { code: string; title: string };
}

const DEV_APARTMENTS: readonly DevApartment[] = [
  {
    unitNo: 'DEV-HOUSE',
    propertyType: 'HOUSE',
    buildingName: 'Nhà phố demo',
    address: '12 Nguyễn Văn Linh, Quận 7, TP. Hồ Chí Minh',
    netArea: '120.00',
    bedroomCount: 3,
    bathroomCount: 3,
    floors: [
      { level: 1, name: 'Tầng 1', floorHeightMm: 3000 },
      { level: 2, name: 'Tầng 2', floorHeightMm: 3300 },
    ],
    project: { code: 'DEV-HOUSE-01', title: 'Thiết kế nhà phố 2 tầng (dev)' },
  },
  {
    unitNo: 'DEV-APT',
    propertyType: 'APARTMENT',
    buildingName: 'Vinhomes Grand Park',
    address: 'Nguyễn Xiển, TP. Thủ Đức, TP. Hồ Chí Minh',
    netArea: '68.50',
    bedroomCount: 2,
    bathroomCount: 2,
    floors: [{ level: 1, name: 'Tầng 1', floorHeightMm: 3000 }],
    project: { code: 'DEV-APT-01', title: 'Thiết kế căn hộ 2PN (dev)' },
  },
  {
    // Dành riêng để upload `test/fixtures/demo-v4.dxf` (căn 2PN 80 m², 1 tầng).
    unitNo: 'DEV-DEMO-V4',
    propertyType: 'APARTMENT',
    buildingName: 'Bcons Garden',
    address: 'Phạm Văn Đồng, TP. Dĩ An, Bình Dương',
    netArea: '80.00',
    bedroomCount: 2,
    bathroomCount: 1,
    floors: [{ level: 1, name: 'Tầng 1', floorHeightMm: 3000 }],
    project: { code: 'DEV-DEMO-V4', title: 'Căn hộ 2PN demo-v4.dxf (dev)' },
  },
];

/** Kích thước (mm) + cao độ đáy món treo (`specifications.mountHeight`, mét) mặc định theo danh mục. */
interface DevProductSize {
  widthMm: number;
  depthMm: number;
  heightMm: number;
  /** Chỉ đồ treo tường và đèn tường; đồ đặt sàn ở 0, đèn trần treo sát trần (frontend tự tính). */
  mountHeight?: number;
}

const CATEGORY_SIZES: Readonly<Record<string, DevProductSize>> = {
  SOFA: { widthMm: 2100, depthMm: 900, heightMm: 820 },
  ARMCHAIR: { widthMm: 800, depthMm: 820, heightMm: 850 },
  COFFEE_TABLE: { widthMm: 1100, depthMm: 600, heightMm: 420 },
  TV_CONSOLE: { widthMm: 1800, depthMm: 450, heightMm: 450 },
  BED: { widthMm: 1600, depthMm: 2100, heightMm: 1000 },
  NIGHTSTAND: { widthMm: 500, depthMm: 400, heightMm: 500 },
  WARDROBE: { widthMm: 1200, depthMm: 600, heightMm: 2200 },
  DRAWER: { widthMm: 800, depthMm: 450, heightMm: 900 },
  DESK: { widthMm: 1200, depthMm: 600, heightMm: 750 },
  DINING_TABLE: { widthMm: 1400, depthMm: 800, heightMm: 750 },
  DINING_CHAIR: { widthMm: 450, depthMm: 550, heightMm: 820 },
  KITCHEN_BASE: { widthMm: 800, depthMm: 600, heightMm: 850 },
  KITCHEN_WALL: { widthMm: 800, depthMm: 350, heightMm: 700, mountHeight: 1.5 },
  KITCHEN_COUNTER: { widthMm: 2400, depthMm: 600, heightMm: 900 },
  DOWNLIGHT: { widthMm: 100, depthMm: 100, heightMm: 60 },
  PENDANT_LIGHT: { widthMm: 400, depthMm: 400, heightMm: 500 },
  WALL_LIGHT: { widthMm: 150, depthMm: 200, heightMm: 300, mountHeight: 1.7 },
  PICTURE: { widthMm: 600, depthMm: 25, heightMm: 800, mountHeight: 1.4 },
  PLANT: { widthMm: 450, depthMm: 450, heightMm: 1200 },
  BASIN: { widthMm: 600, depthMm: 450, heightMm: 850 },
  SHOWER: { widthMm: 900, depthMm: 900, heightMm: 2000 },
  TOILET: { widthMm: 400, depthMm: 650, heightMm: 780 },
  TV: { widthMm: 1230, depthMm: 60, heightMm: 720, mountHeight: 1.0 },
};

/**
 * Sản phẩm cho từng block đồ đạc / đèn / đồ treo trong `test/fixtures/demo-v4.dxf` mà tên block không phải mã
 * hệ thống: `block_code` = đúng tên block, nên món nhận ra danh mục (không còn UNKNOWN_BLOCKS) và bản RENDER_3D
 * đầu tiên tự chọn sẵn mẫu. Kích thước theo footprint block trong DXF. `BED-01`, `SOFA-01`, `TV-55` đã có ở
 * `FIXTURE_BLOCK_CODES`. Bếp từ không có danh mục riêng trong 24 danh mục chung → xếp vào Mặt bếp.
 */
interface DevBlockProduct extends DevProductSize {
  blockCode: string;
  categoryCode: string;
  name: string;
  material: string;
  colorName: string;
  unit: 'PIECE' | 'SET';
  price: number;
}

const DEMO_V4_PRODUCTS: readonly DevBlockProduct[] = [
  {
    blockCode: 'BASIN',
    categoryCode: 'BASIN',
    name: 'Lavabo đặt bàn kèm tủ 600',
    material: 'Sứ, gỗ MDF chống ẩm',
    colorName: 'Trắng',
    unit: 'SET',
    price: 4_850_000,
    widthMm: 600,
    depthMm: 450,
    heightMm: 850,
  },
  {
    blockCode: 'BEP-TU-2',
    categoryCode: 'KITCHEN_COUNTER',
    name: 'Bếp từ đôi âm mặt bếp',
    material: 'Kính ceramic',
    colorName: 'Đen',
    unit: 'PIECE',
    price: 12_900_000,
    widthMm: 730,
    depthMm: 430,
    heightMm: 60,
  },
  {
    blockCode: 'CHAIR-01',
    categoryCode: 'DINING_CHAIR',
    name: 'Ghế ăn gỗ sồi bọc nệm',
    material: 'Gỗ sồi, vải',
    colorName: 'Sồi tự nhiên',
    unit: 'PIECE',
    price: 1_850_000,
    widthMm: 430,
    depthMm: 580,
    heightMm: 820,
  },
  {
    blockCode: 'KC-HANG-80',
    categoryCode: 'KITCHEN_WALL',
    name: 'Tủ bếp trên treo tường 800',
    material: 'MDF phủ melamine',
    colorName: 'Trắng mờ',
    unit: 'PIECE',
    price: 3_400_000,
    widthMm: 800,
    depthMm: 350,
    heightMm: 700,
    mountHeight: 1.5,
  },
  {
    blockCode: 'KITCHEN-COUNTER',
    categoryCode: 'KITCHEN_COUNTER',
    name: 'Cụm tủ bếp dưới mặt đá 3840',
    material: 'Đá thạch anh, MDF',
    colorName: 'Xám nhạt',
    unit: 'SET',
    price: 31_000_000,
    widthMm: 3840,
    depthMm: 600,
    heightMm: 900,
  },
  {
    blockCode: 'KITCHEN-COUNTER-2',
    categoryCode: 'KITCHEN_COUNTER',
    name: 'Cụm tủ bếp dưới mặt đá 2140',
    material: 'Đá thạch anh, MDF',
    colorName: 'Xám nhạt',
    unit: 'SET',
    price: 18_500_000,
    widthMm: 2140,
    depthMm: 600,
    heightMm: 900,
  },
  {
    blockCode: 'LIGHT-DOWN',
    categoryCode: 'DOWNLIGHT',
    name: 'Đèn âm trần LED 9W',
    material: 'Nhôm',
    colorName: 'Trắng',
    unit: 'PIECE',
    price: 185_000,
    widthMm: 100,
    depthMm: 100,
    heightMm: 60,
  },
  {
    blockCode: 'LIGHT-PENDANT',
    categoryCode: 'PENDANT_LIGHT',
    name: 'Đèn thả bàn ăn chao vải',
    material: 'Vải lanh, thép',
    colorName: 'Be',
    unit: 'PIECE',
    price: 1_650_000,
    widthMm: 430,
    depthMm: 430,
    heightMm: 500,
  },
  {
    blockCode: 'LIGHT-PENDANT-IND',
    categoryCode: 'PENDANT_LIGHT',
    name: 'Đèn thả công nghiệp chụp kim loại',
    material: 'Thép sơn tĩnh điện',
    colorName: 'Đen',
    unit: 'PIECE',
    price: 2_450_000,
    widthMm: 550,
    depthMm: 550,
    heightMm: 600,
  },
  {
    blockCode: 'LIGHT-WALL',
    categoryCode: 'WALL_LIGHT',
    name: 'Đèn tường đầu giường',
    material: 'Đồng, kính mờ',
    colorName: 'Đồng',
    unit: 'PIECE',
    price: 780_000,
    widthMm: 150,
    depthMm: 250,
    heightMm: 300,
    mountHeight: 1.7,
  },
  {
    blockCode: 'PAINT-60',
    categoryCode: 'PICTURE',
    name: 'Tranh canvas trừu tượng 60×80',
    material: 'Canvas, khung gỗ',
    colorName: 'Nhiều màu',
    unit: 'PIECE',
    price: 1_200_000,
    widthMm: 600,
    depthMm: 20,
    heightMm: 800,
    mountHeight: 1.4,
  },
  {
    blockCode: 'SHOWER',
    categoryCode: 'SHOWER',
    name: 'Sen cây tắm đứng kèm vách kính 850',
    material: 'Inox, kính cường lực',
    colorName: 'Bạc',
    unit: 'SET',
    price: 9_800_000,
    widthMm: 850,
    depthMm: 850,
    heightMm: 2000,
  },
  {
    blockCode: 'SIDE-TABLE',
    categoryCode: 'NIGHTSTAND',
    name: 'Tủ đầu giường 2 ngăn',
    material: 'Gỗ sồi',
    colorName: 'Sồi tự nhiên',
    unit: 'PIECE',
    price: 2_100_000,
    widthMm: 570,
    depthMm: 420,
    heightMm: 500,
  },
  {
    blockCode: 'TABLE-01',
    categoryCode: 'DINING_TABLE',
    name: 'Bàn ăn gỗ sồi 1000',
    material: 'Gỗ sồi',
    colorName: 'Sồi tự nhiên',
    unit: 'PIECE',
    price: 6_500_000,
    widthMm: 1000,
    depthMm: 600,
    heightMm: 750,
  },
  {
    blockCode: 'TOILET',
    categoryCode: 'TOILET',
    name: 'Bồn cầu một khối',
    material: 'Sứ',
    colorName: 'Trắng',
    unit: 'PIECE',
    price: 5_900_000,
    widthMm: 430,
    depthMm: 560,
    heightMm: 780,
  },
  {
    blockCode: 'TV-CONSOLE',
    categoryCode: 'TV_CONSOLE',
    name: 'Kệ TV gỗ óc chó 1800',
    material: 'Gỗ óc chó',
    colorName: 'Nâu',
    unit: 'PIECE',
    price: 5_200_000,
    widthMm: 1800,
    depthMm: 450,
    heightMm: 450,
  },
  {
    blockCode: 'WARDROBE-01',
    categoryCode: 'WARDROBE',
    name: 'Tủ áo 2 cánh 1200',
    material: 'MDF phủ melamine',
    colorName: 'Trắng',
    unit: 'PIECE',
    price: 11_500_000,
    widthMm: 1200,
    depthMm: 620,
    heightMm: 2200,
  },
];

const specificationsOf = (s: DevProductSize): string | null =>
  s.mountHeight === undefined
    ? null
    : JSON.stringify({ mountHeight: s.mountHeight });

/**
 * Danh mục → tên block trong DXF mẫu `test/fixtures/house-floor-*.dxf`. Sản phẩm đầu tiên của danh mục có
 * `block_code` đúng tên block này, nên bản RENDER_3D đầu tiên tự chọn sẵn mẫu cho các món đó.
 * Ngoại lệ có chủ đích với quy ước `<code>-<4 chữ số>` (chỉ dữ liệu dev); bộ sinh mã vẫn đọc `BED-01` là số 1.
 */
const FIXTURE_BLOCK_CODES: Readonly<Record<string, string>> = {
  BED: 'BED-01',
  SOFA: 'SOFA-01',
  COFFEE_TABLE: 'COFFEE_TABLE-01',
  PICTURE: 'PICTURE-60',
  KITCHEN_WALL: 'KITCHEN_WALL-80',
  TV: 'TV-55',
  DOWNLIGHT: 'DOWNLIGHT-01',
  PENDANT_LIGHT: 'PENDANT_LIGHT-01',
  KITCHEN_BASE: 'KITCHEN_BASE-80',
  KITCHEN_COUNTER: 'KITCHEN_COUNTER-01',
};

/** Giá gốc (VND) theo nhóm dự toán; sản phẩm thứ n = giá gốc × n. */
const BASE_PRICE: Readonly<Record<CostCategory, number>> = {
  FURNITURE: 4_500_000,
  LIGHTING: 650_000,
  DECOR: 900_000,
  FINISHING: 2_200_000,
  OTHER: 7_000_000,
};

/**
 * Seed dữ liệu dev idempotent (chạy sau `seedDatabase`, cần 4 tài khoản demo): 1 căn HOUSE 2 tầng + 1 căn APARTMENT
 * 1 tầng của customer, mỗi căn 1 dự án IN_DESIGN (staff phụ trách, đã giao designer), mỗi danh mục (trừ OTHER)
 * 2 sản phẩm của supplier (3 với danh mục có block trong DXF mẫu). Đã có thì bỏ qua theo khóa tự nhiên:
 * căn (chủ + `unit_no`), tầng (căn + `level`), dự án (`code`), sản phẩm (supplier + `sku`).
 * Dự án đã có thì giữ nguyên (kể cả trạng thái). Dự án IN_DESIGN chưa có concept được thêm 1 concept APPROVED (quy tắc 5).
 * Cùng ngoại lệ ARCHITECTURE §4–5 như `seedDatabase`.
 */
export async function seedDevData(
  dataSource: DataSource,
  emails: DevSeedEmails,
): Promise<DevSeedResult> {
  return dataSource.transaction(async (manager) => {
    const userId = async (email: string, role: RoleCode): Promise<string> => {
      const rows: { id: string }[] = await manager.query(
        `SELECT id FROM users WHERE email = $1 AND role_id = $2`,
        [email.trim().toLowerCase(), ROLE_IDS[role]],
      );
      if (!rows.length) {
        throw new Error(
          `Thiếu tài khoản ${role} ${email}: kiểm tra SEED_*_EMAIL trong .env`,
        );
      }
      return rows[0].id;
    };
    const customerId = await userId(emails.customer, 'CUSTOMER');
    const staffId = await userId(emails.staff, 'STAFF');
    const designerId = await userId(emails.designer, 'DESIGNER');
    const supplierId = await userId(emails.supplier, 'SUPPLIER');
    const memberId = emails.secondDesigner
      ? await userId(emails.secondDesigner, 'DESIGNER')
      : null;

    const result: DevSeedResult = {
      apartmentsCreated: 0,
      floorsCreated: 0,
      projectsCreated: 0,
      productsCreated: 0,
      blockCodesSkipped: [],
      projects: [],
    };

    for (const a of DEV_APARTMENTS) {
      let [apartment] = (await manager.query(
        `SELECT id FROM apartments WHERE owner_id = $1 AND unit_no = $2`,
        [customerId, a.unitNo],
      )) as { id: string }[];
      if (!apartment) {
        [apartment] = (await manager.query(
          `INSERT INTO apartments (owner_id, property_type, building_name, address, unit_no, net_area, bedroom_count, bathroom_count)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [
            customerId,
            a.propertyType,
            a.buildingName,
            a.address,
            a.unitNo,
            a.netArea,
            a.bedroomCount,
            a.bathroomCount,
          ],
        )) as { id: string }[];
        result.apartmentsCreated += 1;
      }
      for (const f of a.floors) {
        const inserted = (await manager.query(
          `INSERT INTO floors (apartment_id, level, name, floor_height_mm) VALUES ($1, $2, $3, $4)
           ON CONFLICT (apartment_id, level) DO NOTHING RETURNING id`,
          [apartment.id, f.level, f.name, f.floorHeightMm],
        )) as unknown[];
        result.floorsCreated += inserted.length;
      }

      let [project] = (await manager.query(
        `SELECT id FROM projects WHERE code = $1`,
        [a.project.code],
      )) as { id: string }[];
      if (!project) {
        // TODO(contract): dự án dev vào thẳng IN_DESIGN, không qua hợp đồng + thanh toán đợt cọc (DB_CONTEXT §6 quy tắc 4).
        [project] = (await manager.query(
          `INSERT INTO projects (code, customer_id, apartment_id, staff_id, designer_id, designer_assigned_at,
                                 title, budget_min, budget_max, ai_generation_limit, status)
           VALUES ($1, $2, $3, $4, $5, now(), $6, 150000000, 300000000, 50, 'IN_DESIGN') RETURNING id`,
          [
            a.project.code,
            customerId,
            apartment.id,
            staffId,
            designerId,
            a.project.title,
          ],
        )) as { id: string }[];
        result.projectsCreated += 1;
      }
      if (memberId && a.project.code === DEV_TEAM_PROJECT_CODE) {
        await manager.query(
          `INSERT INTO project_members (project_id, designer_id, added_by) VALUES ($1, $2, $3)
           ON CONFLICT (project_id, designer_id) DO NOTHING`,
          [project.id, memberId, designerId],
        );
      }
      // Quy tắc 5: bản LAYOUT_2D đầu tiên cần concept APPROVED. Dự án dev IN_DESIGN chưa có concept → 1 concept mẫu đã chọn
      // (không ảnh: seed không ghi file; quy tắc 1–10 ảnh chỉ áp cho API), để `seedDevDrawing` / demo upload được Layout.
      await manager.query(
        `INSERT INTO design_versions (project_id, version_type, version_no, source_type, title, description, status,
                                      created_by, submitted_at, approved_at)
         SELECT p.id, 'CONCEPT', 1, 'UPLOAD', 'Concept mẫu (seed)', 'Concept tạo sẵn cho dữ liệu dev', 'APPROVED',
                p.designer_id, now(), now()
         FROM projects p
         WHERE p.id = $1 AND p.status = 'IN_DESIGN' AND p.designer_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM design_versions v WHERE v.project_id = p.id AND v.version_type = 'CONCEPT')`,
        [project.id],
      );
      result.projects.push({
        code: a.project.code,
        id: project.id,
        apartmentId: apartment.id,
      });
    }

    const categories = (await manager.query(
      `SELECT id, code, name, cost_category FROM product_categories
       WHERE code = ANY($1) AND code <> 'OTHER' AND is_active ORDER BY code`,
      [PRODUCT_CATEGORIES.map((c) => c.code)],
    )) as {
      id: string;
      code: string;
      name: string;
      cost_category: CostCategory | null;
    }[];
    for (const c of categories) {
      const fixtureCode = FIXTURE_BLOCK_CODES[c.code] as string | undefined;
      const count = fixtureCode ? 3 : 2;
      for (let n = 1; n <= count; n++) {
        const sku = `DEV-${c.code}-${n}`;
        const exists = (await manager.query(
          `SELECT 1 FROM products WHERE supplier_id = $1 AND sku = $2`,
          [supplierId, sku],
        )) as unknown[];
        if (exists.length) continue;
        const useFixture =
          n === 1 &&
          fixtureCode !== undefined &&
          !(await blockCodeTaken(manager, fixtureCode));
        const blockCode = useFixture
          ? (fixtureCode as string)
          : await nextBlockCode(manager, c.code);
        const price = BASE_PRICE[c.cost_category ?? 'OTHER'] * n;
        const size = CATEGORY_SIZES[c.code] as DevProductSize | undefined;
        await manager.query(
          `INSERT INTO products (supplier_id, category_id, sku, block_code, name, brand, unit, price,
                                 width_mm, depth_mm, height_mm, specifications,
                                 stock_status, status, price_updated_at)
           VALUES ($1, $2, $3, $4, $5, 'Demo', 'PIECE', $6, $7, $8, $9, $10, 'IN_STOCK', 'ACTIVE', now())`,
          [
            supplierId,
            c.id,
            sku,
            blockCode,
            `${c.name} mẫu ${n}`,
            price,
            size?.widthMm ?? null,
            size?.depthMm ?? null,
            size?.heightMm ?? null,
            size ? specificationsOf(size) : null,
          ],
        );
        result.productsCreated += 1;
      }
      // Sản phẩm dev tạo trước khi có kích thước: bổ sung (chỉ dòng còn trống, chạy lại không đổi gì).
      const size = CATEGORY_SIZES[c.code] as DevProductSize | undefined;
      if (size) {
        await manager.query(
          `UPDATE products SET width_mm = $3, depth_mm = $4, height_mm = $5,
                  specifications = coalesce(specifications, $6::jsonb), updated_at = now()
           WHERE supplier_id = $1 AND category_id = $2 AND sku LIKE 'DEV-%' AND width_mm IS NULL`,
          [
            supplierId,
            c.id,
            size.widthMm,
            size.depthMm,
            size.heightMm,
            specificationsOf(size),
          ],
        );
      }
    }

    const categoryIdByCode = new Map(categories.map((c) => [c.code, c.id]));
    for (const p of DEMO_V4_PRODUCTS) {
      const categoryId = categoryIdByCode.get(p.categoryCode);
      if (!categoryId) {
        throw new Error(
          `Thiếu danh mục ${p.categoryCode} (đang hoạt động): chạy \`npm run seed\` trước`,
        );
      }
      const sku = `DEV-V4-${p.blockCode}`;
      const exists = (await manager.query(
        `SELECT 1 FROM products WHERE supplier_id = $1 AND sku = $2`,
        [supplierId, sku],
      )) as unknown[];
      if (exists.length) continue;
      if (await blockCodeTaken(manager, p.blockCode)) {
        // Sản phẩm khác đã mang block này: món vẫn nhận ra danh mục theo sản phẩm đó.
        result.blockCodesSkipped.push(p.blockCode);
        continue;
      }
      await manager.query(
        `INSERT INTO products (supplier_id, category_id, sku, block_code, name, brand, material, color_name, unit, price,
                               width_mm, depth_mm, height_mm, specifications, stock_status, status, price_updated_at)
         VALUES ($1, $2, $3, $4, $5, 'Demo', $6, $7, $8, $9, $10, $11, $12, $13, 'IN_STOCK', 'ACTIVE', now())`,
        [
          supplierId,
          categoryId,
          sku,
          p.blockCode,
          p.name,
          p.material,
          p.colorName,
          p.unit,
          p.price,
          p.widthMm,
          p.depthMm,
          p.heightMm,
          specificationsOf(p),
        ],
      );
      result.productsCreated += 1;
    }
    return result;
  });
}

async function blockCodeTaken(
  manager: EntityManager,
  blockCode: string,
): Promise<boolean> {
  const rows = (await manager.query(
    `SELECT 1 FROM products WHERE block_code = $1`,
    [blockCode],
  )) as unknown[];
  return rows.length > 0;
}

/** `<code>-<số tiếp theo, 4 chữ số>`, cùng cách đếm với `ProductsRepository.findLastBlockCodeSeq`. */
async function nextBlockCode(
  manager: EntityManager,
  code: string,
): Promise<string> {
  const rows: { seq: number | null }[] = await manager.query(
    `SELECT max(substring(block_code FROM length($1) + 2)::int) AS seq
     FROM products
     WHERE left(block_code, length($1) + 1) = $1 || '-'
       AND substring(block_code FROM length($1) + 2) ~ '^[0-9]+$'`,
    [code],
  );
  return `${code}-${String((rows[0]?.seq ?? 0) + 1).padStart(4, '0')}`;
}

/** Dự án dev có đội thiết kế: Lead, một Member được giao một phòng. */
export const DEV_TEAM_PROJECT_CODE = 'DEV-DEMO-V4';
/** Chữ ở layer TEXT của `demo-v4.dxf`; dòng `rooms` do luồng upload tạo. */
const DEV_MEMBER_ROOM = 'Bedroom 1';

export interface DevDrawingFlow {
  /** Upload DXF dưới tên Lead qua `DesignUploadsService`; trả id version mới. */
  upload: (revisionType: 'MINOR' | null) => Promise<string>;
  /** Khách duyệt qua `DesignProductsService`. */
  approve: (versionId: string) => Promise<void>;
}

export interface DevDrawingResult {
  uploaded: boolean;
  /** Lý do khách chưa duyệt được; `null` = đã duyệt hoặc không cần. */
  approvalBlocked: string | null;
  roomAssigned: boolean;
}

/**
 * Bản vẽ của `DEV-DEMO-V4` tạo bằng đúng luồng upload (món có `room_id`, `scene.rooms` có `roomId` / `boundary`), rồi khách
 * duyệt mặt bằng để dự án sang Products. Bản mới nhất chưa có `roomId` thì upload thêm một bản MINOR nếu giai đoạn còn mở.
 * Giao phòng `Bedroom 1` cho Member. Gọi sau khi commit dữ liệu dev, ngoài transaction (upload ghi file).
 */
export async function seedDevDrawing(
  dataSource: DataSource,
  projectId: string,
  memberEmail: string,
  flow: DevDrawingFlow,
): Promise<DevDrawingResult> {
  const [project] = (await dataSource.query(
    `SELECT apartment_id, designer_id, status FROM projects WHERE id = $1`,
    [projectId],
  )) as { apartment_id: string; designer_id: string; status: string }[];
  const [latest] = (await dataSource.query(
    `SELECT id, status, scene_json::text LIKE '%"roomId"%' AS has_rooms FROM design_versions
     WHERE project_id = $1 AND version_type <> 'CONCEPT'
     ORDER BY CASE version_type WHEN 'RENDER_3D' THEN 1 ELSE 0 END DESC, version_no DESC LIMIT 1`,
    [projectId],
  )) as ({ id: string; status: string; has_rooms: boolean } | undefined)[];
  const result: DevDrawingResult = {
    uploaded: false,
    approvalBlocked: null,
    roomAssigned: false,
  };
  const stageOpen =
    ['IN_DESIGN', 'PRODUCT_SELECTION'].includes(project.status) &&
    latest?.status !== 'APPROVED';
  if (!latest || (!latest.has_rooms && stageOpen)) {
    const versionId = await flow.upload(latest ? 'MINOR' : null);
    result.uploaded = true;
    if (project.status === 'IN_DESIGN') {
      try {
        await flow.approve(versionId);
      } catch (error) {
        result.approvalBlocked =
          error instanceof Error ? error.message : String(error);
      }
    }
  }
  const assigned = (await dataSource.query(
    `INSERT INTO room_assignments (project_id, room_id, designer_id, assigned_by)
     SELECT $1, r.id, u.id, $2
     FROM rooms r, users u
     WHERE r.apartment_id = $3 AND r.name = $4 AND u.email = $5
     ON CONFLICT (project_id, room_id) DO NOTHING RETURNING id`,
    [
      projectId,
      project.designer_id,
      project.apartment_id,
      DEV_MEMBER_ROOM,
      memberEmail.trim().toLowerCase(),
    ],
  )) as unknown[];
  result.roomAssigned = assigned.length > 0;
  return result;
}

/** Tải model 3D lên cho một sản phẩm, qua đúng service của `PUT /products/:id/model-3d`. */
export type DevModelUpload = (input: {
  productId: string;
  supplierId: string;
  data: Buffer;
  fileName: string;
}) => Promise<void>;

export interface DevModelSeedResult {
  uploaded: { sku: string; blockCode: string; fileName: string }[];
  /** Danh mục không có model minh họa (vd OTHER). */
  skipped: { sku: string; reason: string }[];
}

/** `SOFA` → `ph-sofa.glb`, `TV_CONSOLE` → `ph-tv-console.glb` (cùng tên file model minh họa ở frontend). */
export const placeholderModelFile = (categoryCode: string): string =>
  `ph-${categoryCode.toLowerCase().replaceAll('_', '-')}.glb`;

/**
 * Gắn model minh họa cho mọi sản phẩm dev (sku `DEV-%`) của supplier còn trống `model_3d_url`. File lấy từ
 * `modelsDir` (`test/fixtures/models/ph-*.glb`, chép từ frontend) theo danh mục. Upload đi qua `upload`
 * (FileStorage, khóa `products/<id>/model-3d-<ts>.glb`, cột `model_3d_url`), không ghi thẳng URL. Đã có model thì
 * bỏ qua, nên chạy lại không upload lần 2. Gọi sau khi commit dữ liệu dev, ngoài transaction (ARCHITECTURE §5).
 */
export async function seedDevModels(
  dataSource: DataSource,
  supplierEmail: string,
  modelsDir: string,
  upload: DevModelUpload,
): Promise<DevModelSeedResult> {
  const rows = (await dataSource.query(
    `SELECT p.id, p.sku, p.block_code, p.supplier_id, c.code AS category_code
     FROM products p
     JOIN users u ON u.id = p.supplier_id
     JOIN product_categories c ON c.id = p.category_id
     WHERE u.email = $1 AND p.sku LIKE 'DEV-%' AND p.model_3d_url IS NULL
     ORDER BY p.sku`,
    [supplierEmail.trim().toLowerCase()],
  )) as {
    id: string;
    sku: string;
    block_code: string;
    supplier_id: string;
    category_code: string;
  }[];
  const result: DevModelSeedResult = { uploaded: [], skipped: [] };
  for (const row of rows) {
    const fileName = placeholderModelFile(row.category_code);
    const path = join(modelsDir, fileName);
    if (!existsSync(path)) {
      result.skipped.push({ sku: row.sku, reason: `không có ${fileName}` });
      continue;
    }
    await upload({
      productId: row.id,
      supplierId: row.supplier_id,
      data: readFileSync(path),
      fileName,
    });
    result.uploaded.push({ sku: row.sku, blockCode: row.block_code, fileName });
  }
  return result;
}
