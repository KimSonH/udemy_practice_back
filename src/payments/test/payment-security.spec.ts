import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ExecutionContext } from '@nestjs/common';
import { PaymentsService } from '../payments.service';
import { IpnGuard } from '../guard/ipn.guard';
import { UserCoursesController } from 'src/user-courses/user-courses.controller';
import { UserPremiumsController } from 'src/user-premium/user-premium.controller';
import { UserPremiumsService } from 'src/user-premium/user-premium.service';
import { RequestWithUser } from 'src/authentication/requestWithUser.interface';
import { User } from 'src/users/entities/user.entity';

/** Paths that let a buyer get a course or premium account without paying. */
describe('payment security', () => {
  const buyer = { id: 7 } as User;

  function paymentsService(deps: {
    coursesService?: object;
    userCoursesService?: object;
  }) {
    const config = { get: jest.fn(() => 'test') } as unknown as ConfigService;
    const service = new PaymentsService(
      config,
      {} as never,
      (deps.userCoursesService ?? {}) as never,
      (deps.coursesService ?? {}) as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const paypal = {
      createOrder: jest.fn().mockResolvedValue({
        body: JSON.stringify({ id: 'PAYPAL-1' }),
        statusCode: 201,
      }),
      captureOrder: jest.fn().mockResolvedValue({
        body: JSON.stringify({ status: 'COMPLETED' }),
        statusCode: 201,
      }),
    };
    (service as unknown as { ordersController: object }).ordersController =
      paypal;
    return { service, paypal };
  }

  describe('PayPal course order', () => {
    it('charges the price stored on the course, not the one sent by the client', async () => {
      const userCoursesService = {
        create: jest.fn().mockResolvedValue({ id: 11 }),
      };
      const { service, paypal } = paymentsService({
        coursesService: {
          getCourseById: jest.fn().mockResolvedValue({ id: 3, price: '19.9' }),
        },
        userCoursesService,
      });

      await service.createOrder(buyer, { courseId: 3, price: 0.01 });

      const unit = paypal.createOrder.mock.calls[0][0].body.purchaseUnits[0];
      expect(unit.amount.value).toBe('19.90');
      expect(unit.amount.breakdown.itemTotal.value).toBe('19.90');
      expect(userCoursesService.create).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 7, courseId: 3, status: 'pending' }),
      );
    });

    it('refuses a course without a positive price', async () => {
      const { service, paypal } = paymentsService({
        coursesService: {
          getCourseById: jest.fn().mockResolvedValue({ id: 3, price: '0' }),
        },
      });

      await expect(
        service.createOrder(buyer, { courseId: 3 }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(paypal.createOrder).not.toHaveBeenCalled();
    });

    it.each([
      ['another user', { userId: 8, orderId: 'PAYPAL-1' }],
      ['another PayPal order', { userId: 7, orderId: 'PAYPAL-OTHER' }],
    ])(
      'does not capture into an enrollment of %s',
      async (_label, enrollment) => {
        const userCoursesService = {
          findOne: jest.fn().mockResolvedValue({ id: 11, ...enrollment }),
          update: jest.fn(),
        };
        const { service, paypal } = paymentsService({ userCoursesService });

        await expect(
          service.captureOrder('PAYPAL-1', 11, buyer),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(paypal.captureOrder).not.toHaveBeenCalled();
        expect(userCoursesService.update).not.toHaveBeenCalled();
      },
    );

    it('completes the caller’s own enrollment for its own order', async () => {
      const userCoursesService = {
        findOne: jest
          .fn()
          .mockResolvedValue({ id: 11, userId: 7, orderId: 'PAYPAL-1' }),
        update: jest.fn(),
      };
      const { service } = paymentsService({ userCoursesService });

      await service.captureOrder('PAYPAL-1', 11, buyer);

      expect(userCoursesService.update).toHaveBeenCalledWith(11, {
        status: 'completed',
      });
    });
  });

  describe('removed self-service routes', () => {
    it.each(['create', 'update', 'remove'])(
      'UserCoursesController has no %s route',
      (name) => {
        expect(UserCoursesController.prototype).not.toHaveProperty(name);
      },
    );

    it.each(['create', 'findOne', 'findAll', 'update', 'remove'])(
      'UserPremiumsController has no %s route',
      (name) => {
        expect(UserPremiumsController.prototype).not.toHaveProperty(name);
      },
    );
  });

  describe('sold-account details', () => {
    const req = { user: buyer } as RequestWithUser;

    function controller(owns: boolean) {
      const service = {
        ownsCompletedAccount: jest.fn().mockResolvedValue(owns),
        getSoldAccountInfo: jest.fn().mockResolvedValue({ login: 'x' }),
      };
      return {
        service,
        ctrl: new UserPremiumsController(
          service as unknown as UserPremiumsService,
        ),
      };
    }

    it('hides an account the caller did not buy', async () => {
      const { service, ctrl } = controller(false);

      await expect(ctrl.getSoldAccount(req, '42')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(service.ownsCompletedAccount).toHaveBeenCalledWith(7, 42);
      expect(service.getSoldAccountInfo).not.toHaveBeenCalled();
    });

    it('rejects a non-numeric id without querying', async () => {
      const { service, ctrl } = controller(true);

      await expect(ctrl.getSoldAccount(req, 'abc')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(service.ownsCompletedAccount).not.toHaveBeenCalled();
    });

    it('returns the account to its buyer', async () => {
      const { ctrl } = controller(true);

      await expect(ctrl.getSoldAccount(req, '42')).resolves.toEqual({
        status: true,
        data: { login: 'x' },
      });
    });
  });

  describe('IpnGuard', () => {
    function guard(expected: string | undefined, received?: string) {
      const config = {
        get: jest.fn(() => expected),
      } as unknown as ConfigService;
      const context = {
        switchToHttp: () => ({
          getRequest: () => ({ headers: { 'x-secret-key': received } }),
        }),
      } as unknown as ExecutionContext;
      return new IpnGuard(config).canActivate(context);
    }

    it('accepts the configured secret', () => {
      expect(guard('s3cret', 's3cret')).toBe(true);
    });

    it('rejects a wrong or missing secret', () => {
      expect(guard('s3cret', 's3cre')).toBe(false);
      expect(guard('s3cret', undefined)).toBe(false);
    });

    it('rejects everyone when no secret is configured', () => {
      expect(guard(undefined, '')).toBe(false);
      expect(guard('', '')).toBe(false);
    });
  });
});
