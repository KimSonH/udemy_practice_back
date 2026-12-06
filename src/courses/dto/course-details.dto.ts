import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MAX_DURATION_MINUTES } from './create-course.dto';

export const COURSE_KINDS = ['practice', 'video'] as const;
export const COURSE_LEVELS = ['beginner', 'intermediate', 'expert', 'all'];
export const COURSE_TYPES = ['free', 'paid'];
/**
 * Udemy's categories and their subcategories, stored by English name (the
 * catalog groups and shows courses by this text). Keep in step with the
 * front's COURSE_CATEGORIES in src/schema/my-course.ts. Older courses may hold
 * free text; they keep it until the instructor picks one.
 */
export const COURSE_SUBCATEGORIES: Record<string, string[]> = {
  Development: [
    'Web Development',
    'Data Science',
    'Mobile Development',
    'Programming Languages',
    'Game Development',
    'Database Design & Development',
    'Software Testing',
    'Software Engineering',
    'Software Development Tools',
    'No-Code Development',
  ],
  Business: [
    'Entrepreneurship',
    'Communication',
    'Management',
    'Sales',
    'Business Strategy',
    'Operations',
    'Project Management',
    'Business Law',
    'Business Analytics & Intelligence',
    'Human Resources',
    'Industry',
    'E-Commerce',
    'Media',
    'Real Estate',
    'Other Business',
  ],
  'Finance & Accounting': [
    'Accounting & Bookkeeping',
    'Compliance',
    'Cryptocurrency & Blockchain',
    'Economics',
    'Finance',
    'Finance Cert & Exam Prep',
    'Financial Modeling & Analysis',
    'Investing & Trading',
    'Money Management Tools',
    'Taxes',
    'Other Finance & Accounting',
  ],
  'IT & Software': [
    'IT Certifications',
    'Network & Security',
    'Hardware',
    'Operating Systems & Servers',
    'Other IT & Software',
  ],
  'Office Productivity': [
    'Microsoft',
    'Apple',
    'Google',
    'SAP',
    'Oracle',
    'Other Office Productivity',
  ],
  'Personal Development': [
    'Personal Transformation',
    'Personal Productivity',
    'Leadership',
    'Career Development',
    'Parenting & Relationships',
    'Happiness',
    'Esoteric Practices',
    'Religion & Spirituality',
    'Personal Brand Building',
    'Creativity',
    'Influence',
    'Self Esteem & Confidence',
    'Stress Management',
    'Memory & Study Skills',
    'Motivation',
    'Other Personal Development',
  ],
  Design: [
    'Web Design',
    'Graphic Design & Illustration',
    'Design Tools',
    'User Experience Design',
    'Game Design',
    '3D & Animation',
    'Fashion Design',
    'Architectural Design',
    'Interior Design',
    'Other Design',
  ],
  Marketing: [
    'Digital Marketing',
    'Search Engine Optimization',
    'Social Media Marketing',
    'Branding',
    'Marketing Fundamentals',
    'Marketing Analytics & Automation',
    'Public Relations',
    'Paid Advertising',
    'Video & Mobile Marketing',
    'Content Marketing',
    'Growth Hacking',
    'Affiliate Marketing',
    'Product Marketing',
    'Other Marketing',
  ],
  Lifestyle: [
    'Arts & Crafts',
    'Beauty & Makeup',
    'Esoteric Practices',
    'Food & Beverage',
    'Gaming',
    'Home Improvement & Gardening',
    'Pet Care & Training',
    'Travel',
    'Other Lifestyle',
  ],
  'Photography & Video': [
    'Digital Photography',
    'Photography',
    'Portrait Photography',
    'Photography Tools',
    'Commercial Photography',
    'Video Design',
    'Other Photography & Video',
  ],
  'Health & Fitness': [
    'Fitness',
    'General Health',
    'Sports',
    'Nutrition & Diet',
    'Yoga',
    'Mental Health',
    'Martial Arts & Self Defense',
    'Safety & First Aid',
    'Dance',
    'Meditation',
    'Other Health & Fitness',
  ],
  Music: [
    'Instruments',
    'Music Production',
    'Music Fundamentals',
    'Vocal',
    'Music Techniques',
    'Music Software',
    'Other Music',
  ],
  'Teaching & Academics': [
    'Engineering',
    'Humanities',
    'Math',
    'Science',
    'Online Education',
    'Social Science',
    'Language Learning',
    'Teacher Training',
    'Test Prep',
    'Other Teaching & Academics',
  ],
};
export const COURSE_CATEGORIES = Object.keys(COURSE_SUBCATEGORIES);

/** Step 1-3 of "Create course": a hidden course the manage page fills in. */
export class CreateDraftCourseDto {
  @ApiProperty({ enum: COURSE_KINDS })
  @IsIn(COURSE_KINDS)
  kind: (typeof COURSE_KINDS)[number];

  @ApiProperty({ maxLength: 60 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  name: string;

  @ApiPropertyOptional({ enum: COURSE_CATEGORIES })
  @IsOptional()
  @IsIn(COURSE_CATEGORIES)
  categoryName?: string;
}

/**
 * One manage-page section at a time: every field is optional and only the
 * ones sent are saved. Status is not here: publishing has its own endpoint.
 */
export class UpdateCourseDetailsDto {
  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  name?: string;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  subtitle?: string;

  @ApiPropertyOptional({ description: 'Course description (HTML)' })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  content?: string;

  @ApiPropertyOptional({ maxLength: 40 })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  language?: string;

  @ApiPropertyOptional({ enum: COURSE_LEVELS })
  @IsOptional()
  @IsIn(COURSE_LEVELS)
  level?: string;

  @ApiPropertyOptional({ enum: COURSE_CATEGORIES })
  @IsOptional()
  @IsIn(COURSE_CATEGORIES)
  categoryName?: string;

  /**
   * Must belong to the category (the one sent, else the saved one); checked in
   * the service. Null clears it; sending a category without it clears it too.
   */
  @ApiPropertyOptional({ maxLength: 100, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  subcategory?: string | null;

  @ApiPropertyOptional({ description: 'File name from upload-thumbnail' })
  @IsOptional()
  @IsString()
  thumbnailImageUrl?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(160, { each: true })
  objectives?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(160, { each: true })
  requirements?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(160, { each: true })
  targetAudience?: string[];

  @ApiPropertyOptional({ enum: COURSE_TYPES })
  @IsOptional()
  @IsIn(COURSE_TYPES)
  type?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10000)
  price?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_DURATION_MINUTES)
  durationMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  passingPercent?: number;
}
