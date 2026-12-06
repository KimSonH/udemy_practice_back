import { NotFoundException, ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { InstructorPayoutsService } from './instructor-payouts.service';
import { UpdatePayoutSettingsDto } from './dto/payouts.dto';

function setup(queryResult: unknown = [], payouts: unknown[] = []) {
  const profiles = {
    findOneBy: jest.fn().mockResolvedValue(null),
    update: jest.fn(),
    query: jest.fn().mockResolvedValue(queryResult),
    existsBy: jest.fn().mockResolvedValue(true),
  };
  const payoutRepo = {
    findBy: jest.fn().mockResolvedValue(payouts),
    existsBy: jest.fn().mockResolvedValue(false),
    create: jest.fn((x) => x),
    save: jest.fn(async (x) => ({ id: 1, paidAt: new Date(), ...x })),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const svc = new InstructorPayoutsService(
    profiles as never,
    payoutRepo as never,
  );
  return { svc, profiles, payoutRepo };
}

const errorsFor = (body: object) =>
  validateSync(plainToInstance(UpdatePayoutSettingsDto, body)).map(
    (e) => e.property,
  );

describe('PayPal.me link', () => {
  it.each([
    'https://paypal.me/jane',
    'paypal.me/jane',
    'https://www.paypal.me/Jane123/',
  ])('accepts %s', (url) =>
    expect(errorsFor({ paypalMeUrl: url })).toEqual([]),
  );

  it.each([
    'https://evil.com/paypal.me/jane',
    'https://paypal.me.evil.com/jane',
    'https://paypal.me/jane?redirect=x',
    'javascript:alert(1)',
    'https://paypal.com/jane',
  ])('rejects %s', (url) =>
    expect(errorsFor({ paypalMeUrl: url })).toEqual(['paypalMeUrl']),
  );

  it('stores one canonical form, and clears on empty', async () => {
    const t = setup();
    await t.svc.updateSettings(7, { paypalMeUrl: 'www.paypal.me/Jane/' });
    expect(t.profiles.update).toHaveBeenLastCalledWith(
      { userId: 7 },
      { paypalMeUrl: 'https://paypal.me/Jane' },
    );
    await t.svc.updateSettings(7, { paypalMeUrl: null });
    expect(t.profiles.update).toHaveBeenLastCalledWith(
      { userId: 7 },
      { paypalMeUrl: null },
    );
  });
});

describe('PayPal orders', () => {
  it("decides only a pending PayPal order on the instructor's own course", async () => {
    const t = setup([[{ id: 5 }], 1]);
    await expect(t.svc.decidePaypalOrder(7, 5, 'completed')).resolves.toEqual({
      id: 5,
      status: 'completed',
    });
    const [sql, params] = t.profiles.query.mock.calls[0];
    expect(sql).toContain('c.owner_user_id = $2');
    expect(sql).toContain("uc.status = 'pending'");
    expect(params).toEqual([5, 7, ['paypal_me'], 'completed']);
  });

  it("404s on someone else's order (nothing updated)", async () => {
    const t = setup([[], 0]);
    await expect(
      t.svc.decidePaypalOrder(7, 5, 'completed'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('monthly settlement', () => {
  it('owes the instructor 70% of platform money minus 30% of their own PayPal, in cents', async () => {
    const t = setup([
      {
        userId: 7,
        name: 'A',
        platformCollected: '100.00',
        instructorCollected: '33.33',
        stalePaypal: '1',
      },
      {
        userId: 8,
        name: 'B',
        platformCollected: '0',
        instructorCollected: '50.00',
        stalePaypal: '0',
      },
      {
        userId: 9,
        name: 'Idle',
        platformCollected: '0',
        instructorCollected: '0',
        stalePaypal: '0',
      },
    ]);
    const r = await t.svc.settlements('2026-11');
    expect(
      r.rows.map((x) => [
        x.userId,
        x.owedToInstructor,
        x.owedToPlatform,
        x.net,
      ]),
    ).toEqual([
      [7, 70, 10, 60],
      [8, 0, 15, -15],
    ]);
    expect(r.rows[0].stalePaypal).toBe(1);
    expect(t.profiles.query.mock.calls[0][1][0]).toBe('2026-11-01');
  });

  it('refuses a malformed month', async () => {
    await expect(setup().svc.settlements('2026-13')).rejects.toThrow();
  });

  it('records a month once', async () => {
    const t = setup();
    await expect(
      t.svc.recordPayout(7, { month: '2026-11', amount: 60 }),
    ).resolves.toMatchObject({ amount: 60, month: '2026-11' });
    t.payoutRepo.existsBy.mockResolvedValue(true);
    await expect(
      t.svc.recordPayout(7, { month: '2026-11', amount: 60 }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
