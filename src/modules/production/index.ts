import { TaktisModule } from '@/core/modules/types';

export const productionModule: TaktisModule = {
  id: 'production',
  name: 'Produksi & Perakitan',
  version: '0.1.0',
  navItems: [
    { label: 'Produksi', href: '/production', icon: 'factory' },
  ],
  register: () => {},
};
