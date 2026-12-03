import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
  Req,
  NotFoundException,
} from '@nestjs/common';
import { ConfirmVietQRDto } from './dto/create-user-premium.dto';
import { PaginationParams } from 'src/common/pagination.type';
import JwtAuthenticationGuard from 'src/authentication/guard/jwt-authentication.guard';
import {
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
  ApiQuery,
} from '@nestjs/swagger';
import { UserPremium } from './entities/user-premium.entity';
import { RequestWithUser } from 'src/authentication/requestWithUser.interface';
import { UserPremiumsService } from './user-premium.service';

@ApiTags('User Premiums')
@Controller('user-premiums')
@UseGuards(JwtAuthenticationGuard)
export class UserPremiumsController {
  constructor(private readonly userPremiumsService: UserPremiumsService) {}

  @ApiOperation({ summary: 'Get user premiums by user ID' })
  @ApiResponse({
    status: 200,
    description: 'Returns all user premiums',
    schema: {
      type: 'object',
      properties: {
        items: { type: 'array', items: { $ref: getSchemaPath(UserPremium) } },
        total: { type: 'number' },
        page: { type: 'number' },
        limit: { type: 'number' },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User premium not found' })
  @ApiQuery({ name: 'page', required: false, type: 'number' })
  @ApiQuery({ name: 'limit', required: false, type: 'number' })
  @Get('by-user-id')
  getUserPremiumsByUserId(
    @Req() req: RequestWithUser,
    @Query() query: PaginationParams,
  ) {
    return this.userPremiumsService.getUserPremiumsByUserId(
      req.user.id,
      query,
      'completed',
    );
  }

  @Get('sold-account/:account_id')
  async getSoldAccount(
    @Req() req: RequestWithUser,
    @Param('account_id') accountId: string,
  ) {
    const id = parseInt(accountId, 10);
    // Sold-account details are the purchased credentials: only the buyer may see them.
    if (
      !Number.isInteger(id) ||
      !(await this.userPremiumsService.ownsCompletedAccount(req.user.id, id))
    ) {
      throw new NotFoundException('Account not found');
    }
    const result = await this.userPremiumsService.getSoldAccountInfo(id);
    return {
      status: true,
      data: result,
    };
  }

  @ApiOperation({ summary: 'Confirm payment VietQR' })
  @ApiResponse({ status: 200, description: 'Confirmation successful' })
  @Post('vietqr/confirm')
  async confirmVietQRPayment(
    @Req() req: RequestWithUser,
    @Body() dto: ConfirmVietQRDto,
  ) {
    return this.userPremiumsService.confirmVietQRPayment({
      userId: req.user.id,
      accountId: dto.accountId,
      accountEmail: dto.accountEmail,
    });
  }
}
