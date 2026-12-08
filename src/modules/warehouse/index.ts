import { TaktisModule } from '@/core/modules/types';
import { registerWarehouseEvents } from './events';

export const warehouseModule: TaktisModule = {
  id: 'warehouse',
  name: '01 Warehouse & Stock',
  version: '1.0.0',
  navItems: [
    { label: 'Warehouse', href: '/warehouse', icon: 'boxes' },
  ],
  register: () => {
    registerWarehouseEvents();
  },
};
