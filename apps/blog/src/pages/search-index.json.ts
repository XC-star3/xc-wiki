import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';

export const prerender = true;

export const GET: APIRoute = async () => {
  const notes = (await getCollection('notes', ({ data }) => !data.draft)).sort(
    (a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf(),
  );
  const works = await getCollection('works');
  const setup = await getCollection('setup');

  const records = [
    ...notes.map((n) => ({
      title: n.data.title,
      description: n.data.description,
      url: `/notes/${n.id}`,
      section: 'NOTES',
      tags: n.data.tags,
    })),
    ...works.map((w) => ({
      title: `${w.data.name} — ${w.data.tagline}`,
      description: w.data.description,
      url: '/works',
      section: 'WORKS',
      tags: w.data.stack,
    })),
    ...setup.map((s) => ({
      title: `${s.data.code} ${s.data.title}`,
      description: s.data.lede,
      url: '/setup',
      section: 'SETUP',
      tags: [s.data.eyebrow],
    })),
  ];

  return new Response(JSON.stringify(records), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
    },
  });
};
