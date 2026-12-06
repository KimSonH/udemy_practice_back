import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Teaching is opt-in: a user becomes an instructor by applying at /teach.
 * Everyone who already owns a course is enrolled here so they keep access.
 */
export class CreateInstructorProfiles1786500021000
  implements MigrationInterface
{
  name = 'CreateInstructorProfiles1786500021000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "instructor_profile" (
         "user_id" integer PRIMARY KEY REFERENCES "user"("id") ON DELETE CASCADE,
         "status" character varying(20) NOT NULL DEFAULT 'approved',
         "answers" jsonb,
         "paypal_me_url" character varying(200),
         "terms_accepted_at" TIMESTAMP,
         "created_at" TIMESTAMP NOT NULL DEFAULT now()
       )`,
    );
    await queryRunner.query(
      `INSERT INTO "instructor_profile" ("user_id")
       SELECT DISTINCT c.owner_user_id FROM "course" c
        WHERE c.owner_user_id IS NOT NULL
       ON CONFLICT DO NOTHING`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "instructor_profile"`);
  }
}
