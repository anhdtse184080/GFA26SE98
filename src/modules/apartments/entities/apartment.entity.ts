import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  type Relation,
  UpdateDateColumn,
} from 'typeorm';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import { User } from '../../users/entities/user.entity.js';
import { Floor } from './floor.entity.js';
import { Room } from './room.entity.js';

/** `APARTMENT` = căn hộ chung cư, `HOUSE` = nhà nhiều tầng (chỉ để hiển thị; cả hai đều có thể nhiều tầng). */
export const PROPERTY_TYPES = ['APARTMENT', 'HOUSE'] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];

/** Căn nhà của customer (căn hộ chung cư hoặc nhà nhiều tầng). `owner_id` không đổi sau khi tạo. */
@Entity({ name: 'apartments' })
@Check('chk_apartments_property_type', sqlIn('property_type', PROPERTY_TYPES))
@Index('idx_apartments_owner_id', ['ownerId'])
@Check('chk_apartments_net_area', '"net_area" > 0')
@Check('chk_apartments_bedroom_count', '"bedroom_count" >= 0')
@Check('chk_apartments_bathroom_count', '"bathroom_count" >= 0')
export class Apartment {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_apartments',
  })
  id: string;

  @Column({ name: 'owner_id', type: 'uuid' })
  ownerId: string;

  /** Chỉ đọc (họ tên, email chủ căn). */
  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'owner_id',
    foreignKeyConstraintName: 'fk_apartments_owner_id',
  })
  owner?: Relation<User>;

  @Column({
    name: 'property_type',
    type: 'varchar',
    length: 20,
    default: 'APARTMENT',
  })
  propertyType: PropertyType;

  @Column({ name: 'building_name', type: 'varchar', length: 200 })
  buildingName: string;

  @Column({ name: 'address', type: 'varchar', length: 500 })
  address: string;

  @Column({ name: 'tower', type: 'varchar', length: 50, nullable: true })
  tower: string | null;

  @Column({ name: 'unit_no', type: 'varchar', length: 50 })
  unitNo: string;

  @Column({ name: 'floor_no', type: 'smallint', nullable: true })
  floorNo: number | null;

  @Column({ name: 'layout_code', type: 'varchar', length: 50, nullable: true })
  layoutCode: string | null;

  /** Diện tích thông thủy (m²), NUMERIC(8,2) → string. */
  @Column({ name: 'net_area', type: 'numeric', precision: 8, scale: 2 })
  netArea: string;

  @Column({ name: 'bedroom_count', type: 'smallint', nullable: true })
  bedroomCount: number | null;

  @Column({ name: 'bathroom_count', type: 'smallint', nullable: true })
  bathroomCount: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @OneToMany(() => Room, (room) => room.apartment)
  rooms?: Relation<Room[]>;

  @OneToMany(() => Floor, (floor) => floor.apartment)
  floors?: Relation<Floor[]>;

  /** `undefined` = giữ nguyên, `null` = xóa (cột nullable). Không đổi `owner_id`. */
  update(patch: ApartmentPatch): void {
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) Object.assign(this, { [key]: value });
    }
  }
}

export type ApartmentPatch = Partial<
  Pick<
    Apartment,
    | 'propertyType'
    | 'buildingName'
    | 'address'
    | 'tower'
    | 'unitNo'
    | 'floorNo'
    | 'layoutCode'
    | 'netArea'
    | 'bedroomCount'
    | 'bathroomCount'
  >
>;
