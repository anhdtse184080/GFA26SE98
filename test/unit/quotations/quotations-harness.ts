import { randomUUID } from 'node:crypto';
import { DesignVersion } from '../../../src/modules/designs/entities/design-version.entity.js';
import { ProductSelection } from '../../../src/modules/designs/entities/product-selection.entity.js';
import { QuotationItem } from '../../../src/modules/quotations/entities/quotation-item.entity.js';
import type { Quotation } from '../../../src/modules/quotations/entities/quotation.entity.js';
import { HandoverService } from '../../../src/modules/quotations/handover.service.js';
import { QuotationsRepository } from '../../../src/modules/quotations/quotations.repository.js';
import { QuotationsService } from '../../../src/modules/quotations/quotations.service.js';
import {
  build,
  FakeImagePreviewRenderer,
  FakeQuotationPdfRenderer,
  makeQuotation,
  mockOf,
  uuid,
} from '../../helpers/index.js';
import { createDesignsHarness } from '../designs/designs-harness.js';
import { ProjectNotificationsService } from '../../../src/modules/projects/project-notifications.service.js';

/**
 * QuotationsService + HandoverService thật trên harness designs (dự án, hợp đồng 4 đợt, version, sản phẩm trong bộ
 * nhớ). QuotationsRepository là repo trong bộ nhớ; PDF / ảnh xem trước giả.
 */
export async function createQuotationsHarness(
  options: Parameters<typeof createDesignsHarness>[0] = {},
) {
  const h = await createDesignsHarness(options);
  const store = new Map<string, Quotation>();
  const repo = mockOf(QuotationsRepository);
  const withVersion = (q: Quotation) =>
    Object.assign(q, { designVersion: h.versionStore.get(q.designVersionId) as DesignVersion });
  repo.findById.mockImplementation((id: string) => {
    const q = store.get(id);
    return Promise.resolve(q ? withVersion(q) : null);
  });
  repo.listByProject.mockImplementation((projectId: string, excluded: readonly Quotation['status'][] = []) =>
    Promise.resolve(
      [...store.values()]
        .filter((q) => h.versionStore.get(q.designVersionId)?.projectId === projectId && !excluded.includes(q.status))
        .sort((a, b) => b.revisionNo - a.revisionNo),
    ),
  );
  repo.findByIdForUpdate.mockImplementation((id: string) => Promise.resolve(store.get(id) ?? null));
  repo.findItems.mockImplementation((id: string) => Promise.resolve(store.get(id)?.items ?? []));
  repo.maxRevisionNoByProject.mockImplementation((projectId: string) =>
    Promise.resolve(
      Math.max(
        0,
        ...[...store.values()]
          .filter((q) => h.versionStore.get(q.designVersionId)?.projectId === projectId)
          .map((q) => q.revisionNo),
      ),
    ),
  );
  repo.create.mockImplementation((q: Quotation) => {
    q.id ??= randomUUID();
    q.createdAt ??= h.clock.now();
    for (const item of q.items ?? []) {
      item.id ??= randomUUID();
      item.quotationId = q.id;
    }
    store.set(q.id, q);
    return Promise.resolve(q);
  });
  repo.saveState.mockResolvedValue();
  // Repository thật suy `cancelReason` từ `revision_requests` (SQL, kiểm ở e2e); ở đây báo giá bị hủy do mở lại mặt bằng
  // được đánh dấu sẵn `cancelReason: 'LAYOUT_REOPENED'` khi tạo (`addQuotation`).
  repo.countChangeRequestsByVersionIds.mockImplementation((versionIds: readonly string[]) =>
    Promise.resolve(
      [...store.values()].filter(
        (q) =>
          versionIds.includes(q.designVersionId) &&
          q.status === 'CHANGES_REQUESTED' &&
          q.cancelReason !== 'LAYOUT_REOPENED',
      ).length,
    ),
  );
  repo.attachCancelReasons.mockImplementation(<T extends Quotation>(list: T[]) => {
    for (const q of list) q.cancelReason ??= null;
    return Promise.resolve(list);
  });
  repo.findAcceptedByVersion.mockImplementation((versionId: string) =>
    Promise.resolve(
      [...store.values()].find((q) => q.designVersionId === versionId && q.status === 'ACCEPTED') ?? null,
    ),
  );

  const pdf = new FakeQuotationPdfRenderer();
  const quotations = new QuotationsService(
    repo,
    h.designs,
    h.contracts,
    h.projects,
    h.users,
    h.uow,
    h.clock,
    h.mailer,
    pdf,
    new ProjectNotificationsService(h.users, h.mailer),
    h.designComments,
  );
  const handover = new HandoverService(
    repo,
    h.designs,
    h.concepts,
    h.contracts,
    h.projects,
    h.users,
    h.uow,
    h.clock,
    h.storage,
    h.mailer,
    new FakeImagePreviewRenderer(),
  );

  /** Món có sản phẩm đã chọn (snapshot giá) trên version; sản phẩm kèm danh mục (cost category). */
  const addSelected = (
    version: DesignVersion,
    price: string,
    quantity = '1',
    costCategory = 'FURNITURE',
    name = 'Sản phẩm',
  ) => {
    const product = h.addProduct({ price, name, category: { costCategory } as never, unit: 'PIECE' } as never);
    const elementId = uuid();
    h.addElement(version, {
      id: elementId,
      categoryId: product.categoryId,
      selection: build(ProductSelection, {
        id: uuid(),
        designElementId: elementId,
        productId: product.id,
        quantity,
        unitPriceSnapshot: price,
        recommendationId: null,
        selectedById: h.lead.id,
        note: null,
      }),
    });
    return product;
  };

  /** Báo giá có sẵn cho version (mặc định SENT, hạn 15/12). */
  const addQuotation = (version: DesignVersion, status: Quotation['status'] = 'SENT', overrides: Partial<Quotation> = {}) => {
    const q = makeQuotation(status, {
      designVersionId: version.id,
      createdById: h.customer.id,
      createdAt: h.clock.now(),
      ...overrides,
    });
    q.items = (q.items ?? []).map((i) => build(QuotationItem, Object.assign({}, i, { quotationId: q.id })));
    store.set(q.id, q);
    return q;
  };

  return { ...h, quotationsRepo: repo, quotationStore: store, quotations, handover, pdf, addSelected, addQuotation };
}
