import { TaktisModule } from '@/core/modules/types';

export const salesModule: TaktisModule = {
  id: 'sales',
  name: '04 Sales & Orders',
  version: '1.0.0',
  navItems: [
    { label: 'Orders & Margin', href: '/sales', icon: 'trending-up' },
  ],
  register: () => {},
};
