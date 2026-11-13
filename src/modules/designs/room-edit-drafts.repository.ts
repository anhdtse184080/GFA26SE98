import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { TransactionContext } from '../../database/transaction-context.js';
import { RoomEditDraft } from './entities/room-edit-draft.entity.js';

/** `room_edit_drafts`. */
@Injectable()
export class RoomEditDraftsRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(RoomEditDraft);
  }

  /** Kèm phòng và tên designer. `designerId`: chỉ nháp của người đó. */
  findByVersion(
    designVersionId: string,
    designerId?: string,
  ): Promise<RoomEditDraft[]> {
    return this.repo.find({
      where: designerId ? { designVersionId, designerId } : { designVersionId },
      relations: { room: true, designer: { user: true } },
      order: { updatedAt: 'ASC', id: 'ASC' },
    });
  }

  findByVersionAndRoom(
    designVersionId: string,
    roomId: string,
  ): Promise<RoomEditDraft | null> {
    return this.repo.findOne({ where: { designVersionId, roomId } });
  }

  /** Còn nháp nào giữ file DXF Member upload này không (để xóa file cũ). */
  existsBySourceFileKey(sourceFileKey: string): Promise<boolean> {
    return this.repo.exists({ where: { sourceFileKey } });
  }

  findByIds(ids: readonly string[]): Promise<RoomEditDraft[]> {
    if (!ids.length) return Promise.resolve([]);
    return this.repo.find({ where: { id: In([...ids]) } });
  }

  /** Bỏ quan hệ đã tải để `design_version_id`, `designer_id` lấy theo cột. */
  save(draft: RoomEditDraft): Promise<RoomEditDraft> {
    return this.repo.save(
      Object.assign(new RoomEditDraft(), draft, {
        room: undefined,
        designer: undefined,
        designVersion: undefined,
      }),
    );
  }

  async remove(ids: readonly string[]): Promise<void> {
    if (ids.length) await this.repo.delete({ id: In([...ids]) });
  }
}
