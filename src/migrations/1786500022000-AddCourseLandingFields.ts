import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What the instructor's step-by-step course editor fills in, as on Udemy:
 * intended learners (goals) and the landing page fields. All nullable, so
 * existing courses keep working untouched.
 */
export class AddCourseLandingFields1786500022000 implements MigrationInterface {
  name = 'AddCourseLandingFields1786500022000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "course"
        ADD COLUMN "subtitle" varchar(120),
        ADD COLUMN "language" varchar(40),
        ADD COLUMN "level" varchar(20),
        ADD COLUMN "objectives" jsonb,
        ADD COLUMN "requirements" jsonb,
        ADD COLUMN "target_audience" jsonb,
        ADD COLUMN "published_at" timestamp
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "course"
        DROP COLUMN "published_at",
        DROP COLUMN "target_audience",
        DROP COLUMN "requirements",
        DROP COLUMN "objectives",
        DROP COLUMN "level",
        DROP COLUMN "language",
        DROP COLUMN "subtitle"
    `);
  }
}
