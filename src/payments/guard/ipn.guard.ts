import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { safeCompare } from './safe-compare';

@Injectable()
export class IpnGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const received = request.headers['x-secret-key'];
    const expected = this.configService.get<string>('SEPAY_IPN_SECRET_KEY');

    // Refuse when either side is missing: two empty values must not match.
    if (typeof received !== 'string' || !received || !expected) {
      return false;
    }

    return safeCompare(received, expected);
  }
}
