// Content collections over the JSON files in src/data and the registry in web/hub.json.
// The files are made by the scripts in web/scripts (see its README); nothing here is written by hand.
//
//   scenes     scenes.json      407 scenes, each with a state: ready, in-production-cover, in-production-slate
//   filmSets   film-sets.json   the ten finished film sets
//   models     models.json      the model library
//   works      ../hub.json      the linked works
//
// A still's files are at `${PUBLIC_MEDIA_BASE}/${media}-${w}.webp` for each w in its `sizes`.
import { defineCollection } from 'astro:content';
import { file } from 'astro/loaders';
import { z } from 'astro/zod';

const size = z.object({ w: z.number().int().positive(), h: z.number().int().positive(), bytes: z.number().int().positive() });

// A picture with its resized files. `sizes` is missing until resize-stills.mjs has made them.
const picture = {
  media: z.string().regex(/^(stills|sets-stills|model-thumbs)\/[A-Za-z0-9_.\/-]+$/),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  sizes: z.array(size).optional(),
};

const still = z.object({
  camera: z.string(),
  label: z.string(),
  ...picture,
  url: z.string().startsWith('https://').optional(),
  path: z.string().optional(),
});

const deliveredFile = z.object({ url: z.string().startsWith('https://'), bytes: z.number().int().positive() });

const scenes = defineCollection({
  loader: file('src/data/scenes.json', { parser: (text) => JSON.parse(text).scenes }),
  schema: z.object({
    id: z.string(),
    key: z.string().regex(/^(esc|lot|wdi|itn)--[a-z0-9_.-]+$/),
    slug: z.string().regex(/^[a-z0-9_.-]+$/),
    project: z.enum(['esc', 'lot', 'wdi', 'itn']),
    project_name: z.string(),
    family: z.string(),
    scene: z.string(),
    tier: z.number().int().min(0).max(3),
    title: z.string().min(1),
    // A small line under the title.
    sub: z.string().min(1).optional(),
    titled: z.enum(['inventory', 'name']),
    setting: z.enum(['interior', 'exterior', 'cave']).optional(),
    number: z.string().regex(/^(ESC|LOT|WDI|ITN) \d{3}$/),
    n: z.number().int().positive(),
    status: z.enum(['ready', 'needs work']),
    state: z.enum(['ready', 'in-production-cover', 'in-production-slate']),
    looked_at: z.string().nullable(),
    updated: z.string().nullable(),
    cover: still.nullable(),
    stills: z.array(still),
    clip: deliveredFile.optional(),
    walk: deliveredFile.optional(),
  }).refine((s) => (s.state === 'in-production-slate' ? s.cover === null && s.stills.length === 0 : s.cover !== null), {
    message: 'a slate carries no still; every other state has a cover',
  }).refine((s) => s.family !== 'man-eater' || s.state === 'in-production-slate', {
    message: 'a held scene must be a title slate',
  }),
});

const filmSets = defineCollection({
  loader: file('src/data/film-sets.json', { parser: (text) => JSON.parse(text).sets }),
  schema: z.object({
    id: z.string(),
    slug: z.string().regex(/^[a-z0-9-]+$/),
    name: z.string(),
    story: z.string(),
    status: z.string(),
    note: z.string(),
    description: z.string(),
    facts: z.array(z.object({ label: z.string(), value: z.string() })),
    images: z.array(z.object({ name: z.string(), label: z.string(), src: z.string(), ...picture })).min(1),
    clips: z.array(z.object({
      title: z.string(),
      src: z.string().optional(),
      file: z.string().optional(),
      bytes: z.number().int().positive().nullable().optional(),
      pending: z.boolean().optional(),
      // The web-sized copy: `${PUBLIC_MEDIA_BASE}/${web.media}`.
      web: z.object({
        media: z.string().regex(/^sets-clips\/[A-Za-z0-9_.-]+\.mp4$/),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        seconds: z.number().positive(),
        bytes: z.number().int().positive(),
      }).optional(),
      // The lighter copy, for screens up to 620 px.
      phone: z.object({
        media: z.string().regex(/^sets-clips\/[A-Za-z0-9_.-]+-phone\.mp4$/),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        bytes: z.number().int().positive(),
      }).optional(),
      poster: z.object({ src: z.string(), ...picture }).optional(),
    })),
    credits: z.array(z.string()),
    share_alike: z.boolean(),
    walk_file: z.string().nullable(),
  }),
});

const models = defineCollection({
  loader: file('src/data/models.json', { parser: (text) => JSON.parse(text).models }),
  schema: z.object({
    id: z.string(),
    slug: z.string(),
    kind: z.enum(['character', 'prop']),
    name: z.string(),
    group: z.string(),
    description: z.string().optional(),
    file: z.string().regex(/^models\//),
    thumb: z.string().regex(/^img\//),
    // The thumbnail's resized files: `${PUBLIC_MEDIA_BASE}/${thumb_web.media}-${w}.webp`.
    thumb_web: z.object(picture).optional(),
    triangles: z.number().int().nonnegative(),
    shown: z.number().int().nonnegative().optional(),
    bytes: z.number().int().positive(),
    joints: z.number().int().optional(),
    cloth: z.string().nullable().optional(),
    clips: z.array(z.object({ id: z.string(), label: z.string(), loop: z.boolean() })).optional(),
    hung: z.boolean().optional(),
    turn: z.number().optional(),
  }),
});

const link = z.object({
  label: z.string().min(1).max(40),
  href: z.string().startsWith('https://'),
  kind: z.enum(['play', 'site', 'download', 'source', 'docs']),
});
const workStatus = z.enum(['live', 'prototype', 'in production']);

const works = defineCollection({
  loader: file('./src/data/hub.json', { parser: (text) => JSON.parse(text).entries }),
  schema: z.object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    repo: z.string(),
    section: z.enum(['tools', 'scenes', 'world-building', 'strategy', 'esc-zine99', 'games', 'other-work']),
    order: z.number().int().nonnegative(),
    source: z.enum(['remote', 'inline']),
    path: z.string().default('hub.json'),
    enabled: z.boolean().default(true),
    entry: z.object({
      schema: z.literal(1),
      title: z.string().min(1).max(60),
      summary: z.string().min(1).max(240),
      status: workStatus,
      cover: z.object({
        src: z.string(),
        alt: z.string().min(1).max(160),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
        credit: z.string().max(200).optional(),
      }).optional(),
      links: z.array(link).min(1).max(6),
      items: z.array(z.object({
        title: z.string().min(1).max(60),
        summary: z.string().max(240).optional(),
        href: z.string().startsWith('https://').optional(),
        image: z.string().optional(),
        status: workStatus.optional(),
      })).max(60).optional(),
      licence: z.string().max(120).optional(),
    }).optional(),
  }),
});

export const collections = { scenes, filmSets, models, works };
