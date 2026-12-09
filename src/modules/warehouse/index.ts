import { TaktisModule } from '@/core/modules/types';

export const warehouseModule: TaktisModule = {
  id: 'warehouse',
  name: '01 Warehouse & Stock',
  version: '0.1.0',
  navItems: [{ label: 'Gudang', href: '/warehouse', icon: 'boxes' }],
  register: () => {
    // Event handlers are wired when the module boots with a database handle.
  },
};
