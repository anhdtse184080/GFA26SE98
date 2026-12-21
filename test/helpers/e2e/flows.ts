import { readFileSync } from 'node:fs';
import type { RoleCode } from '../../../src/common/auth/role-code.js';
import { pdfBytes, pngBytes } from '../files.js';
import type { E2eContext } from './app.js';
import { seedCredentials } from './database.js';

/**
 * Các bước nghiệp vụ dựng sẵn qua API thật (dùng chung cho các file e2e): mỗi hàm gọi đúng route như frontend,
 * kiểm mã HTTP thành công và trả dữ liệu cần cho bước sau.
 */

/** Bản vẽ DXF thật (căn hộ có ban công) dùng cho bước upload mặt bằng. */
export const DXF_FIXTURE = readFileSync(
  new URL('../../fixtures/e2e/apartment.dxf', import.meta.url),
);

export const PNG = pngBytes(256);
export const PDF = pdfBytes('e2e contract');

export const DAY = 24 * 60 * 60 * 1000;

/** Assertion supertest: sai mã HTTP thì báo kèm body (code / message / details) để dễ đọc lỗi. */
export const st =
  (expected: number) =>
  (res: { status: number; body: unknown; text?: string }): void => {
    if (res.status !== expected) {
      throw new Error(
        `expected HTTP ${expected}, got ${res.status}: ${JSON.stringify(res.body ?? res.text).slice(0, 600)}`,
      );
    }
  };

/** Header Authorization của tài khoản seed theo role. */
export async function as(
  ctx: E2eContext,
  role: RoleCode,
): Promise<Record<string, string>> {
  return { Authorization: `Bearer ${await ctx.login(role)}` };
}

export const bearer = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
});

/** Id tài khoản theo email. */
export async function userId(ctx: E2eContext, email: string): Promise<string> {
  const [row] = await ctx.db.query<{ id: string }[]>(
    'SELECT id FROM users WHERE email = $1',
    [email],
  );
  if (!row) throw new Error(`Không có user ${email}`);
  return row.id;
}

export const seedEmail = (role: RoleCode): string =>
  seedCredentials()[role].email;

export const designer2Email = (): string =>
  process.env.SEED_DESIGNER2_EMAIL ?? 'designer2@e2e.test';

/** Khung giờ ở tương lai (theo đồng hồ của app). */
export function futureSlot(ctx: E2eContext, daysAhead = 2) {
  const start = new Date(ctx.fakes.clock.now().getTime() + daysAhead * DAY);
  start.setUTCHours(2, 0, 0, 0);
  const end = new Date(start.getTime() + 2 * 60 * 60 * 1000);
  return { startAt: start.toISOString(), endAt: end.toISOString() };
}

/** Đăng ký customer mới + xác thực email (OTP lấy từ mailer giả). Trả `{ email, password, token, id }`. */
export async function registerCustomer(ctx: E2eContext, email: string) {
  const password = 'Strong@12345';
  await ctx
    .http()
    .post('/auth/register')
    .send({ email, password, fullName: 'Khách E2E' })
    .expect(st(201));
  const otp = ctx.fakes.mailer.lastOtpFor(email);
  await ctx
    .http()
    .post('/auth/verify-email')
    .send({ email, otp })
    .expect(st(200));
  const token = await ctx.loginAs(email, password);
  return { email, password, token, id: await userId(ctx, email) };
}

// ---------------------------------------------------------------------------
// Dự án + khảo sát
// ---------------------------------------------------------------------------

export interface ProjectRef {
  id: string;
  code: string;
}

/** Staff tạo dự án DRAFT cho customer seed (hoặc `customerEmail`). */
export async function createProject(
  ctx: E2eContext,
  overrides: Record<string, unknown> = {},
): Promise<ProjectRef> {
  const res = await ctx
    .http()
    .post('/projects')
    .set(await as(ctx, 'STAFF'))
    .send({
      customerEmail: seedEmail('CUSTOMER'),
      title: 'Căn hộ E2E',
      description: 'Thiết kế nội thất căn hộ 2 phòng ngủ',
      householdSize: 3,
      budgetMin: '100000000',
      budgetMax: '300000000',
      ...overrides,
    })
    .expect(st(201));
  return { id: res.body.id, code: res.body.code };
}

/** Staff giao Lead (mặc định designer seed). */
export async function assignLead(
  ctx: E2eContext,
  projectId: string,
  designerEmail = seedEmail('DESIGNER'),
): Promise<void> {
  await ctx
    .http()
    .put(`/projects/${projectId}/designer`)
    .set(await as(ctx, 'STAFF'))
    .send({ designerId: await userId(ctx, designerEmail) })
    .expect(st(200));
}

export const SURVEY_LOCATION = {
  propertyType: 'APARTMENT',
  buildingName: 'Vinhomes Grand Park',
  address: 'Nguyễn Xiển, TP Thủ Đức',
  tower: 'S1.02',
  unitNo: '12A05',
  floorNo: 12,
};

export function measurementBody(overrides: Record<string, unknown> = {}) {
  return {
    ...SURVEY_LOCATION,
    layoutCode: '2PN',
    bedroomCount: 2,
    bathroomCount: 2,
    note: 'Đã đo đạc đủ',
    floors: [
      {
        level: 1,
        name: 'Tầng 1',
        floorHeightMm: 3000,
        measuredArea: 72.5,
        rooms: [
          { name: 'Phòng khách', roomType: 'LIVING_ROOM', area: 28 },
          { name: 'Phòng ngủ 1', roomType: 'BEDROOM', area: 14 },
        ],
      },
    ],
    ...overrides,
  };
}

let unitSeq = 0;

/** Số căn hộ mới cho mỗi khảo sát: một căn hộ chỉ gắn được một dự án đang mở (APARTMENT_HAS_ACTIVE_PROJECT). */
export function nextUnitNo(): string {
  unitSeq += 1;
  return `E${String(Date.now()).slice(-5)}-${unitSeq}`;
}

/** Customer đặt lịch khảo sát (REQUESTED). */
export async function bookSurvey(
  ctx: E2eContext,
  projectId: string,
  unitNo = SURVEY_LOCATION.unitNo,
) {
  const res = await ctx
    .http()
    .post(`/projects/${projectId}/site-surveys`)
    .set(await as(ctx, 'CUSTOMER'))
    .send({
      ...SURVEY_LOCATION,
      unitNo,
      proposedSlots: [futureSlot(ctx, 2), futureSlot(ctx, 3)],
      note: 'Gọi trước 30 phút',
    })
    .expect(st(201));
  return res.body as { id: string; status: string };
}

/** Lead chốt giờ → nhập số đo → thêm ảnh → nộp (SUBMITTED). */
export async function measureAndSubmit(
  ctx: E2eContext,
  surveyId: string,
  unitNo = SURVEY_LOCATION.unitNo,
) {
  const lead = await as(ctx, 'DESIGNER');
  await ctx
    .http()
    .put(`/site-surveys/${surveyId}/schedule`)
    .set(lead)
    .send({ slotIndex: 0 })
    .expect(st(200));
  const measured = await ctx
    .http()
    .put(`/site-surveys/${surveyId}/measurement`)
    .set(lead)
    .send(measurementBody({ unitNo }))
    .expect(st(200));
  for (const floor of measured.body.floors as { id: string }[]) {
    await ctx
      .http()
      .post(`/site-survey-floors/${floor.id}/photos`)
      .set(lead)
      .attach('files', PNG, { filename: 'hien-trang.png', contentType: 'image/png' })
      .expect(st(201));
  }
  await ctx
    .http()
    .post(`/site-surveys/${surveyId}/submission`)
    .set(lead)
    .expect(st(200));
}

/** Dự án DRAFT có Lead và khảo sát đã CONFIRMED (đã có căn hộ). */
export async function surveyedProject(ctx: E2eContext): Promise<ProjectRef> {
  const project = await createProject(ctx);
  await assignLead(ctx, project.id);
  const unitNo = nextUnitNo();
  const survey = await bookSurvey(ctx, project.id, unitNo);
  await measureAndSubmit(ctx, survey.id, unitNo);
  await ctx
    .http()
    .post(`/site-surveys/${survey.id}/confirmation`)
    .set(await as(ctx, 'CUSTOMER'))
    .expect(st(200));
  return project;
}

// ---------------------------------------------------------------------------
// Hợp đồng + thanh toán
// ---------------------------------------------------------------------------

export function contractBody(overrides: Record<string, unknown> = {}) {
  return {
    totalDesignFee: '30000000',
    maxRevisionsPerStage: 2,
    reviewWindowDays: 7,
    note: 'Hợp đồng thiết kế nội thất',
    milestones: [
      { seqNo: 1, name: 'Đặt cọc', stageType: 'DEPOSIT', amount: '9000000', dueTrigger: 'ON_CONTRACT_ACTIVE' },
      { seqNo: 2, name: 'Mặt bằng 2D', stageType: 'LAYOUT_2D', amount: '6000000', dueTrigger: 'ON_STAGE_APPROVED' },
      { seqNo: 3, name: 'Phối cảnh 3D', stageType: 'RENDER_3D', amount: '6000000', dueTrigger: 'ON_STAGE_APPROVED' },
      { seqNo: 4, name: 'Bàn giao', stageType: 'FINAL_PACKAGE', amount: '9000000', dueTrigger: 'ON_STAGE_APPROVED' },
    ],
    ...overrides,
  };
}

export interface ContractRef {
  id: string;
  milestones: { id: string; stageType: string; amount: string; status: string }[];
}

/** Staff tạo hợp đồng DRAFT (dự án → CONTRACT_PENDING). */
export async function createContract(
  ctx: E2eContext,
  projectId: string,
): Promise<ContractRef> {
  const res = await ctx
    .http()
    .post(`/projects/${projectId}/contract`)
    .set(await as(ctx, 'STAFF'))
    .send(contractBody())
    .expect(st(201));
  return res.body as ContractRef;
}

/**
 * Mỗi khách chỉ được xin OTP ký 1 lần / 60 giây (OTP_RESEND_TOO_SOON). Lùi `created_at` các OTP ký cũ của khách seed
 * thay vì tua đồng hồ app (tua đồng hồ làm lệch giờ app với `now()` của DB ở các mốc so sánh chéo).
 */
export async function ageSigningOtps(ctx: E2eContext, email = seedEmail('CUSTOMER')) {
  await ctx.db.query(
    `UPDATE otp_verifications SET created_at = created_at - interval '2 minutes'
     WHERE user_id = $1 AND purpose = 'CONTRACT_SIGNING'`,
    [await userId(ctx, email)],
  );
}

/** Staff tải PDF + gửi ký; customer lấy OTP và ký → ACTIVE (đợt cọc INVOICED). */
export async function signContract(ctx: E2eContext, contractId: string) {
  const staff = await as(ctx, 'STAFF');
  await ctx
    .http()
    .put(`/contracts/${contractId}/file`)
    .set(staff)
    .attach('file', PDF, { filename: 'hop-dong.pdf', contentType: 'application/pdf' })
    .expect(st(200));
  await ctx
    .http()
    .post(`/contracts/${contractId}/signing-request`)
    .set(staff)
    .expect(st(200));
  const customer = await as(ctx, 'CUSTOMER');
  await ageSigningOtps(ctx);
  await ctx
    .http()
    .post(`/contracts/${contractId}/signature-otps`)
    .set(customer)
    .expect(st(200));
  const otp = ctx.fakes.mailer.lastOtpFor(seedEmail('CUSTOMER'));
  const res = await ctx
    .http()
    .post(`/contracts/${contractId}/signatures`)
    .set(customer)
    .send({ otp, signerName: (await ctx.http().get('/users/me').set(customer).expect(st(200))).body.fullName, agreed: true })
    .expect(st(201));
  return res.body as ContractRef & { status: string };
}

/** Customer tạo link PayOS cho đợt, rồi PayOS (giả) gọi webhook báo đã trả. Trả giao dịch. */
export async function payMilestone(ctx: E2eContext, milestoneId: string) {
  const link = await ctx
    .http()
    .post(`/payment-milestones/${milestoneId}/payments`)
    .set(await as(ctx, 'CUSTOMER'))
    .expect(st(201));
  const tx = link.body.transaction as { id: string; gatewayTxnRef: string; amount: string };
  const orderCode = Number(tx.gatewayTxnRef);
  ctx.fakes.payments.markPaid(orderCode);
  await ctx
    .http()
    .post('/payments/webhooks/payos')
    .send(ctx.fakes.payments.buildWebhook({ orderCode, amount: Number(tx.amount) }))
    .expect(st(200));
  return tx;
}

/** Hợp đồng của dự án (kèm milestones). */
export async function getContract(ctx: E2eContext, projectId: string): Promise<ContractRef & { status: string }> {
  const res = await ctx
    .http()
    .get(`/projects/${projectId}/contract`)
    .set(await as(ctx, 'STAFF'))
    .expect(st(200));
  return res.body;
}

export const milestoneOf = (contract: ContractRef, stageType: string) => {
  const m = contract.milestones.find((x) => x.stageType === stageType);
  if (!m) throw new Error(`Không có đợt ${stageType}`);
  return m;
};

/** Dự án IN_DESIGN: đã khảo sát, ký hợp đồng và trả cọc. */
export async function projectInDesign(ctx: E2eContext) {
  const project = await surveyedProject(ctx);
  const contract = await createContract(ctx, project.id);
  await signContract(ctx, contract.id);
  await payMilestone(ctx, milestoneOf(contract, 'DEPOSIT').id);
  return { project, contract };
}

// ---------------------------------------------------------------------------
// Thiết kế
// ---------------------------------------------------------------------------

/** Lead tạo concept + nộp (SUBMITTED). */
export async function submitConcept(ctx: E2eContext, projectId: string, title = 'Concept Japandi') {
  const lead = await as(ctx, 'DESIGNER');
  const created = await ctx
    .http()
    .post(`/projects/${projectId}/concepts`)
    .set(lead)
    .field('title', title)
    .attach('files', PNG, { filename: 'concept.png', contentType: 'image/png' })
    .expect(st(201));
  await ctx
    .http()
    .post(`/design-versions/${created.body.id}/submission`)
    .set(lead)
    .expect(st(200));
  return created.body as { id: string };
}

/** Customer duyệt một version (concept / mặt bằng / phối cảnh). */
export async function approveVersion(ctx: E2eContext, versionId: string) {
  const res = await ctx
    .http()
    .post(`/design-versions/${versionId}/approval`)
    .set(await as(ctx, 'CUSTOMER'))
    .expect(st(200));
  return res.body;
}

type VersionRef = { id: string; status: string; versionNo: number };

/** Lead upload mặt bằng DXF (version LAYOUT_2D SUBMITTED). */
export async function uploadLayout(
  ctx: E2eContext,
  projectId: string,
  fields: Record<string, string> = {},
  dxf: Buffer = DXF_FIXTURE,
) {
  const req = ctx
    .http()
    .post(`/projects/${projectId}/design-versions`)
    .set(await as(ctx, 'DESIGNER'))
    .field('title', fields.title ?? 'Mặt bằng bố trí v1');
  for (const [k, v] of Object.entries(fields)) if (k !== 'title') void req.field(k, v);
  const res = await req.attach('file', dxf, {
    filename: 'mat-bang.dxf',
    contentType: 'application/dxf',
  });
  return res;
}

/** Dự án IN_DESIGN có concept đã duyệt. */
export async function projectWithConcept(ctx: E2eContext) {
  const base = await projectInDesign(ctx);
  const concept = await submitConcept(ctx, base.project.id);
  await approveVersion(ctx, concept.id);
  return { ...base, concept };
}

/** Cùng mặt bằng với `DXF_FIXTURE` nhưng mọi block đều nhận ra danh mục (không có UNKNOWN_BLOCKS). */
export const DXF_KNOWN = readFileSync(
  new URL('../../fixtures/e2e/apartment-known.dxf', import.meta.url),
);

/** Danh mục ACTIVE theo mã (Supplier xem được). */
export async function categoryIds(
  ctx: E2eContext,
): Promise<Map<string, string>> {
  const res = await ctx
    .http()
    .get('/product-categories')
    .set(await as(ctx, 'SUPPLIER'))
    .expect(st(200));
  const body = res.body as
    | { id: string; code: string }[]
    | { items: { id: string; code: string }[] };
  const list = Array.isArray(body) ? body : body.items;
  return new Map(list.map((c) => [c.code, c.id]));
}

let skuSeq = 0;

/** Supplier tạo 1 sản phẩm ACTIVE còn hàng trong danh mục `code`. */
export async function createProduct(
  ctx: E2eContext,
  categoryId: string,
  overrides: Record<string, unknown> = {},
) {
  skuSeq += 1;
  const res = await ctx
    .http()
    .post('/products')
    .set(await as(ctx, 'SUPPLIER'))
    .send({
      categoryId,
      sku: `E2E-${Date.now()}-${skuSeq}`,
      name: `Sản phẩm e2e ${skuSeq}`,
      unit: 'PIECE',
      price: '1500000',
      stockStatus: 'IN_STOCK',
      status: 'ACTIVE',
      widthMm: 800,
      depthMm: 600,
      heightMm: 750,
      ...overrides,
    })
    .expect(st(201));
  return res.body as { id: string; blockCode: string; categoryId: string };
}

/** Mỗi danh mục của các món trong bản vẽ có ít nhất 1 sản phẩm để Lead chọn được. */
export async function seedProductsFor(ctx: E2eContext, codes: string[]) {
  const ids = await categoryIds(ctx);
  const created: Record<string, string> = {};
  for (const code of codes) {
    const id = ids.get(code);
    if (!id) throw new Error(`Không có danh mục ${code}`);
    created[code] = (await createProduct(ctx, id)).id;
  }
  return created;
}

/** Dự án PRODUCT_SELECTION: mặt bằng (block đều nhận ra) đã duyệt, đã có bản RENDER_3D đầu tiên. */
export async function projectInProductSelection(ctx: E2eContext) {
  const base = await projectWithConcept(ctx);
  const up = await uploadLayout(ctx, base.project.id, {}, DXF_KNOWN);
  expect201(up);
  const layout = up.body as VersionRef & {
    elements: { category: { code: string } | null }[];
  };
  const codes = [
    ...new Set(
      layout.elements
        .map((e) => e.category?.code)
        .filter((c): c is string => !!c),
    ),
  ];
  await approveVersion(ctx, layout.id);
  return { ...base, layout, categoryCodes: codes };
}

function expect201(res: { status: number; body: unknown }) {
  if (res.status !== 201)
    throw new Error(`expected HTTP 201, got ${res.status}: ${JSON.stringify(res.body)}`);
}

/** Các version của một giai đoạn (Designer xem), cũ → mới. */
export async function stageVersions(
  ctx: E2eContext,
  projectId: string,
  versionType: 'CONCEPT' | 'LAYOUT_2D' | 'RENDER_3D',
) {
  const res = await ctx
    .http()
    .get(`/projects/${projectId}/design-versions`)
    .query({ versionType })
    .set(await as(ctx, 'DESIGNER'))
    .expect(st(200));
  return (res.body as { items: (VersionRef & { awaitingDesigner: boolean })[] })
    .items;
}

/** Chi tiết version (kèm món) theo góc nhìn Designer. */
export async function versionDetail(ctx: E2eContext, versionId: string) {
  const res = await ctx
    .http()
    .get(`/design-versions/${versionId}`)
    .set(await as(ctx, 'DESIGNER'))
    .expect(st(200));
  return res.body as VersionRef & {
    elements: { id: string; category: { code: string } | null; choice: string | null }[];
  };
}

/** Lead lưu bản RENDER_3D: chọn cho mỗi món sản phẩm của đúng danh mục (= nộp cho khách duyệt). */
export async function selectAllProducts(
  ctx: E2eContext,
  versionId: string,
  productOf: Record<string, string>,
  revisionType?: 'MINOR' | 'MAJOR',
) {
  const detail = await versionDetail(ctx, versionId);
  const selections = detail.elements
    .filter((e) => e.category && productOf[e.category.code])
    .map((e) => ({ elementId: e.id, productId: productOf[e.category!.code] }));
  const res = await ctx
    .http()
    .post(`/design-versions/${versionId}/edits`)
    .set(await as(ctx, 'DESIGNER'))
    .send({ title: 'Chọn sản phẩm', selections, ...(revisionType ? { revisionType } : {}) })
    .expect(st(201));
  return res.body as VersionRef;
}

/** Dự án PRODUCT_SELECTION đã trả đợt mặt bằng, mỗi danh mục có sản phẩm, Lead đã lưu bản RENDER_3D chọn đủ món. */
export async function projectWithRender(ctx: E2eContext) {
  const base = await projectInProductSelection(ctx);
  await payMilestone(
    ctx,
    milestoneOf(await getContract(ctx, base.project.id), 'LAYOUT_2D').id,
  );
  const products = await seedProductsFor(ctx, base.categoryCodes);
  const [first] = await stageVersions(ctx, base.project.id, 'RENDER_3D');
  const render = await selectAllProducts(ctx, first.id, products);
  return { ...base, firstRender: first, render, products };
}

/** Dự án QUOTING: khách đã duyệt bản RENDER_3D, báo giá DRAFT đã tạo. */
export async function projectInQuoting(ctx: E2eContext) {
  const base = await projectWithRender(ctx);
  await approveVersion(ctx, base.render.id);
  const res = await ctx
    .http()
    .get(`/projects/${base.project.id}/quotations`)
    .set(await as(ctx, 'STAFF'))
    .expect(st(200));
  const body = res.body as { items?: { id: string; status: string }[] } | { id: string; status: string }[];
  const list = Array.isArray(body) ? body : (body.items ?? []);
  return { ...base, quotation: list[0] };
}

/** Staff gửi báo giá DRAFT → SENT. */
export async function sendQuotation(ctx: E2eContext, quotationId: string) {
  const res = await ctx
    .http()
    .post(`/quotations/${quotationId}/sending`)
    .set(await as(ctx, 'STAFF'))
    .expect(st(200));
  return res.body as { id: string; status: string; validUntil: string };
}

/** Dự án QUOTING có báo giá ACCEPTED và đợt RENDER_3D đã trả (Lead nộp được hồ sơ bàn giao). */
export async function projectWithAcceptedQuotation(ctx: E2eContext) {
  const base = await projectInQuoting(ctx);
  await sendQuotation(ctx, base.quotation.id);
  await ctx
    .http()
    .post(`/quotations/${base.quotation.id}/acceptance`)
    .set(await as(ctx, 'CUSTOMER'))
    .expect(st(200));
  await payMilestone(
    ctx,
    milestoneOf(await getContract(ctx, base.project.id), 'RENDER_3D').id,
  );
  return base;
}

/** Lead upload 1 ảnh render vào hồ sơ bàn giao rồi nộp. */
export async function submitHandover(ctx: E2eContext, versionId: string) {
  const lead = await as(ctx, 'DESIGNER');
  await ctx
    .http()
    .post(`/design-versions/${versionId}/handover-assets`)
    .set(lead)
    .field('assetType', 'RENDER_IMAGE')
    .attach('files', PNG, { filename: 'render.png', contentType: 'image/png' })
    .expect(st(201));
  const res = await ctx
    .http()
    .post(`/design-versions/${versionId}/handover-submission`)
    .set(lead)
    .expect(st(200));
  return res.body as { status: string };
}

/** Dự án COMPLETED: hồ sơ bàn giao đã duyệt, đợt cuối đã trả. */
export async function projectCompleted(ctx: E2eContext) {
  const base = await projectWithAcceptedQuotation(ctx);
  await submitHandover(ctx, base.render.id);
  await ctx
    .http()
    .post(`/design-versions/${base.render.id}/handover-approval`)
    .set(await as(ctx, 'CUSTOMER'))
    .expect(st(200));
  await payMilestone(
    ctx,
    milestoneOf(await getContract(ctx, base.project.id), 'FINAL_PACKAGE').id,
  );
  return base;
}

/** Body danh sách: mảng trực tiếp hoặc `{ items }`. */
export function listOf<T = Record<string, unknown>>(body: unknown): T[] {
  if (Array.isArray(body)) return body as T[];
  const items = (body as { items?: T[] } | null)?.items;
  return items ?? [];
}

let designerSeq = 0;

/** Admin mời 1 Designer mới, Designer nhận lời mời bằng OTP → ACTIVE. Trả `{ id, email, token }`. */
export async function createDesigner(ctx: E2eContext, email?: string) {
  designerSeq += 1;
  const mail = email ?? `designer-${Date.now()}-${designerSeq}@e2e.test`;
  const password = 'Strong@12345';
  const created = await ctx
    .http()
    .post('/admin/users')
    .set(await as(ctx, 'ADMIN'))
    .send({
      email: mail,
      fullName: `Designer Phụ ${designerSeq}`,
      role: 'DESIGNER',
      designerProfile: { employeeCode: `E2E-D${Date.now() % 100000}${designerSeq}` },
    })
    .expect(st(201));
  await ctx
    .http()
    .post('/auth/accept-invite')
    .send({ email: mail, otp: ctx.fakes.mailer.lastOtpFor(mail), password })
    .expect(st(200));
  const token = await ctx.loginAs(mail, password);
  return { id: (created.body as { user: { id: string } }).user.id, email: mail, token };
}
