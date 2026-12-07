import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomInt } from 'crypto';
import {
  DataSource,
  EntityManager,
  MoreThan,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { Course } from 'src/courses/entities/courses.entity';
import { UserCourse } from 'src/user-courses/entities/user-course.entity';
import { UserCoursesService } from 'src/user-courses/user-courses.service';
import { PostgresErrorCode } from 'src/database/postgresErrorCodes.enum';
import { UserPremium } from 'src/user-premium/entities/user-premium.entity';
import { UserPremiumsService } from 'src/user-premium/user-premium.service';
import {
  PaymentOrder,
  PaymentOrderStatus,
} from './entities/payment-order.entity';
import { TBTransaction } from './entities/tb-transaction.entity';
import { CreateTransactionDto } from './dto/create-transaction.dto';
import { CreateSepayOrderDto } from './dto/create-sepay-order.dto';
import {
  compactText,
  randomTransferNote,
  TRANSFER_SUFFIX,
} from './transfer-note';

const ORDER_TTL_MS = 24 * 60 * 60 * 1000;
// No 0/O or 1/I: buyers type the code by hand when the QR does not scan.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_PREFIX = 'UG';
const CODE_PATTERN = /UG[A-Z0-9]{6,}/;
// A late transfer may still match an order this old by its name.
const NAME_MATCH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class PaymentOrdersService {
  private readonly logger = new Logger(PaymentOrdersService.name);

  constructor(
    @InjectRepository(PaymentOrder)
    private readonly orders: Repository<PaymentOrder>,
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
    private readonly userCoursesService: UserCoursesService,
    private readonly userPremiumService: UserPremiumsService,
  ) {}

  /** Creates (or reuses) the buyer's open order for a paid course. */
  async createSepayOrder(userId: number, dto: CreateSepayOrderDto) {
    const bank = this.bankInfo();
    const { productType } = dto;
    const { productRef, amountVnd, amountUsd, fxRate } =
      productType === 'premium'
        ? await this.pricePremium(userId, dto)
        : await this.priceCourse(userId, dto.productRef);

    // Same buyer, same product, still open: hand back that order so a reload
    // does not leave several pending codes for one purchase.
    let order = await this.orders.findOne({
      where: {
        userId,
        productType,
        productRef,
        status: 'pending',
        expiresAt: MoreThan(new Date()),
      },
      order: { createdAt: 'DESC' },
    });
    // Price or rate changed since: close the old code rather than ask for a
    // stale amount. A transfer that still lands on it is matched as usual.
    if (order && order.amountVnd !== amountVnd) {
      await this.orders.update(order.id, { status: 'expired' });
      order = null;
    }
    if (!order) {
      order = await this.insertWithUniqueCode({
        userId,
        productType,
        productRef,
        amountUsd,
        fxRate,
        amountVnd,
        expiresAt: new Date(Date.now() + ORDER_TTL_MS),
      });
    }

    // Orders made before names keep their code as the content.
    const transferContent = order.transferNote ?? order.code;
    return {
      code: order.code,
      status: order.status,
      amountVnd: order.amountVnd,
      expiresAt: order.expiresAt,
      transferContent,
      bankInfo: bank,
      qrUrl:
        'https://qr.sepay.vn/img?' +
        new URLSearchParams({
          acc: bank.accountNumber,
          bank: bank.bankCode,
          amount: String(order.amountVnd),
          des: transferContent,
        }).toString(),
    };
  }

  private async priceCourse(userId: number, courseId: number) {
    const course = await this.dataSource.getRepository(Course).findOne({
      where: { id: courseId, status: 'active' },
      select: { id: true, type: true, price: true },
    });
    if (!course) {
      throw new NotFoundException('Course not found');
    }
    const priceUsd = Number(course.price);
    if (course.type === 'free' || !Number.isFinite(priceUsd) || priceUsd <= 0) {
      throw new BadRequestException('This course is not for sale');
    }
    if (await this.userCoursesService.owns(userId, course.id)) {
      throw new BadRequestException('You already own this course');
    }
    const fxRate = this.fxRate();
    return {
      productRef: course.id,
      amountUsd: priceUsd.toFixed(2),
      fxRate,
      amountVnd: Math.round(priceUsd * fxRate),
    };
  }

  /**
   * Premium accounts have one flat price, set on the server. The buyer's
   * pending user_premium row is created here too, so the admin's Premium
   * Orders page sees the purchase even if the transfer needs review.
   */
  private async pricePremium(userId: number, dto: CreateSepayOrderDto) {
    const accountId = dto.productRef;
    const premium = this.dataSource.getRepository(UserPremium);
    const sold = await premium.findOne({
      where: { accountId, status: 'completed' },
    });
    if (sold) {
      throw new BadRequestException(
        sold.userId === userId
          ? 'You already own this account'
          : 'This account has already been sold',
      );
    }
    const pending = await premium.exists({
      where: { userId, accountId, status: 'pending' },
    });
    if (!pending) {
      await premium.insert({
        userId,
        accountId,
        accountEmail: dto.accountEmail,
        orderBy: 'sepay_bank',
        status: 'pending',
      });
    }

    const amountVnd = this.positiveInt('PREMIUM_PRICE_VND', 125000);
    const amountUsd = this.positiveInt('PREMIUM_PRICE_USD', 5);
    return {
      productRef: accountId,
      amountUsd: amountUsd.toFixed(2),
      fxRate: Math.round(amountVnd / amountUsd),
      amountVnd,
    };
  }

  /** What the checkout page polls. Only the order's owner may read it. */
  async getOrderStatus(userId: number, code: string) {
    const order = await this.orders.findOne({ where: { code, userId } });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.status === 'pending' && order.expiresAt <= new Date()) {
      order.status = 'expired';
      await this.orders.update(
        { id: order.id, status: 'pending' },
        { status: 'expired' },
      );
    }
    return {
      code: order.code,
      status: order.status,
      productType: order.productType,
      productRef: order.productRef,
      amountVnd: order.amountVnd,
      paidAmountVnd: order.paidAmountVnd,
      expiresAt: order.expiresAt,
    };
  }

  /**
   * SePay bank webhook. Always answers `{ success: true }` once the transfer is
   * stored, so SePay does not retry; anything that cannot be matched safely
   * stays for the admin (an unmatched transaction or a needs_review order).
   */
  async handleBankWebhook(payload: CreateTransactionDto) {
    try {
      await this.dataSource.transaction(async (manager) => {
        await manager.insert(TBTransaction, this.toTransaction(payload));
        if (payload.transferType === 'in') {
          await this.matchOrder(manager, payload);
        }
      });
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        // SePay re-sent a transaction we already stored and processed.
        this.logger.log(`Duplicate SePay webhook id=${payload.id}, ignored`);
        return { success: true };
      }
      throw error;
    }
    return { success: true };
  }

  private async matchOrder(
    manager: EntityManager,
    payload: CreateTransactionDto,
  ) {
    const found = await this.findOrderForTransfer(manager, payload);
    if (!found) return;
    const { order, byName } = found;
    const code = order.code;
    if (order.status !== 'pending' && order.status !== 'expired') {
      // Already paid or under review: a second transfer for the same code is
      // left unmatched in tb_transactions for the admin, never applied twice.
      this.logger.warn(
        `SePay transfer id=${payload.id}: order ${code} is ${order.status}`,
      );
      return;
    }

    const paid = Math.round(Number(payload.transferAmount));
    const late = order.expiresAt <= new Date();
    // A name can belong to a real person paying someone else on the shared
    // account, so a name match pays out only for the exact amount.
    const enough = byName ? paid === order.amountVnd : paid >= order.amountVnd;
    let status: PaymentOrderStatus = !late && enough ? 'paid' : 'needs_review';

    if (status === 'paid') {
      try {
        await this.grant(manager, order);
      } catch (error) {
        // e.g. the premium account was sold meanwhile, or the account
        // service is down: keep the money on the order for the admin.
        this.logger.error(
          `Order ${code} paid but not delivered: ${error?.message ?? error}`,
        );
        status = 'needs_review';
      }
    } else {
      this.logger.warn(
        `Order ${code} needs review: paid ${paid}/${order.amountVnd} VND` +
          (late ? ', after expiry' : ''),
      );
    }
    await manager.update(PaymentOrder, order.id, {
      status,
      sepayTransactionId: String(payload.id),
      paidAmountVnd: paid,
      paidAt: new Date(),
    });
  }

  /**
   * The order a transfer pays for: by its UG code (orders made before names),
   * else by the one open order whose name is in the content. None when nothing
   * or more than one order fits; the transfer then waits for the admin.
   */
  private async findOrderForTransfer(
    manager: EntityManager,
    payload: CreateTransactionDto,
  ): Promise<{ order: PaymentOrder; byName: boolean } | null> {
    const lock = { mode: 'pessimistic_write' as const };
    const code = this.extractCode(payload);
    if (code) {
      const order = await manager.findOne(PaymentOrder, {
        where: { code },
        lock,
      });
      if (!order) {
        this.logger.warn(`SePay transfer id=${payload.id}: no order ${code}`);
      }
      return order ? { order, byName: false } : null;
    }

    const content = compactText(payload.content ?? '');
    if (!content.includes(compactText(TRANSFER_SUFFIX))) {
      this.logger.warn(`SePay transfer id=${payload.id} carries no order name`);
      return null;
    }
    const rows: { id: number; status: string; expires_at: Date }[] =
      await manager.query(
        `SELECT id, status, expires_at FROM payment_orders
          WHERE transfer_note IS NOT NULL
            AND status IN ('pending', 'expired')
            AND created_at > $2
            AND strpos($1, replace(transfer_note, ' ', '')) > 0
          LIMIT 5`,
        [content, new Date(Date.now() - NAME_MATCH_WINDOW_MS)],
      );
    // A live order wins over an expired one that once had the same name.
    const now = new Date();
    const live = rows.filter(
      (r) => r.status === 'pending' && new Date(r.expires_at) > now,
    );
    const pick = live.length ? live : rows;
    if (pick.length !== 1) {
      this.logger.warn(
        `SePay transfer id=${payload.id}: ${pick.length} orders match its name`,
      );
      return null;
    }
    const order = await manager.findOne(PaymentOrder, {
      where: { id: pick[0].id },
      lock,
    });
    return order ? { order, byName: true } : null;
  }

  /** Admin: orders in one status, newest first, with buyer and course. */
  listOrdersForAdmin(status: PaymentOrderStatus) {
    return this.dataSource.query(
      `SELECT o.code, o.transfer_note AS "transferNote", o.status,
              o.amount_vnd::float8 AS "amountVnd",
              o.paid_amount_vnd::float8 AS "paidAmountVnd",
              o.sepay_transaction_id::text AS "sepayTransactionId",
              o.paid_at AS "paidAt", o.expires_at AS "expiresAt",
              o.created_at AS "createdAt", u.email,
              COALESCE(c.name, 'Premium account #' || o.product_ref) AS "courseName"
         FROM payment_orders o
         JOIN "user" u ON u.id = o.user_id
         LEFT JOIN course c
                ON c.id = o.product_ref AND o.product_type = 'course'
        WHERE o.status = $1
        ORDER BY o.created_at DESC
        LIMIT 100`,
      [status],
    );
  }

  /** Admin: money in that no order claimed (no code, unknown code, or a second transfer). */
  listUnmatchedTransactions() {
    return this.dataSource.query(
      `SELECT t.sepay_id::text AS "sepayId", t.amount_in::float8 AS "amountIn",
              t.transaction_date AS "transactionDate",
              t.transaction_content AS "content", t.code,
              t.reference_number AS "referenceNumber"
         FROM tb_transactions t
        WHERE t.amount_in > 0 AND t.sepay_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM payment_orders o
                           WHERE o.sepay_transaction_id = t.sepay_id)
        ORDER BY t.transaction_date DESC
        LIMIT 100`,
    );
  }

  /**
   * Admin: settle an order by hand. Either it already has its transfer (an
   * under/late payment the admin accepts), or `sepayId` links the transfer
   * whose content missed the code.
   */
  async confirmByAdmin(code: string, sepayId?: number) {
    return this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(PaymentOrder, {
        where: { code },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new NotFoundException('Order not found');
      if (order.status === 'paid') {
        throw new BadRequestException('Order is already paid');
      }

      const update: Partial<PaymentOrder> = { status: 'paid' };
      if (sepayId != null) {
        if (order.sepayTransactionId) {
          throw new BadRequestException('Order already has a transfer');
        }
        const tx = await manager.findOne(TBTransaction, {
          where: { sepayId: String(sepayId) },
        });
        if (!tx || Number(tx.amountIn) <= 0) {
          throw new NotFoundException('Incoming transfer not found');
        }
        const taken = await manager.exists(PaymentOrder, {
          where: { sepayTransactionId: String(sepayId) },
        });
        if (taken) {
          throw new BadRequestException('Transfer already belongs to an order');
        }
        update.sepayTransactionId = String(sepayId);
        update.paidAmountVnd = Math.round(Number(tx.amountIn));
        update.paidAt = tx.transactionDate;
      } else if (!order.sepayTransactionId) {
        throw new BadRequestException('Pick the transfer that paid this order');
      }

      await this.grant(manager, order);
      await manager.update(PaymentOrder, order.id, update);
      this.logger.log(`Order ${code} confirmed by admin`);
      return { code, status: 'paid' as const };
    });
  }

  private grant(manager: EntityManager, order: PaymentOrder) {
    return order.productType === 'premium'
      ? this.grantPremium(manager, order)
      : this.grantCourse(manager, order);
  }

  /**
   * Marks the account sold first (outside the DB), then completes the buyer's
   * premium row. If the account service fails nothing here was written.
   */
  private async grantPremium(manager: EntityManager, order: PaymentOrder) {
    const accountId = order.productRef;
    const soldTo = await manager.findOne(UserPremium, {
      where: { accountId, status: 'completed' },
    });
    if (soldTo && soldTo.userId !== order.userId) {
      throw new ConflictException(
        `Account ${accountId} was sold to another buyer`,
      );
    }
    if (soldTo) return;

    await this.userPremiumService.markAccountSold(accountId);

    const done = await manager.update(
      UserPremium,
      { userId: order.userId, accountId, status: 'pending' },
      { status: 'completed', orderBy: 'sepay_bank', orderId: order.code },
    );
    if (!done.affected) {
      throw new NotFoundException(`No pending premium row for ${order.code}`);
    }
    // Nobody else can get this account now.
    await manager.update(
      UserPremium,
      { accountId, status: 'pending' },
      { status: 'failed' },
    );
  }

  private async grantCourse(manager: EntityManager, order: PaymentOrder) {
    const owned = await manager.exists(UserCourse, {
      where: {
        userId: order.userId,
        courseId: order.productRef,
        status: 'completed',
      },
    });
    if (!owned) {
      await manager.insert(UserCourse, {
        userId: order.userId,
        courseId: order.productRef,
        orderBy: 'sepay_bank',
        orderId: order.code,
        amount: order.amountUsd,
        status: 'completed',
      });
    }
  }

  private extractCode(payload: CreateTransactionDto): string | null {
    const text = `${payload.code ?? ''} ${payload.content ?? ''}`.toUpperCase();
    return text.match(CODE_PATTERN)?.[0] ?? null;
  }

  private toTransaction(data: CreateTransactionDto): Partial<TBTransaction> {
    const amount = Number(data.transferAmount) || 0;
    return {
      sepayId: data.id != null ? String(data.id) : null,
      gateway: data.gateway,
      transactionDate: data.transactionDate
        ? new Date(data.transactionDate)
        : new Date(),
      accountNumber: data.accountNumber ?? null,
      subAccount: data.subAccount ?? null,
      amountIn: data.transferType === 'in' ? amount : 0,
      amountOut: data.transferType === 'out' ? amount : 0,
      accumulated: data.accumulated ?? 0,
      code: data.code ?? null,
      transactionContent: data.content ?? null,
      referenceNumber: data.referenceCode ?? null,
      body: data.description ?? null,
    };
  }

  private async insertWithUniqueCode(
    fields: Omit<
      PaymentOrder,
      | 'id'
      | 'code'
      | 'transferNote'
      | 'status'
      | 'gateway'
      | 'sepayTransactionId'
      | 'paidAmountVnd'
      | 'paidAt'
      | 'createdAt'
    >,
  ) {
    // 32^8 codes never clash in practice; a name may already be on another
    // open order (16 x 16 x 40 names). The unique indexes decide; retry.
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await this.orders.save(
          this.orders.create({
            ...fields,
            code: this.newCode(),
            transferNote: randomTransferNote(),
          }),
        );
      } catch (error) {
        if (!this.isUniqueViolation(error)) throw error;
      }
    }
    throw new ServiceUnavailableException('Could not create order, try again');
  }

  private newCode() {
    let code = CODE_PREFIX;
    for (let i = 0; i < 8; i++) {
      code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    }
    return code;
  }

  private fxRate(): number {
    const rate = Number(this.configService.get('USD_VND_RATE'));
    if (!Number.isInteger(rate) || rate <= 0) {
      throw new ServiceUnavailableException('USD_VND_RATE is not configured');
    }
    return rate;
  }

  private positiveInt(key: string, fallback: number): number {
    const raw = this.configService.get(key);
    const value = raw == null || raw === '' ? fallback : Number(raw);
    if (!Number.isInteger(value) || value <= 0) {
      throw new ServiceUnavailableException(`${key} is misconfigured`);
    }
    return value;
  }

  private bankInfo() {
    const bankCode = this.configService.get<string>('SEPAY_BANK_CODE');
    const accountNumber = this.configService.get<string>('SEPAY_BANK_ACCOUNT');
    const accountName = this.configService.get<string>(
      'SEPAY_BANK_ACCOUNT_NAME',
    );
    if (!bankCode || !accountNumber) {
      throw new ServiceUnavailableException('Bank transfer is not configured');
    }
    return { bankCode, accountNumber, accountName: accountName ?? '' };
  }

  private isUniqueViolation(error: unknown) {
    return (
      error instanceof QueryFailedError &&
      (error.driverError as { code?: string })?.code ===
        PostgresErrorCode.UniqueViolation
    );
  }
}
