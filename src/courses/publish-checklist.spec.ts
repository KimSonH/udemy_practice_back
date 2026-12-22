import { Course } from './entities/courses.entity';
import { publishChecklist } from './publish-checklist';

const ready = (over: Partial<Course> = {}) =>
  ({
    name: 'AWS SAA practice tests',
    subtitle: 'Six full exams',
    content: `<p>${'x'.repeat(200)}</p>`,
    language: 'English',
    level: 'intermediate',
    organization: { id: 1 },
    categoryName: 'IT & Software',
    subcategory: 'IT Certifications',
    thumbnailImageUrl: 'a.png',
    objectives: ['a', 'b', 'c', 'd'],
    requirements: ['basic IT'],
    targetAudience: ['exam takers'],
    type: 'paid',
    price: 9.9,
    courseSets: [{ questionCount: 65 }],
    courseSessions: [],
    ...over,
  }) as unknown as Course;

const missing = (c: Course) =>
  publishChecklist(c)
    .filter((i) => !i.done)
    .map((i) => i.key);

describe('publishChecklist', () => {
  it('passes a complete practice course', () => {
    expect(missing(ready())).toEqual([]);
  });

  it('flags what Udemy would flag', () => {
    expect(
      missing(
        ready({
          objectives: ['a', 'b', ' ', 'c'],
          content: '<p>too short</p>',
          thumbnailImageUrl: null,
          type: 'paid',
          price: 0,
          courseSets: [{ questionCount: 65 }, { questionCount: 2 }],
        } as Partial<Course>),
      ),
    ).toEqual(['objectives', 'tests', 'description', 'image', 'price']);
  });

  it('asks a video course for lectures, not tests', () => {
    const c = ready({
      courseSets: [],
      courseSessions: [{ courseContents: [] }],
    } as Partial<Course>);
    expect(missing(c)).toEqual(['lectures']);
  });
});
