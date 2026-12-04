import { describe, expect, it } from 'vitest';
import { BusinessRuleError } from '../../../src/common/errors/index.js';
import {
  MAX_CONCEPT_IMAGES,
  MAX_SUBMITTED_CONCEPTS,
} from '../../../src/modules/designs/design-concepts.service.js';
import { caught, jpegFile, pngFile } from '../../helpers/index.js';
import { createDesignsHarness } from './designs-harness.js';

const input = { title: 'Concept Japandi', description: 'Gỗ sáng, tông be' };

describe('UT_Concepts', () => {
  it('UT_Concepts UTCID01 - Lead tạo concept với 3 ảnh → lưu concept DRAFT', async () => {
    const h = await createDesignsHarness();
    const files = [pngFile(128, 'a.png'), jpegFile(128, 'b.jpg'), pngFile(64, 'c.png')];

    const detail = await h.concepts.create(h.project.id, h.asLead, input, files);

    expect(detail.version).toMatchObject({
      versionType: 'CONCEPT',
      status: 'DRAFT',
      versionNo: 1,
      title: 'Concept Japandi',
      createdById: h.lead.id,
    });
    expect(detail.images).toHaveLength(3);
    expect(detail.images.map((i) => i.mimeType)).toEqual(['image/png', 'image/jpeg', 'image/png']);
    for (const img of detail.images) expect(h.storage.has(img.fileKey)).toBe(true);
  });

  it('UT_Concepts UTCID02 - 11 ảnh (vượt 10) → bị chặn (code thật: interceptor giới hạn 10 file; service BusinessRuleError CONCEPT_IMAGE_LIMIT)', async () => {
    const h = await createDesignsHarness();
    const files = Array.from({ length: MAX_CONCEPT_IMAGES + 1 }, () => pngFile());
    const error = await caught(h.concepts.create(h.project.id, h.asLead, input, files));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('CONCEPT_IMAGE_LIMIT');
    expect(h.storage.keys().filter((k) => k.startsWith('projects/'))).toHaveLength(0);
    expect(h.stageOf('CONCEPT')).toHaveLength(0);
  });

  it('UT_Concepts UTCID03 - gửi concept → SUBMITTED (code thật không gửi thông báo cho khách)', async () => {
    const h = await createDesignsHarness();
    const draft = h.addVersion({ versionType: 'CONCEPT', status: 'DRAFT', submittedAt: null, sceneJson: null });

    const detail = await h.concepts.submit(draft.id, h.asLead);

    expect(detail.version.status).toBe('SUBMITTED');
    expect(detail.version.submittedAt).toEqual(h.clock.now());
    expect(h.versions.saveSubmission).toHaveBeenCalledWith(draft);
    // Khác Excel: không có email / thông báo khi nộp concept.
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(0);
  });

  it('UT_Concepts UTCID04 - đã có 5 concept chờ chọn, gửi thêm → BusinessRuleError CONCEPT_LIMIT_REACHED', async () => {
    const h = await createDesignsHarness();
    for (let i = 0; i < MAX_SUBMITTED_CONCEPTS; i++) {
      h.addVersion({ versionType: 'CONCEPT', status: 'SUBMITTED', sceneJson: null });
    }
    const sixth = h.addVersion({ versionType: 'CONCEPT', status: 'DRAFT', submittedAt: null, sceneJson: null });
    const error = await caught(h.concepts.submit(sixth.id, h.asLead));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('CONCEPT_LIMIT_REACHED');
    expect(sixth.status).toBe('DRAFT');
  });

  it('UT_Concepts UTCID05 - khách chọn một concept SUBMITTED → APPROVED (code thật: concept khác giữ nguyên, không SUPERSEDED)', async () => {
    const h = await createDesignsHarness();
    const a = h.addVersion({ versionType: 'CONCEPT', status: 'SUBMITTED', sceneJson: null });
    const b = h.addVersion({ versionType: 'CONCEPT', status: 'SUBMITTED', sceneJson: null });

    await h.designProducts.approve(b.id, h.asCustomer);

    expect(b.status).toBe('APPROVED');
    expect(b.approvedAt).toEqual(h.clock.now());
    // Excel: các concept khác SUPERSEDED; code thật giữ nguyên SUBMITTED (giai đoạn bị khóa bởi assertStageOpen).
    expect(a.status).toBe('SUBMITTED');
    expect(h.versions.saveStatuses).toHaveBeenCalledWith([b]);
  });

  it('UT_Concepts UTCID06 - khách chọn khi đã có concept được chọn → BusinessRuleError STAGE_ALREADY_APPROVED', async () => {
    const h = await createDesignsHarness();
    h.addVersion({ versionType: 'CONCEPT', status: 'APPROVED', sceneJson: null });
    const other = h.addVersion({ versionType: 'CONCEPT', status: 'SUBMITTED', sceneJson: null });
    const error = await caught(h.designProducts.approve(other.id, h.asCustomer));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('STAGE_ALREADY_APPROVED');
    expect(other.status).toBe('SUBMITTED');
  });
});
