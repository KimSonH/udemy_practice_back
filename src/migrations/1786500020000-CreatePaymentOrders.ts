import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * SePay bank-webhook payments: one row per purchase, matched to the incoming
 * transfer by its code. tb_transactions gets SePay's transaction id, unique,
 * so a webhook SePay re-sends is stored and processed only once.
 */
export class CreatePaymentOrders1786500020000 implements MigrationInterface {
  name = 'CreatePaymentOrders1786500020000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "payment_orders" (
         "id" SERIAL PRIMARY KEY,
         "code" character varying(16) NOT NULL UNIQUE,
         "user_id" integer NOT NULL REFERENCES "user"("id"),
         "product_type" character varying(20) NOT NULL,
         "product_ref" integer NOT NULL,
         "amount_vnd" bigint NOT NULL CHECK ("amount_vnd" > 0),
         "amount_usd" numeric(10,2) NOT NULL,
         "fx_rate" integer NOT NULL,
         "gateway" character varying(20) NOT NULL DEFAULT 'sepay_bank',
         "status" character varying(20) NOT NULL DEFAULT 'pending',
         "sepay_transaction_id" bigint UNIQUE,
         "paid_amount_vnd" bigint,
         "paid_at" TIMESTAMP,
         "expires_at" TIMESTAMP NOT NULL,
         "created_at" TIMESTAMP NOT NULL DEFAULT now()
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_payment_orders_user_product"
         ON "payment_orders" ("user_id", "product_type", "product_ref", "status")`,
    );
    await queryRunner.query(
      `ALTER TABLE "tb_transactions" ADD "sepay_id" bigint UNIQUE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "tb_transactions" DROP COLUMN "sepay_id"`,
    );
    await queryRunner.query(`DROP TABLE "payment_orders"`);
  }
}
