import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** The admin settled one instructor's month (positive: paid them). */
@Entity('instructor_payout')
export class InstructorPayout {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'user_id', type: 'int' })
  userId: number;

  /** YYYY-MM */
  @Column({ type: 'char', length: 7 })
  month: string;

  @Column({ type: 'numeric', precision: 10, scale: 2 })
  amount: string;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @Column({ name: 'paid_at', type: 'timestamp', default: () => 'now()' })
  paidAt: Date;
}
