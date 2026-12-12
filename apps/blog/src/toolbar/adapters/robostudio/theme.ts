import type { ToolbarThemeSnapshot } from '@xc-wiki/toolbar-core';

const labels = {
  'earth-dawn': '地球 · 清晨（冷纸白与克莱因蓝）',
  'earth-sunset': '地球 · 夕阳（工作台使用高对比冷白）',
  rigel: '参宿七（深空石墨暗色）',
};

export function studioTheme({ themeVariant }: ToolbarThemeSnapshot) {
  return {
    colorScheme: themeVariant === 'rigel' ? 'dark' : 'light',
    themeLabel: labels[themeVariant],
  } as const;
}
