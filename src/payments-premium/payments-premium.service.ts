import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserPremiumsService } from 'src/user-premium/user-premium.service';
import { UserPremium } from 'src/user-premium/entities/user-premium.entity';
import { RequestPremiumDto } from './dto/create-order-premium.dto';

type PremiumStatus = 'pending' | 'completed' | 'failed';

/**
 * Premium accounts are paid by manual transfer (VietQR / PayPal.me). The buyer
 * only records a pending request; an admin checks the money and approves it.
 * Nothing the buyer receives can complete an order.
 */
@Injectable()
export class PaymentsPremiumService {
  private readonly logger = new Logger(PaymentsPremiumService.name);

  constructor(
    @InjectRepository(UserPremium)
    private readonly repo: Repository<UserPremium>,
    private readonly userPremiumService: UserPremiumsService,
  ) {}

  /** Records (or reuses) the buyer's pending request for one account. */
  async request(userId: number, dto: RequestPremiumDto) {
    if (await this.isSold(dto.accountId)) {
      throw new ConflictException('This account has already been sold');
    }
    const existing = await this.repo.findOne({
      where: { userId, accountId: dto.accountId, status: 'pending' },
    });
    if (existing) return { id: existing.id };

    const created = await this.repo.save(
      this.repo.create({
        userId,
        accountId: dto.accountId,
        accountEmail: dto.accountEmail,
        orderBy: dto.orderBy,
        status: 'pending',
      }),
    );
    return { id: created.id };
  }

  async listForAdmin(status: PremiumStatus = 'pending') {
    const rows = await this.repo.find({
      where: { status },
      relations: ['user'],
      order: { createdAt: 'DESC' },
      take: 200,
    });
    return rows.map((r) => ({
      id: r.id,
      accountId: r.accountId,
      accountEmail: r.accountEmail,
      orderBy: r.orderBy,
      status: r.status,
      createdAt: r.createdAt,
      userEmail: r.user?.email ?? null,
      userName: r.user ? `${r.user.firstName} ${r.user.lastName}` : null,
    }));
  }

  /**
   * Admin confirmed the money arrived: complete the order, mark the account
   * sold, and return the credentials so the admin can send them to the buyer.
   */
  async approve(id: number) {
    const order = await this.repo.findOne({
      where: { id },
      relations: ['user'],
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status !== 'pending') {
      throw new BadRequestException(`Order is already ${order.status}`);
    }
    if (await this.isSold(order.accountId)) {
      throw new ConflictException('This account has already been sold');
    }

    // Claim first so two clicks cannot both deliver.
    const claim = await this.repo.update(
      { id, status: 'pending' },
      { status: 'completed' },
    );
    if (!claim.affected) {
      throw new BadRequestException('Order was already processed');
    }

    try {
      await this.userPremiumService.markAccountSold(order.accountId);
      const sold = await this.userPremiumService.getSoldAccountInfo(
        order.accountId,
      );
      const item = sold?.data?.items;
      if (!item) throw new Error('Sold account information not found');

      // Other buyers waiting on the same account can no longer get it.
      await this.repo.update(
        { accountId: order.accountId, status: 'pending' },
        { status: 'failed' },
      );

      return {
        userEmail: order.user.email,
        firstName: order.user.firstName,
        lastName: order.user.lastName,
        accountUsername: item.email,
        accountPassword: item.password,
      };
    } catch (err) {
      this.logger.error(`Approve premium order ${id} failed`, err?.message);
      await this.repo.update({ id }, { status: 'pending' });
      throw new BadRequestException(
        err?.message || 'Could not deliver the account',
      );
    }
  }

  async reject(id: number) {
    const res = await this.repo.update(
      { id, status: 'pending' },
      { status: 'failed' },
    );
    if (!res.affected) throw new BadRequestException('Order is not pending');
    return { id };
  }

  private async isSold(accountId: number) {
    return (
      (await this.repo.count({ where: { accountId, status: 'completed' } })) > 0
    );
  }
}
