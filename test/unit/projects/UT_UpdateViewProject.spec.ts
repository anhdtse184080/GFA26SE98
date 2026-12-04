import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  NotFoundError,
} from '../../../src/common/errors/index.js';
import {
  authOf,
  caught,
  makeProject,
  makeUser,
} from '../../helpers/index.js';
import { createProjectsHarness } from './projects-harness.js';

describe('UT_UpdateViewProject', () => {
  it('UT_UpdateViewProject UTCID01 - dự án DRAFT, Staff phụ trách sửa → trường dự án được cập nhật', async () => {
    const staff = makeUser('STAFF');
    const project = makeProject('DRAFT', { staffId: staff.id });
    const h = createProjectsHarness({ users: [staff], projects: [project] });

    const updated = await h.projects.update(project.id, authOf(staff), {
      title: 'Tên mới',
      householdSize: 4,
    });

    expect(updated).toMatchObject({ title: 'Tên mới', householdSize: 4 });
    expect(h.projectsRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: project.id, title: 'Tên mới' }),
    );
  });

  it('UT_UpdateViewProject UTCID02 - dự án không ở DRAFT → BusinessRuleError PROJECT_NOT_EDITABLE', async () => {
    const staff = makeUser('STAFF');
    const project = makeProject('IN_DESIGN', { staffId: staff.id });
    const h = createProjectsHarness({ users: [staff], projects: [project] });

    const error = await caught(
      h.projects.update(project.id, authOf(staff), { title: 'X' }),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('PROJECT_NOT_EDITABLE');
    expect(h.projectsRepo.save).not.toHaveBeenCalled();
  });

  it('UT_UpdateViewProject UTCID03 - Customer xem dự án của mình → trả về chi tiết dự án', async () => {
    const customer = makeUser('CUSTOMER');
    const project = makeProject('DRAFT', { customerId: customer.id });
    const h = createProjectsHarness({ users: [customer], projects: [project] });

    const detail = await h.projects.getDetail(project.id, authOf(customer));
    expect(detail.project.id).toBe(project.id);
    expect(detail.apartment).toBeNull();
    expect(detail.myProjectRole).toBeNull();
  });

  it('UT_UpdateViewProject UTCID04 - Customer xem dự án của customer khác → bị chặn (code thật NotFoundError PROJECT_NOT_FOUND, không lộ dự án tồn tại)', async () => {
    const customer = makeUser('CUSTOMER');
    const project = makeProject('DRAFT'); // customerId khác
    const h = createProjectsHarness({ users: [customer], projects: [project] });

    const error = await caught(h.projects.getDetail(project.id, authOf(customer)));
    // Excel ghi ForbiddenError; code thật trả 404 PROJECT_NOT_FOUND.
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('PROJECT_NOT_FOUND');
  });

  it('UT_UpdateViewProject UTCID05 - Designer không thuộc đội xem dự án → bị chặn (code thật NotFoundError PROJECT_NOT_FOUND)', async () => {
    const designer = makeUser('DESIGNER');
    const project = makeProject('IN_DESIGN'); // Lead là người khác
    const h = createProjectsHarness({ users: [designer], projects: [project] });
    h.members.isMember.mockResolvedValue(false);

    const error = await caught(h.projects.getDetail(project.id, authOf(designer)));
    // Excel ghi ForbiddenError; code thật trả 404 PROJECT_NOT_FOUND.
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('PROJECT_NOT_FOUND');
    expect(h.members.isMember).toHaveBeenCalledWith(project.id, designer.id);
  });

  it('UT_UpdateViewProject UTCID06 - Designer liệt kê dự án → chỉ dự án mình là Lead / Member', async () => {
    const designer = makeUser('DESIGNER');
    const led = makeProject('IN_DESIGN', { designerId: designer.id });
    const memberOf = makeProject('IN_DESIGN');
    const h = createProjectsHarness({ users: [designer] });
    h.projectsRepo.search.mockResolvedValue({
      items: [led, memberOf],
      total: 2,
      page: 1,
      limit: 20,
    } as never);
    h.members.findMemberProjectIds.mockResolvedValue(new Set([memberOf.id]));

    const page = await h.projects.list(authOf(designer), { page: 1, limit: 20 });

    expect(h.projectsRepo.search).toHaveBeenCalledWith(
      expect.objectContaining({ designerOrMemberId: designer.id }),
      { page: 1, limit: 20 },
    );
    expect(
      page.items.map((i) => [i.project.id, i.myProjectRole]),
    ).toEqual([
      [led.id, 'LEAD'],
      [memberOf.id, 'MEMBER'],
    ]);
  });
});
