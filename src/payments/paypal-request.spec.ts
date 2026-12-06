import { BadRequestException, ConflictException } from '@nestjs/common';
import { PaymentsService } from './payments.service';

/** "I paid by PayPal" may only ever record a pending order. */
function setup(order: unknown, course: unknown = { id: 5, status: 'active' }) {
  const userCourses = {
    findOrder: jest.fn().mockResolvedValue(order),
    create: jest.fn().mockResolvedValue({ id: 99 }),
  };
  const courses = { getCourseById: jest.fn().mockResolvedValue(course) };
  const config = { get: jest.fn() };
  const svc = new PaymentsService(
    config as never,
    {} as never,
    userCourses as never,
    courses as never,
    {} as never,
    {} as never,
  );
  return { svc, userCourses };
}

describe('PaymentsService.requestPaypalCourse', () => {
  it('creates a pending paypal order for the signed-in user', async () => {
    const t = setup(null);
    await expect(t.svc.requestPaypalCourse(7, 5)).resolves.toEqual({ id: 99 });
    expect(t.userCourses.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 7,
        courseId: 5,
        status: 'pending',
        orderBy: 'paypal',
      }),
    );
  });

  it('reuses an open paypal order instead of piling up rows', async () => {
    const t = setup({ id: 3, status: 'pending', orderBy: 'paypal' });
    await expect(t.svc.requestPaypalCourse(7, 5)).resolves.toEqual({ id: 3 });
    expect(t.userCourses.create).not.toHaveBeenCalled();
  });

  it('refuses a course the buyer already owns', async () => {
    const t = setup({ id: 3, status: 'completed', orderBy: 'vietqr' });
    await expect(t.svc.requestPaypalCourse(7, 5)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('refuses a course that is not on sale', async () => {
    const t = setup(null, { id: 5, status: 'inactive' });
    await expect(t.svc.requestPaypalCourse(7, 5)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('no longer offers a way to complete an order from a link', () => {
    const t = setup(null);
    expect('verifySession' in t.svc).toBe(false);
    expect('generateLinkSession' in t.svc).toBe(false);
  });
});
