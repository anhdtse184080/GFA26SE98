import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Roles } from '../../common/auth/decorators.js';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto.js';
import type { Paginated } from '../../common/pagination/paginated.js';
import {
  SingleFileUpload,
  type UploadedFileData,
} from '../../common/upload/single-file-upload.js';
import {
  ChatService,
  invalidChatAttachment,
  MAX_CHAT_ATTACHMENT_BYTES,
} from './chat.service.js';
import {
  ChatContactsQueryDto,
  MessagesQueryDto,
  OpenConversationDto,
  SendMessageDto,
} from './dto/chat.dto.js';
import {
  ChatContactResponseDto,
  ConversationResponseDto,
  ChatMessagePageResponseDto,
  ChatMessageResponseDto,
  ReadMarkerResponseDto,
  VideoCallResponseDto,
  VideoCallSessionResponseDto,
} from './dto/chat.response.dto.js';
import { VideoCallsService } from './video-calls.service.js';

const SEND_MESSAGE_BODY = {
  schema: {
    type: 'object',
    properties: {
      content: { type: 'string', maxLength: 4000 },
      projectId: { type: 'string', format: 'uuid' },
      designVersionId: { type: 'string', format: 'uuid' },
      file: {
        type: 'string',
        format: 'binary',
        description:
          'Tùy chọn (multipart): PNG, JPEG, WebP, PDF, DOCX, XLSX, DXF, ZIP ≤ 20 MB',
      },
    },
  },
};

/**
 * Chat 1-1 và gọi video 1-1 (DB_CONTEXT §6 quy tắc 16): Customer, Staff, Designer, Supplier (Admin không chat).
 * Tin mới / đã đọc / cuộc gọi được đẩy qua socket.io namespace `/chat` (`ChatGateway`).
 */
@ApiTags('chat')
@Roles('CUSTOMER', 'STAFF', 'DESIGNER', 'SUPPLIER')
@Controller()
export class ChatController {
  constructor(
    private readonly chat: ChatService,
    private readonly videoCalls: VideoCallsService,
  ) {}

  /** Người actor chat được: cùng dự án trước, rồi đối tác (Designer ↔ Supplier). */
  @Get('chat-contacts')
  async contacts(
    @Query() query: ChatContactsQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<Paginated<ChatContactResponseDto>> {
    const page = await this.chat.listContacts(actor, {
      page: query.page,
      limit: query.limit,
      keyword: query.q,
    });
    return {
      ...page,
      items: page.items.map((c) => ChatContactResponseDto.from(c)),
    };
  }

  /** Mở hội thoại với một người: 201 tạo mới, 200 đã có. 403 CHAT_NOT_ALLOWED, 422 CHAT_RECIPIENT_INACTIVE. */
  @Post('conversations')
  async open(
    @Body() dto: OpenConversationDto,
    @CurrentUser() actor: AuthUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ConversationResponseDto> {
    const { view, created } = await this.chat.openConversation(
      actor,
      dto.participantId,
    );
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return ConversationResponseDto.from(view);
  }

  /** Hội thoại của actor, có tin mới nhất trước, kèm `unreadCount`, `canSend`. */
  @Get('conversations')
  async list(
    @Query() query: PaginationQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<Paginated<ConversationResponseDto>> {
    const page = await this.chat.listConversations(actor, {
      page: query.page,
      limit: query.limit,
    });
    return {
      ...page,
      items: page.items.map((v) => ConversationResponseDto.from(v)),
    };
  }

  /** Không phải một bên của hội thoại → 404 CONVERSATION_NOT_FOUND. */
  @Get('conversations/:id')
  async detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ConversationResponseDto> {
    return ConversationResponseDto.from(
      await this.chat.getConversation(id, actor),
    );
  }

  /** Tin nhắn, mới trước; phân trang cursor `before` (id tin cũ nhất đang có). */
  @Get('conversations/:id/messages')
  async messages(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: MessagesQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ChatMessagePageResponseDto> {
    const page = await this.chat.listMessages(
      id,
      actor,
      query.before,
      query.limit,
    );
    return {
      items: page.items.map((m) => ChatMessageResponseDto.from(m)),
      hasMore: page.hasMore,
    };
  }

  /**
   * Gửi tin: JSON `{ content }` (TEXT) hoặc multipart có `file` (FILE, ≤ 20 MB). Ngữ cảnh `projectId` /
   * `designVersionId` tùy chọn. 403 CHAT_NOT_ALLOWED; 422 INVALID_CHAT_ATTACHMENT | INVALID_MESSAGE_CONTEXT.
   */
  @Post('conversations/:id/messages')
  @UseInterceptors(
    SingleFileUpload('file', MAX_CHAT_ATTACHMENT_BYTES, () =>
      invalidChatAttachment(),
    ),
  )
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiBody(SEND_MESSAGE_BODY)
  async send(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SendMessageDto,
    @UploadedFile() file: UploadedFileData | undefined,
    @CurrentUser() actor: AuthUser,
  ): Promise<ChatMessageResponseDto> {
    return ChatMessageResponseDto.from(
      await this.chat.sendMessage(
        id,
        actor,
        {
          content: dto.content,
          projectId: dto.projectId,
          designVersionId: dto.designVersionId,
        },
        file,
      ),
    );
  }

  /** Tải file đính kèm (chỉ hai bên của hội thoại). */
  @Get('messages/:id/attachment')
  async attachment(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<StreamableFile> {
    const file = await this.chat.downloadAttachment(id, actor);
    return new StreamableFile(file.data, {
      type: file.contentType,
      length: file.data.length,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    });
  }

  /** Đánh dấu đã đọc tới hiện tại; bên kia nhận `conversation.read`. */
  @Put('conversations/:id/read-marker')
  async markRead(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ReadMarkerResponseDto> {
    return this.chat.markRead(id, actor);
  }

  // ---------- Gọi video ----------

  /** Gọi video người còn lại (RINGING, callee nhận `call.incoming`). 409 USER_BUSY. */
  @Post('conversations/:id/video-calls')
  async startCall(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<VideoCallSessionResponseDto> {
    return VideoCallSessionResponseDto.from(
      await this.videoCalls.start(id, actor),
    );
  }

  /** Callee nhận cuộc gọi: RINGING → ONGOING. */
  @Post('video-calls/:id/acceptance')
  @HttpCode(HttpStatus.OK)
  async acceptCall(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<VideoCallSessionResponseDto> {
    return VideoCallSessionResponseDto.from(
      await this.videoCalls.accept(id, actor),
    );
  }

  /** Callee từ chối: RINGING → DECLINED. */
  @Post('video-calls/:id/rejection')
  @HttpCode(HttpStatus.OK)
  async declineCall(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<VideoCallResponseDto> {
    return VideoCallResponseDto.from(await this.videoCalls.decline(id, actor));
  }

  /** Kết thúc: ONGOING → ENDED; caller khi đang đổ chuông → CANCELLED. */
  @Post('video-calls/:id/ending')
  @HttpCode(HttpStatus.OK)
  async endCall(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<VideoCallResponseDto> {
    return VideoCallResponseDto.from(await this.videoCalls.end(id, actor));
  }
}
