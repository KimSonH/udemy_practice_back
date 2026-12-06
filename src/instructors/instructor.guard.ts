import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RequestWithUser } from 'src/authentication/requestWithUser.interface';
import { InstructorProfile } from './entities/instructor-profile.entity';

/**
 * Use after JwtAuthenticationGuard. Only users who signed up at /teach (and
 * are not suspended) may create courses or see instructor figures.
 */
@Injectable()
export class InstructorGuard implements CanActivate {
  constructor(private readonly dataSource: DataSource) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<RequestWithUser>();
    const ok = await this.dataSource.getRepository(InstructorProfile).exists({
      where: { userId: req.user?.id, status: 'approved' },
    });
    if (!ok) throw new ForbiddenException('Sign up as an instructor first');
    return true;
  }
}
