import { type RoleCode, roleCodeOf } from '../../../common/auth/role-code.js';
import type { IceServerConfig } from '../../../config/env.validation.js';
import type { ProjectChatLink } from '../../projects/projects.service.js';
import type { User } from '../../users/entities/user.entity.js';
import type { ChatContact, ConversationView } from '../chat.service.js';
import type { Message, MessageType } from '../entities/message.entity.js';
import type {
  VideoCall,
  VideoCallStatus,
} from '../entities/video-call.entity.js';
import type { VideoCallSession } from '../video-calls.service.js';

/** Người trong chat (không trả email / số điện thoại). */
export class ChatUserResponseDto {
  id: string;
  fullName: string;
  role: RoleCode;
  /** Tên công ty (chỉ supplier) */
  companyName: string | null;

  static from(u: User): ChatUserResponseDto {
    return Object.assign(new ChatUserResponseDto(), {
      id: u.id,
      fullName: u.fullName,
      role: roleCodeOf(u.roleId),
      companyName: u.supplierProfile?.companyName ?? null,
    });
  }
}

export class ChatProjectResponseDto {
  id: string;
  code: string;
  title: string;

  static from(p: Pick<ProjectChatLink, 'projectId' | 'code' | 'title'>) {
    return Object.assign(new ChatProjectResponseDto(), {
      id: p.projectId,
      code: p.code,
      title: p.title,
    });
  }
}

export class ChatContactResponseDto {
  user: ChatUserResponseDto;
  /** Dự án chung (rỗng với cặp Designer – Supplier) */
  sharedProjects: ChatProjectResponseDto[];
  /** Hội thoại đã có với người này */
  conversationId: string | null;

  static from(c: ChatContact): ChatContactResponseDto {
    return Object.assign(new ChatContactResponseDto(), {
      user: ChatUserResponseDto.from(c.user),
      sharedProjects: c.sharedProjects.map((p) =>
        ChatProjectResponseDto.from(p),
      ),
      conversationId: c.conversationId,
    });
  }
}

export class ChatAttachmentResponseDto {
  name: string;
  mimeType: string;
  /** BIGINT dạng string */
  sizeBytes: string;
  /** Đường dẫn API tải file */
  url: string;
}

export class ChatMessageResponseDto {
  id: string;
  conversationId: string;
  senderId: string;
  sender: ChatUserResponseDto | null;
  messageType: MessageType;
  content: string;
  project: ChatProjectResponseDto | null;
  designVersionId: string | null;
  attachment: ChatAttachmentResponseDto | null;
  videoCallId: string | null;
  createdAt: Date;

  static from(m: Message): ChatMessageResponseDto {
    const attachment: ChatAttachmentResponseDto | null =
      m.attachmentUrl &&
      m.attachmentName &&
      m.attachmentMimeType &&
      m.attachmentSizeBytes !== null
        ? {
            name: m.attachmentName,
            mimeType: m.attachmentMimeType,
            sizeBytes: m.attachmentSizeBytes,
            url: `/messages/${m.id}/attachment`,
          }
        : null;
    return Object.assign(new ChatMessageResponseDto(), {
      id: m.id,
      conversationId: m.conversationId,
      senderId: m.senderId,
      sender: m.sender ? ChatUserResponseDto.from(m.sender) : null,
      messageType: m.messageType,
      content: m.content,
      project: m.project
        ? ChatProjectResponseDto.from({
            projectId: m.project.id,
            code: m.project.code,
            title: m.project.title,
          })
        : null,
      designVersionId: m.designVersionId,
      attachment,
      videoCallId: m.videoCallId,
      createdAt: m.createdAt,
    });
  }
}

export class ChatMessagePageResponseDto {
  /** Mới trước */
  items: ChatMessageResponseDto[];
  /** Còn tin cũ hơn (gọi lại với `before` = id tin cuối của `items`) */
  hasMore: boolean;
}

export class ConversationResponseDto {
  id: string;
  otherUser: ChatUserResponseDto;
  lastMessage: ChatMessageResponseDto | null;
  unreadCount: number;
  /** Còn nhắn / gọi được (còn quan hệ và người kia ACTIVE) */
  canSend: boolean;
  sharedProjects: ChatProjectResponseDto[];
  myLastReadAt: Date | null;
  /** Mốc đã đọc của người kia (hiện "Đã xem") */
  otherLastReadAt: Date | null;
  lastMessageAt: Date | null;
  createdAt: Date;

  static from(v: ConversationView): ConversationResponseDto {
    return Object.assign(new ConversationResponseDto(), {
      id: v.conversation.id,
      otherUser: ChatUserResponseDto.from(v.otherUser),
      lastMessage: v.lastMessage
        ? ChatMessageResponseDto.from(v.lastMessage)
        : null,
      unreadCount: v.unreadCount,
      canSend: v.canSend,
      sharedProjects: v.sharedProjects.map((p) =>
        ChatProjectResponseDto.from(p),
      ),
      myLastReadAt: v.myLastReadAt,
      otherLastReadAt: v.otherLastReadAt,
      lastMessageAt: v.conversation.lastMessageAt,
      createdAt: v.conversation.createdAt,
    });
  }
}

export class ReadMarkerResponseDto {
  conversationId: string;
  lastReadAt: Date;
}

export class VideoCallResponseDto {
  id: string;
  conversationId: string;
  callerId: string;
  calleeId: string;
  status: VideoCallStatus;
  answeredAt: Date | null;
  endedAt: Date | null;
  /** Thời lượng (giây) của cuộc đã nhận */
  durationSeconds: number;
  createdAt: Date;

  static from(c: VideoCall): VideoCallResponseDto {
    return Object.assign(new VideoCallResponseDto(), {
      id: c.id,
      conversationId: c.conversationId,
      callerId: c.callerId,
      calleeId: c.calleeId,
      status: c.status,
      answeredAt: c.answeredAt,
      endedAt: c.endedAt,
      durationSeconds: c.durationSeconds(),
      createdAt: c.createdAt,
    });
  }
}

export class IceServerResponseDto {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export class VideoCallSessionResponseDto {
  call: VideoCallResponseDto;
  /** Truyền vào `new RTCPeerConnection({ iceServers })` */
  iceServers: IceServerResponseDto[];

  static from(s: VideoCallSession): VideoCallSessionResponseDto {
    return Object.assign(new VideoCallSessionResponseDto(), {
      call: VideoCallResponseDto.from(s.call),
      iceServers: s.iceServers.map(
        (server: IceServerConfig): IceServerResponseDto => ({ ...server }),
      ),
    });
  }
}
