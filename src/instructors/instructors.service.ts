import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CoursesService, toPublicCourse } from 'src/courses/courses.service';
import {
  PAID_GATEWAYS,
  INSTRUCTOR_GATEWAYS,
  PLATFORM_GATEWAYS,
  dateRange,
} from 'src/dashboard/dashboard.service';
import { UserCourse } from 'src/user-courses/entities/user-course.entity';
import { USER_STATUS_ACTIVE } from 'src/users/user-status';
import { DEFAULT_PASSING_PERCENT } from 'src/test-attempts/exam-timing';
import { User } from 'src/users/entities/user.entity';
import { UpdateInstructorProfileDto } from './dto/update-instructor-profile.dto';
import { ProfileLinks, cleanProfileLinks } from './profile-links';
import { Course } from 'src/courses/entities/courses.entity';
import {
  InstructorProfile,
  InstructorStatus,
} from './entities/instructor-profile.entity';
import { ApplyInstructorDto } from './dto/apply-instructor.dto';

/**
 * Marks the courses a suspension took down, so reinstating puts back exactly
 * those and not ones the instructor or an admin had unpublished.
 */
export const SUSPENDED_REASON = 'The instructor account is suspended.';

/**
 * The platform's cut of every sale, on both channels: of QR money the
 * platform holds it keeps this much, and of PayPal money the instructor holds
 * they owe it this much. The single place to change the split; the front
 * reads it from GET /instructors/revenue-share.
 */
export const PLATFORM_SHARE = 0.3;

/** The instructor's cut of each sale. */
export const INSTRUCTOR_SHARE = 1 - PLATFORM_SHARE;

const cents = (n: number) => Math.round(n * 100) / 100;
const earning = (price: number) => cents(price * INSTRUCTOR_SHARE);

/** $2 is PAID_GATEWAYS in every query that uses it. */
const PAID_SALE = `uc.status = 'completed' AND uc.order_by = ANY($2)`;

/** What the order sold at; rows from before amounts were stored use today's price. */
const SOLD_AT = `coalesce(uc.amount, c.price)`;

/**
 * What an instructor sees about their own courses, and the page learners see
 * about them. Money uses the price each order sold at (older orders, stored
 * before that, use the course's current price).
 */
@Injectable()
export class InstructorsService {
  constructor(
    @InjectRepository(UserCourse)
    private readonly userCourses: Repository<UserCourse>,
    private readonly coursesService: CoursesService,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(InstructorProfile)
    private readonly profiles: Repository<InstructorProfile>,
  ) {}

  /** Admin list: every instructor with their course counts, newest first. */
  async adminList() {
    const rows: {
      userId: number;
      name: string;
      email: string;
      status: InstructorStatus;
      createdAt: Date;
      courses: string;
      live: string;
    }[] = await this.profiles.query(
      `SELECT p.user_id AS "userId", p.status, p.created_at AS "createdAt",
              trim(u.first_name || ' ' || u.last_name) AS name, u.email,
              count(c.id) AS courses,
              count(c.id) FILTER (WHERE c.status = 'active') AS live
       FROM instructor_profile p
       JOIN "user" u ON u.id = p.user_id
       LEFT JOIN course c ON c.owner_user_id = p.user_id AND c.deleted_at IS NULL
       GROUP BY p.user_id, u.id
       ORDER BY p.created_at DESC`,
    );
    return rows.map((r) => ({ ...r, courses: +r.courses, live: +r.live }));
  }

  /**
   * Suspending takes every live course of the instructor off the site (and
   * InstructorGuard locks them out); reinstating puts those courses back.
   */
  async setStatus(userId: number, status: InstructorStatus) {
    await this.profiles.manager.transaction(async (m) => {
      const res = await m.update(InstructorProfile, { userId }, { status });
      if (!res.affected) throw new NotFoundException('Instructor not found');
      if (status === 'suspended') {
        await m.update(
          Course,
          { ownerUserId: userId, status: 'active' },
          { status: 'inactive', unpublishedReason: SUSPENDED_REASON },
        );
      } else {
        await m.update(
          Course,
          { ownerUserId: userId, unpublishedReason: SUSPENDED_REASON },
          { status: 'active', unpublishedReason: null },
        );
      }
    });
    return this.status(userId);
  }

  /** Signing up is approved at once; admin checks courses afterwards. */
  async apply(userId: number, dto: ApplyInstructorDto) {
    const existing = await this.profiles.findOneBy({ userId });
    // A suspended instructor cannot re-apply their way back in.
    if (existing?.status === 'suspended') return this.status(userId);
    await this.profiles.save({
      userId,
      status: existing?.status ?? 'approved',
      answers: dto.answers,
      termsAcceptedAt: existing?.termsAcceptedAt ?? new Date(),
    });
    return this.status(userId);
  }

  async status(userId: number) {
    const p = await this.profiles.findOneBy({ userId });
    return {
      isInstructor: p?.status === 'approved',
      status: p?.status ?? null,
    };
  }

  async overview(userId: number) {
    const [courseRows, [totals], attemptRows, monthRows] = await Promise.all([
      this.userCourses.query(
        `SELECT c.id, c.name, c.slug, c.status, c.type, c.price,
                c.deleted_at IS NOT NULL AS deleted,
                count(DISTINCT uc.user_id) FILTER (WHERE uc.status = 'completed') AS students,
                count(uc.id) FILTER (WHERE ${PAID_SALE}
                  AND uc.updated_at >= now() - interval '30 days') AS sales30,
                count(uc.id) FILTER (WHERE ${PAID_SALE}
                  AND uc.updated_at >= now() - interval '60 days'
                  AND uc.updated_at < now() - interval '30 days') AS sales_prev30,
                coalesce(sum(${SOLD_AT}) FILTER (WHERE ${PAID_SALE}
                  AND uc.updated_at >= now() - interval '30 days'), 0) AS gross30,
                coalesce(sum(${SOLD_AT}) FILTER (WHERE ${PAID_SALE}
                  AND uc.updated_at >= now() - interval '60 days'
                  AND uc.updated_at < now() - interval '30 days'), 0) AS gross_prev30
         FROM course c
         LEFT JOIN user_course uc ON uc.course_id = c.id AND uc.deleted_at IS NULL
         WHERE c.owner_user_id = $1
         GROUP BY c.id
         ORDER BY sales30 DESC, students DESC, c.id DESC`,
        [userId, PAID_GATEWAYS],
      ),
      // Distinct across courses: a learner who bought two counts once.
      this.userCourses.query(
        `SELECT count(DISTINCT uc.user_id) AS students,
                count(DISTINCT uc.user_id) FILTER (
                  WHERE uc.updated_at >= now() - interval '30 days') AS new_students30
         FROM user_course uc JOIN course c ON c.id = uc.course_id
         WHERE c.owner_user_id = $1 AND uc.status = 'completed' AND uc.deleted_at IS NULL`,
        [userId],
      ),
      // The instructor's own test runs are not their learners'.
      this.userCourses.query(
        `SELECT ta.course_id,
                count(*) AS attempts,
                count(*) FILTER (WHERE ta.total_count > 0) AS graded,
                count(*) FILTER (WHERE ta.total_count > 0 AND ta.correct_count * 100
                  >= coalesce(c.passing_percent, $2) * ta.total_count) AS passed
         FROM test_attempt ta JOIN course c ON c.id = ta.course_id
         WHERE c.owner_user_id = $1 AND ta.user_id <> $1 AND ta.deleted_at IS NULL
           AND ta.started_at >= now() - interval '30 days'
         GROUP BY ta.course_id`,
        [userId, DEFAULT_PASSING_PERCENT],
      ),
      this.userCourses.query(
        `SELECT to_char(date_trunc('month', uc.updated_at), 'YYYY-MM') AS month,
                sum(${SOLD_AT}) AS gross
         FROM user_course uc JOIN course c ON c.id = uc.course_id
         WHERE c.owner_user_id = $1 AND ${PAID_SALE} AND uc.deleted_at IS NULL
           AND uc.updated_at >= date_trunc('month', now()) - interval '11 months'
         GROUP BY 1`,
        [userId, PAID_GATEWAYS],
      ),
    ]);

    const attempts = new Map<
      number,
      { attempts: number; passRate: number | null }
    >(
      attemptRows.map((r) => [
        Number(r.course_id),
        {
          attempts: Number(r.attempts),
          passRate: Number(r.graded)
            ? Math.round((Number(r.passed) * 100) / Number(r.graded))
            : null,
        },
      ]),
    );

    const courses = courseRows.map((r) => {
      const price = Number(r.price ?? 0);
      const sales30 = Number(r.sales30);
      return {
        id: Number(r.id),
        name: r.name as string,
        slug: r.slug as string,
        status: r.status as string,
        type: r.type as string,
        price,
        deleted: Boolean(r.deleted),
        students: Number(r.students),
        sales30,
        earning30: earning(Number(r.gross30)),
        earningPrev30: earning(Number(r.gross_prev30)),
        attempts30: attempts.get(Number(r.id))?.attempts ?? 0,
        passRate30: attempts.get(Number(r.id))?.passRate ?? null,
      };
    });

    const byMonth = new Map<string, number>(
      monthRows.map((r) => [r.month as string, Number(r.gross)]),
    );
    const now = new Date();
    const months = Array.from({ length: 12 }, (_, i) => {
      const d = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + i, 1),
      );
      const month = d.toISOString().slice(0, 7);
      return {
        month,
        earning: cents((byMonth.get(month) ?? 0) * INSTRUCTOR_SHARE),
      };
    });

    const sum = (pick: (c: (typeof courses)[number]) => number) =>
      cents(courses.reduce((total, c) => total + pick(c), 0));

    return {
      currency: 'USD',
      share: INSTRUCTOR_SHARE,
      earning30: sum((c) => c.earning30),
      earningPrev30: sum((c) => c.earningPrev30),
      sales30: courses.reduce((total, c) => total + c.sales30, 0),
      students: Number(totals?.students ?? 0),
      newStudents30: Number(totals?.new_students30 ?? 0),
      attempts30: courses.reduce((total, c) => total + c.attempts30, 0),
      months,
      courses,
    };
  }

  /** Paid sales between two dates, newest first. Never says who bought. */
  async sales(userId: number, from?: string, to?: string) {
    const { start, end } = dateRange(from, to);
    const rows = await this.userCourses.query(
      `SELECT uc.id, uc.updated_at AS date, uc.order_by AS gateway,
              c.id AS course_id, c.name AS course_name, ${SOLD_AT} AS price
       FROM user_course uc JOIN course c ON c.id = uc.course_id
       WHERE c.owner_user_id = $1 AND ${PAID_SALE} AND uc.deleted_at IS NULL
         AND uc.updated_at >= $3::date AND uc.updated_at < $4::date + 1
       ORDER BY uc.updated_at DESC, uc.id DESC`,
      [userId, PAID_GATEWAYS, start, end],
    );
    const sales = rows.map((r) => {
      const price = Number(r.price ?? 0);
      return {
        id: Number(r.id),
        date: r.date as Date,
        courseId: Number(r.course_id),
        courseName: r.course_name as string,
        gateway: r.gateway as string,
        price,
        earning: earning(price),
      };
    });
    return {
      from: start,
      to: end,
      currency: 'USD',
      share: INSTRUCTOR_SHARE,
      sales,
      totalRevenue: cents(sales.reduce((t, s) => t + s.price, 0)),
      totalEarning: cents(sales.reduce((t, s) => t + s.earning, 0)),
      ...this.channels(sales),
    };
  }

  /**
   * QR money reaches the platform, which owes the instructor their share;
   * PayPal money reaches the instructor, who owes the platform its share.
   */
  private channels(sales: { gateway: string; price: number }[]) {
    const gross = (gateways: string[]) =>
      cents(
        sales
          .filter((s) => gateways.includes(s.gateway))
          .reduce((t, s) => t + s.price, 0),
      );
    const platformCollected = gross(PLATFORM_GATEWAYS);
    const youCollected = gross(INSTRUCTOR_GATEWAYS);
    const owedToYou = cents(platformCollected * INSTRUCTOR_SHARE);
    const owedToPlatform = cents(youCollected * PLATFORM_SHARE);
    return {
      platformCollected,
      youCollected,
      owedToYou,
      owedToPlatform,
      net: cents(owedToYou - owedToPlatform),
    };
  }

  /**
   * Public directory: approved instructors who made their page public, by
   * name or headline. No email.
   */
  async directory(search?: string) {
    const rows: {
      id: number;
      name: string;
      headline: string | null;
      avatarUrl: string | null;
      courses: string;
    }[] = await this.profiles.query(
      `SELECT u.id, trim(concat_ws(' ', u.first_name, u.last_name)) AS name,
              u.headline, u.avatar_url AS "avatarUrl", count(c.id) AS courses
       FROM instructor_profile p
       JOIN "user" u ON u.id = p.user_id AND u.deleted_at IS NULL AND u.status = $1
       LEFT JOIN course c ON c.owner_user_id = u.id AND c.status = 'active' AND c.deleted_at IS NULL
       WHERE p.status = 'approved' AND u.profile_public
         AND ($2::text IS NULL
              OR concat_ws(' ', u.first_name, u.last_name) ILIKE $2
              OR u.headline ILIKE $2)
       GROUP BY u.id
       ORDER BY count(c.id) DESC, u.id
       LIMIT 100`,
      [USER_STATUS_ACTIVE, search?.trim() ? `%${search.trim()}%` : null],
    );
    // ponytail: first 100 only; add paging when there are more instructors.
    return rows.map((r) => ({ ...r, courses: +r.courses }));
  }

  /**
   * The public page. Only an approved instructor who made it public has one,
   * so an id cannot be used to look up whether any account exists. It may
   * list no courses yet. No email.
   */
  async profile(id: number) {
    const [user] = await this.userCourses.query(
      `SELECT id, concat_ws(' ', first_name, last_name) AS name, created_at,
              headline, bio, avatar_url, profile_links
       FROM "user" u
       WHERE id = $1 AND deleted_at IS NULL AND status = $2 AND profile_public
         AND EXISTS (SELECT 1 FROM instructor_profile p
                     WHERE p.user_id = u.id AND p.status = 'approved')`,
      [id, USER_STATUS_ACTIVE],
    );
    if (!user) throw new NotFoundException('Instructor not found');
    const courses = await this.coursesService.findActiveByOwner(id);

    const [{ students }] = await this.userCourses.query(
      `SELECT count(DISTINCT uc.user_id) AS students
       FROM user_course uc JOIN course c ON c.id = uc.course_id
       WHERE c.owner_user_id = $1 AND c.status = 'active' AND c.deleted_at IS NULL
         AND uc.status = 'completed' AND uc.deleted_at IS NULL`,
      [id],
    );
    return {
      id,
      name: (user.name as string).trim(),
      since: user.created_at as Date,
      headline: (user.headline as string | null) ?? null,
      bio: (user.bio as string | null) ?? null,
      avatarUrl: (user.avatar_url as string | null) ?? null,
      links: (user.profile_links as ProfileLinks | null) ?? {},
      students: Number(students),
      courses: courses.map(toPublicCourse),
    };
  }

  /** The signed-in user's own profile fields, for the edit form. */
  async myProfile(userId: number) {
    const user = await this.users.findOneByOrFail({ id: userId });
    return {
      id: user.id,
      name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
      headline: user.headline ?? null,
      bio: user.bio ?? null,
      avatarUrl: user.avatarUrl ?? null,
      links: user.profileLinks ?? {},
      isPublic: user.profilePublic,
    };
  }

  /** Fields left out stay as they are; an empty string clears one. */
  async updateProfile(userId: number, dto: UpdateInstructorProfileDto) {
    const blankToNull = (v: string | null | undefined) =>
      v == null ? null : v.trim() || null;
    const patch: Partial<User> = {};
    if (dto.headline !== undefined) patch.headline = blankToNull(dto.headline);
    if (dto.bio !== undefined) {
      // Three or more line breaks are one paragraph break.
      patch.bio = blankToNull(
        dto.bio?.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n'),
      );
    }
    if (dto.links !== undefined)
      patch.profileLinks = cleanProfileLinks(dto.links);
    if (dto.isPublic !== undefined) patch.profilePublic = dto.isPublic;
    if (Object.keys(patch).length) await this.users.update(userId, patch);
    return this.myProfile(userId);
  }

  async setAvatar(userId: number, filename: string) {
    await this.users.update(userId, { avatarUrl: filename });
    return this.myProfile(userId);
  }
}
