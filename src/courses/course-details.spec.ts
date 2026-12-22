import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CoursesService } from './courses.service';
import {
  CreateDraftCourseDto,
  UpdateCourseDetailsDto,
} from './dto/course-details.dto';
import { UpdateCourseDto } from './dto/update-course.dto';

describe('CoursesService.updateDetails', () => {
  it('saves only manage-page fields and trims lists', async () => {
    const update = jest.fn(async () => undefined);
    const service = Object.create(CoursesService.prototype) as CoursesService;
    Object.assign(service, {
      coursesRepository: { update },
      getCourseById: jest.fn(async () => ({})),
      generateSlug: jest.fn(async () => 'new-name'),
    });
    await service.updateDetails(3, {
      name: ' New name ',
      objectives: [' one ', '', 'two'],
      status: 'active',
      ownerUserId: 99,
    } as never);
    expect(update).toHaveBeenCalledWith(3, {
      name: 'New name',
      slug: 'new-name',
      objectives: ['one', 'two'],
    });
  });
});

describe('CoursesService.updateDetails subcategory', () => {
  const setup = (saved?: string) => {
    const update = jest.fn(async () => undefined);
    const service = Object.create(CoursesService.prototype) as CoursesService;
    Object.assign(service, {
      coursesRepository: {
        update,
        findOneBy: jest.fn(async () => ({ categoryName: saved })),
      },
      getCourseById: jest.fn(async () => ({})),
    });
    return { service, update };
  };

  it('takes a subcategory of the category sent or saved', async () => {
    const a = setup();
    await a.service.updateDetails(1, {
      categoryName: 'IT & Software',
      subcategory: 'IT Certifications',
    });
    expect(a.update).toHaveBeenCalledWith(1, {
      categoryName: 'IT & Software',
      subcategory: 'IT Certifications',
    });

    const b = setup('Music');
    await b.service.updateDetails(1, { subcategory: 'Vocal' });
    expect(b.update).toHaveBeenCalledWith(1, { subcategory: 'Vocal' });
  });

  it('refuses one from another category, and clears it on a category change', async () => {
    const a = setup('Music');
    await expect(
      a.service.updateDetails(1, { subcategory: 'IT Certifications' }),
    ).rejects.toThrow('subcategory does not belong to the category');
    expect(a.update).not.toHaveBeenCalled();

    const b = setup('Music');
    await b.service.updateDetails(1, { categoryName: 'Design' });
    expect(b.update).toHaveBeenCalledWith(1, {
      categoryName: 'Design',
      subcategory: null,
    });
  });
});

describe('course category', () => {
  const errors = (cls: new () => object, body: object) =>
    validateSync(plainToInstance(cls, body)).map((e) => e.property);

  it('only takes one of the Udemy categories', () => {
    expect(
      errors(CreateDraftCourseDto, {
        kind: 'practice',
        name: 'x',
        categoryName: 'IT & Software',
      }),
    ).toEqual([]);
    expect(
      errors(CreateDraftCourseDto, {
        kind: 'practice',
        name: 'x',
        categoryName: 'Hacking',
      }),
    ).toEqual(['categoryName']);
    expect(errors(UpdateCourseDetailsDto, { categoryName: 'AWS' })).toEqual([
      'categoryName',
    ]);
    expect(errors(UpdateCourseDetailsDto, {})).toEqual([]);
  });
});

describe('CoursesService publish after an admin unpublish', () => {
  const setup = (saved: object) => {
    const update = jest.fn(async () => ({ affected: 1 }));
    const service = Object.create(CoursesService.prototype) as CoursesService;
    Object.assign(service, {
      coursesRepository: {
        update,
        findOneByOrFail: jest.fn(async () => saved),
      },
    });
    return { service, update };
  };

  it('admin unpublish stores the reason', async () => {
    const { service, update } = setup({});
    await service.adminUnpublish(4, '  Misleading title ');
    expect(update).toHaveBeenCalledWith(4, {
      status: 'inactive',
      unpublishedReason: 'Misleading title',
    });
  });

  it('republishing clears the reason and re-queues the course for review', async () => {
    const { service, update } = setup({
      publishedAt: null,
      unpublishedReason: 'Misleading title',
    });
    await service.setPublished(4, true);
    expect(update).toHaveBeenCalledWith(4, {
      status: 'active',
      publishedAt: expect.any(Date),
      unpublishedReason: null,
      reviewedAt: null,
    });
  });
});

describe('admin course landing fields', () => {
  const errors = (dto: object) =>
    validateSync(plainToInstance(UpdateCourseDto, dto)).map((e) => e.property);

  it('accepts them and enforces the instructor limits', () => {
    expect(
      errors({ subtitle: 'a', objectives: ['b'], requirements: [] }),
    ).toEqual([]);
    expect(
      errors({
        subtitle: 'x'.repeat(121),
        objectives: Array(11).fill('a'),
        targetAudience: ['x'.repeat(161)],
      }).sort(),
    ).toEqual(['objectives', 'subtitle', 'targetAudience']);
  });

  it('refuses a subcategory of another category on both course kinds', async () => {
    const service = Object.create(CoursesService.prototype) as CoursesService;
    Object.assign(service, {
      getCourseById: jest.fn(async () => ({})),
      generateSlug: jest.fn(async () => 'slug'),
    });
    const dto = {
      name: 'x',
      categoryName: 'IT & Software',
      subcategory: 'Accounting & Bookkeeping',
    } as never;
    await expect(service.updateCourse(3, dto)).rejects.toThrow('subcategory');
    await expect(service.updateVideoCourse(3, dto)).rejects.toThrow(
      'subcategory',
    );
  });

  it('saves the ones sent and keeps the ones left out', async () => {
    const course = { creationMode: 'manual', requirements: ['kept'] };
    const save = jest.fn();
    const service = Object.create(CoursesService.prototype) as CoursesService;
    Object.assign(service, {
      getCourseById: jest.fn(async () => course),
      generateSlug: jest.fn(async () => 'slug'),
      dataSource: {
        createQueryRunner: () => ({
          connect: jest.fn(),
          startTransaction: jest.fn(),
          commitTransaction: jest.fn(),
          rollbackTransaction: jest.fn(),
          release: jest.fn(),
          manager: { save },
        }),
      },
    });
    await service.updateCourse(3, {
      name: 'PL-300',
      objectives: [' one ', ''],
    } as never);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ objectives: ['one'], requirements: ['kept'] }),
    );
  });
});

describe('CoursesService organization', () => {
  const make = (found: unknown) => {
    const service = Object.create(CoursesService.prototype) as CoursesService;
    const update = jest.fn();
    Object.assign(service, {
      dataSource: { getRepository: () => ({ findOneBy: async () => found }) },
      coursesRepository: { update },
      getCourseById: jest.fn(async () => ({})),
      createCourse: jest.fn(async (dto) => dto),
    });
    return { service, update };
  };

  it('saves the one picked and refuses an unknown one', async () => {
    const ok = make({ id: 6 });
    await ok.service.updateDetails(3, { organizationId: 6 });
    expect(ok.update).toHaveBeenCalledWith(3, { organization: { id: 6 } });

    const bad = make(null);
    await expect(
      bad.service.updateDetails(3, { organizationId: 99 }),
    ).rejects.toThrow('Organization not found');
    await expect(
      bad.service.createDraft({
        kind: 'practice',
        name: 'x',
        organizationId: 99,
      }),
    ).rejects.toThrow('Organization not found');
  });

  it('starts an admin draft from the admin defaults, always hidden', async () => {
    const { service } = make({ id: 6 });
    await expect(
      service.createDraft(
        { kind: 'practice', name: ' x ', organizationId: 6 },
        undefined,
        { price: 5, type: 'paid', courseSets: 6 },
      ),
    ).resolves.toMatchObject({
      name: 'x',
      price: 5,
      courseSets: 6,
      status: 'inactive',
      organizationId: '6',
    });
  });
});
