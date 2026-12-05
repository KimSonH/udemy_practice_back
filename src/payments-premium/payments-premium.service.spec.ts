import { PaymentsPremiumService } from './payments-premium.service';

const pending = {
  id: 5,
  userId: 7,
  accountId: 42,
  status: 'pending',
  user: { email: 'b@x.com', firstName: 'B', lastName: 'Y' },
};

function setup(
  opts: { order?: any; soldCount?: number; claimed?: number } = {},
) {
  const repo = {
    findOne: jest.fn(async () => ('order' in opts ? opts.order : pending)),
    count: jest.fn(async () => opts.soldCount ?? 0),
    update: jest.fn(async () => ({ affected: opts.claimed ?? 1 })),
    create: jest.fn((x) => x),
    save: jest.fn(async (x) => ({ ...x, id: 9 })),
  };
  const userPremium = {
    markAccountSold: jest.fn(async () => undefined),
    getSoldAccountInfo: jest.fn(async () => ({
      data: { items: { email: 'acc@x.com', password: 'pw' } },
    })),
  };
  const svc = new PaymentsPremiumService(repo as any, userPremium as any);
  return { svc, repo, userPremium };
}

describe('PaymentsPremiumService', () => {
  it('a buyer request only creates a pending order, never sells', async () => {
    const t = setup({ order: null });
    const res = await t.svc.request(7, {
      accountId: 42,
      accountEmail: 'acc@x.com',
      orderBy: 'vietqr',
    });
    expect(res).toEqual({ id: 9 });
    expect(t.repo.save.mock.calls[0][0]).toMatchObject({
      userId: 7,
      status: 'pending',
    });
    expect(t.userPremium.markAccountSold).not.toHaveBeenCalled();
  });

  it('refuses a request for an account already sold', async () => {
    const t = setup({ soldCount: 1 });
    await expect(
      t.svc.request(7, {
        accountId: 42,
        accountEmail: 'a@x.com',
        orderBy: 'paypal',
      }),
    ).rejects.toThrow('already been sold');
  });

  it('approve claims the order, sells it and returns the credentials', async () => {
    const t = setup();
    const res = await t.svc.approve(5);
    expect(t.repo.update.mock.calls[0]).toEqual([
      { id: 5, status: 'pending' },
      { status: 'completed' },
    ]);
    expect(t.userPremium.markAccountSold).toHaveBeenCalledWith(42);
    expect(res).toMatchObject({
      userEmail: 'b@x.com',
      accountUsername: 'acc@x.com',
    });
  });

  it('approve twice does not deliver twice', async () => {
    const t = setup({ claimed: 0 });
    await expect(t.svc.approve(5)).rejects.toThrow('already processed');
    expect(t.userPremium.markAccountSold).not.toHaveBeenCalled();
  });

  it('approve rolls back to pending when the account service fails', async () => {
    const t = setup();
    t.userPremium.markAccountSold.mockRejectedValue(new Error('down'));
    await expect(t.svc.approve(5)).rejects.toThrow('down');
    expect(t.repo.update).toHaveBeenLastCalledWith(
      { id: 5 },
      { status: 'pending' },
    );
  });

  it('will not approve a non-pending order', async () => {
    const t = setup({ order: { ...pending, status: 'completed' } });
    await expect(t.svc.approve(5)).rejects.toThrow('already completed');
  });
});
