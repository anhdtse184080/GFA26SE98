import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { DesignsModule } from '../designs/designs.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { UsersModule } from '../users/users.module.js';
import { ChatController } from './chat.controller.js';
import { ChatGateway } from './chat.gateway.js';
import { ChatService } from './chat.service.js';
import { ConversationsRepository } from './conversations.repository.js';
import { Conversation } from './entities/conversation.entity.js';
import { Message } from './entities/message.entity.js';
import { VideoCall } from './entities/video-call.entity.js';
import { MessagesRepository } from './messages.repository.js';
import { VideoCallsRepository } from './video-calls.repository.js';
import { VideoCallsService } from './video-calls.service.js';

/**
 * Chat 1-1 + gọi video 1-1 (DB_CONTEXT §4.8, §6 quy tắc 16): `conversations`, `messages`, `video_calls`.
 * Phụ thuộc `projects` (dự án chung → cặp được chat), `users` (người dùng, supplier đối tác), `designs` (ngữ cảnh
 * version của tin), `auth` (xác thực kết nối socket.io). `VideoCallsService` export cho job hết giờ đổ chuông.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Conversation, Message, VideoCall]),
    AuthModule,
    UsersModule,
    ProjectsModule,
    DesignsModule,
  ],
  controllers: [ChatController],
  providers: [
    ChatService,
    VideoCallsService,
    ChatGateway,
    ConversationsRepository,
    MessagesRepository,
    VideoCallsRepository,
  ],
  exports: [VideoCallsService],
})
export class ChatModule {}
