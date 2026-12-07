import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export type PaymentProductType = 'course' | 'premium';

export type PaymentOrderStatus =
  | 'pending'
  | 'paid'
  | 'expired'
  | 'needs_review';

/**
 * One purchase paid by bank transfer. The buyer puts `transferNote` (a random
 * name, e.g. "ngo van toan chuyen khoan") in the transfer content; SePay's
 * webhook sends it back and we match the money to this row. Orders made
 * before that carry `code` in the content instead.
 * The VND amount is fixed when the order is created and never recomputed.
 */
@Entity('payment_orders')
// One open order per name, so a transfer's name points at one order.
@Index('UQ_payment_orders_pending_note', ['transferNote'], {
  unique: true,
  where: `"status" = 'pending' AND "transfer_note" IS NOT NULL`,
})
export class PaymentOrder {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 16, unique: true })
  code: string;

  @Column({
    name: 'transfer_note',
    type: 'varchar',
    length: 80,
    nullable: true,
  })
  transferNote: string | null;

  @Column({ name: 'user_id', type: 'int' })
  userId: number;

  /** 'course': productRef is a course id. 'premium': a mass-account id. */
  @Column({ name: 'product_type', type: 'varchar', length: 20 })
  productType: PaymentProductType;

  @Column({ name: 'product_ref', type: 'int' })
  productRef: number;

  // bigint comes back from pg as a string; the transformer keeps it a number.
  @Column({
    name: 'amount_vnd',
    type: 'bigint',
    transformer: { to: (v: number) => v, from: (v: string) => Number(v) },
  })
  amountVnd: number;

  @Column({ name: 'amount_usd', type: 'numeric', precision: 10, scale: 2 })
  amountUsd: string;

  @Column({ name: 'fx_rate', type: 'int' })
  fxRate: number;

  @Column({ type: 'varchar', length: 20, default: 'sepay_bank' })
  gateway: string;

  @Column({ type: 'varchar', length: 20, default: 'pending' })
  status: PaymentOrderStatus;

  @Column({
    name: 'sepay_transaction_id',
    type: 'bigint',
    unique: true,
    nullable: true,
  })
  sepayTransactionId: string | null;

  @Column({
    name: 'paid_amount_vnd',
    type: 'bigint',
    nullable: true,
    transformer: {
      to: (v: number | null) => v,
      from: (v: string | null) => (v === null ? null : Number(v)),
    },
  })
  paidAmountVnd: number | null;

  @Column({ name: 'paid_at', type: 'timestamp', nullable: true })
  paidAt: Date | null;

  @Column({ name: 'expires_at', type: 'timestamp' })
  expiresAt: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}
