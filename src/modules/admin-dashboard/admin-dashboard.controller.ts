import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/auth/decorators.js';
import { AdminDashboardService } from './admin-dashboard.service.js';
import { AdminDashboardResponseDto } from './dto/admin-dashboard.response.dto.js';

@ApiTags('admin-dashboard')
@Controller()
export class AdminDashboardController {
  constructor(private readonly dashboard: AdminDashboardService) {}

  /**
   * Số liệu tổng quan cho trang dashboard Admin: tài khoản, dự án, doanh thu (6 tháng), báo giá, yêu cầu liên hệ,
   * dự án / yêu cầu gần đây. Tiền là chuỗi VND ("12500000.00"); mọi khóa trạng thái / role luôn có mặt.
   */
  @Roles('ADMIN')
  @Get('admin/dashboard')
  stats(): Promise<AdminDashboardResponseDto> {
    return this.dashboard.getStats();
  }
}
