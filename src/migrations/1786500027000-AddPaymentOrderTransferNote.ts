import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Bank transfers carry a random name ("ngo van toan chuyen khoan") instead of
 * the order code. One open order per name; older orders keep matching by code.
 */
export class AddPaymentOrderTransferNote1786500027000
  implements MigrationInterface
{
  name = 'AddPaymentOrderTransferNote1786500027000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payment_orders" ADD "transfer_note" character varying(80)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_payment_orders_pending_note"
         ON "payment_orders" ("transfer_note")
         WHERE "status" = 'pending' AND "transfer_note" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "UQ_payment_orders_pending_note"`);
    await queryRunner.query(
      `ALTER TABLE "payment_orders" DROP COLUMN "transfer_note"`,
    );
  }
}
