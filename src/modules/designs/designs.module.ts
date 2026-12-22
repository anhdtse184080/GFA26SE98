import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ApartmentsModule } from '../apartments/apartments.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { ContractsModule } from '../contracts/contracts.module.js';
import { ProductsModule } from '../products/products.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { QuotationsRepository } from '../quotations/quotations.repository.js';
import { UsersModule } from '../users/users.module.js';
import { CommentsRepository } from './comments.repository.js';
import { DesignCommentsService } from './design-comments.service.js';
import { DesignConceptsService } from './design-concepts.service.js';
import { DesignLayoutReopenService } from './design-layout-reopen.service.js';
import { DesignProductsService } from './design-products.service.js';
import { DesignQuantitiesService } from './design-quantities.service.js';
import { DesignRoomUploadsService } from './design-room-uploads.service.js';
import { DesignRoomsService } from './design-rooms.service.js';
import { DesignUploadsService } from './design-uploads.service.js';
import { DesignVersionsRepository } from './design-versions.repository.js';
import { DesignsController } from './designs.controller.js';
import { DesignsService } from './designs.service.js';
import { Comment } from './entities/comment.entity.js';
import { DesignAsset } from './entities/design-asset.entity.js';
import { DesignElement } from './entities/design-element.entity.js';
import { DesignVersion } from './entities/design-version.entity.js';
import { ProductSelection } from './entities/product-selection.entity.js';
import { RevisionRequest } from './entities/revision-request.entity.js';
import { RoomEditDraft } from './entities/room-edit-draft.entity.js';
import { RevisionRequestsRepository } from './revision-requests.repository.js';
import { RoomEditDraftsRepository } from './room-edit-drafts.repository.js';

/**
 * `design_versions`, `design_elements`, `design_assets`, `revision_requests`, `comments`.
 * Phụ thuộc `projects` (quyền xem dự án), `apartments` (tầng của căn nhà), `catalog` + `products`
 * (gán danh mục cho món theo tên block), `contracts` (giới hạn sửa Major theo hợp đồng), `users` (email khi khách mở
 * lại bản mặt bằng 2D).
 * `QuotationsRepository` (chỉ repository, không import `QuotationsModule` vì module đó đã import module này): khách mở
 * lại mặt bằng khi dự án QUOTING thì hủy báo giá mới nhất trong cùng transaction.
 * Duyệt bản RENDER_3D phát event `design.render-approved` (module quotations nghe, cùng transaction).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      DesignVersion,
      DesignElement,
      DesignAsset,
      RevisionRequest,
      Comment,
      ProductSelection,
      RoomEditDraft,
    ]),
    ProjectsModule,
    ApartmentsModule,
    CatalogModule,
    ProductsModule,
    ContractsModule,
    UsersModule,
  ],
  controllers: [DesignsController],
  providers: [
    DesignsService,
    DesignCommentsService,
    DesignConceptsService,
    DesignLayoutReopenService,
    DesignProductsService,
    DesignQuantitiesService,
    DesignUploadsService,
    DesignRoomsService,
    DesignRoomUploadsService,
    DesignVersionsRepository,
    CommentsRepository,
    RevisionRequestsRepository,
    RoomEditDraftsRepository,
    QuotationsRepository,
  ],
  exports: [
    DesignsService,
    DesignConceptsService,
    DesignProductsService,
    DesignCommentsService,
  ],
})
export class DesignsModule {}
