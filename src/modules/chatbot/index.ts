import { TaktisModule } from '@/core/modules/types';

export const chatbotModule: TaktisModule = {
  id: 'chatbot',
  name: '07 AI Chatbot & Service',
  version: '1.0.0',
  navItems: [
    { label: 'Service & Bot', href: '/chatbot', icon: 'message-circle' },
  ],
  register: () => {},
};
