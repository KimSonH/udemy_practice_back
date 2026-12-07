import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { QueryFailedError } from 'typeorm';
import { createMockRepository } from 'src/common/test/mocks';
import { PaymentOrdersService } from '../payment-orders.service';
import { PaymentOrder } from '../entities/payment-order.entity';
import { TBTransaction } from '../entities/tb-transaction.entity';
import { UserCourse } from 'src/user-courses/entities/user-course.entity';
import { CreateTransactionDto } from '../dto/create-transaction.dto';
import { UserPremium } from 'src/user-premium/entities/user-premium.entity';

const HOUR = 60 * 60 * 1000;

function setup(env: Record<string, unknown> = {}) {
  const config = {
    get: jest.fn(
      (key: string) =>
        ({
          USD_VND_RATE: 25000,
          SEPAY_BANK_CODE: 'MSB',
          SEPAY_BANK_ACCOUNT: '04301010800418',
          SEPAY_BANK_ACCOUNT_NAME: 'SHOP',
          ...env,
        })[key],
    ),
  } as unknown as ConfigService;
  const orders = createMockRepository<PaymentOrder>();
  orders.create.mockImplementation((v) => v as PaymentOrder);
  orders.save.mockImplementation(
    async (v) => ({ ...v, status: 'pending' }) as PaymentOrder,
  );
  const courses = { findOne: jest.fn() };
  const manager = {
    insert: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
    exists: jest.fn().mockResolvedValue(false),
    query: jest.fn().mockResolvedValue([]),
  };
  const premium = {
    findOne: jest.fn().mockResolvedValue(null),
    exists: jest.fn().mockResolvedValue(false),
    insert: jest.fn(),
  };
  const dataSource = {
    getRepository: jest.fn((entity: unknown) =>
      entity === UserPremium ? premium : courses,
    ),
    transaction: jest.fn(async (cb: (m: typeof manager) => unknown) =>
      cb(manager),
    ),
  };
  const userCourses = { owns: jest.fn().mockResolvedValue(false) };
  const userPremium = { markAccountSold: jest.fn() };
  const service = new PaymentOrdersService(
    orders,
    dataSource as never,
    config,
    userCourses as never,
    userPremium as never,
  );
  return {
    service,
    orders,
    courses,
    premium,
    manager,
    dataSource,
    userCourses,
    userPremium,
  };
}

function pendingOrder(over: Partial<PaymentOrder> = {}): PaymentOrder {
  return {
    id: 5,
    code: 'UGABCD2345',
    userId: 7,
    productType: 'course',
    productRef: 3,
    amountVnd: 497500,
    status: 'pending',
    expiresAt: new Date(Date.now() + HOUR),
    ...over,
  } as PaymentOrder;
}

function transfer(
  over: Partial<CreateTransactionDto> = {},
): CreateTransactionDto {
  return {
    id: 900001,
    gateway: 'MSB',
    transactionDate: '2026-12-03 10:00:00',
    accountNumber: '04301010800418',
    transferType: 'in',
    transferAmount: 497500,
    accumulated: 0,
    code: null as unknown as string,
    content: 'MBVCB.123 UGABCD2345 chuyen tien',
    referenceCode: 'FT123',
    ...over,
  };
}

describe('PaymentOrdersService', () => {
  describe('createSepayOrder', () => {
    it('prices the order from the course and the configured rate', async () => {
      const { service, courses, orders } = setup();
      courses.findOne.mockResolvedValue({
        id: 3,
        type: 'paid',
        price: '19.90',
      });
      orders.findOne.mockResolvedValue(null);

      const res = await service.createSepayOrder(7, {
        productType: 'course',
        productRef: 3,
      });

      expect(orders.save).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 7,
          productRef: 3,
          amountUsd: '19.90',
          fxRate: 25000,
          amountVnd: 497500,
        }),
      );
      expect(res.code).toMatch(/^UG[A-HJ-NP-Z2-9]{8}$/);
      expect(res.transferContent).toMatch(
        /^[a-z]+ [a-z]+ [a-z]+ chuyen khoan$/,
      );
      expect(res.amountVnd).toBe(497500);
      const qr = new URL(res.qrUrl);
      expect(qr.searchParams.get('amount')).toBe('497500');
      expect(qr.searchParams.get('des')).toBe(res.transferContent);
      expect(qr.searchParams.get('acc')).toBe('04301010800418');
    });

    it('reuses the buyer’s open order for the same course', async () => {
      const { service, courses, orders } = setup();
      courses.findOne.mockResolvedValue({
        id: 3,
        type: 'paid',
        price: '19.90',
      });
      orders.findOne.mockResolvedValue(pendingOrder());

      const res = await service.createSepayOrder(7, {
        productType: 'course',
        productRef: 3,
      });

      expect(res.code).toBe('UGABCD2345');
      expect(orders.save).not.toHaveBeenCalled();
    });

    it('replaces an open order whose amount no longer matches the price', async () => {
      const { service, courses, orders } = setup();
      courses.findOne.mockResolvedValue({ id: 3, type: 'paid', price: '0.10' });
      orders.findOne.mockResolvedValue(pendingOrder({ amountVnd: 125000 }));

      const res = await service.createSepayOrder(7, {
        productType: 'course',
        productRef: 3,
      });

      expect(orders.update).toHaveBeenCalledWith(5, { status: 'expired' });
      expect(res.amountVnd).toBe(2500);
      expect(res.code).not.toBe('UGABCD2345');
    });

    it.each([
      ['a free course', { id: 3, type: 'free', price: '0' }],
      ['a course without price', { id: 3, type: 'paid', price: null }],
    ])('refuses %s', async (_label, course) => {
      const { service, courses } = setup();
      courses.findOne.mockResolvedValue(course);

      await expect(
        service.createSepayOrder(7, { productType: 'course', productRef: 3 }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses a course the buyer already owns', async () => {
      const { service, courses, userCourses } = setup();
      courses.findOne.mockResolvedValue({
        id: 3,
        type: 'paid',
        price: '19.90',
      });
      userCourses.owns.mockResolvedValue(true);

      await expect(
        service.createSepayOrder(7, { productType: 'course', productRef: 3 }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses when the receiving bank account is not configured', async () => {
      const { service } = setup({ SEPAY_BANK_ACCOUNT: undefined });

      await expect(
        service.createSepayOrder(7, { productType: 'course', productRef: 3 }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe('getOrderStatus', () => {
    it('only shows an order to its owner', async () => {
      const { service, orders } = setup();
      orders.findOne.mockResolvedValue(null);

      await expect(
        service.getOrderStatus(8, 'UGABCD2345'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(orders.findOne).toHaveBeenCalledWith({
        where: { code: 'UGABCD2345', userId: 8 },
      });
    });

    it('reports an open order past its deadline as expired', async () => {
      const { service, orders } = setup();
      orders.findOne.mockResolvedValue(
        pendingOrder({ expiresAt: new Date(Date.now() - HOUR) }),
      );

      const res = await service.getOrderStatus(7, 'UGABCD2345');

      expect(res.status).toBe('expired');
      expect(orders.update).toHaveBeenCalledWith(
        { id: 5, status: 'pending' },
        { status: 'expired' },
      );
    });
  });

  describe('handleBankWebhook', () => {
    it('full amount: marks the order paid and grants the course', async () => {
      const { service, manager } = setup();
      manager.findOne.mockResolvedValue(pendingOrder());

      await expect(service.handleBankWebhook(transfer())).resolves.toEqual({
        success: true,
      });

      expect(manager.insert).toHaveBeenCalledWith(
        TBTransaction,
        expect.objectContaining({ sepayId: '900001', amountIn: 497500 }),
      );
      expect(manager.update).toHaveBeenCalledWith(
        PaymentOrder,
        5,
        expect.objectContaining({
          status: 'paid',
          sepayTransactionId: '900001',
          paidAmountVnd: 497500,
        }),
      );
      expect(manager.insert).toHaveBeenCalledWith(UserCourse, {
        userId: 7,
        courseId: 3,
        orderBy: 'sepay_bank',
        orderId: 'UGABCD2345',
        status: 'completed',
      });
    });

    it('underpaid: needs review, no course', async () => {
      const { service, manager } = setup();
      manager.findOne.mockResolvedValue(pendingOrder());

      await service.handleBankWebhook(transfer({ transferAmount: 400000 }));

      expect(manager.update).toHaveBeenCalledWith(
        PaymentOrder,
        5,
        expect.objectContaining({
          status: 'needs_review',
          paidAmountVnd: 400000,
        }),
      );
      expect(manager.insert).not.toHaveBeenCalledWith(
        UserCourse,
        expect.anything(),
      );
    });

    it('paid after the order expired: needs review, no course', async () => {
      const { service, manager } = setup();
      manager.findOne.mockResolvedValue(
        pendingOrder({ expiresAt: new Date(Date.now() - HOUR) }),
      );

      await service.handleBankWebhook(transfer());

      expect(manager.update).toHaveBeenCalledWith(
        PaymentOrder,
        5,
        expect.objectContaining({ status: 'needs_review' }),
      );
      expect(manager.insert).not.toHaveBeenCalledWith(
        UserCourse,
        expect.anything(),
      );
    });

    it('re-sent webhook (same SePay id): acknowledged, not processed again', async () => {
      const { service, manager, dataSource } = setup();
      const duplicate = new QueryFailedError(
        'INSERT INTO "tb_transactions"',
        [],
        Object.assign(new Error('duplicate key'), { code: '23505' }),
      );
      dataSource.transaction.mockRejectedValueOnce(duplicate);

      await expect(service.handleBankWebhook(transfer())).resolves.toEqual({
        success: true,
      });
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('unknown code: stores the transfer, touches no order', async () => {
      const { service, manager } = setup();
      manager.findOne.mockResolvedValue(null);

      await service.handleBankWebhook(transfer({ content: 'UGZZZZ9999 x' }));

      expect(manager.insert).toHaveBeenCalledWith(
        TBTransaction,
        expect.anything(),
      );
      expect(manager.findOne).toHaveBeenCalledWith(
        PaymentOrder,
        expect.objectContaining({ where: { code: 'UGZZZZ9999' } }),
      );
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('no code in the content: stores the transfer, looks nothing up', async () => {
      const { service, manager } = setup();

      await service.handleBankWebhook(transfer({ content: 'chuyen tien' }));

      expect(manager.insert).toHaveBeenCalledWith(
        TBTransaction,
        expect.anything(),
      );
      expect(manager.findOne).not.toHaveBeenCalled();
    });

    describe('by the name in the content', () => {
      const named = (over: Partial<PaymentOrder> = {}) =>
        pendingOrder({ transferNote: 'ngo van toan chuyen khoan', ...over });
      const live = {
        id: 5,
        status: 'pending',
        expires_at: new Date(Date.now() + HOUR),
      };

      it('exact amount: paid, matched on the unaccented name', async () => {
        const { service, manager } = setup();
        manager.query.mockResolvedValue([live]);
        manager.findOne.mockResolvedValue(named());

        await service.handleBankWebhook(
          transfer({ content: 'MBVCB.1.NGO VAN TOAN CHUYEN KHOAN.CT' }),
        );

        expect(manager.query.mock.calls[0][1][0]).toBe(
          'mbvcb1ngovantoanchuyenkhoanct',
        );
        expect(manager.update).toHaveBeenCalledWith(
          PaymentOrder,
          5,
          expect.objectContaining({ status: 'paid' }),
        );
      });

      it('any other amount: needs review, no course', async () => {
        const { service, manager } = setup();
        manager.query.mockResolvedValue([live]);
        manager.findOne.mockResolvedValue(named());

        await service.handleBankWebhook(
          transfer({
            content: 'ngo van toan chuyen khoan',
            transferAmount: 600000,
          }),
        );

        expect(manager.update).toHaveBeenCalledWith(
          PaymentOrder,
          5,
          expect.objectContaining({ status: 'needs_review' }),
        );
        expect(manager.insert).not.toHaveBeenCalledWith(
          UserCourse,
          expect.anything(),
        );
      });

      it('two open orders fit: left for the admin', async () => {
        const { service, manager } = setup();
        manager.query.mockResolvedValue([live, { ...live, id: 6 }]);

        await service.handleBankWebhook(
          transfer({ content: 'ngo van toan chuyen khoan' }),
        );

        expect(manager.findOne).not.toHaveBeenCalled();
        expect(manager.update).not.toHaveBeenCalled();
      });

      it('an open order wins over an expired one with the same name', async () => {
        const { service, manager } = setup();
        manager.query.mockResolvedValue([
          { id: 4, status: 'expired', expires_at: new Date(Date.now() - HOUR) },
          live,
        ]);
        manager.findOne.mockResolvedValue(named());

        await service.handleBankWebhook(
          transfer({ content: 'ngo van toan chuyen khoan' }),
        );

        expect(manager.findOne).toHaveBeenCalledWith(
          PaymentOrder,
          expect.objectContaining({ where: { id: 5 } }),
        );
      });

      it('no "chuyen khoan" in the content: looks nothing up', async () => {
        const { service, manager } = setup();

        await service.handleBankWebhook(transfer({ content: 'ngo van toan' }));

        expect(manager.query).not.toHaveBeenCalled();
        expect(manager.update).not.toHaveBeenCalled();
      });
    });

    it('second transfer for an order already paid: left for the admin', async () => {
      const { service, manager } = setup();
      manager.findOne.mockResolvedValue(pendingOrder({ status: 'paid' }));

      await service.handleBankWebhook(transfer({ id: 900002 }));

      expect(manager.insert).toHaveBeenCalledWith(
        TBTransaction,
        expect.anything(),
      );
      expect(manager.update).not.toHaveBeenCalled();
      expect(manager.insert).not.toHaveBeenCalledWith(
        UserCourse,
        expect.anything(),
      );
    });

    it('outgoing transfer: stored, never matched', async () => {
      const { service, manager } = setup();

      await service.handleBankWebhook(transfer({ transferType: 'out' }));

      expect(manager.insert).toHaveBeenCalledWith(
        TBTransaction,
        expect.objectContaining({ amountIn: 0, amountOut: 497500 }),
      );
      expect(manager.findOne).not.toHaveBeenCalled();
    });

    it('takes the code SePay detected when the content lacks it', async () => {
      const { service, manager } = setup();
      manager.findOne.mockResolvedValue(pendingOrder());

      await service.handleBankWebhook(
        transfer({ code: 'UGABCD2345', content: 'CT DEN 0123' }),
      );

      expect(manager.update).toHaveBeenCalledWith(
        PaymentOrder,
        5,
        expect.objectContaining({ status: 'paid' }),
      );
    });

    it('does not grant twice when the buyer already owns the course', async () => {
      const { service, manager } = setup();
      manager.findOne.mockResolvedValue(pendingOrder());
      manager.exists.mockResolvedValue(true);

      await service.handleBankWebhook(transfer());

      expect(manager.insert).not.toHaveBeenCalledWith(
        UserCourse,
        expect.anything(),
      );
    });

    it('rethrows other database errors so SePay retries', async () => {
      const { service, dataSource } = setup();
      dataSource.transaction.mockRejectedValueOnce(
        new Error('connection lost'),
      );

      await expect(service.handleBankWebhook(transfer())).rejects.toThrow(
        'connection lost',
      );
    });
  });
});

describe('PaymentOrdersService.confirmByAdmin', () => {
  it('accepts an underpaid order that already has its transfer', async () => {
    const { service, manager } = setup();
    manager.findOne.mockResolvedValue(
      pendingOrder({
        status: 'needs_review',
        sepayTransactionId: '900001',
        paidAmountVnd: 400000,
      }),
    );

    await expect(service.confirmByAdmin('UGABCD2345')).resolves.toEqual({
      code: 'UGABCD2345',
      status: 'paid',
    });
    expect(manager.update).toHaveBeenCalledWith(PaymentOrder, 5, {
      status: 'paid',
    });
    expect(manager.insert).toHaveBeenCalledWith(
      UserCourse,
      expect.objectContaining({
        userId: 7,
        courseId: 3,
        orderId: 'UGABCD2345',
      }),
    );
  });

  it('links a transfer whose content missed the code', async () => {
    const { service, manager } = setup();
    const paidAt = new Date('2026-12-03T10:00:00Z');
    manager.findOne
      .mockResolvedValueOnce(pendingOrder())
      .mockResolvedValueOnce({
        sepayId: '900009',
        amountIn: '497500.00',
        transactionDate: paidAt,
      });

    await service.confirmByAdmin('UGABCD2345', 900009);

    expect(manager.update).toHaveBeenCalledWith(PaymentOrder, 5, {
      status: 'paid',
      sepayTransactionId: '900009',
      paidAmountVnd: 497500,
      paidAt,
    });
  });

  it('refuses without a transfer to go on', async () => {
    const { service, manager } = setup();
    manager.findOne.mockResolvedValue(pendingOrder());

    await expect(service.confirmByAdmin('UGABCD2345')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(manager.update).not.toHaveBeenCalled();
  });

  it('refuses a transfer that already belongs to another order', async () => {
    const { service, manager } = setup();
    manager.findOne
      .mockResolvedValueOnce(pendingOrder())
      .mockResolvedValueOnce({ sepayId: '900009', amountIn: '497500.00' });
    manager.exists.mockResolvedValueOnce(true);

    await expect(
      service.confirmByAdmin('UGABCD2345', 900009),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(manager.update).not.toHaveBeenCalled();
  });

  it('refuses an order that is already paid, or unknown', async () => {
    const { service, manager } = setup();
    manager.findOne.mockResolvedValueOnce(pendingOrder({ status: 'paid' }));
    await expect(service.confirmByAdmin('UGABCD2345')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    manager.findOne.mockResolvedValueOnce(null);
    await expect(service.confirmByAdmin('UGNOPE2345')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('PaymentsController sepay webhook', () => {
  it('answers with the bare {"success": true} body SePay expects', async () => {
    // Imported here so the service specs above stay free of controller deps.
    const { PaymentsController } = await import('../payments.controller');
    const orders = {
      handleBankWebhook: jest.fn().mockResolvedValue({ success: true }),
    };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const controller = new PaymentsController({} as never, orders as never);

    await controller.handleSepayWebhook(transfer(), res as never);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true });
  });

  describe('premium accounts', () => {
    const premiumOrder = (over: Partial<PaymentOrder> = {}) =>
      pendingOrder({
        productType: 'premium',
        productRef: 42,
        amountVnd: 125000,
        ...over,
      });

    it('prices premium on the server and records a pending row', async () => {
      const t = setup();
      const res = await t.service.createSepayOrder(7, {
        productType: 'premium',
        productRef: 42,
        accountEmail: 'acc@x.com',
      });
      expect(res.amountVnd).toBe(125000);
      expect(t.premium.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 7,
          accountId: 42,
          status: 'pending',
        }),
      );
      expect(t.orders.save.mock.calls[0][0]).toMatchObject({
        productType: 'premium',
        productRef: 42,
        amountUsd: '5.00',
      });
    });

    it('PREMIUM_PRICE_VND overrides the price', async () => {
      const t = setup({ PREMIUM_PRICE_VND: '150000' });
      const res = await t.service.createSepayOrder(7, {
        productType: 'premium',
        productRef: 42,
        accountEmail: 'acc@x.com',
      });
      expect(res.amountVnd).toBe(150000);
    });

    it('refuses an account already sold', async () => {
      const t = setup();
      t.premium.findOne.mockResolvedValue({ userId: 8, status: 'completed' });
      await expect(
        t.service.createSepayOrder(7, {
          productType: 'premium',
          productRef: 42,
          accountEmail: 'acc@x.com',
        }),
      ).rejects.toThrow('already been sold');
    });

    it('full transfer marks the account sold and completes the buyer row', async () => {
      const t = setup();
      t.manager.findOne
        .mockResolvedValueOnce(premiumOrder()) // the order (locked)
        .mockResolvedValueOnce(null); // nobody owns the account yet
      t.manager.update.mockResolvedValue({ affected: 1 });
      await t.service.handleBankWebhook(
        transfer({ content: 'UGABCD2345', transferAmount: 125000 }),
      );
      expect(t.userPremium.markAccountSold).toHaveBeenCalledWith(42);
      expect(t.manager.update).toHaveBeenCalledWith(
        UserPremium,
        { userId: 7, accountId: 42, status: 'pending' },
        expect.objectContaining({ status: 'completed', orderId: 'UGABCD2345' }),
      );
      expect(t.manager.update).toHaveBeenLastCalledWith(
        PaymentOrder,
        5,
        expect.objectContaining({ status: 'paid' }),
      );
    });

    it('account sold to someone else meanwhile: needs review, nothing sold', async () => {
      const t = setup();
      t.manager.findOne
        .mockResolvedValueOnce(premiumOrder())
        .mockResolvedValueOnce({ userId: 99, status: 'completed' });
      await t.service.handleBankWebhook(
        transfer({ content: 'UGABCD2345', transferAmount: 125000 }),
      );
      expect(t.userPremium.markAccountSold).not.toHaveBeenCalled();
      expect(t.manager.update).toHaveBeenLastCalledWith(
        PaymentOrder,
        5,
        expect.objectContaining({ status: 'needs_review' }),
      );
    });

    it('account service down: needs review, buyer row untouched', async () => {
      const t = setup();
      t.manager.findOne
        .mockResolvedValueOnce(premiumOrder())
        .mockResolvedValueOnce(null);
      t.userPremium.markAccountSold.mockRejectedValue(new Error('down'));
      await t.service.handleBankWebhook(
        transfer({ content: 'UGABCD2345', transferAmount: 125000 }),
      );
      expect(t.manager.update).toHaveBeenCalledTimes(1);
      expect(t.manager.update).toHaveBeenCalledWith(
        PaymentOrder,
        5,
        expect.objectContaining({ status: 'needs_review' }),
      );
    });
  });
});
