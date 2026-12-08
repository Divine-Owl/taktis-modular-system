import { TaktisModule } from '@/core/modules/types';

export const contentModule: TaktisModule = {
  id: 'content',
  name: '05 Content Automation',
  version: '1.0.0',
  navItems: [
    { label: 'Content', href: '/content', icon: 'camera' },
  ],
  register: () => {},
};
