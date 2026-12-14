import type { ToolbarThemeSnapshot } from '@xc-wiki/toolbar-core';

const labels = {
  'earth-dawn': '地球 · 清晨（浅色，默认克莱因蓝）',
  'earth-sunset': '地球 · 夕阳（浅色，默认克莱因蓝）',
  rigel: '参宿七（深色，默认赛博青）',
};

export function studioTheme({ themeVariant }: ToolbarThemeSnapshot) {
  return {
    colorScheme: themeVariant === 'rigel' ? 'dark' : 'light',
    themeLabel: labels[themeVariant],
  } as const;
}
