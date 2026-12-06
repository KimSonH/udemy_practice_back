import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

export type InstructorStatus = 'approved' | 'suspended';

export type InstructorAnswers = {
  experience: string;
  contentType: string;
  audience: string;
};

/** A user who signed up to teach. No row: a learner only. */
@Entity('instructor_profile')
export class InstructorProfile {
  @PrimaryColumn({ name: 'user_id', type: 'int' })
  userId: number;

  @Column({ type: 'varchar', length: 20, default: 'approved' })
  status: InstructorStatus;

  @Column({ type: 'jsonb', nullable: true })
  answers: InstructorAnswers | null;

  @Column({
    name: 'paypal_me_url',
    type: 'varchar',
    length: 200,
    nullable: true,
  })
  paypalMeUrl: string | null;

  @Column({ name: 'terms_accepted_at', type: 'timestamp', nullable: true })
  termsAcceptedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}
