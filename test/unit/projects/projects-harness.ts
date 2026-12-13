import { ApartmentsService } from '../../../src/modules/apartments/apartments.service.js';
import { DesignStylesService } from '../../../src/modules/design-styles/design-styles.service.js';
import { OtpService } from '../../../src/modules/otp/otp.service.js';
import type { Project } from '../../../src/modules/projects/entities/project.entity.js';
import { ProjectMembersRepository } from '../../../src/modules/projects/project-members.repository.js';
import { ProjectTeamService } from '../../../src/modules/projects/project-team.service.js';
import { ProjectsRepository } from '../../../src/modules/projects/projects.repository.js';
import { ProjectsService } from '../../../src/modules/projects/projects.service.js';
import type { User } from '../../../src/modules/users/entities/user.entity.js';
import { UsersService } from '../../../src/modules/users/users.service.js';
import {
  FakeClock,
  FakeMailer,
  fakeConfig,
  fakeUnitOfWork,
  inMemoryUsersRepository,
  mockOf,
} from '../../helpers/index.js';
import { ProjectNotificationsService } from '../../../src/modules/projects/project-notifications.service.js';

/**
 * ProjectsService + ProjectTeamService thật. UsersService thật trên UsersRepository trong bộ nhớ;
 * ProjectsRepository giữ dự án trong Map (findById / save / createIfCodeAvailable); các repository khác mock.
 */
export function createProjectsHarness(
  options: { users?: User[]; projects?: Project[] } = {},
) {
  const clock = new FakeClock();
  const mailer = new FakeMailer();
  const uow = fakeUnitOfWork();
  const config = fakeConfig();
  const { repo: usersRepo, store: userStore } = inMemoryUsersRepository(
    options.users ?? [],
  );
  const users = new UsersService(
    usersRepo,
    mockOf(OtpService),
    uow,
    clock,
    mailer,
    config,
  );

  const projectStore = new Map<string, Project>(
    (options.projects ?? []).map((p) => [p.id, p]),
  );
  const projectsRepo = mockOf(ProjectsRepository);
  projectsRepo.findById.mockImplementation((id: string) =>
    Promise.resolve(projectStore.get(id) ?? null),
  );
  projectsRepo.save.mockImplementation((p: Project) => {
    projectStore.set(p.id, p);
    return Promise.resolve(p);
  });

  const members = mockOf(ProjectMembersRepository);
  members.findMembers.mockResolvedValue([]);
  members.findAssignments.mockResolvedValue([]);
  members.isMember.mockResolvedValue(false);
  members.findAssignedRoomIds.mockResolvedValue([]);
  members.reassignRoomsOfDesigner.mockResolvedValue([]);
  members.transferDraftsOfRoom.mockResolvedValue([]);
  members.findMemberProjectIds.mockResolvedValue(new Set());
  members.findAssignmentsOfDesigner.mockResolvedValue([]);

  const apartments = mockOf(ApartmentsService);
  const styles = mockOf(DesignStylesService);
  const projects = new ProjectsService(
    projectsRepo,
    members,
    apartments,
    users,
    styles,
    clock,
    config,
  );
  const team = new ProjectTeamService(
    members,
    projects,
    apartments,
    users,
    uow,
    clock,
    new ProjectNotificationsService(users, mailer),
  );
  return {
    mailer,
    projects,
    team,
    users,
    usersRepo,
    userStore,
    projectsRepo,
    projectStore,
    members,
    apartments,
    styles,
    clock,
    uow,
  };
}
