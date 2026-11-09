import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
  Unique,
} from 'typeorm';
import { DesignerProfile } from '../../users/entities/designer-profile.entity.js';
import { User } from '../../users/entities/user.entity.js';
import { Project } from './project.entity.js';

/** Designer được Lead mời thêm vào dự án (Member). Lead vẫn là `projects.designer_id`, không có dòng ở bảng này. */
@Entity({ name: 'project_members' })
@Unique('uq_project_members_project_id_designer_id', [
  'projectId',
  'designerId',
])
@Index('idx_project_members_designer_id', ['designerId'])
export class ProjectMember {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_project_members',
  })
  id: string;

  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @ManyToOne(() => Project, { nullable: false })
  @JoinColumn({
    name: 'project_id',
    foreignKeyConstraintName: 'fk_project_members_project_id',
  })
  project?: Relation<Project>;

  @Column({ name: 'designer_id', type: 'uuid' })
  designerId: string;

  @ManyToOne(() => DesignerProfile, { nullable: false })
  @JoinColumn({
    name: 'designer_id',
    referencedColumnName: 'userId',
    foreignKeyConstraintName: 'fk_project_members_designer_id',
  })
  designer?: Relation<DesignerProfile>;

  @Column({ name: 'added_by', type: 'uuid' })
  addedById: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'added_by',
    foreignKeyConstraintName: 'fk_project_members_added_by',
  })
  addedBy?: Relation<User>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
