import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ApartmentsModule } from '../apartments/apartments.module.js';
import { DesignStylesModule } from '../design-styles/design-styles.module.js';
import { UsersModule } from '../users/users.module.js';
import { ProjectMember } from './entities/project-member.entity.js';
import { Project } from './entities/project.entity.js';
import { RoomAssignment } from './entities/room-assignment.entity.js';
import { ProjectMembersRepository } from './project-members.repository.js';
import { ProjectNotificationsService } from './project-notifications.service.js';
import { ProjectTeamService } from './project-team.service.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsRepository } from './projects.repository.js';
import { ProjectsService } from './projects.service.js';

/** `projects`. Phụ thuộc `apartments`, `users` (chủ căn), `design-styles`. */
@Module({
  imports: [
    TypeOrmModule.forFeature([Project, ProjectMember, RoomAssignment]),
    ApartmentsModule,
    UsersModule,
    DesignStylesModule,
  ],
  controllers: [ProjectsController],
  providers: [
    ProjectsService,
    ProjectTeamService,
    ProjectNotificationsService,
    ProjectsRepository,
    ProjectMembersRepository,
  ],
  exports: [ProjectsService, ProjectNotificationsService],
})
export class ProjectsModule {}
