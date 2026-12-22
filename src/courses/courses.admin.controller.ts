import {
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
  Body,
  Put,
  Delete,
  BadRequestException,
  UseInterceptors,
  UploadedFile,
  ParseIntPipe,
  Patch,
} from '@nestjs/common';
import { CoursesService } from './courses.service';
import { AdminCourseQuery } from './dto/admin-course-query.dto';
import JwtAdminAuthenticationGuard from 'src/authentication/guard/jwt-admin-authentication.guard';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiQuery,
  ApiParam,
  ApiConsumes,
  ApiBody,
  getSchemaPath,
} from '@nestjs/swagger';
import { CreateCourseDto } from './dto/create-course.dto';
import { UpdateCourseDto } from './dto/update-course.dto';
import LocalFilesInterceptor from 'src/interceptors/localFiles.interceptor';
import { Course } from './entities/courses.entity';
import { VideoCourseDto } from './dto/create-video-course.dto';
import { GumroadService, lessonUrls } from 'src/gumroad/gumroad.service';
import { UnpublishCourseDto, UpdateStatusDto } from './dto/update-status.dto';
import { CourseSetsService } from 'src/course-sets/course-sets.service';
import { CreateCourseSetForCourseDto } from 'src/course-sets/dto/create-course-set-for-course.dto';
import { CourseSet } from 'src/course-sets/entities/course-set.entity';
import { CurriculumDto } from './dto/my-course.dto';
import {
  CreateDraftCourseDto,
  UpdateCourseDetailsDto,
} from './dto/course-details.dto';
import { publishChecklist } from './publish-checklist';

/** What a course made in the admin starts with. */
const ADMIN_DRAFT_DEFAULTS = {
  practice: {
    price: 5,
    type: 'paid',
    courseSets: 6,
    durationMinutes: 360,
    passingPercent: 70,
  },
  // Free until priced, as on the instructor's side.
  video: {},
};

@ApiTags('Admin Courses')
@ApiBearerAuth()
@Controller('admin/courses')
@UseGuards(JwtAdminAuthenticationGuard)
export class CoursesAdminController {
  constructor(
    private readonly coursesService: CoursesService,
    private readonly courseSetsService: CourseSetsService,
    private readonly gumroadService: GumroadService,
  ) {}

  @ApiOperation({
    summary: 'Create an empty course set for a course',
  })
  @ApiResponse({
    status: 201,
    description: 'Course set created',
    type: CourseSet,
  })
  @ApiParam({ name: 'courseId', type: 'number' })
  @ApiBody({ type: CreateCourseSetForCourseDto })
  @Post(':courseId/course-sets')
  createCourseSet(
    @Param('courseId') courseId: string,
    @Body() dto: CreateCourseSetForCourseDto,
  ) {
    return this.courseSetsService.createForCourse(+courseId, dto);
  }

  @ApiOperation({ summary: 'Create a new course' })
  @ApiResponse({
    status: 201,
    description: 'Course successfully created',
    type: Course,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiBody({ type: CreateCourseDto })
  @Post()
  createCourse(@Body() course: CreateCourseDto) {
    return this.coursesService.createCourse(course);
  }

  @ApiOperation({ summary: 'Create a new video course' })
  @ApiResponse({
    status: 201,
    description: 'Video Course successfully created',
    type: Course,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiBody({ type: VideoCourseDto })
  @Post('video')
  async createVideoCourse(@Body() course: VideoCourseDto) {
    await this.gumroadService.assertNotRetired(lessonUrls(course));
    return this.coursesService.createVideoCourse(course);
  }

  @ApiOperation({ summary: 'Create a hidden course from its first details' })
  @Post('draft')
  createDraft(@Body() dto: CreateDraftCourseDto) {
    return this.coursesService.createDraft(
      dto,
      undefined,
      ADMIN_DRAFT_DEFAULTS[dto.kind],
    );
  }

  @ApiOperation({ summary: 'Save one section of the manage page' })
  @Patch(':id/details')
  updateDetails(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCourseDetailsDto,
  ) {
    return this.coursesService.updateDetails(id, dto);
  }

  @ApiOperation({ summary: 'Save the sections and lectures of a video course' })
  @Put(':id/curriculum')
  async updateCurriculum(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CurriculumDto,
  ) {
    const current = await this.coursesService.getCourseById(id);
    if (!current.courseSessions?.length) {
      throw new BadRequestException('This is not a video course');
    }
    const data = {
      name: current.name,
      description: current.description,
      content: current.content ?? '',
      price: current.price,
      type: current.type,
      status: current.status,
      thumbnailImageUrl: current.thumbnailImageUrl,
      courseSessions: dto.courseSessions,
    } as VideoCourseDto;
    await this.gumroadService.assertNotRetired(lessonUrls(data));
    return this.coursesService.updateVideoCourse(id, data);
  }

  @ApiOperation({ summary: 'What the course still lacks; advice for an admin' })
  @Get(':id/checklist')
  async checklist(@Param('id', ParseIntPipe) id: number) {
    return publishChecklist(await this.coursesService.getForChecklist(id));
  }

  @ApiOperation({
    summary:
      'Upload a thumbnail not yet tied to a course, for the Create form where no id exists yet',
  })
  @ApiResponse({
    status: 201,
    description: 'Returns the filename and the static path of the image',
  })
  @ApiResponse({ status: 400, description: 'Invalid image' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  @Post('upload-thumbnail')
  @UseInterceptors(
    LocalFilesInterceptor({
      fieldName: 'file',
      path: '/courses',
      fileFilter: (request, file, callback) => {
        if (!file.mimetype.includes('image')) {
          return callback(
            new BadRequestException('Provide a valid image'),
            false,
          );
        }
        callback(null, true);
      },
      limits: {
        fileSize: Math.pow(1024, 5),
      },
    }),
  )
  uploadThumbnailFile(@UploadedFile() file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('Provide a valid image');
    }
    // main.ts serves the uploads directory under the '/uploads' prefix. Return a
    // relative path and let the client join it with its own API base, so the
    // backend does not depend on a particular proxy or host.
    return {
      filename: file.filename,
      path: `/uploads/courses/${file.filename}`,
    };
  }

  @ApiOperation({ summary: 'Upload course thumbnail' })
  @ApiResponse({ status: 200, description: 'Thumbnail successfully uploaded' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 400, description: 'Invalid image' })
  @ApiParam({ name: 'id', type: 'number' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  @Post('upload-thumbnail/:id')
  @UseInterceptors(
    LocalFilesInterceptor({
      fieldName: 'file',
      path: '/courses',
      fileFilter: (request, file, callback) => {
        if (!file.mimetype.includes('image')) {
          return callback(
            new BadRequestException('Provide a valid image'),
            false,
          );
        }
        callback(null, true);
      },
      limits: {
        fileSize: Math.pow(1024, 5),
      },
    }),
  )
  uploadThumbnail(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.coursesService.uploadThumbnail(+id, file.filename);
  }

  @ApiOperation({ summary: 'Get all courses' })
  @ApiResponse({
    status: 200,
    description: 'Returns paginated courses',
    schema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: { type: 'string', $ref: getSchemaPath(Course) },
        },
        total: { type: 'number' },
        page: { type: 'number' },
        limit: { type: 'number' },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiQuery({ name: 'page', required: false, type: 'number' })
  @ApiQuery({ name: 'limit', required: false, type: 'number' })
  @Get()
  getCourses(@Query() query: AdminCourseQuery) {
    return this.coursesService.findAllByAdmin(query);
  }

  // Before GET ':id', or Express hands "review-queue" to it as an id.
  @ApiOperation({
    summary:
      'Learner courses changed since an admin last reviewed them. They are already public.',
  })
  @Get('review-queue')
  getReviewQueue() {
    return this.coursesService.findReviewQueue();
  }

  @ApiOperation({ summary: 'Mark a learner course as reviewed' })
  @ApiResponse({ status: 404, description: 'Not a learner course' })
  @Put(':id/reviewed')
  markReviewed(@Param('id', ParseIntPipe) id: number) {
    return this.coursesService.markReviewed(id);
  }

  @ApiOperation({
    summary: 'Unpublish a course; the instructor sees the reason',
  })
  @ApiResponse({ status: 404, description: 'Course not found' })
  @Put(':id/unpublish')
  unpublish(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UnpublishCourseDto,
  ) {
    return this.coursesService.adminUnpublish(id, body.reason);
  }

  @ApiOperation({ summary: 'Get course by ID' })
  @ApiResponse({ status: 200, description: 'Returns the course', type: Course })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  @ApiParam({ name: 'id', type: 'number' })
  @Get(':id')
  getCourseById(@Param('id') id: number) {
    return this.coursesService.getCourseById(id);
  }

  @ApiOperation({ summary: 'Update status of course' })
  @ApiResponse({
    status: 200,
    description: 'Status of course successfully updated',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  @ApiBody({ type: UpdateStatusDto })
  @Put('status')
  updateStatus(@Body() body: UpdateStatusDto) {
    return this.coursesService.updateManyStatus(body.ids, body.status);
  }

  @ApiOperation({ summary: 'Update course' })
  @ApiResponse({
    status: 200,
    description: 'Course successfully updated',
    type: Course,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  @ApiParam({ name: 'id', type: 'number' })
  @ApiBody({ type: UpdateCourseDto })
  @Put('/:id')
  updateCourse(@Param('id') id: number, @Body() course: UpdateCourseDto) {
    return this.coursesService.updateCourse(id, course);
  }

  @ApiOperation({ summary: 'Update video course' })
  @ApiResponse({
    status: 200,
    description: 'Video course successfully updated',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Video course not found' })
  @ApiParam({ name: 'id', type: 'number' })
  @ApiBody({ type: VideoCourseDto })
  @Put('video/:id')
  async updateVideoCourse(
    @Param('id') id: number,
    @Body() course: VideoCourseDto,
  ) {
    await this.gumroadService.assertNotRetired(lessonUrls(course));
    return this.coursesService.updateVideoCourse(id, course);
  }

  @ApiOperation({ summary: 'Delete course' })
  @ApiResponse({ status: 200, description: 'Course successfully deleted' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  @ApiParam({ name: 'id', type: 'number' })
  @Delete(':id')
  deleteCourse(@Param('id') id: number) {
    return this.coursesService.deleteCourse(id);
  }
}
