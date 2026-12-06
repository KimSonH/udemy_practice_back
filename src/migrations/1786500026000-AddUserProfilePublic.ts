import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The instructor decides whether their public page shows, instead of it
 * appearing with their first published course. Pages that are live today
 * (an approved instructor with a course on sale) stay live.
 */
export class AddUserProfilePublic1786500026000 implements MigrationInterface {
  name = 'AddUserProfilePublic1786500026000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user" ADD "profile_public" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `UPDATE "user" u SET profile_public = true
       WHERE EXISTS (SELECT 1 FROM instructor_profile p
                     WHERE p.user_id = u.id AND p.status = 'approved')
         AND EXISTS (SELECT 1 FROM course c
                     WHERE c.owner_user_id = u.id AND c.status = 'active'
                       AND c.deleted_at IS NULL)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "user" DROP COLUMN "profile_public"`);
  }
}
