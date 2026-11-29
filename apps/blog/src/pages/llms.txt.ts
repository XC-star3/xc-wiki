import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { SITE } from '@/site.config';

export const prerender = true;

export const GET: APIRoute = async ({ site }) => {
  const origin = (site ?? new URL(SITE.url)).toString().replace(/\/$/, '');
  const notes = (await getCollection('notes', ({ data }) => !data.draft)).sort(
    (a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf(),
  );
  const works = (await getCollection('works')).sort((a, b) => b.data.year - a.data.year);
  const setup = (await getCollection('setup')).sort((a, b) => a.data.bayNo - b.data.bayNo);

  const lines: string[] = [
    `# ${SITE.name}`,
    '',
    `> ${SITE.description}`,
    '',
    `Site: ${origin}`,
    `Source (${SITE.license}): ${SITE.repoUrl}`,
    '',
    '## Core Routes',
    `- [Home](${origin}/): Dual-celestial (Earth / Rigel) 3D orbital portal`,
    `- [Notes](${origin}/notes): Technical articles and engineering notes`,
    `- [Works](${origin}/works): Open-source projects and robotics software`,
    `- [Setup](${origin}/setup): Aerospace blueprint hardware & equipment specs`,
    `- [About](${origin}/about): Colophon and AGPL-3.0 open-source credits`,
    '',
    '## Notes',
    ...notes.map(
      (n) =>
        `- [${n.data.title}](${origin}/notes/${n.id}): ${n.data.description} (${n.data.pubDate.toISOString().slice(0, 10)})`,
    ),
    '',
    '## Works',
    ...works.map(
      (w) =>
        `- ${w.data.name} (${w.data.year}): ${w.data.tagline} — ${w.data.description}${w.data.repo ? ` [${w.data.repo}]` : ''}`,
    ),
    '',
    '## Setup Blueprints',
    ...setup.map((s) => `- ${s.data.code} ${s.data.title}: ${s.data.lede}`),
    '',
  ];

  return new Response(lines.join('\n'), {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
    },
  });
};
