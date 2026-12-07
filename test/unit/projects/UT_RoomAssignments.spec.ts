import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ForbiddenError,
} from '../../../src/common/errors/index.js';
import { ProjectMember } from '../../../src/modules/projects/entities/project-member.entity.js';
import { RoomAssignment } from '../../../src/modules/projects/entities/room-assignment.entity.js';
import {
  authOf,
  build,
  caught,
  makeProject,
  makeUser,
  uuid,
} from '../../helpers/index.js';
import { createProjectsHarness } from './projects-harness.js';

function setup() {
  const lead = makeUser('DESIGNER');
  const memberA = makeUser('DESIGNER');
  const memberB = makeUser('DESIGNER');
  const project = makeProject('IN_DESIGN', { designerId: lead.id });
  const h = createProjectsHarness({
    users: [lead, memberA, memberB],
    projects: [project],
  });
  const rooms = [
    { id: uuid(), name: 'Phòng khách' },
    { id: uuid(), name: 'Phòng ngủ' },
  ];
  h.apartments.getWithRooms.mockResolvedValue({ rooms } as never);
  h.members.findMembers.mockResolvedValue(
    [memberA, memberB].map((u) =>
      build(ProjectMember, { id: uuid(), projectId: project.id, designerId: u.id }),
    ),
  );
  h.members.isMember.mockImplementation((_p, userId) =>
    Promise.resolve(userId === memberA.id || userId === memberB.id),
  );
  const assignment = (roomId: string, designerId: string) =>
    build(RoomAssignment, {
      id: uuid(),
      projectId: project.id,
      roomId,
      designerId,
      assignedById: lead.id,
    });
  return { h, lead, memberA, memberB, project, rooms, assignment };
}

describe('UT_RoomAssignments', () => {
  it('UT_RoomAssignments UTCID01 - Lead giao phòng cho Member → lưu room_assignments', async () => {
    const { h, lead, memberA, project, rooms } = setup();
    await h.team.updateRoomAssignments(project.id, authOf(lead), [
      { roomId: rooms[0].id, designerId: memberA.id },
    ]);
    expect(h.members.addAssignment).toHaveBeenCalledWith({
      projectId: project.id,
      roomId: rooms[0].id,
      designerId: memberA.id,
      assignedById: lead.id,
    });
    expect(h.uow.runs).toBe(1);
  });

  it('UT_RoomAssignments UTCID02 - giao lại phòng từ Member A sang Member B → nháp của A chuyển sang B (về DRAFT), không xóa', async () => {
    const { h, lead, memberA, memberB, project, rooms, assignment } = setup();
    const kitchen = rooms[0];
    h.members.findAssignments.mockResolvedValue([
      assignment(kitchen.id, memberA.id),
    ]);
    // A có 1 nháp ở phòng: repository đổi chủ sang B, đặt lại DRAFT và trả số nháp theo chủ cũ.
    h.members.transferDraftsOfRoom.mockResolvedValue([
      { fromDesignerId: memberA.id, count: 1 },
    ]);

    const result = await h.team.updateRoomAssignments(project.id, authOf(lead), [
      { roomId: kitchen.id, designerId: memberB.id },
    ]);

    expect(h.members.transferDraftsOfRoom).toHaveBeenCalledWith(
      project.id,
      kitchen.id,
      memberB.id,
    );
    expect(h.members.saveAssignment).toHaveBeenCalledWith(
      expect.objectContaining({ roomId: kitchen.id, designerId: memberB.id }),
    );
    expect(result.movedDrafts).toEqual([
      {
        roomId: kitchen.id,
        fromDesignerId: memberA.id,
        toDesignerId: memberB.id,
        count: 1,
      },
    ]);
    expect(h.uow.runs).toBe(1);
  });

  it('UT_RoomAssignments UTCID03 - giao lại phòng cho Lead (Take over) → nháp chuyển sang Lead (về DRAFT)', async () => {
    const { h, lead, memberA, project, rooms, assignment } = setup();
    h.members.findAssignments.mockResolvedValue([
      assignment(rooms[1].id, memberA.id),
    ]);
    h.members.transferDraftsOfRoom.mockResolvedValue([
      { fromDesignerId: memberA.id, count: 2 },
    ]);

    const result = await h.team.updateRoomAssignments(project.id, authOf(lead), [
      { roomId: rooms[1].id, designerId: lead.id },
    ]);

    // transferDraftsOfRoom chuyển chủ nháp sang Lead và đặt lại DRAFT (ở repository).
    expect(h.members.transferDraftsOfRoom).toHaveBeenCalledWith(
      project.id,
      rooms[1].id,
      lead.id,
    );
    expect(result.movedDrafts).toEqual([
      {
        roomId: rooms[1].id,
        fromDesignerId: memberA.id,
        toDesignerId: lead.id,
        count: 2,
      },
    ]);
  });

  it('UT_RoomAssignments UTCID06 - bỏ giao phòng (designerId null) → nháp chuyển sang Lead (về DRAFT), không xóa', async () => {
    const { h, lead, memberA, project, rooms, assignment } = setup();
    h.members.findAssignments.mockResolvedValue([
      assignment(rooms[0].id, memberA.id),
    ]);

    await h.team.updateRoomAssignments(project.id, authOf(lead), [
      { roomId: rooms[0].id, designerId: null },
    ]);

    expect(h.members.transferDraftsOfRoom).toHaveBeenCalledWith(
      project.id,
      rooms[0].id,
      lead.id,
    );
    expect(h.members.removeAssignment).toHaveBeenCalledWith(
      project.id,
      rooms[0].id,
    );
  });

  it('UT_RoomAssignments UTCID07 - phòng không có nháp / giao lại đúng người cũ → movedDrafts rỗng, không đổi gì', async () => {
    const { h, lead, memberA, memberB, project, rooms, assignment } = setup();
    h.members.findAssignments.mockResolvedValue([
      assignment(rooms[0].id, memberA.id),
    ]);

    const result = await h.team.updateRoomAssignments(project.id, authOf(lead), [
      { roomId: rooms[0].id, designerId: memberA.id }, // giữ nguyên
      { roomId: rooms[1].id, designerId: memberB.id }, // chưa có nháp
    ]);

    expect(h.members.transferDraftsOfRoom).toHaveBeenCalledTimes(1);
    expect(h.members.transferDraftsOfRoom).toHaveBeenCalledWith(
      project.id,
      rooms[1].id,
      memberB.id,
    );
    expect(result.movedDrafts).toEqual([]);
    expect(result.assignments).toHaveLength(1);
  });

  it('UT_RoomAssignments UTCID04 - người gọi là Member → ForbiddenError NOT_PROJECT_DESIGNER', async () => {
    const { h, memberA, project, rooms } = setup();
    const error = await caught(
      h.team.updateRoomAssignments(project.id, authOf(memberA), [
        { roomId: rooms[0].id, designerId: memberA.id },
      ]),
    );
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.code).toBe('NOT_PROJECT_DESIGNER');
    expect(h.uow.runs).toBe(0);
  });

  it('UT_RoomAssignments UTCID05 - Designer không thuộc đội → BusinessRuleError DESIGNER_NOT_IN_PROJECT', async () => {
    const { h, lead, project, rooms } = setup();
    const error = await caught(
      h.team.updateRoomAssignments(project.id, authOf(lead), [
        { roomId: rooms[0].id, designerId: uuid() },
      ]),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('DESIGNER_NOT_IN_PROJECT');
    expect(h.members.addAssignment).not.toHaveBeenCalled();
  });
});
