import { ForbiddenException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ApplyInstructorDto } from './dto/apply-instructor.dto';
import { InstructorGuard } from './instructor.guard';
import { InstructorsService } from './instructors.service';

const answers = {
  experience: 'online',
  contentType: 'practice_tests',
  audience: 'small',
};

function guardFor(exists: boolean) {
  const repo = { exists: jest.fn(async () => exists) };
  const guard = new InstructorGuard({ getRepository: () => repo } as never);
  const ctx = {
    switchToHttp: () => ({ getRequest: () => ({ user: { id: 5 } }) }),
  };
  return { guard, ctx: ctx as never, repo };
}

function serviceWith(row: unknown) {
  const profiles = {
    findOneBy: jest.fn(async () => row),
    save: jest.fn(async (v: unknown) => v),
  };
  const service = new InstructorsService(
    {} as never,
    {} as never,
    {} as never,
    profiles as never,
  );
  return { service, profiles };
}

describe('Instructor onboarding', () => {
  it('blocks users who have not signed up as instructors', async () => {
    const { guard, ctx, repo } = guardFor(false);
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(repo.exists).toHaveBeenCalledWith({
      where: { userId: 5, status: 'approved' },
    });
  });

  it('lets approved instructors through', async () => {
    const { guard, ctx } = guardFor(true);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('approves a new applicant at once and records the terms', async () => {
    const { service, profiles } = serviceWith(null);
    await service.apply(5, { answers, acceptTerms: true } as never);
    const saved = profiles.save.mock.calls[0][0] as Record<string, unknown>;
    expect(saved).toMatchObject({ userId: 5, status: 'approved', answers });
    expect(saved.termsAcceptedAt).toBeInstanceOf(Date);
  });

  it('does not let a suspended instructor re-apply', async () => {
    const { service, profiles } = serviceWith({
      userId: 5,
      status: 'suspended',
    });
    const res = await service.apply(5, { answers, acceptTerms: true } as never);
    expect(profiles.save).not.toHaveBeenCalled();
    expect(res.isInstructor).toBe(false);
  });

  it('requires the terms and known survey answers', async () => {
    const bad = plainToInstance(ApplyInstructorDto, {
      answers: { ...answers, audience: 'huge' },
      acceptTerms: false,
    });
    const props = (await validate(bad)).map((e) => e.property);
    expect(props).toEqual(expect.arrayContaining(['answers', 'acceptTerms']));

    const ok = plainToInstance(ApplyInstructorDto, {
      answers,
      acceptTerms: true,
    });
    expect(await validate(ok)).toEqual([]);
  });
});
