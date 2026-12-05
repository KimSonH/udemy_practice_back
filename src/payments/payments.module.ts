import { Module } from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { PaymentsController } from './payments.controller';
import { PaymentsAdminController } from './payments.admin.controller';
import { ConfigModule } from '@nestjs/config';
import { UserCoursesModule } from 'src/user-courses/user-courses.module';
import { CoursesModule } from 'src/courses/courses.module';
import { JwtModule } from '@nestjs/jwt';
import { SepayService } from './sepay.service';
import { PaymentOrdersService } from './payment-orders.service';
import { UserPremiumModule } from 'src/user-premium/user-premium.module';
import { PaymentOrder } from './entities/payment-order.entity';
import { TBTransaction } from './entities/tb-transaction.entity';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UsersModule } from 'src/users/users.module';

@Module({
  imports: [
    ConfigModule,
    UsersModule,
    UserCoursesModule,
    CoursesModule,
    UserPremiumModule,
    JwtModule,
    TypeOrmModule.forFeature([TBTransaction, PaymentOrder]),
  ],
  controllers: [PaymentsController, PaymentsAdminController],
  providers: [PaymentsService, SepayService, PaymentOrdersService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
