import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiOkResponse, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Roles } from '../../common/auth/decorators.js';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto.js';
import { AiKnowledgeService } from './ai-knowledge.service.js';
import { AiRecommendationsService } from './ai-recommendations.service.js';
import { AiService, type AiStreamEvent } from './ai.service.js';
import {
  AcceptAiRecommendationDto,
  AiMessagesQueryDto,
  CreateAiConversationDto,
  CreateAiRecommendationDto,
  KnowledgeChunksQueryDto,
  SendAiMessageDto,
} from './dto/ai.dto.js';
import {
  AcceptedAiRecommendationResponseDto,
  AiConversationDetailResponseDto,
  AiConversationPageResponseDto,
  AiConversationResponseDto,
  AiMessagePageResponseDto,
  AiMessageResponseDto,
  AiRecommendationPageResponseDto,
  AiRecommendationResponseDto,
  AiSuggestedProductResponseDto,
  CreatedAiRecommendationResponseDto,
  KnowledgeIndexStatusResponseDto,
} from './dto/ai.response.dto.js';

/** Ping SSE để proxy / trình duyệt không đóng kết nối khi model đang suy nghĩ / đang chạy tool. */
const SSE_KEEP_ALIVE_MS = 15_000;

/**
 * Trợ lý AI theo dự án (v20): Customer, Designer, Staff, Admin xem được dự án (Supplier → 403).
 * Gửi câu hỏi trả `text/event-stream` (đọc bằng `fetch` + `ReadableStream`, không dùng EventSource vì cần POST).
 */
@ApiTags('ai')
@Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
@Controller()
export class AiController {
  constructor(
    private readonly ai: AiService,
    private readonly knowledge: AiKnowledgeService,
    private readonly recommendations: AiRecommendationsService,
  ) {}

  /** Hội thoại AI của actor trong dự án (mới nhất trước), kèm hạn mức AI của dự án. */
  @Get('projects/:projectId/ai-conversations')
  async list(
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @Query() query: PaginationQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<AiConversationPageResponseDto> {
    const page = await this.ai.listConversations(projectId, actor, {
      page: query.page,
      limit: query.limit,
    });
    return {
      ...page,
      items: page.items.map((c) => AiConversationResponseDto.from(c)),
    };
  }

  /** Tạo hội thoại (201). Dự án CANCELLED → 422 PROJECT_CLOSED. */
  @Post('projects/:projectId/ai-conversations')
  async create(
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @Body() dto: CreateAiConversationDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<AiConversationResponseDto> {
    return AiConversationResponseDto.from(
      await this.ai.createConversation(projectId, actor, dto.title ?? null),
    );
  }

  /** Chỉ người tạo xem được; người khác → 404 AI_CONVERSATION_NOT_FOUND. */
  @Get('ai-conversations/:id')
  async detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<AiConversationDetailResponseDto> {
    const { conversation, quota } = await this.ai.getConversation(id, actor);
    return AiConversationDetailResponseDto.fromWithQuota(conversation, quota);
  }

  /** Tin của hội thoại, mới trước; phân trang cursor `before`. */
  @Get('ai-conversations/:id/messages')
  async messages(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: AiMessagesQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<AiMessagePageResponseDto> {
    const page = await this.ai.listMessages(
      id,
      actor,
      query.before,
      query.limit,
    );
    return {
      items: page.items.map((m) => AiMessageResponseDto.from(m)),
      hasMore: page.hasMore,
    };
  }

  /**
   * Gửi câu hỏi, câu trả lời stream về dạng SSE (200, `text/event-stream`). Sự kiện: `message` (tin USER đã lưu),
   * `status` (`SEARCHING_STYLES` | `SEARCHING_PRODUCTS`), `delta` (`{ text }`), `products` (`{ items }`), `done`
   * (`{ message, generationId, usage, quota }`) hoặc `error` (`{ code, message }`). Lỗi trước khi stream là JSON thường:
   * 404 AI_CONVERSATION_NOT_FOUND, 422 AI_QUOTA_EXCEEDED | PROJECT_CLOSED, 503 AI_PROVIDER_NOT_CONFIGURED, 429.
   * Client ngắt kết nối → hủy lượt gọi OpenAI (vẫn tính lượt).
   */
  @Post('ai-conversations/:id/messages')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiProduces('text/event-stream')
  @ApiOkResponse({ description: 'Luồng SSE' })
  async send(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SendAiMessageDto,
    @CurrentUser() actor: AuthUser,
    @Res() res: Response,
  ): Promise<void> {
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });
    const events = await this.ai.startReply(
      id,
      actor,
      dto.content,
      abort.signal,
    );

    res.status(HttpStatus.OK);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const keepAlive = setInterval(() => {
      if (!abort.signal.aborted) res.write(': keep-alive\n\n');
    }, SSE_KEEP_ALIVE_MS);
    try {
      // Đọc hết luồng kể cả khi client đã ngắt: service cần chạy tới cuối để ghi kết quả lượt gọi AI.
      for await (const event of events) {
        if (!abort.signal.aborted) {
          res.write(
            `event: ${event.event}\ndata: ${JSON.stringify(toSseData(event))}\n\n`,
          );
        }
      }
    } finally {
      clearInterval(keepAlive);
      res.end();
    }
  }

  // ---------- Gợi ý combo sản phẩm (v22) ----------

  /**
   * Designer (Lead / Member) gợi ý combo cho một phòng (`roomId`) hoặc vài món (`elementIds`) của bản RENDER_3D hiện
   * tại (201): tối đa 3 phương án (`BALANCED`, `SAVING`, `PREMIUM`), AI xếp hạng + viết lý do, tốn 1 lượt AI (LLM lỗi →
   * không tính, lý do theo mẫu). 400 INVALID_RECOMMENDATION_SCOPE; 403 ROOM_NOT_ASSIGNED | ROOM_ASSIGNED_TO_MEMBER;
   * 422 PROJECT_NOT_IN_PRODUCT_SELECTION | VERSION_NOT_CURRENT | NOTHING_TO_RECOMMEND | NO_RECOMMENDABLE_PRODUCTS |
   * AI_QUOTA_EXCEEDED; 503 AI_PROVIDER_NOT_CONFIGURED | AI_PROMPT_NOT_CONFIGURED | AI_PROVIDER_ERROR.
   */
  @Post('design-versions/:id/ai-recommendations')
  @Roles('DESIGNER')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async recommend(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateAiRecommendationDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<CreatedAiRecommendationResponseDto> {
    const created = await this.recommendations.recommend(id, actor, {
      roomId: dto.roomId ?? null,
      elementIds: dto.elementIds ?? [],
      includeChosen: dto.includeChosen ?? false,
      note: dto.note || null,
      budgetMax: dto.budgetMax ?? null,
    });
    return CreatedAiRecommendationResponseDto.fromCreated(created);
  }

  /** Gợi ý của một version, mới nhất trước (Designer trong đội, Staff phụ trách, Admin). */
  @Get('design-versions/:id/ai-recommendations')
  @Roles('DESIGNER', 'STAFF', 'ADMIN')
  async listRecommendations(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: PaginationQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<AiRecommendationPageResponseDto> {
    const page = await this.recommendations.listByVersion(id, actor, {
      page: query.page,
      limit: query.limit,
    });
    return {
      ...page,
      items: page.items.map((v) => AiRecommendationResponseDto.from(v)),
    };
  }

  /** Chi tiết gợi ý, giá hiện tại đọc lại từ catalog. 404 AI_RECOMMENDATION_NOT_FOUND. */
  @Get('ai-recommendations/:id')
  @Roles('DESIGNER', 'STAFF', 'ADMIN')
  async recommendation(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<AiRecommendationResponseDto> {
    return AiRecommendationResponseDto.from(
      await this.recommendations.get(id, actor),
    );
  }

  /**
   * Designer chọn một phương án (200): trả `selections` để áp vào editor, rồi lưu bằng `POST /design-versions/:id/edits`
   * kèm `recommendationId`. 400 INVALID_CANDIDATE_INDEX; 422 VERSION_NOT_CURRENT.
   */
  @Post('ai-recommendations/:id/acceptance')
  @Roles('DESIGNER')
  @HttpCode(HttpStatus.OK)
  async acceptRecommendation(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AcceptAiRecommendationDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<AcceptedAiRecommendationResponseDto> {
    return AcceptedAiRecommendationResponseDto.from(
      await this.recommendations.accept(id, actor, dto.candidateIndex),
    );
  }

  /** Admin: số chunk RAG theo loại nguồn (index lại toàn bộ bằng `npm run ai:index`). */
  @Get('admin/knowledge-chunks')
  @Roles('ADMIN')
  async indexStatus(
    @Query() query: KnowledgeChunksQueryDto,
  ): Promise<KnowledgeIndexStatusResponseDto[]> {
    return this.knowledge.getIndexStatus(query.sourceType);
  }
}

/** Sự kiện service → JSON gửi client (map entity sang response DTO). */
function toSseData(event: AiStreamEvent): unknown {
  switch (event.event) {
    case 'message':
      return AiMessageResponseDto.from(event.data);
    case 'products':
      return {
        items: event.data.items.map((p) =>
          AiSuggestedProductResponseDto.from(p),
        ),
      };
    case 'done':
      return {
        ...event.data,
        message: AiMessageResponseDto.from(event.data.message),
      };
    default:
      return event.data;
  }
}
