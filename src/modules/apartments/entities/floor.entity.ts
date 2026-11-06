import {
  Check,
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
  Unique,
} from 'typeorm';
import { Apartment } from './apartment.entity.js';

/** Chiều cao tầng mặc định (sàn đến sàn), mm. */
export const DEFAULT_FLOOR_HEIGHT_MM = 3000;

/**
 * Tầng của căn nhà (DB_CONTEXT v8). Căn hộ một tầng có đúng 1 dòng `level = 1`.
 * Các tầng dùng chung gốc toạ độ (0,0) của bản vẽ AutoCAD, hệ thống không tự dời.
 * Tầng mới tạo khi tạo căn (Tầng 1) hoặc khi Designer upload bản vẽ cho tầng chưa có.
 */
@Entity({ name: 'floors' })
@Unique('uq_floors_apartment_id_level', ['apartmentId', 'level'])
@Check('chk_floors_floor_height_mm', '"floor_height_mm" > 0')
export class Floor {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'pk_floors' })
  id: string;

  @Column({ name: 'apartment_id', type: 'uuid' })
  apartmentId: string;

  @ManyToOne(() => Apartment, (apartment) => apartment.floors, {
    nullable: false,
  })
  @JoinColumn({
    name: 'apartment_id',
    foreignKeyConstraintName: 'fk_floors_apartment_id',
  })
  apartment?: Relation<Apartment>;

  /** Số tầng: 1 = tầng trệt; âm = tầng hầm. UQ theo căn. */
  @Column({ name: 'level', type: 'int' })
  level: number;

  @Column({ name: 'name', type: 'varchar', length: 100 })
  name: string;

  /** Chiều cao tầng (sàn đến sàn), mm: frontend cộng dồn để xếp các tầng trong 3D. */
  @Column({
    name: 'floor_height_mm',
    type: 'int',
    default: DEFAULT_FLOOR_HEIGHT_MM,
  })
  floorHeightMm: number;

  /** Tầng thấp nhất trong danh sách (tầng mặc định khi không chỉ định). */
  static lowest<T extends Pick<Floor, 'level'>>(
    floors: readonly T[],
  ): T | null {
    return floors.reduce<T | null>(
      (min, f) => (min === null || f.level < min.level ? f : min),
      null,
    );
  }
}
