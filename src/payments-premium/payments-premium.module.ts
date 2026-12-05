import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PaymentsPremiumService } from './payments-premium.service';
import { PaymentsPremiumController } from './payments-premium.controller';
import { PaymentsPremiumAdminController } from './payments-premium.admin.controller';
import { UserPremiumModule } from 'src/user-premium/user-premium.module';
import { UserPremium } from 'src/user-premium/entities/user-premium.entity';

@Module({
  imports: [TypeOrmModule.forFeature([UserPremium]), UserPremiumModule],
  controllers: [PaymentsPremiumController, PaymentsPremiumAdminController],
  providers: [PaymentsPremiumService],
})
export class PaymentsPremiumModule {}
