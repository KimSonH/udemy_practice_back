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

@Module({
  imports: [
    TypeOrmModule.forFeature([UserCourse, User, InstructorProfile]),
    CoursesModule,
  ],
  controllers: [
    InstructorMeController,
    InstructorsController,
    InstructorsAdminController,
  ],
  providers: [InstructorsService, InstructorGuard],
})
export class InstructorsModule {}
