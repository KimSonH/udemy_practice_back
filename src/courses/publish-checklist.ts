import { Course } from './entities/courses.entity';

/** Same minimums Udemy shows in its course checklist, scaled to this site. */
export const MIN_OBJECTIVES = 4;
export const MIN_DESCRIPTION_CHARS = 200;
export const MIN_QUESTIONS_PER_TEST = 5;

export type ChecklistSection = 'goals' | 'content' | 'landing' | 'pricing';
export type ChecklistItem = {
  key: string;
  section: ChecklistSection;
  done: boolean;
};

const filled = (list?: string[] | null) =>
  (list ?? []).filter((s) => s.trim()).length;
const text = (html?: string | null) =>
  (html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * What a course needs before it can go public. `course` must carry its
 * courseSets with questionCount, and courseSessions with courseContents.
 */
export function publishChecklist(course: Course): ChecklistItem[] {
  const isVideo =
    (course.courseSessions ?? []).length > 0 || isVideoDraft(course);
  const sets = course.courseSets ?? [];
  const lessons = (course.courseSessions ?? []).flatMap(
    (s) => s.courseContents ?? [],
  );
  const item = (key: string, section: ChecklistSection, done: boolean) => ({
    key,
    section,
    done,
  });
  return [
    item('objectives', 'goals', filled(course.objectives) >= MIN_OBJECTIVES),
    item('requirements', 'goals', filled(course.requirements) >= 1),
    item('targetAudience', 'goals', filled(course.targetAudience) >= 1),
    isVideo
      ? item('lectures', 'content', lessons.length >= 1)
      : item(
          'tests',
          'content',
          sets.length > 0 &&
            sets.every((s) => (s.questionCount ?? 0) >= MIN_QUESTIONS_PER_TEST),
        ),
    item('title', 'landing', !!course.name?.trim()),
    item('subtitle', 'landing', !!course.subtitle?.trim()),
    item(
      'description',
      'landing',
      text(course.content).length >= MIN_DESCRIPTION_CHARS,
    ),
    item('language', 'landing', !!course.language),
    item('level', 'landing', !!course.level),
    item('organization', 'landing', !!course.organization),
    item('category', 'landing', !!course.categoryName?.trim()),
    item('subcategory', 'landing', !!course.subcategory),
    item('image', 'landing', !!course.thumbnailImageUrl),
    item(
      'price',
      'pricing',
      course.type === 'free' || (course.type === 'paid' && +course.price > 0),
    ),
  ];
}

/**
 * A video course with no sections yet still has no course sets: practice
 * courses are always created with at least one.
 */
function isVideoDraft(course: Course) {
  return (course.courseSets ?? []).length === 0;
}
