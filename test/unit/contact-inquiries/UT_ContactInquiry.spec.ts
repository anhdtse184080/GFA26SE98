import { describe, expect, it } from 'vitest';
import { CreateContactInquiryDto } from '../../../src/modules/contact-inquiries/dto/contact-inquiries.dto.js';
import { ContactInquiriesRepository } from '../../../src/modules/contact-inquiries/contact-inquiries.repository.js';
import {
  CONTACT_INQUIRY_RECEIVED_MESSAGE,
  ContactInquiriesService,
} from '../../../src/modules/contact-inquiries/contact-inquiries.service.js';
import { ContactInquiry } from '../../../src/modules/contact-inquiries/entities/contact-inquiry.entity.js';
import {
  authOf,
  FakeClock,
  invalidFields,
  makeUser,
  mockOf,
  uuid,
  validateBody,
} from '../../helpers/index.js';

/** ContactInquiriesService thật; repository trong bộ nhớ (mock). */
function createHarness() {
  const store = new Map<string, ContactInquiry>();
  const repo = mockOf(ContactInquiriesRepository);
  repo.save.mockImplementation((i: ContactInquiry) => {
    if (!i.id) i.id = uuid();
    store.set(i.id, i);
    return Promise.resolve(i);
  });
  repo.findById.mockImplementation((id: string) => Promise.resolve(store.get(id) ?? null));
  const clock = new FakeClock();
  const service = new ContactInquiriesService(repo, clock);
  const staff = makeUser('STAFF');
  return { store, repo, clock, service, staff, asStaff: authOf(staff) };
}

const validBody = {
  fullName: '  Nguyễn Văn A ',
  email: 'Khach@Example.com',
  phone: '0901234567',
  topic: 'NEW_PROJECT',
  propertyType: 'APARTMENT',
  message: 'Tôi muốn thiết kế căn hộ 2 phòng ngủ',
};

async function newInquiry(h: ReturnType<typeof createHarness>) {
  await h.service.create({
    fullName: 'Nguyễn Văn A',
    email: 'khach@example.com',
    phone: null,
    topic: 'NEW_PROJECT',
    propertyType: null,
    message: 'Xin tư vấn',
    website: null,
  });
  return [...h.store.values()][0];
}

describe('UT_ContactInquiry', () => {
  it('UT_ContactInquiry UTCID01 - khách gửi form hợp lệ → lưu yêu cầu NEW', async () => {
    const h = createHarness();
    const dto = await validateBody(CreateContactInquiryDto, validBody);
    expect(dto.ok).toBe(true);
    const v = (dto as { value: CreateContactInquiryDto }).value;

    const res = await h.service.create({
      fullName: v.fullName,
      email: v.email,
      phone: v.phone ?? null,
      topic: v.topic,
      propertyType: v.propertyType ?? null,
      message: v.message,
      website: v.website ?? null,
    });

    expect(res).toEqual({ message: CONTACT_INQUIRY_RECEIVED_MESSAGE });
    expect(h.store.size).toBe(1);
    expect([...h.store.values()][0]).toMatchObject({
      fullName: 'Nguyễn Văn A',
      email: 'khach@example.com',
      topic: 'NEW_PROJECT',
      status: 'NEW',
      assigneeId: null,
      handledAt: null,
    });
  });

  it('UT_ContactInquiry UTCID02 - email sai định dạng → bị từ chối (400 VALIDATION_ERROR, field email)', async () => {
    const h = createHarness();
    const result = await validateBody(CreateContactInquiryDto, { ...validBody, email: 'khong-phai-email' });
    expect(result.ok).toBe(false);
    expect(invalidFields(result)).toContain('email');
    expect(h.repo.save).not.toHaveBeenCalled();
  });

  it('UT_ContactInquiry UTCID03 - Staff nhận xử lý → gán cho Staff; IN_PROGRESS', async () => {
    const h = createHarness();
    const inquiry = await newInquiry(h);

    const updated = await h.service.update(inquiry.id, { assignToMe: true }, h.asStaff);

    expect(updated).toMatchObject({ assigneeId: h.staff.id, status: 'IN_PROGRESS', handledAt: null });
  });

  it('UT_ContactInquiry UTCID04 - Staff đánh dấu SPAM → trạng thái SPAM, ghi handledAt', async () => {
    const h = createHarness();
    const inquiry = await newInquiry(h);

    const updated = await h.service.update(inquiry.id, { status: 'SPAM' }, h.asStaff);

    expect(updated.status).toBe('SPAM');
    expect(updated.handledAt).toEqual(h.clock.now());
  });
});
