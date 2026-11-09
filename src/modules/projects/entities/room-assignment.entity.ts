import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
  Unique,
} from 'typeorm';
import { Room } from '../../apartments/entities/room.entity.js';
import { DesignerProfile } from '../../users/entities/designer-profile.entity.js';
import { User } from '../../users/entities/user.entity.js';
import { Project } from './project.entity.js';

/** Phòng giao cho một designer của dự án (Lead hoặc Member); mỗi phòng tối đa một người. */
@Entity({ name: 'room_assignments' })
@Unique('uq_room_assignments_project_id_room_id', ['projectId', 'roomId'])
export class RoomAssignment {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_room_assignments',
  })
  id: string;

  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @ManyToOne(() => Project, { nullable: false })
  @JoinColumn({
    name: 'project_id',
    foreignKeyConstraintName: 'fk_room_assignments_project_id',
  })
  project?: Relation<Project>;

  @Column({ name: 'room_id', type: 'uuid' })
  roomId: string;

  @ManyToOne(() => Room, { nullable: false })
  @JoinColumn({
    name: 'room_id',
    foreignKeyConstraintName: 'fk_room_assignments_room_id',
  })
  room?: Relation<Room>;

  @Column({ name: 'designer_id', type: 'uuid' })
  designerId: string;

  @ManyToOne(() => DesignerProfile, { nullable: false })
  @JoinColumn({
    name: 'designer_id',
    referencedColumnName: 'userId',
    foreignKeyConstraintName: 'fk_room_assignments_designer_id',
  })
  designer?: Relation<DesignerProfile>;

  @Column({ name: 'assigned_by', type: 'uuid' })
  assignedById: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'assigned_by',
    foreignKeyConstraintName: 'fk_room_assignments_assigned_by',
  })
  assignedBy?: Relation<User>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
