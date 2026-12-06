import { NotFoundException } from '@nestjs/common';
import { Course } from 'src/courses/entities/courses.entity';
import { InstructorProfile } from './entities/instructor-profile.entity';
import { InstructorsService, SUSPENDED_REASON } from './instructors.service';
import { cleanProfileLinks } from './profile-links';

function setup(
  results: unknown[][],
  activeCourses: unknown[] = [],
  profiles: Record<string, jest.Mock> = {},
) {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]]>(
    async () => results.shift() ?? [],
  );
  const courses = { findActiveByOwner: jest.fn(async () => activeCourses) };
  const users = {
    update: jest.fn(async () => undefined),
    findOneByOrFail: jest.fn(async () => ({
      id: 7,
      firstName: 'Minh',
      lastName: 'Tran',
    })),
  };
  const service = new InstructorsService(
    { query } as never,
    courses as never,
    users as never,
    profiles as never,
  );
  return { service, query, courses, users };
}

describe('InstructorsService', () => {
  it('pays 70% of each sale, in exact cents, without naming the buyer', async () => {
    const { service, query } = setup([
      [
        {
          id: 2,
          date: new Date(),
          gateway: 'paypal',
          course_id: 9,
          course_name: 'AWS',
          price: '4.90',
        },
        {
          id: 1,
          date: new Date(),
          gateway: 'vietqr',
          course_id: 9,
          course_name: 'AWS',
          price: '19.99',
        },
      ],
    ]);
    const report = await service.sales(7, '2026-11-01', '2026-11-30');

    expect(report.sales.map((s) => s.earning)).toEqual([3.43, 13.99]);
    expect(report.totalRevenue).toBe(24.89);
    expect(report.totalEarning).toBe(17.42);
    expect(Object.keys(report.sales[0])).not.toContain('userId');
    expect(query.mock.calls[0][1]).toEqual([
      7,
      ['paypal', 'sepay', 'vietqr', 'sepay_bank', 'paypal_me'],
      '2026-11-01',
      '2026-11-30',
    ]);
  });

  it('adds up the overview across courses and fills empty months', async () => {
    const { service } = setup([
      [
        {
          id: 1,
          name: 'A',
          price: '10.00',
          students: '3',
          sales30: '2',
          sales_prev30: '1',
          gross30: '20.00',
          gross_prev30: '10.00',
          deleted: false,
        },
        {
          id: 2,
          name: 'B',
          price: null,
          students: '5',
          sales30: '0',
          sales_prev30: '0',
          gross30: '0',
          gross_prev30: '0',
          deleted: false,
        },
      ],
      [{ students: '6', new_students30: '2' }],
      [{ course_id: 1, attempts: '4', graded: '3', passed: '2' }],
      [],
    ]);
    const o = await service.overview(7);

    expect(o.earning30).toBe(14);
    expect(o.earningPrev30).toBe(7);
    expect(o.students).toBe(6);
    expect(o.courses[0]).toMatchObject({ attempts30: 4, passRate30: 67 });
    expect(o.courses[1]).toMatchObject({
      attempts30: 0,
      passRate30: null,
      price: 0,
    });
    expect(o.months).toHaveLength(12);
    expect(o.months.every((m) => m.earning === 0)).toBe(true);
  });

  it('shows a public page with no courses yet, and none when private', async () => {
    const { service, query } = setup(
      [
        [{ id: 7, name: 'Minh Tran ', created_at: new Date() }],
        [{ students: '0' }],
      ],
      [],
    );
    const page = await service.profile(7);
    expect(page).toMatchObject({ name: 'Minh Tran', courses: [], students: 0 });
    // Private pages and unapproved instructors never match the user lookup.
    expect(query.mock.calls[0][0]).toContain('profile_public');
    expect(query.mock.calls[0][0]).toContain("p.status = 'approved'");

    const hidden = setup([[]]);
    await expect(hidden.service.profile(8)).rejects.toThrow(NotFoundException);
    expect(hidden.courses.findActiveByOwner).not.toHaveBeenCalled();
  });

  it('saves the public switch', async () => {
    const { service, users } = setup([]);
    await service.updateProfile(7, { isPublic: true });
    expect(users.update).toHaveBeenCalledWith(7, { profilePublic: true });
  });

  it('saves only what was sent, blanks as null, tidy paragraphs', async () => {
    const { service, users } = setup([]);
    await service.updateProfile(7, {
      headline: '  ',
      bio: 'One\r\n\r\n\r\n\r\nTwo',
    });
    expect(users.update).toHaveBeenCalledWith(7, {
      headline: null,
      bio: 'One\n\nTwo',
    });
  });
});

describe('cleanProfileLinks', () => {
  it('keeps known links on their own site and drops blanks', () => {
    expect(
      cleanProfileLinks({
        website: 'https://minh.dev',
        linkedin: 'https://vn.linkedin.com/in/minh',
        youtube: '',
        evil: 'https://x.test',
      }),
    ).toEqual({
      website: 'https://minh.dev/',
      linkedin: 'https://vn.linkedin.com/in/minh',
    });
    expect(cleanProfileLinks({ github: '' })).toBeNull();
  });

  it('rejects scripts, other sites and look-alike hosts', () => {
    expect(() =>
      cleanProfileLinks({ website: 'javascript:alert(1)' }),
    ).toThrow();
    expect(() =>
      cleanProfileLinks({ linkedin: 'https://evil.com/linkedin.com' }),
    ).toThrow();
    expect(() => cleanProfileLinks({ x: 'https://notx.com/me' })).toThrow();
    expect(() => cleanProfileLinks({ github: 'nope' })).toThrow();
  });
});

describe('InstructorsService.setStatus', () => {
  const run = (affected: number) => {
    const update = jest.fn(async () => ({ affected }));
    const profiles = {
      manager: {
        transaction: jest.fn(async (fn: (m: unknown) => unknown) =>
          fn({ update }),
        ),
      },
      findOneBy: jest.fn(async () => ({ status: 'suspended' })),
    };
    const { service } = setup([], [], profiles as never);
    return { service, update };
  };

  it('suspending takes down only the live courses, marked as such', async () => {
    const { service, update } = run(1);
    await service.setStatus(7, 'suspended');
    expect(update).toHaveBeenCalledWith(
      InstructorProfile,
      { userId: 7 },
      { status: 'suspended' },
    );
    expect(update).toHaveBeenCalledWith(
      Course,
      { ownerUserId: 7, status: 'active' },
      { status: 'inactive', unpublishedReason: SUSPENDED_REASON },
    );
  });

  it('reinstating puts back only the courses the suspension took down', async () => {
    const { service, update } = run(1);
    await service.setStatus(7, 'approved');
    expect(update).toHaveBeenCalledWith(
      Course,
      { ownerUserId: 7, unpublishedReason: SUSPENDED_REASON },
      { status: 'active', unpublishedReason: null },
    );
  });

  it('404s for a user who never signed up to teach', async () => {
    const { service, update } = run(0);
    await expect(service.setStatus(7, 'suspended')).rejects.toThrow(
      NotFoundException,
    );
    expect(update).toHaveBeenCalledTimes(1);
  });
});
