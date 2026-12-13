import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  RequestValidationError,
} from '../../../src/common/errors/index.js';
import { ProjectMember } from '../../../src/modules/projects/entities/project-member.entity.js';
import {
  authOf,
  build,
  caught,
  makeDesignerProfile,
  makeProject,
  makeUser,
  uuid,
} from '../../helpers/index.js';
import { createProjectsHarness } from './projects-harness.js';

const memberRow = (projectId: string, designerId: string) =>
  build(ProjectMember, { id: uuid(), projectId, designerId, createdAt: new Date() });

function setup(status: Parameters<typeof makeProject>[0] = 'DRAFT', leadId: string | null = null) {
  const staff = makeUser('STAFF');
  const project = makeProject(status, { staffId: staff.id, designerId: leadId });
  const h = createProjectsHarness({ users: [staff], projects: [project] });
  h.members.addMember.mockImplementation((m) =>
    Promise.resolve(memberRow(m.projectId, m.designerId)),
  );
  return { h, staff, project, actor: authOf(staff) };
}

describe('UT_ProjectTeam', () => {
  it('UT_ProjectTeam UTCID01 - Designer ACTIVE, đang nhận việc; Staff phụ trách giao → Designer thành Lead', async () => {
    const { h, project, actor } = setup();
    const designer = makeUser('DESIGNER');
    h.userStore.set(designer.id, designer);

    const result = await h.team.assignLead(project.id, actor, designer.id);

    expect(result.designerId).toBe(designer.id);
    expect(result.designerAssignedAt).toEqual(h.clock.now());
    expect(h.projectsRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: project.id, designerId: designer.id }),
    );
    expect(h.uow.runs).toBe(1);
    expect(h.mailer.sentTo(designer.email)).toHaveLength(1);
  });

  it('UT_ProjectTeam UTCID02 - Designer is_available = false → BusinessRuleError DESIGNER_NOT_AVAILABLE', async () => {
    const { h, project, actor } = setup();
    const designer = makeUser('DESIGNER');
    designer.designerProfile = makeDesignerProfile({
      userId: designer.id,
      isAvailable: false,
    });
    h.userStore.set(designer.id, designer);

    const error = await caught(h.team.assignLead(project.id, actor, designer.id));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('DESIGNER_NOT_AVAILABLE');
    expect(h.projectsRepo.save).not.toHaveBeenCalled();
  });

  it('UT_ProjectTeam UTCID03 - PUT team với leadId và memberIds mới → thay đội trong một transaction; phòng của người rời đội chuyển về Lead', async () => {
    const oldLead = makeUser('DESIGNER');
    const newLead = makeUser('DESIGNER');
    const member = makeUser('DESIGNER');
    const { h, project, actor } = setup('IN_DESIGN', oldLead.id);
    for (const u of [oldLead, newLead, member]) h.userStore.set(u.id, u);
    const room = { id: uuid(), name: 'Phòng khách' };
    h.members.reassignRoomsOfDesigner.mockImplementation((_p, from) =>
      Promise.resolve(from === oldLead.id ? [{ room }] : []) as never,
    );

    const result = await h.team.replaceTeam(project.id, actor, {
      leadId: newLead.id,
      memberIds: [member.id],
    });

    expect(h.uow.runs).toBe(1);
    expect(project.designerId).toBe(newLead.id);
    expect(h.members.addMember).toHaveBeenCalledWith({
      projectId: project.id,
      designerId: member.id,
      addedById: actor.id,
    });
    expect(h.members.reassignRoomsOfDesigner).toHaveBeenCalledWith(
      project.id,
      oldLead.id,
      newLead.id,
      actor.id,
    );
    expect(h.members.transferDraftsOfDesigner).toHaveBeenCalledWith(
      project.id,
      oldLead.id,
      newLead.id,
    );
    expect(result.reassignedRooms).toEqual([
      { room, fromDesignerId: oldLead.id, toDesignerId: newLead.id },
    ]);
  });

  it('UT_ProjectTeam UTCID04 - Lead cũng nằm trong memberIds → bị từ chối 400 (RequestValidationError)', async () => {
    const { h, project, actor } = setup();
    const lead = uuid();
    const error = await caught(
      h.team.replaceTeam(project.id, actor, { leadId: lead, memberIds: [lead] }),
    );
    expect(error).toBeInstanceOf(RequestValidationError);
    expect(h.uow.runs).toBe(0);
  });

  it('UT_ProjectTeam UTCID05 - thêm Member đã có trong đội → ConflictError PROJECT_MEMBER_EXISTS', async () => {
    const lead = uuid();
    const { h, project, actor } = setup('IN_DESIGN', lead);
    const existing = uuid();
    h.members.findMembers.mockResolvedValue([memberRow(project.id, existing)]);

    const error = await caught(h.team.addMember(project.id, actor, existing));
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('PROJECT_MEMBER_EXISTS');
    expect(h.members.addMember).not.toHaveBeenCalled();
  });

  it('UT_ProjectTeam UTCID06 - bỏ Lead hiện tại → BusinessRuleError LEAD_REPLACEMENT_REQUIRED', async () => {
    const lead = uuid();
    const { h, project, actor } = setup('IN_DESIGN', lead);
    const error = await caught(h.team.removeMember(project.id, actor, lead));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('LEAD_REPLACEMENT_REQUIRED');
  });

  it('UT_ProjectTeam UTCID07 - Designer gọi đổi đội → ForbiddenError TEAM_MANAGED_BY_STAFF', async () => {
    const designer = makeUser('DESIGNER');
    const { h, project } = setup('IN_DESIGN', designer.id);
    const error = await caught(
      h.team.replaceTeam(project.id, authOf(designer), {
        leadId: designer.id,
        memberIds: [],
      }),
    );
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.code).toBe('TEAM_MANAGED_BY_STAFF');
  });

  it('UT_ProjectTeam UTCID08 - dự án COMPLETED → BusinessRuleError INVALID_PROJECT_STATUS', async () => {
    const { h, project, actor } = setup('COMPLETED', uuid());
    const error = await caught(
      h.team.replaceTeam(project.id, actor, { leadId: uuid(), memberIds: [] }),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('INVALID_PROJECT_STATUS');
    expect(h.uow.runs).toBe(0);
  });
});
