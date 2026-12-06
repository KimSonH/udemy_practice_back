import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Why an admin took a course off the public site, shown to its instructor.
 * Cleared when the instructor publishes it again.
 */
export class AddCourseUnpublishedReason1786500024000
  implements MigrationInterface
{
  name = 'AddCourseUnpublishedReason1786500024000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "course" ADD COLUMN "unpublished_reason" text`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "course" DROP COLUMN "unpublished_reason"`,
    );
  }
}
