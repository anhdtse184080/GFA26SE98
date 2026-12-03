import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ForbiddenError,
} from '../../../src/common/errors/index.js';
import { caught, pdfFile, pngFile } from '../../helpers/index.js';
import { createQuotationsHarness } from './quotations-harness.js';

/** Dự án QUOTING, báo giá ACCEPTED cho bản RENDER_3D đã duyệt, đợt RENDER_3D đã PAID, đợt FINAL_PACKAGE PENDING. */
async function setup() {
  const h = await createQuotationsHarness({ projectStatus: 'QUOTING' });
  h.milestone('LAYOUT_2D').status = 'PAID';
  h.milestone('RENDER_3D').status = 'PAID';
  const v = h.addVersion({ versionType: 'RENDER_3D', status: 'APPROVED', sourceType: 'EDIT' });
  h.addQuotation(v, 'ACCEPTED', { acceptedAt: h.clock.now() });
  const final = h.milestone('FINAL_PACKAGE');
  return { h, v, final };
}

async function submitted() {
  const s = await setup();
  await s.h.handover.uploadAssets(s.v.id, s.h.asLead, 'RENDER_IMAGE', [pngFile(256, 'phong-khach.png')]);
  await s.h.handover.submit(s.v.id, s.h.asLead);
  return s;
}

describe('UT_Handover', () => {
  it('UT_Handover UTCID01 - Lead upload ảnh render → lưu file hồ sơ', async () => {
    const { h, v } = await setup();
    const detail = await h.handover.uploadAssets(v.id, h.asLead, 'RENDER_IMAGE', [pngFile(256, 'phong-khach.png')]);
    expect(detail.assets).toHaveLength(1);
    expect(detail.assets[0]).toMatchObject({
      assetType: 'RENDER_IMAGE',
      fileName: 'phong-khach.png',
      mimeType: 'image/png',
      floorId: null,
      designVersionId: v.id,
    });
    expect(h.storage.has(detail.assets[0].fileKey)).toBe(true);
    expect(detail.status).toBe('NOT_SUBMITTED');
  });

  it('UT_Handover UTCID02 - nộp khi chưa có ảnh render → BusinessRuleError HANDOVER_INCOMPLETE', async () => {
    const { h, v, final } = await setup();
    await h.handover.uploadAssets(v.id, h.asLead, 'DOCUMENT', [pdfFile('bom.pdf')]);
    const error = await caught(h.handover.submit(v.id, h.asLead));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('HANDOVER_INCOMPLETE');
    expect(final.reviewDeadline).toBeNull();
  });

  it('UT_Handover UTCID03 - nộp với ≥ 1 ảnh render → hồ sơ SUBMITTED; khách nhận email', async () => {
    const { h, v, final } = await setup();
    await h.handover.uploadAssets(v.id, h.asLead, 'RENDER_IMAGE', [pngFile(256, 'a.png')]);

    const detail = await h.handover.submit(v.id, h.asLead);

    expect(detail.status).toBe('SUBMITTED');
    expect(final.reviewDeadline).toEqual(new Date(h.clock.now().getTime() + 7 * 86_400_000));
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(1);
  });

  it('UT_Handover UTCID04 - khách duyệt → đợt FINAL INVOICED', async () => {
    const { h, v, final } = await submitted();

    const detail = await h.handover.approve(v.id, h.asCustomer);

    expect(detail.status).toBe('APPROVED');
    expect(final).toMatchObject({ status: 'INVOICED', approvedVersionId: v.id, approvedAt: h.clock.now() });
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(2); // email nộp hồ sơ + email yêu cầu thanh toán
  });

  it('UT_Handover UTCID05 - tải bản gốc trước khi đợt FINAL PAID → ForbiddenError DOWNLOAD_FORBIDDEN', async () => {
    const { h, v } = await submitted();
    const asset = (await h.handover.getHandover(v.id, h.asCustomer)).assets[0];

    // Chưa duyệt.
    const before = await caught(h.handover.downloadAsset(asset.id, h.asCustomer));
    expect(before).toBeInstanceOf(ForbiddenError);
    expect(before.code).toBe('DOWNLOAD_FORBIDDEN');
    expect(before.details).toMatchObject({ reason: 'NOT_APPROVED' });

    // Đã duyệt nhưng đợt FINAL chưa trả.
    await h.handover.approve(v.id, h.asCustomer);
    const unpaid = await caught(h.handover.downloadAsset(asset.id, h.asCustomer));
    expect(unpaid.code).toBe('DOWNLOAD_FORBIDDEN');
    expect(unpaid.details).toMatchObject({ reason: 'PAYMENT_REQUIRED', milestoneStatus: 'INVOICED' });
    // DXF bản vẽ cũng bị chặn.
    h.addDrawingAsset(v);
    const dxf = await caught(h.designs.downloadFile(v.id, h.asCustomer));
    expect(dxf.code).toBe('DOWNLOAD_FORBIDDEN');
  });

  it('UT_Handover UTCID06 - tải sau khi đợt FINAL PAID → trả file gốc', async () => {
    const { h, v, final } = await submitted();
    await h.handover.approve(v.id, h.asCustomer);
    final.status = 'PAID';
    const asset = (await h.handover.getHandover(v.id, h.asCustomer)).assets[0];
    h.addDrawingAsset(v, h.floors[0], 'FINAL-DXF');

    const file = await h.handover.downloadAsset(asset.id, h.asCustomer);
    expect(file).toMatchObject({ contentType: 'image/png', fileName: 'phong-khach.png' });
    expect(file.data).toEqual(pngFile(256).buffer);
    const dxf = await h.designs.downloadFile(v.id, h.asCustomer);
    expect(dxf.data.toString()).toBe('FINAL-DXF');
  });
});
