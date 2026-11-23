import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { type RoleCode, roleCodeOf } from '../../common/auth/role-code.js';
import {
  BadRequestError,
  BusinessRuleError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/index.js';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import {
  FILE_STORAGE,
  type FileStorage,
} from '../../common/ports/file-storage.js';
import { detectImageType } from '../../common/upload/image-type.js';
import {
  normalizeUploadedFileName,
  type UploadedFileData,
} from '../../common/upload/single-file-upload.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { DesignsService } from '../designs/designs.service.js';
import {
  type ProjectChatLink,
  ProjectsService,
} from '../projects/projects.service.js';
import type { User } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { ConversationsRepository } from './conversations.repository.js';
import { Conversation } from './entities/conversation.entity.js';
import type { Message } from './entities/message.entity.js';
import { MessagesRepository } from './messages.repository.js';

const MB = 1024 * 1024;
/** Dung lượng tối đa một file đính kèm. */
export const MAX_CHAT_ATTACHMENT_BYTES = 20 * MB;
const ALLOWED_ATTACHMENTS =
  '.png, .jpg, .jpeg, .webp, .pdf, .docx, .xlsx, .dxf, .zip';
const PDF_SIGNATURE = Buffer.from('%PDF-', 'ascii');
const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const DXF_BINARY_SIGNATURE = Buffer.from('AutoCAD Binary DXF', 'ascii');
/** File dạng zip: phân biệt theo đuôi (DOCX, XLSX là zip). */
const ZIP_BASED_TYPES: Readonly<Record<string, string>> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  zip: 'application/zip',
};
const FILE_EXTENSION = /\.([a-z0-9]+)$/i;

/** File đính kèm sai định dạng / quá dung lượng (controller dùng khi multer báo vượt `MAX_CHAT_ATTACHMENT_BYTES`). */
export function invalidChatAttachment(): BusinessRuleError {
  return new BusinessRuleError(
    'INVALID_CHAT_ATTACHMENT',
    'File đính kèm không đúng định dạng hoặc vượt dung lượng cho phép',
    { allowed: ALLOWED_ATTACHMENTS, maxBytes: MAX_CHAT_ATTACHMENT_BYTES },
  );
}

/** Cặp role chat được khi cùng dự án (khóa = hai role xếp theo bảng chữ cái), DB_CONTEXT §6 quy tắc 16. */
const PROJECT_ROLE_PAIRS: ReadonlySet<string> = new Set([
  'CUSTOMER|STAFF',
  'CUSTOMER|DESIGNER',
  'DESIGNER|DESIGNER',
  'DESIGNER|STAFF',
]);
/** Role được dùng chat (Admin không chat). */
const CHAT_ROLES: readonly RoleCode[] = [
  'CUSTOMER',
  'STAFF',
  'DESIGNER',
  'SUPPLIER',
];

export const CHAT_MESSAGE_CREATED_EVENT = 'chat.message-created';
export const CHAT_CONVERSATION_READ_EVENT = 'chat.conversation-read';

/** Payload event (phát sau commit; `ChatGateway` đẩy tới room `user:<id>` của hai bên). */
export interface ChatMessageCreatedEvent {
  participantIds: [string, string];
  message: Message;
}
export interface ChatConversationReadEvent {
  participantIds: [string, string];
  conversationId: string;
  userId: string;
  lastReadAt: Date;
}

/** Người trong danh bạ chat của actor. */
export interface ChatContact {
  user: User;
  sharedProjects: ProjectChatLink[];
  conversationId: string | null;
}

/** Hội thoại nhìn từ phía actor. */
export interface ConversationView {
  conversation: Conversation;
  otherUser: User;
  lastMessage: Message | null;
  unreadCount: number;
  /** Còn quan hệ được chat và người kia ACTIVE. */
  canSend: boolean;
  sharedProjects: ProjectChatLink[];
  myLastReadAt: Date | null;
  otherLastReadAt: Date | null;
}

export interface SendMessageInput {
  content?: string;
  projectId?: string;
  designVersionId?: string;
}

/** Dữ liệu dùng chung khi xét quyền chat của actor (đọc một lần cho cả danh sách). */
interface ChatContext {
  actor: AuthUser;
  self: User;
  links: ProjectChatLink[];
}

interface ChatRelation {
  allowed: boolean;
  sharedProjects: ProjectChatLink[];
}

interface DetectedAttachment {
  ext: string;
  contentType: string;
}

/**
 * Chat 1-1 (DB_CONTEXT §4.8, §6 quy tắc 16). Quyền chat suy từ dự án chung (`ProjectsService`) hoặc quan hệ
 * Designer – Supplier đối tác. Gửi / đọc qua REST; đẩy realtime bằng event sau commit (`ChatGateway`).
 * Gọi video ở `VideoCallsService` (tách vì vượt ~600 dòng), dùng `getSendableConversation`, `appendSystemMessage`.
 */
@Injectable()
export class ChatService {
  constructor(
    private readonly conversations: ConversationsRepository,
    private readonly messages: MessagesRepository,
    private readonly projects: ProjectsService,
    private readonly users: UsersService,
    private readonly designs: DesignsService,
    private readonly uow: UnitOfWork,
    private readonly events: EventEmitter2,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---------- Dùng chung với VideoCallsService ----------

  /** @throws ForbiddenError `CHAT_NOT_ALLOWED` (Admin, role khác) */
  assertChatRole(actor: AuthUser): void {
    if (!CHAT_ROLES.includes(actor.role)) {
      throw new ForbiddenError(
        'CHAT_NOT_ALLOWED',
        'Tài khoản này không dùng chức năng chat',
      );
    }
  }

  /**
   * Hội thoại của actor mà actor còn được nhắn / gọi cho người kia.
   * @throws NotFoundError `CONVERSATION_NOT_FOUND`
   * @throws ForbiddenError `CHAT_NOT_ALLOWED`
   * @throws BusinessRuleError `CHAT_RECIPIENT_INACTIVE`
   */
  async getSendableConversation(
    id: string,
    actor: AuthUser,
  ): Promise<{ conversation: Conversation; other: User }> {
    const conversation = await this.getConversationOrThrow(id, actor);
    const ctx = await this.loadContext(actor);
    const other = await this.getOtherUser(conversation, actor.id);
    this.assertCanSend(ctx, other);
    return { conversation, other };
  }

  /** Ghi tin SYSTEM (vd kết quả cuộc gọi) và dời mốc tin mới nhất. Gọi trong transaction của bên gọi. */
  async appendSystemMessage(input: {
    conversationId: string;
    senderId: string;
    content: string;
    videoCallId: string | null;
  }): Promise<Message> {
    const message = await this.messages.create({
      ...input,
      projectId: null,
      designVersionId: null,
      messageType: 'SYSTEM',
      attachmentUrl: null,
      attachmentName: null,
      attachmentMimeType: null,
      attachmentSizeBytes: null,
    });
    await this.conversations.updateLastMessageAt(
      input.conversationId,
      message.createdAt,
    );
    return message;
  }

  /** Đẩy `message.created` cho hai bên (gọi sau commit). */
  publishMessage(participantIds: [string, string], message: Message): void {
    this.events.emit(CHAT_MESSAGE_CREATED_EVENT, {
      participantIds,
      message,
    } satisfies ChatMessageCreatedEvent);
  }

  // ---------- Danh bạ, hội thoại ----------

  /**
   * Người actor chat được: người cùng dự án theo cặp role được phép (trước, theo tên), rồi đối tác không theo dự án
   * (Designer → supplier đối tác, Supplier → designer). Chỉ người ACTIVE.
   */
  async listContacts(
    actor: AuthUser,
    input: PageRequest & { keyword?: string },
  ): Promise<Paginated<ChatContact>> {
    const ctx = await this.loadContext(actor);
    const keyword = input.keyword?.trim().toLowerCase() || undefined;
    const projectContacts = (await this.projectContacts(ctx)).filter(
      (c) => !keyword || this.matchesKeyword(c.user, keyword),
    );

    const offset = (input.page - 1) * input.limit;
    const fromProjects = projectContacts.slice(offset, offset + input.limit);
    const partnerRole = this.partnerRoleOf(actor.role);
    let partners: User[] = [];
    let partnerTotal = 0;
    if (partnerRole) {
      const remaining = input.limit - fromProjects.length;
      const page = await this.users.listChatPartners(
        partnerRole,
        keyword,
        Math.max(0, offset - projectContacts.length),
        Math.max(remaining, 1),
      );
      partners = remaining > 0 ? page.items.slice(0, remaining) : [];
      partnerTotal = page.total;
    }

    const items: ChatContact[] = [
      ...fromProjects,
      ...partners.map((user) => ({
        user,
        sharedProjects: [],
        conversationId: null,
      })),
    ];
    const conversationIds = await this.conversations.findIdsWithUsers(
      actor.id,
      items.map((c) => c.user.id),
    );
    for (const item of items) {
      item.conversationId = conversationIds.get(item.user.id) ?? null;
    }
    return {
      items,
      page: input.page,
      limit: input.limit,
      total: projectContacts.length + partnerTotal,
    };
  }

  /**
   * Mở hội thoại với một người (có rồi thì dùng lại).
   * @throws NotFoundError `USER_NOT_FOUND`
   * @throws ForbiddenError `CHAT_NOT_ALLOWED`
   * @throws BusinessRuleError `CHAT_RECIPIENT_INACTIVE`
   */
  async openConversation(
    actor: AuthUser,
    participantId: string,
  ): Promise<{ view: ConversationView; created: boolean }> {
    const other = await this.users.findWithProfiles(participantId);
    if (!other) {
      throw new NotFoundError('USER_NOT_FOUND', 'Không tìm thấy người dùng', {
        userId: participantId,
      });
    }
    const ctx = await this.loadContext(actor);
    this.assertCanSend(ctx, other);
    const [a, b] = Conversation.orderedPair(actor.id, other.id);
    const { conversation, created } = await this.conversations.findOrCreate(
      a,
      b,
    );
    const [view] = await this.buildViews(ctx, [conversation]);
    return { view, created };
  }

  /** Hội thoại của actor, có tin mới nhất trước. */
  async listConversations(
    actor: AuthUser,
    page: PageRequest,
  ): Promise<Paginated<ConversationView>> {
    this.assertChatRole(actor);
    const result = await this.conversations.findPageForUser(actor.id, page);
    const ctx = await this.loadContext(actor);
    return { ...result, items: await this.buildViews(ctx, result.items) };
  }

  /** @throws NotFoundError `CONVERSATION_NOT_FOUND` */
  async getConversation(
    id: string,
    actor: AuthUser,
  ): Promise<ConversationView> {
    const conversation = await this.getConversationOrThrow(id, actor);
    const ctx = await this.loadContext(actor);
    const [view] = await this.buildViews(ctx, [conversation]);
    return view;
  }

  /** Mốc đã đọc của actor = bây giờ; đẩy `conversation.read` cho hai bên. */
  async markRead(
    id: string,
    actor: AuthUser,
  ): Promise<{ conversationId: string; lastReadAt: Date }> {
    const conversation = await this.getConversationOrThrow(id, actor);
    const now = this.clock.now();
    await this.conversations.updateReadMarker(conversation, actor.id, now);
    this.events.emit(CHAT_CONVERSATION_READ_EVENT, {
      participantIds: [conversation.userAId, conversation.userBId],
      conversationId: conversation.id,
      userId: actor.id,
      lastReadAt: now,
    } satisfies ChatConversationReadEvent);
    return { conversationId: conversation.id, lastReadAt: now };
  }

  // ---------- Tin nhắn ----------

  /**
   * Trang tin, mới trước; `beforeId` = tin cũ nhất client đã có.
   * @throws NotFoundError `CONVERSATION_NOT_FOUND`
   * @throws BadRequestError `INVALID_MESSAGE_CURSOR`
   */
  async listMessages(
    id: string,
    actor: AuthUser,
    beforeId: string | undefined,
    limit: number,
  ): Promise<{ items: Message[]; hasMore: boolean }> {
    const conversation = await this.getConversationOrThrow(id, actor);
    let before: Message | null = null;
    if (beforeId) {
      before = await this.messages.findById(beforeId);
      if (!before || before.conversationId !== conversation.id) {
        throw new BadRequestError(
          'INVALID_MESSAGE_CURSOR',
          'Tin nhắn mốc không thuộc hội thoại',
          { before: beforeId },
        );
      }
    }
    return this.messages.findPage(conversation.id, before, limit);
  }

  /**
   * Gửi tin TEXT, hoặc FILE khi có `file`. File lưu lên FileStorage ngoài transaction; ghi DB lỗi thì xóa file.
   * @throws NotFoundError `CONVERSATION_NOT_FOUND`
   * @throws ForbiddenError `CHAT_NOT_ALLOWED`
   * @throws BusinessRuleError `CHAT_RECIPIENT_INACTIVE` | `INVALID_MESSAGE_CONTEXT` | `INVALID_CHAT_ATTACHMENT`
   * @throws BadRequestError `MESSAGE_CONTENT_REQUIRED`
   */
  async sendMessage(
    id: string,
    actor: AuthUser,
    input: SendMessageInput,
    file?: UploadedFileData,
  ): Promise<Message> {
    const conversation = await this.getConversationOrThrow(id, actor);
    const ctx = await this.loadContext(actor);
    const other = await this.getOtherUser(conversation, actor.id);
    const relation = this.assertCanSend(ctx, other);
    const projectId = await this.resolveContext(actor, other, relation, input);
    const content = input.content?.trim() ?? '';
    if (!file && !content) {
      throw new BadRequestError(
        'MESSAGE_CONTENT_REQUIRED',
        'Tin nhắn cần nội dung hoặc file đính kèm',
      );
    }

    const messageId = randomUUID();
    let attachment: {
      key: string;
      name: string;
      contentType: string;
      size: number;
    } | null = null;
    if (file) {
      const name = normalizeUploadedFileName(file.originalname, 'file');
      const detected = this.detectAttachment(file.buffer, name);
      attachment = {
        key: `chat/${conversation.id}/${messageId}.${detected.ext}`,
        name,
        contentType: detected.contentType,
        size: file.size,
      };
      await this.storage.save(
        attachment.key,
        file.buffer,
        attachment.contentType,
      );
    }

    let message: Message;
    try {
      message = await this.uow.run(async () => {
        const created = await this.messages.create({
          id: messageId,
          conversationId: conversation.id,
          senderId: actor.id,
          projectId,
          designVersionId: input.designVersionId ?? null,
          messageType: attachment ? 'FILE' : 'TEXT',
          content,
          attachmentUrl: attachment?.key ?? null,
          attachmentName: attachment?.name ?? null,
          attachmentMimeType: attachment?.contentType ?? null,
          attachmentSizeBytes: attachment ? String(attachment.size) : null,
          videoCallId: null,
        });
        await this.conversations.updateLastMessageAt(
          conversation.id,
          created.createdAt,
        );
        // Người gửi coi như đã đọc tới tin của mình.
        await this.conversations.updateReadMarker(
          conversation,
          actor.id,
          created.createdAt,
        );
        return created;
      });
    } catch (error) {
      if (attachment) await this.storage.delete(attachment.key);
      throw error;
    }
    this.publishMessage([conversation.userAId, conversation.userBId], message);
    return message;
  }

  /**
   * File đính kèm của một tin (chỉ hai bên của hội thoại).
   * @throws NotFoundError `MESSAGE_NOT_FOUND` | `CHAT_ATTACHMENT_NOT_FOUND`
   */
  async downloadAttachment(
    messageId: string,
    actor: AuthUser,
  ): Promise<{ data: Buffer; contentType: string; fileName: string }> {
    const message = await this.messages.findById(messageId);
    const conversation = message
      ? await this.conversations.findById(message.conversationId)
      : null;
    if (!message || !conversation?.hasParticipant(actor.id)) {
      throw new NotFoundError('MESSAGE_NOT_FOUND', 'Không tìm thấy tin nhắn', {
        messageId,
      });
    }
    const data = message.attachmentUrl
      ? await this.storage.read(message.attachmentUrl)
      : null;
    if (!data || !message.attachmentName || !message.attachmentMimeType) {
      throw new NotFoundError(
        'CHAT_ATTACHMENT_NOT_FOUND',
        'Tin nhắn không có file đính kèm',
        { messageId },
      );
    }
    return {
      data,
      contentType: message.attachmentMimeType,
      fileName: message.attachmentName,
    };
  }

  // ---------- Private: quyền chat ----------

  private async loadContext(actor: AuthUser): Promise<ChatContext> {
    this.assertChatRole(actor);
    const [self, links] = await Promise.all([
      this.users.findWithProfiles(actor.id),
      actor.role === 'SUPPLIER'
        ? Promise.resolve([])
        : this.projects.findChatLinks(actor.id),
    ]);
    if (!self) {
      throw new NotFoundError('USER_NOT_FOUND', 'Không tìm thấy người dùng', {
        userId: actor.id,
      });
    }
    return { actor, self, links };
  }

  /** Quan hệ chat giữa actor và `other` (DB_CONTEXT §6 quy tắc 16), không xét trạng thái tài khoản. */
  private relationWith(ctx: ChatContext, other: User): ChatRelation {
    const none: ChatRelation = { allowed: false, sharedProjects: [] };
    if (other.id === ctx.self.id) return none;
    const actorRole = ctx.actor.role;
    const otherRole = roleCodeOf(other.roleId);
    const key = [actorRole, otherRole].sort().join('|');
    if (key === 'DESIGNER|SUPPLIER') {
      const supplier = actorRole === 'SUPPLIER' ? ctx.self : other;
      return {
        allowed: supplier.supplierProfile?.partnershipStatus === 'ACTIVE',
        sharedProjects: [],
      };
    }
    if (!PROJECT_ROLE_PAIRS.has(key)) return none;
    const sharedProjects = ctx.links.filter(
      (link) =>
        this.hasProjectRole(link, ctx.self.id, actorRole) &&
        this.hasProjectRole(link, other.id, otherRole),
    );
    return { allowed: sharedProjects.length > 0, sharedProjects };
  }

  private hasProjectRole(
    link: ProjectChatLink,
    userId: string,
    role: RoleCode,
  ): boolean {
    switch (role) {
      case 'CUSTOMER':
        return link.customerId === userId;
      case 'STAFF':
        return link.staffId === userId;
      case 'DESIGNER':
        return link.leadId === userId || link.memberIds.includes(userId);
      default:
        return false;
    }
  }

  /**
   * @throws ForbiddenError `CHAT_NOT_ALLOWED`
   * @throws BusinessRuleError `CHAT_RECIPIENT_INACTIVE`
   */
  private assertCanSend(ctx: ChatContext, other: User): ChatRelation {
    const relation = this.relationWith(ctx, other);
    if (!relation.allowed) {
      throw new ForbiddenError(
        'CHAT_NOT_ALLOWED',
        'Bạn không thể nhắn tin hoặc gọi cho người này',
        { userId: other.id },
      );
    }
    if (other.status !== 'ACTIVE') {
      throw new BusinessRuleError(
        'CHAT_RECIPIENT_INACTIVE',
        'Tài khoản người nhận chưa hoạt động hoặc đã bị khóa',
        { userId: other.id, status: other.status },
      );
    }
    return relation;
  }

  /** Người cùng dự án mà actor được chat (theo cặp role), ACTIVE, theo tên. */
  private async projectContacts(ctx: ChatContext): Promise<ChatContact[]> {
    const projectsByUser = new Map<string, ProjectChatLink[]>();
    for (const link of ctx.links) {
      const people = new Set([
        link.customerId,
        link.staffId,
        ...(link.leadId ? [link.leadId] : []),
        ...link.memberIds,
      ]);
      people.delete(ctx.self.id);
      for (const id of people) {
        projectsByUser.set(id, [...(projectsByUser.get(id) ?? []), link]);
      }
    }
    const users = await this.users.findManyWithProfiles([
      ...projectsByUser.keys(),
    ]);
    return users
      .filter((u) => u.status === 'ACTIVE')
      .map((user) => ({ user, relation: this.relationWith(ctx, user) }))
      .filter(({ relation }) => relation.allowed)
      .map(({ user, relation }) => ({
        user,
        sharedProjects: relation.sharedProjects,
        conversationId: null,
      }))
      .sort((x, y) => x.user.fullName.localeCompare(y.user.fullName, 'vi'));
  }

  private partnerRoleOf(role: RoleCode): 'DESIGNER' | 'SUPPLIER' | null {
    if (role === 'DESIGNER') return 'SUPPLIER';
    if (role === 'SUPPLIER') return 'DESIGNER';
    return null;
  }

  private matchesKeyword(user: User, keyword: string): boolean {
    return [user.fullName, user.email, user.supplierProfile?.companyName]
      .filter((v): v is string => !!v)
      .some((v) => v.toLowerCase().includes(keyword));
  }

  /**
   * Ngữ cảnh của tin: `projectId` phải là dự án chung của hai người; `designVersionId` thuộc dự án đó (thiếu
   * `projectId` thì lấy theo version) và khách là một bên thì không gắn concept DRAFT.
   * @throws BusinessRuleError `INVALID_MESSAGE_CONTEXT`
   */
  private async resolveContext(
    actor: AuthUser,
    other: User,
    relation: ChatRelation,
    input: SendMessageInput,
  ): Promise<string | null> {
    let projectId = input.projectId ?? null;
    if (input.designVersionId) {
      const version = await this.designs
        .getAccessibleVersion(input.designVersionId, actor)
        .then((v) => v.version)
        .catch((error: unknown) => {
          if (error instanceof NotFoundError) return null;
          throw error;
        });
      const customerInvolved =
        actor.role === 'CUSTOMER' || roleCodeOf(other.roleId) === 'CUSTOMER';
      if (
        !version ||
        (projectId !== null && version.projectId !== projectId) ||
        (customerInvolved && !version.isVisibleToCustomer())
      ) {
        throw this.invalidContext(input);
      }
      projectId = version.projectId;
    }
    if (
      projectId !== null &&
      !relation.sharedProjects.some((p) => p.projectId === projectId)
    ) {
      throw this.invalidContext(input);
    }
    return projectId;
  }

  private invalidContext(input: SendMessageInput): BusinessRuleError {
    return new BusinessRuleError(
      'INVALID_MESSAGE_CONTEXT',
      'Dự án / bản vẽ gắn kèm không phải dự án chung của hai người',
      { projectId: input.projectId, designVersionId: input.designVersionId },
    );
  }

  // ---------- Private: hội thoại, tin ----------

  /** Hội thoại mà actor là một bên; người khác → 404 (không lộ hội thoại tồn tại). */
  private async getConversationOrThrow(
    id: string,
    actor: AuthUser,
  ): Promise<Conversation> {
    this.assertChatRole(actor);
    const conversation = await this.conversations.findById(id);
    if (!conversation?.hasParticipant(actor.id)) {
      throw new NotFoundError(
        'CONVERSATION_NOT_FOUND',
        'Không tìm thấy hội thoại',
        { conversationId: id },
      );
    }
    return conversation;
  }

  private async getOtherUser(
    conversation: Conversation,
    userId: string,
  ): Promise<User> {
    const otherId = conversation.otherParticipantId(userId);
    const other = await this.users.findWithProfiles(otherId);
    if (!other) {
      throw new NotFoundError('USER_NOT_FOUND', 'Không tìm thấy người dùng', {
        userId: otherId,
      });
    }
    return other;
  }

  private async buildViews(
    ctx: ChatContext,
    list: Conversation[],
  ): Promise<ConversationView[]> {
    const ids = list.map((c) => c.id);
    const [latest, unread] = await Promise.all([
      this.messages.findLatestByConversations(ids),
      this.messages.countUnread(ctx.actor.id, ids),
    ]);
    return Promise.all(
      list.map(async (conversation) => {
        const otherUser =
          conversation.otherParticipant(ctx.actor.id) ??
          (await this.getOtherUser(conversation, ctx.actor.id));
        const relation = this.relationWith(ctx, otherUser);
        return {
          conversation,
          otherUser,
          lastMessage: latest.get(conversation.id) ?? null,
          unreadCount: unread.get(conversation.id) ?? 0,
          canSend: relation.allowed && otherUser.status === 'ACTIVE',
          sharedProjects: relation.sharedProjects,
          myLastReadAt: conversation.lastReadAtOf(ctx.actor.id),
          otherLastReadAt: conversation.lastReadAtOf(otherUser.id),
        };
      }),
    );
  }

  /**
   * Loại file theo nội dung + đuôi (không tin `mimetype` client gửi).
   * @throws BusinessRuleError `INVALID_CHAT_ATTACHMENT`
   */
  private detectAttachment(data: Buffer, fileName: string): DetectedAttachment {
    const ext = FILE_EXTENSION.exec(fileName)?.[1]?.toLowerCase() ?? '';
    const image = detectImageType(data);
    if (image) return { ext: image.ext, contentType: image.contentType };
    if (
      ext === 'pdf' &&
      data.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE)
    ) {
      return { ext, contentType: 'application/pdf' };
    }
    const zipType = ZIP_BASED_TYPES[ext];
    if (
      zipType &&
      data.subarray(0, ZIP_SIGNATURE.length).equals(ZIP_SIGNATURE)
    ) {
      return { ext, contentType: zipType };
    }
    if (ext === 'dxf' && this.looksLikeDxf(data)) {
      return { ext, contentType: 'application/dxf' };
    }
    throw invalidChatAttachment();
  }

  /** DXF nhị phân (chữ ký) hoặc ASCII (mở đầu bằng nhóm mã `0` + `SECTION`). */
  private looksLikeDxf(data: Buffer): boolean {
    if (
      data.subarray(0, DXF_BINARY_SIGNATURE.length).equals(DXF_BINARY_SIGNATURE)
    ) {
      return true;
    }
    const head = data
      .subarray(0, 64)
      .toString('latin1')
      .replace(/^\uFEFF/, '');
    return /^\s*0\s*\r?\n\s*SECTION/.test(head);
  }
}
