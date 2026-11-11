import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Roles } from '../../common/auth/decorators.js';
import {
  requiredFile,
  SingleFileUpload,
  type UploadedFileData,
} from '../../common/upload/single-file-upload.js';
import { ContractSigningService } from './contract-signing.service.js';
import {
  CreateContractDto,
  SignContractDto,
  UpdateContractDto,
} from './dto/contracts.dto.js';
import {
  ContractResponseDto,
  ContractSignatureOtpResponseDto,
} from './dto/contracts.response.dto.js';
import {
  ContractsService,
  invalidPdfFile,
  MAX_CONTRACT_PDF_BYTES,
} from './contracts.service.js';

/** Swagger: body multipart một field `file`. */
const FILE_BODY: Parameters<typeof ApiBody>[0] = {
  schema: {
    type: 'object',
    required: ['file'],
    properties: { file: { type: 'string', format: 'binary' } },
  },
};

/**
 * Hợp đồng thiết kế: `/projects/:projectId/contract` (1 dự án – tối đa 1 hợp đồng) và `/contracts/:id`.
 * Ghi: Staff phụ trách dự án. Đọc: ai xem được dự án; Customer chỉ sau khi Staff gửi ký.
 * Ký: đại diện công ty ký sẵn trên PDF ngoài hệ thống; trong hệ thống chỉ customer của dự án ký bằng OTP.
 */
@ApiTags('contracts')
@Controller()
export class ContractsController {
  constructor(
    private readonly contracts: ContractsService,
    private readonly signing: ContractSigningService,
  ) {}

  /**
   * Staff phụ trách tạo hợp đồng DRAFT kèm lịch thanh toán; dự án → CONTRACT_PENDING.
   * Dự án đã có hợp đồng → 409 CONTRACT_ALREADY_EXISTS; tổng các đợt ≠ phí thiết kế → 422 MILESTONE_TOTAL_MISMATCH.
   */
  @Roles('STAFF')
  @Post('projects/:projectId/contract')
  async create(
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @Body() dto: CreateContractDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ContractResponseDto> {
    const contract = await this.contracts.create(projectId, actor, {
      totalDesignFee: dto.totalDesignFee,
      maxRevisionsPerStage: dto.maxRevisionsPerStage,
      reviewWindowDays: dto.reviewWindowDays,
      note: dto.note ?? null,
      milestones: dto.milestones,
    });
    return ContractResponseDto.from(contract);
  }

  /** Hợp đồng của dự án. Chưa có / Customer khi chưa gửi ký → 404 CONTRACT_NOT_FOUND. */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get('projects/:projectId/contract')
  async getByProject(
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ContractResponseDto> {
    return ContractResponseDto.from(
      await this.contracts.getByProject(projectId, actor),
    );
  }

  /** Chi tiết hợp đồng kèm lịch thanh toán (không thuộc quyền xem → 404). */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get('contracts/:id')
  async detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ContractResponseDto> {
    return ContractResponseDto.from(await this.contracts.getById(id, actor));
  }

  /**
   * Staff phụ trách sửa điều khoản; `milestones` có mặt thì thay toàn bộ lịch thanh toán.
   * Chỉ khi DRAFT và chưa gửi ký (422 CONTRACT_NOT_EDITABLE).
   */
  @Roles('STAFF')
  @Patch('contracts/:id')
  async update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateContractDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ContractResponseDto> {
    const contract = await this.contracts.update(id, actor, {
      totalDesignFee: dto.totalDesignFee,
      maxRevisionsPerStage: dto.maxRevisionsPerStage,
      reviewWindowDays: dto.reviewWindowDays,
      note: dto.note,
      milestones: dto.milestones,
    });
    return ContractResponseDto.from(contract);
  }

  /**
   * Staff phụ trách upload PDF hợp đồng chưa ký (multipart field `file`, ≤ 20 MB), lưu SHA-256.
   * Hỏng / mã hóa / quá lớn → 422 INVALID_PDF_FILE; đã gửi ký → 422 CONTRACT_NOT_EDITABLE.
   */
  @Roles('STAFF')
  @Put('contracts/:id/file')
  @UseInterceptors(
    SingleFileUpload('file', MAX_CONTRACT_PDF_BYTES, () => invalidPdfFile()),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(FILE_BODY)
  async uploadFile(
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile(requiredFile()) file: UploadedFileData,
    @CurrentUser() actor: AuthUser,
  ): Promise<ContractResponseDto> {
    return ContractResponseDto.from(
      await this.contracts.uploadUnsignedFile(id, actor, file),
    );
  }

  /** PDF hợp đồng: bản đã ký nếu có, chưa có thì bản chưa ký. Chưa có file → 404 CONTRACT_FILE_NOT_FOUND. */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get('contracts/:id/file')
  @ApiProduces('application/pdf')
  async downloadFile(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<StreamableFile> {
    const file = await this.contracts.downloadFile(id, actor);
    return new StreamableFile(file.data, {
      type: 'application/pdf',
      length: file.data.length,
      disposition: `inline; filename="${file.fileName}"`,
    });
  }

  /**
   * Staff phụ trách gửi ký: NOT_SENT → AWAITING_CUSTOMER, email báo customer.
   * Chưa có file → 422 CONTRACT_FILE_MISSING; tổng các đợt ≠ phí thiết kế → 422 MILESTONE_TOTAL_MISMATCH.
   */
  @Roles('STAFF')
  @Post('contracts/:id/signing-request')
  @HttpCode(HttpStatus.OK)
  async requestSigning(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ContractResponseDto> {
    return ContractResponseDto.from(
      await this.signing.requestSigning(id, actor),
    );
  }

  /** Staff phụ trách rút yêu cầu ký khi customer chưa ký: AWAITING_CUSTOMER → NOT_SENT. */
  @Roles('STAFF')
  @Delete('contracts/:id/signing-request')
  @HttpCode(HttpStatus.NO_CONTENT)
  async withdrawSigning(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<void> {
    await this.signing.withdrawSigning(id, actor);
  }

  /**
   * Customer của dự án yêu cầu OTP ký (gửi qua email), chỉ khi hợp đồng đang chờ ký.
   * Gửi lại quá sớm → 429 OTP_RESEND_TOO_SOON.
   */
  @Roles('CUSTOMER')
  @Post('contracts/:id/signature-otps')
  @HttpCode(HttpStatus.OK)
  async sendSignatureOtp(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ContractSignatureOtpResponseDto> {
    const expiresInMinutes = await this.signing.sendSignatureOtp(id, actor);
    return Object.assign(new ContractSignatureOtpResponseDto(), {
      expiresInMinutes,
    });
  }

  /**
   * Customer ký bằng OTP: hệ thống sinh PDF đã ký (thêm trang chứng nhận), esignStatus → SIGNED.
   * OTP sai → 422 OTP_INVALID; file chưa ký bị thay → 422 CONTRACT_FILE_TAMPERED.
   */
  @Roles('CUSTOMER')
  @Post('contracts/:id/signatures')
  async sign(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SignContractDto,
    @CurrentUser() actor: AuthUser,
    @Ip() ipAddress: string | undefined,
    @Headers('user-agent') userAgent: string | undefined,
  ): Promise<ContractResponseDto> {
    const contract = await this.signing.sign(id, actor, dto.otp, {
      ipAddress: ipAddress ?? null,
      userAgent: userAgent ?? null,
    });
    return ContractResponseDto.from(contract);
  }

  /**
   * Staff phụ trách kích hoạt hợp đồng đã ký: DRAFT → ACTIVE, đợt DEPOSIT → INVOICED.
   * Chưa ký → 422 CONTRACT_NOT_SIGNED.
   */
  @Roles('STAFF')
  @Post('contracts/:id/activation')
  @HttpCode(HttpStatus.OK)
  async activate(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ContractResponseDto> {
    return ContractResponseDto.from(await this.signing.activate(id, actor));
  }
}
