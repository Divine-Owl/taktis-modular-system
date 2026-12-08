import { TaktisModule } from '@/core/modules/types';

export const productionModule: TaktisModule = {
  id: 'production',
  name: '02 Production Tracking',
  version: '1.0.0',
  navItems: [
    { label: 'Production', href: '/production', icon: 'factory' },
  ],
  register: () => {},
};
