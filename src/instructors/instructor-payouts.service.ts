import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  INSTRUCTOR_GATEWAYS,
  PLATFORM_GATEWAYS,
} from 'src/dashboard/dashboard.service';
import { InstructorProfile } from './entities/instructor-profile.entity';
import { InstructorPayout } from './entities/instructor-payout.entity';
import { INSTRUCTOR_SHARE, PLATFORM_SHARE } from './instructors.service';
import {
  MONTH,
  PAYPAL_ME,
  RecordPayoutDto,
  UpdatePayoutSettingsDto,
} from './dto/payouts.dto';

type OrderStatus = 'pending' | 'completed' | 'failed';

const cents = (n: number) => Math.round(n * 100) / 100;

/** A pending PayPal order this old is the admin's to chase. */
export const STALE_PAYPAL_HOURS = 48;

/**
 * Money between instructors and the platform.
 * - Paid to the platform (QR, bank, the platform's PayPal): the platform holds
 *   the money and owes the instructor their share.
 * - Paid to the instructor's own PayPal.me: they hold it and owe the platform
 *   its share.
 * Each month the admin settles the difference and records it.
 */
@Injectable()
export class InstructorPayoutsService {
  constructor(
    @InjectRepository(InstructorProfile)
    private readonly profiles: Repository<InstructorProfile>,
    @InjectRepository(InstructorPayout)
    private readonly payouts: Repository<InstructorPayout>,
  ) {}

  async settings(userId: number) {
    const p = await this.profiles.findOneBy({ userId });
    return {
      paypalMeUrl: p?.paypalMeUrl ?? null,
      bankName: p?.bankName ?? null,
      bankAccountNumber: p?.bankAccountNumber ?? null,
      bankAccountName: p?.bankAccountName ?? null,
    };
  }

  async updateSettings(userId: number, dto: UpdatePayoutSettingsDto) {
    const patch: Partial<InstructorProfile> = {};
    if (dto.paypalMeUrl !== undefined) {
      const name = dto.paypalMeUrl?.match(PAYPAL_ME)?.[3];
      patch.paypalMeUrl = name ? `https://paypal.me/${name}` : null;
    }
    if (dto.bankName !== undefined)
      patch.bankName = dto.bankName?.trim() || null;
    if (dto.bankAccountNumber !== undefined) {
      patch.bankAccountNumber = dto.bankAccountNumber?.trim() || null;
    }
    if (dto.bankAccountName !== undefined) {
      patch.bankAccountName = dto.bankAccountName?.trim() || null;
    }
    if (Object.keys(patch).length)
      await this.profiles.update({ userId }, patch);
    return this.settings(userId);
  }

  /** PayPal orders on the instructor's own courses; buyers' details let them match the payment. */
  async paypalOrders(userId: number, status: OrderStatus = 'pending') {
    const rows = await this.profiles.query(
      `SELECT uc.id, uc.status, uc.created_at AS "createdAt", uc.updated_at AS "updatedAt",
              coalesce(uc.amount, c.price) AS amount, c.id AS "courseId", c.name AS "courseName",
              trim(concat_ws(' ', u.first_name, u.last_name)) AS "buyerName", u.email AS "buyerEmail"
       FROM user_course uc
       JOIN course c ON c.id = uc.course_id
       JOIN "user" u ON u.id = uc.user_id
       WHERE c.owner_user_id = $1 AND uc.order_by = ANY($2) AND uc.status = $3
         AND uc.deleted_at IS NULL
       ORDER BY uc.created_at DESC
       LIMIT 200`,
      [userId, INSTRUCTOR_GATEWAYS, status],
    );
    return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
  }

  /** Only a pending PayPal order on the instructor's own course can be decided. */
  async decidePaypalOrder(
    userId: number,
    id: number,
    status: 'completed' | 'failed',
  ) {
    const [rows] = await this.profiles.query(
      `UPDATE user_course uc SET status = $4, updated_at = now()
       FROM course c
       WHERE uc.id = $1 AND c.id = uc.course_id AND c.owner_user_id = $2
         AND uc.order_by = ANY($3) AND uc.status = 'pending' AND uc.deleted_at IS NULL
       RETURNING uc.id`,
      [id, userId, INSTRUCTOR_GATEWAYS, status],
    );
    if (!rows?.length) throw new NotFoundException('Order not found');
    return { id, status };
  }

  /** One row per instructor with money or open PayPal orders that month. */
  async settlements(month: string) {
    if (!MONTH.test(month))
      throw new BadRequestException('month must be YYYY-MM');
    const inMonth = `uc.updated_at >= $1::date AND uc.updated_at < $1::date + interval '1 month'`;
    const rows = await this.profiles.query(
      `SELECT p.user_id AS "userId", trim(concat_ws(' ', u.first_name, u.last_name)) AS name,
              u.email, p.status, p.paypal_me_url AS "paypalMeUrl", p.bank_name AS "bankName",
              p.bank_account_number AS "bankAccountNumber", p.bank_account_name AS "bankAccountName",
              coalesce(sum(coalesce(uc.amount, c.price)) FILTER (WHERE uc.status = 'completed'
                AND uc.order_by = ANY($2) AND ${inMonth}), 0) AS "platformCollected",
              coalesce(sum(coalesce(uc.amount, c.price)) FILTER (WHERE uc.status = 'completed'
                AND uc.order_by = ANY($3) AND ${inMonth}), 0) AS "instructorCollected",
              count(uc.id) FILTER (WHERE uc.status = 'pending' AND uc.order_by = ANY($3)
                AND uc.created_at < now() - make_interval(hours => $4)) AS "stalePaypal"
       FROM instructor_profile p
       JOIN "user" u ON u.id = p.user_id
       LEFT JOIN course c ON c.owner_user_id = p.user_id
       LEFT JOIN user_course uc ON uc.course_id = c.id AND uc.deleted_at IS NULL
       GROUP BY p.user_id, u.id
       ORDER BY name`,
      [
        `${month}-01`,
        PLATFORM_GATEWAYS,
        INSTRUCTOR_GATEWAYS,
        STALE_PAYPAL_HOURS,
      ],
    );
    const paid = new Map(
      (await this.payouts.findBy({ month })).map((p) => [p.userId, p]),
    );
    return {
      month,
      currency: 'USD',
      instructorShare: INSTRUCTOR_SHARE,
      platformShare: PLATFORM_SHARE,
      rows: rows
        .map((r) => {
          const platformCollected = Number(r.platformCollected);
          const instructorCollected = Number(r.instructorCollected);
          const owedToInstructor = cents(platformCollected * INSTRUCTOR_SHARE);
          const owedToPlatform = cents(instructorCollected * PLATFORM_SHARE);
          const payout = paid.get(r.userId);
          return {
            ...r,
            platformCollected,
            instructorCollected,
            stalePaypal: Number(r.stalePaypal),
            owedToInstructor,
            owedToPlatform,
            /** Positive: pay the instructor; negative: they owe the platform. */
            net: cents(owedToInstructor - owedToPlatform),
            payout: payout
              ? {
                  amount: Number(payout.amount),
                  note: payout.note,
                  paidAt: payout.paidAt,
                }
              : null,
          };
        })
        .filter(
          (r) =>
            r.platformCollected ||
            r.instructorCollected ||
            r.stalePaypal ||
            r.payout,
        ),
    };
  }

  async recordPayout(userId: number, dto: RecordPayoutDto) {
    if (!(await this.profiles.existsBy({ userId }))) {
      throw new NotFoundException('Instructor not found');
    }
    if (await this.payouts.existsBy({ userId, month: dto.month })) {
      throw new ConflictException('This month is already settled');
    }
    const saved = await this.payouts.save(
      this.payouts.create({
        userId,
        month: dto.month,
        amount: Number(dto.amount).toFixed(2),
        note: dto.note?.trim() || null,
      }),
    );
    return { ...saved, amount: Number(saved.amount) };
  }

  /** Undo a payout recorded by mistake. */
  async removePayout(userId: number, month: string) {
    const res = await this.payouts.delete({ userId, month });
    if (!res.affected) throw new NotFoundException('No payout for that month');
    return { userId, month };
  }
}
