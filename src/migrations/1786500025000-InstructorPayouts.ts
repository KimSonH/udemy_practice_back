import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-instructor settlement:
 * - where the platform sends an instructor their share of QR sales (bank);
 * - the price each order was sold at, so a later price change does not
 *   rewrite past revenue (existing rows take the course's current price);
 * - one payout record per instructor and month once the admin has settled.
 */
export class InstructorPayouts1786500025000 implements MigrationInterface {
  name = 'InstructorPayouts1786500025000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "instructor_profile"
         ADD COLUMN "bank_name" varchar(100),
         ADD COLUMN "bank_account_number" varchar(50),
         ADD COLUMN "bank_account_name" varchar(100)`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_course" ADD COLUMN "amount" numeric(10,2)`,
    );
    await queryRunner.query(
      `UPDATE "user_course" uc SET "amount" = c.price
       FROM "course" c WHERE c.id = uc.course_id AND uc.amount IS NULL`,
    );
    await queryRunner.query(
      `CREATE TABLE "instructor_payout" (
         "id" SERIAL PRIMARY KEY,
         "user_id" integer NOT NULL REFERENCES "user"("id"),
         "month" char(7) NOT NULL,
         "amount" numeric(10,2) NOT NULL,
         "note" text,
         "paid_at" timestamp NOT NULL DEFAULT now(),
         CONSTRAINT "UQ_instructor_payout_user_month" UNIQUE ("user_id", "month")
       )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "instructor_payout"`);
    await queryRunner.query(`ALTER TABLE "user_course" DROP COLUMN "amount"`);
    await queryRunner.query(
      `ALTER TABLE "instructor_profile"
         DROP COLUMN "bank_name",
         DROP COLUMN "bank_account_number",
         DROP COLUMN "bank_account_name"`,
    );
  }
}
