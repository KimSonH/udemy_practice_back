import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Course } from './entities/courses.entity';
import { AdminCourseQuery } from './dto/admin-course-query.dto';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Repository,
  DataSource,
  QueryRunner,
  In,
  Brackets,
  Not,
  IsNull,
} from 'typeorm';
import { CreateCourseDto } from './dto/create-course.dto';
import { CourseLandingDto } from './dto/course-landing.dto';
import { UpdateCourseDto } from './dto/update-course.dto';
import { UdemyQuestionBanksService } from 'src/udemy-question-banks/udemy-question-banks.service';
import { CourseSetsService } from 'src/course-sets/course-sets.service';
import { CourseSet } from 'src/course-sets/entities/course-set.entity';
import { UdemyQuestionBank } from 'src/udemy-question-banks/entities/udemy-question-bank.entity';
import { PaginationParams } from 'src/common/pagination.type';
import { resolveSort } from 'src/common/resolve-sort';
import { normalize, join } from 'path';
import * as fs from 'fs';
import { Organization } from 'src/organizations/entities/organization.entity';
import { generateUniqueSlug } from 'src/utils/slug';
import { OrganizationsService } from 'src/organizations/organizations.service';
import { VideoCourseDto } from './dto/create-video-course.dto';
import { CourseSession } from 'src/course-sessions/entities/course-session.entity';
import { CourseContent } from 'src/course-contents/entities/course-content.entity';
import {
  COURSE_SUBCATEGORIES,
  CreateDraftCourseDto,
  UpdateCourseDetailsDto,
} from './dto/course-details.dto';

/**
 * Sort keys `GET /admin/courses` accepts, mapped to the column each one orders
 * by. Only findAllByAdmin uses this; the public listings keep their fixed order.
 */
const COURSE_SORT_COLUMNS = {
  id: 'course.id',
  name: 'course.name',
  status: 'course.status',
  createdAt: 'course.createdAt',
  updatedAt: 'course.updatedAt',
};

/** The only course types a listing can filter by. */
const COURSE_TYPES = ['free', 'paid'];

/**
 * Turn the `type` query parameter into a value safe to bind, or nothing.
 *
 * The three listings used to look this parameter up in a two-entry map and bind
 * whatever came back, so `?type=gift` bound `undefined` and the database was
 * asked for `course.type = NULL`. That answers 200 with an empty list, which
 * reads as "there are no courses" rather than "that is not a course type".
 * Call this before the try block — inside it, the catch would swallow the
 * message and report "Error getting courses" instead.
 */
function resolveCourseTypeFilter(type: string | undefined): string | undefined {
  // Trimmed and lowercased first. The stored values are lowercase, so "Free"
  // is a spelling of a real type rather than a different one, and rejecting it
  // only pushes callers into guessing the casing. The normalised value is what
  // gets bound, so the query still matches what is in the column.
  const normalized = (type ?? '').trim().toLowerCase();
  if (!normalized) return undefined;

  if (!COURSE_TYPES.includes(normalized)) {
    throw new BadRequestException(
      `"type" must be one of: ${COURSE_TYPES.join(', ')}`,
    );
  }
  return normalized;
}

/**
 * For responses anyone can read: drops what only buyers may see. First, the
 * video URL of every lesson that is not a free preview. Gumroad public-files URLs need no auth, so a URL that
 * reaches the page source is the paid video, free. Buyers get the URLs from
 * their own user-course endpoint.
 */
/** Public search: the course name or its instructor's name. */
const COURSE_OR_OWNER_MATCHES = `(course.name ILIKE :search OR EXISTS (
  SELECT 1 FROM "user" ow WHERE ow.id = course.owner_user_id
    AND concat_ws(' ', ow.first_name, ow.last_name) ILIKE :search))`;

export function toPublicCourse(course: Course): Course {
  // Same for a paid practice course's questions: they carry the answers.
  // The count stays for the page; the free test page still needs them all.
  if (course.type === 'paid') {
    for (const set of course.courseSets ?? []) {
      set.questionCount = set.udemyQuestionBanks?.length ?? 0;
      set.udemyQuestionBanks = [];
    }
  }
  for (const session of course.courseSessions ?? []) {
    session.uploadUrl = undefined;
    for (const content of session.courseContents ?? []) {
      if (!content.isShown) content.uploadUrl = undefined;
    }
  }
  return course;
}

/** The subcategory to save, or null; it must belong to the category. */
function checkedSubcategory(category?: string | null, value?: string | null) {
  const subcategory = value?.trim() || null;
  if (
    subcategory &&
    !COURSE_SUBCATEGORIES[category ?? '']?.includes(subcategory)
  )
    throw new BadRequestException(
      'subcategory does not belong to the category',
    );
  return subcategory;
}

/**
 * The landing fields sent, cleaned for saving; the ones left out stay as is.
 * The subcategory is not here: it needs the category (checkedSubcategory).
 */
function landingFields(dto: CourseLandingDto): CourseLandingDto {
  const fields: CourseLandingDto = {};
  for (const key of ['subtitle', 'language', 'level'] as const) {
    if (dto[key] !== undefined) fields[key] = dto[key];
  }
  for (const key of ['objectives', 'requirements', 'targetAudience'] as const) {
    if (dto[key] !== undefined)
      fields[key] = dto[key]?.map((s) => s.trim()).filter(Boolean);
  }
  return fields;
}

/** What PATCH me/courses/:id/details may write; the DTO is not whitelisted. */
const DETAIL_KEYS = [
  'name',
  'content',
  'categoryName',
  'thumbnailImageUrl',
  'type',
  'price',
  'durationMinutes',
  'passingPercent',
] as const satisfies readonly (keyof UpdateCourseDetailsDto & keyof Course)[];

@Injectable()
export class CoursesService {
  private logger = new Logger(CoursesService.name);
  private readonly BATCH_SIZE = 1000;
  private relations = [
    'courseSets',
    'courseSets.udemyQuestionBanks',
    'organization',
    'courseSessions',
    'courseSessions.courseContents',
  ];
  /**
   * For lists. Deliberately without `courseSets.udemyQuestionBanks`.
   *
   * A catalogue row shows a question count, and joining every question of
   * every course on the page to produce it is what took the public course
   * list down: the rows multiply per question and the page has to be cut
   * back out of that. `attachQuestionCounts` fetches the number in one
   * grouped query instead. It also stops the answer key being handed to
   * anyone browsing the catalogue.
   */
  /**
   * Every course column a list needs, which is all of them but `content`.
   *
   * `content` is the course's full marketing HTML — the body of its detail
   * page. A catalogue row shows a name, a price and a thumbnail and never
   * reads it, so on a page of twelve courses it is the largest thing fetched
   * and sent for nothing. Listed by name rather than excluded, because
   * TypeORM has no "everything but this" and a silent extra column is how
   * this grew in the first place.
   */
  private static readonly LIST_COLUMNS = [
    'course.id',
    'course.name',
    'course.description',
    'course.thumbnailImageUrl',
    'course.status',
    'course.price',
    'course.type',
    'course.creationMode',
    'course.categoryName',
    'course.slug',
    'course.durationMinutes',
    'course.passingPercent',
    'course.createdAt',
    'course.updatedAt',
  ];

  /** The same set, for the `find` calls that cannot take a column list. */
  private listSelect = {
    id: true,
    name: true,
    description: true,
    thumbnailImageUrl: true,
    status: true,
    price: true,
    type: true,
    creationMode: true,
    categoryName: true,
    slug: true,
    durationMinutes: true,
    passingPercent: true,
    createdAt: true,
    updatedAt: true,
  } as const;

  private listRelations = ['courseSets', 'organization'];
  private randomRelations = ['courseSets', 'organization'];
  private randomVideoRelations = [
    'organization',
    'courseSessions',
    'courseSessions.courseContents',
  ];

  constructor(
    @InjectRepository(Course)
    private readonly coursesRepository: Repository<Course>,
    private readonly courseSetsService: CourseSetsService,
    private readonly udemyQuestionBanksService: UdemyQuestionBanksService,
    private readonly organizationsService: OrganizationsService,
    private readonly dataSource: DataSource,
  ) {}

  // Shuffle an array in place (Fisher-Yates)
  private shuffleArray(array: any[]): void {
    for (let i = array.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [array[i], array[j]] = [array[j], array[i]];
    }
  }

  // Distributing and borrowing questions live in this single method; the extra
  // helpers this used to need are gone.
  async distributeQuestions(
    categoryName: string,
    totalSets: number,
    courseSets: CourseSet[],
    queryRunner: QueryRunner,
    questionsPerSet: number,
  ) {
    totalSets = totalSets || 6;
    questionsPerSet = questionsPerSet || 120;
    this.logger.log(
      `Starting distribution with totalSets=${totalSets}, questionsPerSet=${questionsPerSet}`,
    );
    const { questions: allQuestions, total: totalQuestions } =
      await this.udemyQuestionBanksService.findAllByCategoryName(categoryName);
    this.logger.log(`Total questions available: ${totalQuestions}`);
    const totalNeeded = totalSets * questionsPerSet;
    const minNeeded = Math.floor(totalNeeded * 0.8);
    if (totalQuestions < minNeeded) {
      throw new BadRequestException(
        `You asked for ${totalNeeded} questions, which needs at least 80% of the ${totalQuestions} available.`,
      );
    }
    // Drop the previous questions, if any: this path also serves updates
    const courseSetIds = courseSets.map((set) => set.id).join(',');
    await queryRunner.manager.query(
      `DELETE FROM course_set_udemy_question_bank WHERE "course_set_id" IN (${courseSetIds})`,
    );
    // Enough questions available: distribute them evenly
    if (totalQuestions >= totalNeeded) {
      const shuffledQuestions = [...allQuestions];
      this.shuffleArray(shuffledQuestions);
      let usedIdx = 0;
      for (let i = 0; i < totalSets; i++) {
        const setQuestions = shuffledQuestions.slice(
          usedIdx,
          usedIdx + questionsPerSet,
        );
        if (setQuestions.length < questionsPerSet) {
          throw new BadRequestException(
            `Not enough distinct questions for set ${i + 1}`,
          );
        }
        usedIdx += questionsPerSet;
        const relations = setQuestions.map((question) => ({
          course_set_id: courseSets[i].id,
          udemy_question_bank_id: question.id,
        }));
        await this.batchInsertQuestions(relations, queryRunner);
      }
      return;
    }
    // Not enough: spread them as evenly as possible, then borrow
    const baseQuestionsPerSet = Math.floor(totalQuestions / totalSets);
    const remainder = totalQuestions % totalSets;
    const allRelations = [];
    let questionIndex = 0;
    for (let i = 0; i < totalSets; i++) {
      const setQuestionCount = baseQuestionsPerSet + (i < remainder ? 1 : 0);
      const setQuestions = allQuestions.slice(
        questionIndex,
        questionIndex + setQuestionCount,
      );
      questionIndex += setQuestionCount;
      if (setQuestions.length === 0) {
        throw new BadRequestException(
          `No questions left to distribute to set ${i + 1}`,
        );
      }
      const relations = setQuestions.map((question) => ({
        course_set_id: courseSets[i].id,
        udemy_question_bank_id: question.id,
      }));
      allRelations.push(...relations);
    }
    if (allRelations.length > 0) {
      await this.batchInsertQuestions(allRelations, queryRunner);
    }
    // Borrow for each set that is still short
    for (let i = 0; i < totalSets; i++) {
      const currentCountRes = await queryRunner.manager.query(
        `SELECT COUNT(*) FROM course_set_udemy_question_bank WHERE "course_set_id" = $1`,
        [courseSets[i].id],
      );
      const shortage = questionsPerSet - parseInt(currentCountRes[0].count);
      if (shortage <= 0) continue;
      // Borrow questions the set does not have yet, least-used ones first
      const availableQuestions = await queryRunner.manager.query(
        `WITH CurrentSetQuestions AS (
            SELECT "udemy_question_bank_id" FROM course_set_udemy_question_bank WHERE "course_set_id" = $1
        ),
        QuestionUsage AS (
            SELECT q.id, COUNT(DISTINCT csq."course_set_id") as usage_count
            FROM udemy_question_bank q
            LEFT JOIN course_set_udemy_question_bank csq ON q.id = csq."udemy_question_bank_id"
            WHERE q."category_name" = $2
            GROUP BY q.id
        )
        SELECT q.id FROM udemy_question_bank q
        LEFT JOIN QuestionUsage qu ON q.id = qu.id
        WHERE q."category_name" = $2
        AND q.id NOT IN (SELECT "udemy_question_bank_id" FROM CurrentSetQuestions)
        ORDER BY COALESCE(qu.usage_count, 0) ASC, RANDOM()
        LIMIT $3`,
        [courseSets[i].id, categoryName, shortage],
      );
      if (availableQuestions.length < shortage) {
        throw new BadRequestException(
          `Cannot borrow enough questions for set ${i + 1}, still ${shortage - availableQuestions.length} short.`,
        );
      }
      const borrowRelations = availableQuestions.map((q) => ({
        course_set_id: courseSets[i].id,
        udemy_question_bank_id: q.id,
      }));
      await this.batchInsertQuestions(borrowRelations, queryRunner);
    }
    // Check for duplicates within each set
    const duplicates = await queryRunner.manager.query(`
      WITH DuplicateCheck AS (
          SELECT csq."course_set_id", csq."udemy_question_bank_id", COUNT(*) OVER (PARTITION BY csq."course_set_id", csq."udemy_question_bank_id") as duplicate_count
          FROM course_set_udemy_question_bank csq
      )
      SELECT * FROM DuplicateCheck WHERE duplicate_count > 1
    `);
    if (duplicates.length > 0) {
      throw new BadRequestException(
        'Duplicate questions detected within the sets',
      );
    }
  }

  /**
   * `exceptId` is the course being saved: its own slug is not a clash, or every
   * edit flips it between "name" and "name-1". `withDeleted` because the
   * unique index covers soft-deleted rows too; reusing a deleted course's
   * slug failed the save with a 500.
   */
  private async generateSlug(title: string, exceptId?: number) {
    try {
      const slug = await generateUniqueSlug(title, async (slug) => {
        const course = await this.coursesRepository.findOne({
          where: { slug, ...(exceptId ? { id: Not(exceptId) } : {}) },
          withDeleted: true,
        });
        return !!course;
      });
      return slug;
    } catch (error) {
      this.logger.error(`Error generating slug: ${error.message}`);
      throw new BadRequestException('Error generating slug');
    }
  }

  async createCourse(createCourse: CreateCourseDto, ownerUserId?: number) {
    const {
      categoryName,
      content,
      courseSets: totalSets,
      description,
      name,
      organizationId,
      price,
      status,
      type,
      udemyQuestionBanks: questionsPerSet,
      thumbnailImageUrl,
      creationMode = 'auto',
      durationMinutes,
      passingPercent,
    } = createCourse;
    if (creationMode === 'auto' && !questionsPerSet) {
      throw new BadRequestException(
        'udemyQuestionBanks is required when creationMode = "auto"',
      );
    }
    // categoryName is optional in general, but auto mode distributes questions by
    // it (distributeQuestions), so it cannot be missing here.
    if (creationMode === 'auto' && !categoryName?.trim()) {
      throw new BadRequestException(
        'categoryName is required when creationMode = "auto"',
      );
    }
    const course = new Course();
    course.name = name;
    course.description = description;
    course.price = price;
    course.status = status;
    course.type = type;
    course.categoryName = categoryName;
    course.content = content;
    course.slug = await this.generateSlug(name, course.id);
    course.thumbnailImageUrl = thumbnailImageUrl;
    course.creationMode = creationMode;
    course.durationMinutes = durationMinutes;
    course.passingPercent = passingPercent;
    course.ownerUserId = ownerUserId ?? null;
    Object.assign(course, landingFields(createCourse));
    course.subcategory = checkedSubcategory(
      categoryName,
      createCourse.subcategory,
    );

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      // Learner courses have no organization; Number(undefined) is NaN,
      // which Postgres rejects as an id.
      course.organization = organizationId
        ? await queryRunner.manager
            .getRepository(Organization)
            .findOne({ where: { id: Number(organizationId) } })
        : null;

      const courseSets: CourseSet[] = [];
      for (let i = 0; i < totalSets; i++) {
        const courseSet = new CourseSet();
        courseSet.name = `Course Set ${i + 1}`;
        courseSet.order = i + 1;
        const courseSetSaved = await queryRunner.manager
          .createQueryBuilder()
          .insert()
          .into(CourseSet)
          .values(courseSet)
          .execute();
        courseSets.push(courseSetSaved.raw[0]);
      }
      course.courseSets = courseSets;

      if (creationMode === 'auto') {
        await this.distributeQuestions(
          categoryName,
          totalSets,
          courseSets,
          queryRunner,
          questionsPerSet,
        );
      } else {
        this.logger.log(
          'creationMode = "manual": skipping distributeQuestions, questions are imported per course set from CSV instead',
        );
      }

      // Commit the transaction if everything succeeded
      await queryRunner.manager.save(course);
      await queryRunner.commitTransaction();

      // Check the final result
      this.logger.log('Question distribution finished');
      return course;
    } catch (error) {
      // Roll back on error
      await queryRunner.rollbackTransaction();
      this.logger.error(`Failed to distribute questions: ${error.message}`);
      throw error;
    } finally {
      // Release the queryRunner
      await queryRunner.release();
    }
  }

  async deleteThumbnail(filename: string) {
    try {
      if (!filename) return;

      const baseFilename = filename.includes('/')
        ? filename.split('/').pop()
        : filename;

      const filePath = normalize(
        join(process.cwd(), 'uploads', 'courses', baseFilename),
      );

      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (error) {
      this.logger.error(error);
      throw new InternalServerErrorException(
        'Failed to delete article thumbnail, please try again',
      );
    }
  }

  async uploadThumbnail(id: number, filename: string) {
    const course = await this.getCourseById(id);
    try {
      if (course.thumbnailImageUrl) {
        await this.deleteThumbnail(course.thumbnailImageUrl);
      }
      return this.coursesRepository.update(
        { id },
        { thumbnailImageUrl: filename },
      );
    } catch (error) {
      this.logger.error(error);
      throw new InternalServerErrorException(
        'Failed to upload article thumbnail, please try again',
      );
    }
  }

  async findAllByCategoryName(query: PaginationParams) {
    const { page, limit } = query;
    const offset = (page - 1) * limit;
    const organizations = await this.organizationsService.findAll({
      page: 9999,
      limit: 9999,
      search: '',
    });
    let total = 0;
    let items: Course[] = [];
    try {
      for (const organization of organizations.items) {
        const [courses, totalCourse] =
          await this.coursesRepository.findAndCount({
            relations: this.relations,
            where: {
              organization: { id: organization.id },
              status: 'active',
            },
            order: {
              createdAt: 'DESC',
            },
            take: limit,
            skip: offset,
          });
        items = [...items, ...courses];
        total += totalCourse;
      }
      return {
        items,
        total,
        page,
        limit,
      };
    } catch (error) {
      this.logger.error(`Error getting courses: ${error.message}`);
      throw new BadRequestException('Error getting courses');
    }
  }

  async findAllByOrganization(query: PaginationParams) {
    const { page, limit, organizationId, organizationSlug } = query;
    const offset = (page - 1) * limit;
    try {
      const [items, total] = await this.coursesRepository.findAndCount({
        relations: this.listRelations,
        select: this.listSelect,
        where: {
          organization: {
            id: organizationId ? +organizationId : undefined,
            slug: organizationSlug ? organizationSlug : undefined,
          },
          status: 'active',
        },
        order: {
          createdAt: 'DESC',
        },
        take: page === 9999 ? undefined : limit,
        skip: page === 9999 ? undefined : offset,
      });
      await this.attachQuestionCounts(items);

      return {
        items,
        total,
        page,
        limit,
      };
    } catch (error) {
      this.logger.error(`Error getting courses: ${error.message}`);
      throw new BadRequestException('Error getting courses');
    }
  }

  async findAllByAdmin(query: AdminCourseQuery) {
    const {
      page,
      limit,
      search,
      orderBy,
      type,
      organizationId,
      organizationSlug,
      status,
      kind,
      creator,
    } = query;
    const offset = (page - 1) * limit;
    const order = {
      DESC: 'DESC',
      ASC: 'ASC',
    };
    const courseType = resolveCourseTypeFilter(type);
    // The fallback keeps the legacy `orderBy` parameter working: a caller that
    // sends only orderBy=ASC still gets course.createdAt ASC.
    const sort = resolveSort(query.sortBy, query.sortDir, COURSE_SORT_COLUMNS, {
      column: 'course.createdAt',
      direction: order[orderBy] || 'DESC',
    });
    try {
      const query = this.coursesRepository
        .createQueryBuilder('course')
        .select(CoursesService.LIST_COLUMNS)
        .leftJoinAndSelect('course.courseSessions', 'courseSessions')
        .leftJoinAndSelect('course.organization', 'organization')
        // No questions here either. The admin table shows id, name, status,
        // type and the two dates — it has never displayed a question count,
        // so every one of those rows was fetched to be thrown away.
        .leftJoinAndSelect('course.courseSets', 'courseSets')
        .leftJoinAndSelect('courseSessions.courseContents', 'courseContents')
        .andWhere('course.deletedAt IS NULL')
        .andWhere(
          new Brackets((qb) => {
            if (search) {
              qb.andWhere('course.name ILIKE :search', {
                search: `%${search}%`,
              });
            }
            if (courseType) {
              qb.andWhere('course.type = :type', { type: courseType });
            }
            if (organizationId) {
              qb.andWhere('organization.id = :organizationId', {
                organizationId: +organizationId,
              });
            }
            if (organizationSlug) {
              qb.andWhere('organization.slug = :organizationSlug', {
                organizationSlug,
              });
            }
            if (status) {
              qb.andWhere('course.status = :status', { status });
            }
            if (kind) {
              // EXISTS rather than the joined rows, which also hold deleted
              // sections and would multiply under skip/take.
              qb.andWhere(
                `${kind === 'video' ? '' : 'NOT '}EXISTS (SELECT 1 FROM course_session cs WHERE cs.course_id = course.id AND cs.deleted_at IS NULL)`,
              );
            }
            if (creator) {
              qb.andWhere(
                `course.ownerUserId IS ${creator === 'learner' ? 'NOT ' : ''}NULL`,
              );
            }
          }),
        )
        .orderBy(sort.column, sort.direction)
        // Last resort, so a page of rows the sort cannot separate is the same
        // page next time. Every course is status "Active", which makes a
        // sort by status a table-wide tie.
        .addOrderBy('course.id', 'DESC')
        .skip(page === 9999 ? undefined : offset)
        .take(page === 9999 ? undefined : limit);
      const [items, total] = await query.getManyAndCount();
      // Cheap, and keeps the shape the same as the public lists.
      await this.attachQuestionCounts(items);
      return {
        items,
        total,
        page,
        limit,
      };
    } catch (error) {
      this.logger.error(`Error getting courses: ${error.message}`);
      throw new BadRequestException('Error getting courses');
    }
  }

  /** Fills `questionCount` on every set of the given courses, in one query. */
  /** Fills `lessonCount` on video courses (0 on practice ones), one query. */
  async attachLessonCounts(courses: Course[]): Promise<void> {
    const ids = courses.map((course) => course.id);
    if (ids.length === 0) return;
    const rows: { course_id: number; count: string }[] =
      await this.dataSource.query(
        `SELECT s.course_id, count(c.id) AS count
         FROM course_session s
         JOIN course_content c ON c.course_session_id = s.id
         WHERE s.course_id = ANY($1)
           AND s.deleted_at IS NULL AND c.deleted_at IS NULL
         GROUP BY s.course_id`,
        [ids],
      );
    const byCourse = new Map(rows.map((row) => [row.course_id, +row.count]));
    for (const course of courses) {
      course.lessonCount = byCourse.get(course.id) ?? 0;
    }
  }

  async attachQuestionCounts(courses: Course[]): Promise<void> {
    const setIds = courses.flatMap((course) =>
      (course.courseSets ?? []).map((set) => set.id),
    );
    if (setIds.length === 0) return;

    const rows: { course_set_id: number; count: string }[] =
      await this.dataSource.query(
        // The join row outlives the question: soft-deleting a question leaves
        // its link in place, so counting the link table alone would promise a
        // set of 250 and then serve 249, because the relation TypeORM loads for
        // the exam drops soft-deleted rows. Count what the exam will hand out.
        `SELECT j.course_set_id, count(*) AS count
         FROM course_set_udemy_question_bank j
         JOIN udemy_question_bank q ON q.id = j.udemy_question_bank_id
         WHERE j.course_set_id = ANY($1) AND q.deleted_at IS NULL
         GROUP BY j.course_set_id`,
        [setIds],
      );

    const bySet = new Map(rows.map((row) => [row.course_set_id, +row.count]));
    for (const course of courses) {
      for (const set of course.courseSets ?? []) {
        // Zero rather than undefined: a set with no questions is a fact, and
        // a client should not have to tell that apart from a missing field.
        set.questionCount = bySet.get(set.id) ?? 0;
      }
    }
  }

  async findAll(query: PaginationParams) {
    const {
      page,
      limit,
      search,
      orderBy,
      type,
      organizationId,
      organizationSlug,
    } = query;
    const offset = (page - 1) * limit;
    const order = {
      DESC: 'DESC',
      ASC: 'ASC',
    };
    const courseType = resolveCourseTypeFilter(type);
    const orderByOrder = order[orderBy];
    try {
      const query = this.coursesRepository
        .createQueryBuilder('course')
        .select(CoursesService.LIST_COLUMNS)
        .leftJoin('course.courseSessions', 'courseSessions')
        .leftJoinAndSelect('course.organization', 'organization')
        .leftJoinAndSelect('course.courseSets', 'courseSets')
        .where('course.status = :status', { status: 'active' })
        .andWhere('course.deletedAt IS NULL')
        .andWhere('courseSessions.id IS NULL')
        .andWhere(
          new Brackets((qb) => {
            if (search) {
              qb.andWhere(COURSE_OR_OWNER_MATCHES, { search: `%${search}%` });
            }
            if (courseType) {
              qb.andWhere('course.type = :type', { type: courseType });
            }
            if (organizationId) {
              qb.andWhere('organization.id = :organizationId', {
                organizationId: +organizationId,
              });
            }
            if (organizationSlug) {
              qb.andWhere('organization.slug = :organizationSlug', {
                organizationSlug,
              });
            }
          }),
        )
        .orderBy('course.createdAt', orderByOrder || 'DESC')
        // Courses imported together share a createdAt, so this decides the
        // order within a batch instead of leaving it to the planner.
        .addOrderBy('course.id', 'DESC')
        .skip(page === 9999 ? undefined : offset)
        .take(page === 9999 ? undefined : limit);
      const [items, total] = await query.getManyAndCount();
      await this.attachQuestionCounts(items);
      return {
        items,
        total,
        page,
        limit,
      };
    } catch (error) {
      this.logger.error(`Error getting courses: ${error.message}`);
      throw new BadRequestException('Error getting courses');
    }
  }

  async findAllVideoCourses(query: PaginationParams) {
    const {
      page,
      limit,
      search,
      orderBy,
      type,
      organizationId,
      organizationSlug,
    } = query;
    const offset = (page - 1) * limit;
    const order = {
      DESC: 'DESC',
      ASC: 'ASC',
    };
    const courseType = resolveCourseTypeFilter(type);
    const orderByOrder = order[orderBy];
    try {
      const query = this.coursesRepository
        .createQueryBuilder('course')
        // Before the joins: `select` replaces the column list, so putting it
        // after leftJoinAndSelect would drop the organization columns the
        // course card links to.
        .select(CoursesService.LIST_COLUMNS)
        .innerJoin('course.courseSessions', 'cs') // require at least one session
        .leftJoinAndSelect('course.organization', 'organization')
        .where('course.status = :status', { status: 'active' })
        .andWhere('course.deletedAt IS NULL')
        .andWhere('cs.id IS NOT NULL')
        .andWhere(
          new Brackets((qb) => {
            if (search) {
              qb.andWhere(COURSE_OR_OWNER_MATCHES, { search: `%${search}%` });
            }
            if (courseType) {
              qb.andWhere('course.type = :type', { type: courseType });
            }
            if (organizationId) {
              qb.andWhere('organization.id = :organizationId', {
                organizationId: +organizationId,
              });
            }
            if (organizationSlug) {
              qb.andWhere('organization.slug = :organizationSlug', {
                organizationSlug,
              });
            }
          }),
        )
        .orderBy('course.createdAt', orderByOrder || 'DESC')
        // Courses imported together share a createdAt, so this decides the
        // order within a batch instead of leaving it to the planner.
        .addOrderBy('course.id', 'DESC')
        .skip(page === 9999 ? undefined : offset)
        .take(page === 9999 ? undefined : limit);
      const [items, total] = await query.getManyAndCount();
      return {
        items,
        total,
        page,
        limit,
      };
    } catch (error) {
      this.logger.error(`Error getting courses: ${error.message}`);
      throw new BadRequestException('Error getting courses');
    }
  }

  async getRandomCourses() {
    const limit = 6;
    const page = 1;
    try {
      const randomCourseIds = await this.coursesRepository
        .createQueryBuilder('course')
        .select('course.id')
        .leftJoin('course.courseSessions', 'courseSessions') // join the relation
        .where('course.status = :status', { status: 'active' })
        .andWhere('course.deletedAt IS NULL')
        .andWhere('courseSessions.id IS NULL') // keep only courses with no session yet
        .orderBy('RANDOM()')
        .limit(limit)
        .getRawMany();

      const ids = randomCourseIds.map((row) => row.course_id);

      if (ids.length === 0)
        return {
          items: [],
          total: 0,
          page,
          limit,
        };

      const [items, total] = await this.coursesRepository.findAndCount({
        where: { id: In(ids) },
        relations: this.randomRelations,
        select: this.listSelect,
        order: { createdAt: 'DESC' },
      });
      await this.attachQuestionCounts(items);

      return {
        items,
        total,
        page,
        limit,
      };
    } catch (error) {
      this.logger.error(`Error getting random courses: ${error.message}`);
      throw new BadRequestException('Error getting random courses');
    }
  }

  async getRandomVideoCourses() {
    const limit = 6;
    const page = 1;
    try {
      const randomCourseIdsRaw = await this.coursesRepository
        .createQueryBuilder('course')
        .select('course.id', 'id') // id only
        .innerJoin('course.courseSessions', 'cs') // require at least one session
        .where('course.status = :status', { status: 'active' })
        .andWhere('course.deletedAt IS NULL')
        .groupBy('course.id') // avoids duplicates, in place of DISTINCT
        .orderBy('RANDOM()')
        .limit(limit)
        .getRawMany();

      const ids = randomCourseIdsRaw.map((r) => Number(r.id));
      if (ids.length === 0)
        return {
          items: [],
          total: 0,
          page,
          limit,
        };

      const [items, total] = await this.coursesRepository.findAndCount({
        where: { id: In(ids) },
        order: { createdAt: 'DESC' },
        relations: this.randomVideoRelations,
      });
      items.forEach(toPublicCourse);

      return {
        items,
        total,
        page,
        limit,
      };
    } catch (error) {
      this.logger.error(`Error getting random video courses: ${error.message}`);
      throw new BadRequestException('Error getting random video courses');
    }
  }

  /**
   * Active practice-test courses, most enrolled first. The count only orders
   * the shelf; it is never sent, so the page cannot show it as a claim.
   */
  async getPopularCourses(limit = 10) {
    const rows = await this.coursesRepository
      .createQueryBuilder('course')
      .select('course.id', 'id')
      .leftJoin('course.userCourses', 'uc')
      .leftJoin('course.courseSessions', 'cs')
      .where('course.status = :status', { status: 'active' })
      .andWhere('cs.id IS NULL')
      .groupBy('course.id')
      .orderBy('COUNT(DISTINCT uc.id)', 'DESC')
      .addOrderBy('course.id', 'ASC')
      .limit(limit)
      .getRawMany<{ id: number }>();
    const ids = rows.map((r) => Number(r.id));
    if (!ids.length) return [];

    const items = await this.coursesRepository.find({
      where: { id: In(ids) },
      relations: this.randomRelations,
      select: this.listSelect,
    });
    await this.attachQuestionCounts(items);
    return items.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  }

  /**
   * Ten questions from the first set (lowest order) of a free active course,
   * for the home page try-out. A free course is already open to everyone,
   * so its answers can be public. Picks a random free course with questions
   * each call; null when there is none.
   */
  async getSampleQuestions() {
    const manager = this.coursesRepository.manager;
    const course = await this.coursesRepository
      .createQueryBuilder('course')
      .select(['course.id', 'course.name', 'course.slug'])
      .innerJoin('course.courseSets', 's')
      .innerJoin('s.udemyQuestionBanks', 'q')
      .where('course.status = :status', { status: 'active' })
      .andWhere("course.type <> 'paid'")
      .orderBy('RANDOM()')
      .getOne();
    if (!course) return null;

    const set = await manager
      .getRepository(CourseSet)
      .createQueryBuilder('s')
      .innerJoin('s.udemyQuestionBanks', 'q')
      .where('s.course_id = :id', { id: course.id })
      .orderBy('s.order', 'ASC')
      .addOrderBy('s.id', 'ASC')
      .getOne();
    if (!set) return null;

    const rows = await manager
      .getRepository(UdemyQuestionBank)
      .createQueryBuilder('q')
      .innerJoin(
        'course_set_udemy_question_bank',
        'j',
        'j.udemy_question_bank_id = q.id',
      )
      .where('j.course_set_id = :id', { id: set.id })
      .andWhere("COALESCE(TRIM(q.question), '') <> ''")
      .andWhere("COALESCE(TRIM(q.correct_answer), '') <> ''")
      .orderBy('q.id', 'ASC')
      .limit(10)
      .getMany();

    return {
      course: { id: course.id, name: course.name, slug: course.slug },
      setName: set.name,
      questions: rows,
    };
  }

  async getCourses(page: number, limit: number) {
    try {
      const offset = (page - 1) * limit;

      const [items, total] = await this.coursesRepository.findAndCount({
        relations: this.relations,
        order: {
          createdAt: 'DESC',
        },
        take: limit,
        skip: offset,
      });

      return {
        items,
        total,
        page,
        limit,
      };
    } catch (error) {
      this.logger.error(`Error getting courses: ${error.message}`);
      throw new BadRequestException('Error getting courses');
    }
  }

  async getCourseById(id: number) {
    try {
      const course = await this.coursesRepository.findOne({
        where: { id },
        relations: this.relations,
      });

      if (!course) {
        throw new BadRequestException('Course not found');
      }

      return course;
    } catch (error) {
      this.logger.error(`Error getting course by id: ${error.message}`);
      throw new BadRequestException('Error getting course by id');
    }
  }

  async findOneWithStatus(id: number) {
    let course: Course | null;
    try {
      course = await this.coursesRepository.findOne({
        where: { id, status: 'active' },
        relations: this.relations,
      });
    } catch (error) {
      this.logger.error(`Error getting course by id: ${error.message}`);
      throw new BadRequestException('Error getting course by id');
    }

    // Outside the try: the catch would turn this 404 into a 400.
    if (!course) {
      throw new NotFoundException('Course not found');
    }
    if (course.ownerUserId) {
      const [owner] = await this.dataSource.query(
        `SELECT concat_ws(' ', u.first_name, u.last_name) AS name,
                p.paypal_me_url AS paypal,
                u.email,
                (u.profile_public AND p.user_id IS NOT NULL) AS "profilePublic"
         FROM "user" u
         LEFT JOIN instructor_profile p ON p.user_id = u.id AND p.status = 'approved'
         WHERE u.id = $1 AND u.deleted_at IS NULL`,
        [course.ownerUserId],
      );
      course.creatorName = owner?.name?.trim() || null;
      // Link "Created by" to the instructor page only when it exists.
      course.creatorProfilePublic = Boolean(owner?.profilePublic);
      // Buyers pay PayPal straight to the instructor when they set a link.
      course.creatorPaypalMeUrl = owner?.paypal ?? null;
      // ponytail: emailjs sends from the browser, so the instructor's address
      // ships with the course; only when they take PayPal.me orders.
      // A server-side mailer would keep it private.
      course.creatorEmail = owner?.paypal ? owner.email : null;
    }
    return course;
  }

  async getGroupCategoryName(): Promise<
    { categoryName: string; count: number }[]
  > {
    try {
      const groupCategoryName = await this.coursesRepository
        .createQueryBuilder('course')
        .select('course.categoryName', 'categoryName')
        .addSelect('COUNT(*)', 'count')
        .groupBy('course.categoryName')
        .getRawMany();

      return groupCategoryName;
    } catch (error) {
      this.logger.error(`Error getting group category name: ${error.message}`);
      throw new BadRequestException('Error getting group category name');
    }
  }

  async getGroupOrganizationName(): Promise<
    { organizationName: string; count: number }[]
  > {
    try {
      const groupOrganizationName = await this.coursesRepository
        .createQueryBuilder('course')
        .select('course.organizationName', 'organizationName')
        .addSelect('COUNT(*)', 'count')
        .groupBy('course.organizationName')
        .getRawMany();

      return groupOrganizationName;
    } catch (error) {
      this.logger.error(
        `Error getting group organization name: ${error.message}`,
      );
      throw new BadRequestException('Error getting group organization name');
    }
  }

  async updateCourse(id: number, updateCourse: UpdateCourseDto) {
    const {
      categoryName,
      content,
      courseSets: totalSets,
      description,
      name,
      organizationId,
      price,
      status,
      type,
      udemyQuestionBanks: questionsPerSet,
      thumbnailImageUrl,
    } = updateCourse;
    // Assigned only when the payload mentions them, unlike the fields above.
    // Those overwrite with undefined when omitted, which for an optional exam
    // figure would mean any client that does not know about these two silently
    // clears them. Sending null explicitly is still how you clear one.
    const hasDuration = 'durationMinutes' in updateCourse;
    const hasPassingPercent = 'passingPercent' in updateCourse;
    const course = await this.getCourseById(id);
    // categoryName is optional in general, but on an "auto" course changing it
    // wipes every course set and redistributes questions by the new category.
    // Leaving it empty here would delete the questions with nothing to
    // redistribute, so refuse up front.
    if (course.creationMode === 'auto' && !categoryName?.trim()) {
      throw new BadRequestException(
        'categoryName is required for a course with creationMode = "auto"',
      );
    }
    course.name = name;
    course.description = description;
    course.price = price;
    course.status = status;
    course.type = type;
    course.content = content;
    course.slug = await this.generateSlug(name, course.id);
    course.thumbnailImageUrl = thumbnailImageUrl;
    if (hasDuration) course.durationMinutes = updateCourse.durationMinutes;
    if (hasPassingPercent) course.passingPercent = updateCourse.passingPercent;
    Object.assign(course, landingFields(updateCourse));
    if (updateCourse.subcategory !== undefined)
      course.subcategory = checkedSubcategory(
        categoryName,
        updateCourse.subcategory,
      );
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      // Learner courses have no organization; Number(undefined) is NaN,
      // which Postgres rejects as an id.
      course.organization = organizationId
        ? await queryRunner.manager
            .getRepository(Organization)
            .findOne({ where: { id: Number(organizationId) } })
        : null;
      if (
        course.creationMode === 'auto' &&
        (course.categoryName !== categoryName ||
          course.courseSets.length !== totalSets ||
          course.courseSets[0].udemyQuestionBanks.length !== questionsPerSet)
      ) {
        for (const set of course.courseSets) {
          await queryRunner.manager.query(
            `DELETE FROM course_set_udemy_question_bank WHERE "course_set_id" = $1`,
            [set.id],
          );
          await queryRunner.manager
            .getRepository(CourseSet)
            .createQueryBuilder()
            .softDelete()
            .where('id = :id', { id: set.id })
            .execute();
        }
        const courseSets: CourseSet[] = [];
        for (let i = 0; i < totalSets; i++) {
          const courseSet = new CourseSet();
          courseSet.name = `${course.name} Set ${i + 1}`;
          courseSet.order = i + 1;
          courseSet.course = course;
          courseSets.push(courseSet);
        }
        const courseSetSaved = await queryRunner.manager
          .createQueryBuilder()
          .insert()
          .into(CourseSet)
          .values(courseSets)
          .execute();
        course.courseSets = courseSetSaved.raw;

        await this.distributeQuestions(
          categoryName,
          totalSets,
          // minQuestionsPerSet,
          courseSets,
          queryRunner,
          questionsPerSet,
        );
        this.logger.log('Question distribution finished');
      }
      course.categoryName = categoryName;

      await queryRunner.manager.save(course);
      // Commit the transaction if everything succeeded
      await queryRunner.commitTransaction();

      // Check the final result
      return course;
    } catch (error) {
      // Roll back on error
      await queryRunner.rollbackTransaction();
      this.logger.error(`Failed to update course: ${error.message}`);
      throw error;
    } finally {
      // Release the queryRunner
      await queryRunner.release();
    }
  }

  async deleteCourse(id: number) {
    try {
      const course = await this.getCourseById(id);
      for (const set of course.courseSets) {
        await this.courseSetsService.remove(set.id);
      }
      return this.coursesRepository.softDelete(id);
    } catch (error) {
      this.logger.error(`Error deleting course: ${error.message}`);
      throw new BadRequestException('Error deleting course');
    }
  }

  // Batched insert
  private async batchInsertQuestions(
    relations: Array<{ course_set_id: number; udemy_question_bank_id: number }>,
    queryRunner: QueryRunner,
  ): Promise<void> {
    await queryRunner.manager
      .createQueryBuilder()
      .insert()
      .into('course_set_udemy_question_bank')
      .values(relations)
      .execute();
  }

  private async batchInsertVideoCourse(
    course: Course,
    insertCourse: VideoCourseDto,
  ) {
    course.categoryName =
      insertCourse.categoryName ?? course.categoryName ?? '';
    if (insertCourse.subcategory !== undefined)
      course.subcategory = checkedSubcategory(
        course.categoryName,
        insertCourse.subcategory,
      );
    Object.assign(course, landingFields(insertCourse));
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    const {
      content,
      description,
      name,
      price,
      status,
      type,
      thumbnailImageUrl,
      courseSessions: createCourseSessions,
    } = insertCourse;
    course.name = name;
    course.description = description;
    course.price = price;
    course.status = status;
    course.type = type;
    course.content = content;
    course.slug = await this.generateSlug(name, course.id);
    course.thumbnailImageUrl = thumbnailImageUrl;
    try {
      if (course.courseSessions?.length > 0) {
        for (const session of course.courseSessions) {
          await queryRunner.manager.softDelete(CourseSession, {
            id: session.id,
          });

          for (const content of session.courseContents) {
            await queryRunner.manager.softDelete(CourseContent, {
              id: content.id,
            });
          }
        }
      }

      const courseSessions: CourseSession[] = [];
      for (const [index, sessionData] of createCourseSessions.entries()) {
        const courseSession = new CourseSession();
        courseSession.name = sessionData.name;
        courseSession.description = sessionData.description;
        courseSession.uploadUrl = sessionData.uploadUrl;
        courseSession.order = index + 1;

        const courseContents: CourseContent[] = [];
        for (const [
          indx,
          contentData,
        ] of sessionData.courseContents.entries()) {
          const courseContent = new CourseContent();
          courseContent.name = contentData.name;
          courseContent.description = contentData.description;
          courseContent.uploadUrl = contentData.uploadUrl;
          courseContent.type = contentData.type;
          courseContent.duration = contentData.duration;
          courseContent.isRead = contentData.isRead;
          courseContent.isShown = contentData.isShown;
          courseContent.order = indx + 1;

          const courseContentSaved =
            await queryRunner.manager.save(courseContent);
          courseContents.push(courseContentSaved);
        }
        courseSession.courseContents = courseContents;
        courseSessions.push(courseSession);
      }
      const courseSessionsSaved =
        await queryRunner.manager.save(courseSessions);
      course.courseSessions = courseSessionsSaved;

      await queryRunner.manager.save(course);
      await queryRunner.commitTransaction();
      return course;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      this.logger.error(error);
      this.logger.error(`Failed to transaction video course: ${error.message}`);
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  async createVideoCourse(createCourse: VideoCourseDto, ownerUserId?: number) {
    const courseEntity = new Course();
    courseEntity.ownerUserId = ownerUserId ?? null;
    const course = await this.batchInsertVideoCourse(
      courseEntity,
      createCourse,
    );
    return course;
  }

  async updateVideoCourse(id: number, updateCourse: VideoCourseDto) {
    const courseEntity = await this.getCourseById(id);
    delete updateCourse.id;
    const course = await this.batchInsertVideoCourse(
      courseEntity,
      updateCourse,
    );
    return course;
  }

  /**
   * "Create course" on the instructor side: a hidden course with only a title
   * (and category), filled in afterwards on the manage page. A video course
   * starts with one empty section, as on Udemy, which is also what tells it
   * apart from a practice course everywhere else.
   */
  /** `defaults` replaces the instructor's starting values (admin drafts). */
  async createDraft(
    dto: CreateDraftCourseDto,
    ownerUserId?: number,
    defaults: Partial<CreateCourseDto> = {},
  ) {
    // Looked up first, so a wrong id leaves no half-made course behind.
    const organization = dto.organizationId
      ? await this.findOrganization(dto.organizationId)
      : null;
    const base = {
      name: dto.name.trim(),
      content: '',
      price: 0,
      type: 'free',
      courseSets: 1,
      ...defaults,
      status: 'inactive',
    };
    if (dto.kind === 'practice') {
      return this.createCourse(
        {
          ...base,
          categoryName: dto.categoryName,
          organizationId: organization?.id.toString(),
          creationMode: 'manual',
        } as CreateCourseDto,
        ownerUserId,
      );
    }
    const course = new Course();
    course.ownerUserId = ownerUserId ?? null;
    course.organization = organization;
    course.categoryName = dto.categoryName ?? '';
    return this.batchInsertVideoCourse(course, {
      ...base,
      courseSessions: [{ name: 'Introduction', courseContents: [] }],
    } as unknown as VideoCourseDto);
  }

  private async findOrganization(id: number) {
    const organization = await this.dataSource
      .getRepository(Organization)
      .findOneBy({ id });
    if (!organization) throw new BadRequestException('Organization not found');
    return organization;
  }

  /** Saves only the manage-page fields sent; never status or owner. */
  async updateDetails(id: number, dto: UpdateCourseDetailsDto) {
    const patch: Partial<Course> = {};
    if (dto.organizationId != null)
      patch.organization = await this.findOrganization(dto.organizationId);
    for (const key of DETAIL_KEYS) {
      if (dto[key] !== undefined)
        (patch as Record<string, unknown>)[key] = dto[key];
    }
    Object.assign(patch, landingFields(dto));
    if (patch.name) {
      patch.name = patch.name.trim();
      patch.slug = await this.generateSlug(patch.name, id);
    }
    // A subcategory only means something under its category: check it against
    // the category sent, else the saved one. Changing the category without
    // naming a subcategory clears the old one, which belonged elsewhere.
    if (dto.categoryName !== undefined || dto.subcategory !== undefined) {
      const category =
        dto.categoryName ??
        (await this.coursesRepository.findOneBy({ id }))?.categoryName;
      patch.subcategory = checkedSubcategory(category, dto.subcategory);
    }
    if (Object.keys(patch).length)
      await this.coursesRepository.update(id, patch);
    return this.getCourseById(id);
  }

  /** The course with live question counts, as the publish checklist needs. */
  async getForChecklist(id: number) {
    const course = await this.getCourseById(id);
    await this.attachQuestionCounts([course]);
    return course;
  }

  async setPublished(id: number, published: boolean) {
    const course = await this.coursesRepository.findOneByOrFail({ id });
    await this.coursesRepository.update(id, {
      status: published ? 'active' : 'inactive',
      publishedAt: published
        ? (course.publishedAt ?? new Date())
        : course.publishedAt,
      // Republishing after an admin took it down: the reason is answered, and
      // the admin gets the course back in the review queue.
      ...(published && course.unpublishedReason
        ? { unpublishedReason: null, reviewedAt: null }
        : {}),
    });
  }

  /** Admin takes a course off the public site and tells the instructor why. */
  async adminUnpublish(id: number, reason: string) {
    const result = await this.coursesRepository.update(id, {
      status: 'inactive',
      unpublishedReason: reason.trim(),
    });
    if (!result.affected) throw new NotFoundException('Course not found');
  }

  /**
   * The one ownership check for learner-facing endpoints. 404 rather than 403,
   * so probing ids does not reveal which courses exist.
   */
  async assertOwnedBy(courseId: number, userId: number) {
    const owned = await this.coursesRepository.exists({
      where: { id: courseId, ownerUserId: userId },
    });
    if (!owned) throw new NotFoundException('Course not found');
  }

  /** Same check, for a course set: owned through its course. */
  /** Returns the id of the course the set belongs to. */
  async assertSetOwnedBy(courseSetId: number, userId: number) {
    const course = await this.coursesRepository.findOne({
      select: { id: true },
      where: { ownerUserId: userId, courseSets: { id: courseSetId } },
    });
    if (!course) throw new NotFoundException('Course set not found');
    return course.id;
  }

  /**
   * Learner courses changed since an admin last looked at them, oldest change
   * first. Each comes with its creator's name and email, which the course row
   * itself never carries.
   */
  async findReviewQueue() {
    const courses = await this.coursesRepository.find({
      where: { ownerUserId: Not(IsNull()), reviewedAt: IsNull() },
      // Sessions tell a video course from a practice one.
      relations: ['courseSessions'],
      order: { updatedAt: 'ASC' },
    });
    const ownerIds = [...new Set(courses.map((c) => c.ownerUserId))];
    const owners: { id: number; email: string; name: string }[] =
      ownerIds.length
        ? await this.dataSource.query(
            `SELECT id, email, concat_ws(' ', first_name, last_name) AS name
             FROM "user" WHERE id = ANY($1)`,
            [ownerIds],
          )
        : [];
    const byId = new Map(owners.map((o) => [o.id, o]));
    return courses.map((course) => ({
      ...course,
      owner: byId.get(course.ownerUserId) ?? null,
    }));
  }

  async markReviewed(courseId: number) {
    const result = await this.coursesRepository.update(
      { id: courseId, ownerUserId: Not(IsNull()) },
      { reviewedAt: new Date() },
    );
    if (!result.affected) {
      throw new NotFoundException('Learner course not found');
    }
  }

  /** A learner edit: the admin has to look at the course again. */
  async markUnreviewed(courseId: number) {
    await this.coursesRepository.update(courseId, { reviewedAt: null });
  }

  /** An instructor's public page: their courses on sale, list-shaped. */
  async findActiveByOwner(userId: number) {
    const items = await this.coursesRepository.find({
      relations: this.listRelations,
      select: this.listSelect,
      where: { ownerUserId: userId, status: 'active' },
      order: { createdAt: 'DESC' },
    });
    await this.attachQuestionCounts(items);
    return items;
  }

  /** With per-set question counts, so the list can flag empty tests. */
  async findAllByOwner(userId: number) {
    const courses = await this.coursesRepository.find({
      where: { ownerUserId: userId },
      relations: ['courseSessions.courseContents', 'courseSets'],
      order: { createdAt: 'DESC' },
    });
    await this.attachQuestionCounts(courses);
    return courses;
  }

  async updateManyStatus(ids: string[], status: string) {
    try {
      const courses = await this.coursesRepository.find({
        where: { id: In(ids.map((id) => Number(id))) },
      });
      return this.coursesRepository.update(
        courses.map((course) => course.id),
        // An admin putting a course back up withdraws their reason too.
        status === 'active' ? { status, unpublishedReason: null } : { status },
      );
    } catch (error) {
      this.logger.error(`Error updating many status: ${error.message}`);
      throw new BadRequestException('Error updating many status');
    }
  }
}
