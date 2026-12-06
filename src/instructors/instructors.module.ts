import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CoursesModule } from 'src/courses/courses.module';
import { UserCourse } from 'src/user-courses/entities/user-course.entity';
import { User } from 'src/users/entities/user.entity';
import {
  InstructorMeController,
  InstructorsAdminController,
  InstructorsController,
} from './instructors.controller';
import { InstructorsService } from './instructors.service';
import { InstructorProfile } from './entities/instructor-profile.entity';
import { InstructorGuard } from './instructor.guard';
import { InstructorPayout } from './entities/instructor-payout.entity';
import { InstructorPayoutsService } from './instructor-payouts.service';
import {
  InstructorPayoutsAdminController,
  InstructorPayoutsMeController,
} from './instructor-payouts.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      UserCourse,
      User,
      InstructorProfile,
      InstructorPayout,
    ]),
    CoursesModule,
  ],
  controllers: [
    InstructorMeController,
    InstructorsController,
    InstructorsAdminController,
    InstructorPayoutsMeController,
    InstructorPayoutsAdminController,
  ],
  providers: [InstructorsService, InstructorPayoutsService, InstructorGuard],
})
export class InstructorsModule {}
