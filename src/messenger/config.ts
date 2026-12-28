// Durar Messenger in the DM Workspace app. Everything goes through the same ERP
// Server Script as the Messenger block on the ERP desk (durar_messenger), using
// Messenger's own 30-day ERP session (session.tsx), so ERP decides who is an employee.
export const ERP_ORIGIN = 'https://dmgroup.frappe.cloud';
// The Durar panel (Messenger's files, its PDF viewer page and emoji pictures).
export const PANEL_ORIGIN = 'https://panel.durar.ai';

// Expo project id used for push notifications (Expo push service). Set it after
// creating the project with `eas init`; with it empty the app still works, but only
// notifies while it is open. See MESSENGER.md at the repo root.
export const EXPO_PROJECT_ID = 'bef26b8d-0729-4c34-8d35-77629adcce48';

export const BRAND = {
  navy: '#153156',
  // Royal blue from the Durar Masagh logo; sent messages light blue (the web Messenger matches).
  accent: '#163da4',
  accentSoft: '#dce6fd',
  bg: '#F5F7FA',
  chat: '#efeae2',
  card: '#FFFFFF',
  text: '#111b21',
  sub: '#54656f',
  muted: '#667781',
  line: '#e9edef',
  danger: '#d92d20',
  read: '#1d6fe0',
  mine: '#dce6fd',
  theirs: '#FFFFFF',
};
export const ASSISTANT = 'durar-assistant';
// The General requests bot (generalRequests.ts).
export const REQUESTS_BOT = 'durar-requests';
// The IT support bot (itTickets.ts).
export const TICKETS_BOT = 'durar-it-support';
// The Statements bot (statements.ts).
export const STATEMENTS_BOT = 'durar-statements';
// The DM Forms bot (dmForms.ts).
export const FORMS_BOT = 'durar-dm-forms';
export const RING_SECONDS = 45;
