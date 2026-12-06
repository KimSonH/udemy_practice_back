import { MigrationInterface, QueryRunner } from 'typeorm';

/** Udemy's subcategory under a course's category. Nullable: old courses keep working. */
export class AddCourseSubcategory1786500023000 implements MigrationInterface {
  name = 'AddCourseSubcategory1786500023000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "course" ADD COLUMN "subcategory" varchar(100)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "course" DROP COLUMN "subcategory"`);
  }
}
