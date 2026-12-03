import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { safeCompare } from './safe-compare';

@Injectable()
export class WebhookGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const authorizationHeader = request.headers['authorization'];

    if (!authorizationHeader) {
      return false;
    }

    // SePay sends: "Authorization": "Apikey API_KEY_CUA_BAN"
    const apikeyPrefix = 'Apikey ';
    if (!authorizationHeader.startsWith(apikeyPrefix)) {
      return false;
    }

    const receivedApiKey = authorizationHeader.substring(apikeyPrefix.length);
    const expectedApiKey = this.configService.get<string>(
      'SEPAY_WEBHOOK_SECRET_KEY',
    );

    // Refuse rather than accept when the key is not configured: a plain
    // comparison of two empty values would let every caller through.
    if (!expectedApiKey) {
      return false;
    }

    return safeCompare(receivedApiKey, expectedApiKey);
  }
}
