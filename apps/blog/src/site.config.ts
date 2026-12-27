export const ROBOSTUDIO_APP_ID = 'xc-robostudio';

export const SITE = {
  name: 'XC.WIKI',
  title: 'XC.WIKI — 微尘与蓝焰',
  description: '工程手记、机器人系统、开源作品与按需加载的跨端工作台。使用 Astro 7.4 构建，由 Caddy 托管。',
  author: 'XC',
  url: 'https://xc.wiki',
  icpNumber: '琼ICP备2026017847号-1',
  repoUrl: 'https://github.com/XC-star3/xc-wiki',
  upstreamCreditUrl: 'https://github.com/Koimsurai/sora-to-ki',
  license: 'AGPL-3.0',
  celestials: {
    earth: {
      id: 'earth',
      nameZh: '地球',
      nameEn: 'EARTH',
      motto: '微尘之上，万物栖居。',
      telemetry: '23.4° OBLIQUITY · 1 AU · ORIGIN',
      narrative: '以 23.4° 黄赤交角与稀薄大气界定坐标原点，在冷纸白清晨与暖米纸夕阳之间切换阅读节律。',
    },
    rigel: {
      id: 'rigel',
      nameZh: '参宿七',
      nameEn: 'RIGEL',
      motto: '蓝焰炽燃，照彻冬夜。',
      telemetry: 'β ORIONIS · B8Ia · ~860 LY',
      narrative: '猎户座蓝超巨星的高能星风与冷蓝色散，照亮深空暗房中的系统推演与机器人遥测。',
    },
  },
  giscus: {
    // Configure via environment variables or replace directly with your GitHub Discussions repo IDs
    repo: import.meta.env.PUBLIC_GISCUS_REPO ?? '',
    repoId: import.meta.env.PUBLIC_GISCUS_REPO_ID ?? '',
    category: import.meta.env.PUBLIC_GISCUS_CATEGORY ?? 'Announcements',
    categoryId: import.meta.env.PUBLIC_GISCUS_CATEGORY_ID ?? '',
  },
} as const;

export const NAV_ITEMS = [
  { key: 'notes', labelZh: '手记', labelEn: 'NOTES', href: '/notes' },
  { key: 'works', labelZh: '作品', labelEn: 'WORKS', href: '/works' },
  { key: 'setup', labelZh: '装备', labelEn: 'SETUP', href: '/setup' },
  { key: 'about', labelZh: '关于', labelEn: 'ABOUT', href: '/about' },
] as const;
