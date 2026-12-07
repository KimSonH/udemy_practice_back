import { Exclude } from 'class-transformer';
import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { UserCourse } from 'src/user-courses/entities/user-course.entity';
import { UserPremium } from 'src/user-premium/entities/user-premium.entity';
import { USER_STATUS_ACTIVE, UserStatus } from '../user-status';
import type { ProfileLinks } from 'src/instructors/profile-links';

@Entity()
export class User {
  @ApiProperty({ description: 'The unique identifier of the user' })
  @PrimaryGeneratedColumn()
  public id?: number;

  @ApiProperty({ description: 'User email address' })
  @Column({ name: 'email', unique: true })
  public email: string;

  @Column({ name: 'first_name' })
  public firstName: string;

  @Column({ name: 'last_name' })
  public lastName: string;

  @ApiProperty({ description: 'User password (hashed)' })
  @Column({ name: 'password' })
  @Exclude()
  public password: string;

  @ApiProperty({
    description: 'Whether the account may sign in',
    example: 'active',
  })
  @Column({ name: 'status', default: USER_STATUS_ACTIVE })
  public status: UserStatus;

  /** Shown on the public instructor page, under the name. */
  @Column({ name: 'headline', type: 'varchar', length: 120, nullable: true })
  public headline?: string | null;

  /** HTML from the editor; older rows are plain text with blank lines. */
  @Column({ name: 'bio', type: 'text', nullable: true })
  public bio?: string | null;

  /** An uploaded file name under /uploads/avatars. */
  @Column({ name: 'avatar_url', type: 'varchar', nullable: true })
  public avatarUrl?: string | null;

  @Column({ name: 'profile_links', type: 'jsonb', nullable: true })
  public profileLinks?: ProfileLinks | null;

  /** The instructor chose to show their public page, courses or not. */
  @Column({ name: 'profile_public', type: 'boolean', default: false })
  public profilePublic!: boolean;

  @Column({
    name: 'current_hashed_refresh_token',
    nullable: true,
  })
  @Exclude()
  public currentHashedRefreshToken?: string;

  @CreateDateColumn({ name: 'created_at' })
  public createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  public updatedAt!: Date;

  @DeleteDateColumn({ name: 'deleted_at' })
  @Exclude()
  public deletedAt?: Date;

  @OneToMany(() => UserCourse, (userCourse) => userCourse.user)
  public userCourses: UserCourse[];

  @OneToMany(() => UserPremium, (premium) => premium.user)
  public userPremiums: UserPremium[];

  /** Filled in by the admin listing; not stored. */
  public courseCount?: number;

  /** Not a column: set on GET /authentication so the front can show instructor menus. */
  isInstructor?: boolean;
}
