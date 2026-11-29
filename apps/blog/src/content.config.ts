import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const notes = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/notes' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    pubDate: z.coerce.date(),
    updatedDate: z.coerce.date().optional(),
    category: z.enum(['architecture', 'robotics', 'graphics', 'essay']).default('architecture'),
    tags: z.array(z.string()).default([]),
    series: z.string().optional(),
    draft: z.boolean().default(false),
    readingMinutes: z.number().int().positive().optional(),
  }),
});

const works = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/works' }),
  schema: z.object({
    name: z.string(),
    tagline: z.string(),
    description: z.string(),
    year: z.number().int(),
    createdAt: z.string().optional(),
    status: z.enum(['active', 'experimental', 'archived']).default('active'),
    repo: z.url().optional(),
    homepage: z.url().optional(),
    stack: z.array(z.string()).default([]),
    languages: z
      .array(
        z.object({
          name: z.string(),
          bytes: z.number().positive(),
        }),
      )
      .optional(),
    commits: z.number().int().nonnegative().default(120),
    stars: z.number().int().nonnegative().default(0),
    featured: z.boolean().default(false),
    toolbarAppId: z.string().optional(),
  }),
});

const setup = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/setup' }),
  schema: z.object({
    bayNo: z.number().int().min(1).max(9),
    code: z.string(),
    title: z.string(),
    eyebrow: z.string(),
    lede: z.string(),
    scale: z.string().default('SCALE NTS'),
    schematic: z.enum(['laptop', 'quadruped', 'arm', 'workstation']),
    specs: z.array(
      z.object({
        partNo: z.string(),
        name: z.string(),
        spec: z.string(),
        region: z.string(),
      }),
    ),
  }),
});

export const collections = { notes, works, setup };
