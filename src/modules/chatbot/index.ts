import { TaktisModule } from '@/core/modules/types';
import { registerPartyMergePort } from '@/core/parties/merge-registry';
import { chatbotPartyMergePort } from './merge';

export const chatbotModule: TaktisModule = {
  id: 'chatbot',
  name: '07 AI Chatbot & Service',
  version: '0.1.0',
  navItems: [{ label: 'Chatbot', href: '/chatbot', icon: 'message-circle' }],
  register: () => {
    registerPartyMergePort('chatbot', chatbotPartyMergePort);
  },
};
