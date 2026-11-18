import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import {
  COST_CATEGORIES,
  type CostCategory,
} from '../../catalog/entities/product-category.entity.js';
import { ProductSelection } from '../../designs/entities/product-selection.entity.js';
import {
  PRODUCT_UNITS,
  Product,
  type ProductUnit,
} from '../../products/entities/product.entity.js';
import { SupplierProfile } from '../../users/entities/supplier-profile.entity.js';
import { Quotation } from './quotation.entity.js';

/**
 * Dòng báo giá: snapshot một `product_selections` lúc tạo báo giá (tên, đơn vị, số lượng, giá lúc chọn).
 * `product_id`, `supplier_id` là cột snapshot (giữ lịch sử khi sản phẩm / selection đổi).
 */
@Entity({ name: 'quotation_items' })
@Index('idx_quotation_items_quotation_id', ['quotationId'])
@Check(
  'chk_quotation_items_cost_category',
  sqlIn('cost_category', COST_CATEGORIES),
)
@Check('chk_quotation_items_unit', sqlIn('unit', PRODUCT_UNITS))
export class QuotationItem {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_quotation_items',
  })
  id: string;

  @Column({ name: 'quotation_id', type: 'uuid' })
  quotationId: string;

  @ManyToOne(() => Quotation, (q) => q.items, { nullable: false })
  @JoinColumn({
    name: 'quotation_id',
    foreignKeyConstraintName: 'fk_quotation_items_quotation_id',
  })
  quotation?: Relation<Quotation>;

  @Column({ name: 'product_selection_id', type: 'uuid' })
  productSelectionId: string;

  @ManyToOne(() => ProductSelection, { nullable: false })
  @JoinColumn({
    name: 'product_selection_id',
    foreignKeyConstraintName: 'fk_quotation_items_product_selection_id',
  })
  productSelection?: Relation<ProductSelection>;

  @Column({ name: 'product_id', type: 'uuid' })
  productId: string;

  @ManyToOne(() => Product, { nullable: false })
  @JoinColumn({
    name: 'product_id',
    foreignKeyConstraintName: 'fk_quotation_items_product_id',
  })
  product?: Relation<Product>;

  @Column({ name: 'supplier_id', type: 'uuid' })
  supplierId: string;

  /** Chỉ đọc (tên công ty khi xuất BOM). */
  @ManyToOne(() => SupplierProfile, { nullable: false })
  @JoinColumn({
    name: 'supplier_id',
    referencedColumnName: 'userId',
    foreignKeyConstraintName: 'fk_quotation_items_supplier_id',
  })
  supplier?: Relation<SupplierProfile>;

  @Column({ name: 'product_name_snapshot', type: 'varchar', length: 255 })
  productNameSnapshot: string;

  @Column({ name: 'cost_category', type: 'varchar', length: 20 })
  costCategory: CostCategory;

  @Column({ name: 'unit', type: 'varchar', length: 10 })
  unit: ProductUnit;

  @Column({ name: 'quantity', type: 'numeric', precision: 12, scale: 2 })
  quantity: string;

  /** = `product_selections.unit_price_snapshot` (giá lúc chọn, quy tắc 9). */
  @Column({ name: 'unit_price', type: 'numeric', precision: 15, scale: 2 })
  unitPrice: string;

  @Column({ name: 'line_total', type: 'numeric', precision: 15, scale: 2 })
  lineTotal: string;
}
