// The Durar Assistant's slash commands (/help, /status, ...). The panel answers them in the person's own
// Durar Assistant chat (lib/messenger/assistant-commands.ts there) and lists them in bootstrap
// (assistantCommands), so a new command shows up here by itself. A panel without the list gets the small
// list below; a command typed by hand works either way.

export type AssistantCommand = {
  command: string; // "/status"
  en: string;
  ar: string;
  // 'agent': only in the CEO agent's chat. Anything else (or nothing): everyone.
  who?: string;
};

export const FALLBACK_COMMANDS: AssistantCommand[] = [
  {command: '/help', en: 'The commands you can use here', ar: 'الأوامر التي يمكنك استخدامها هنا'},
  {
    command: '/status',
    en: 'Is everything working? Messenger, calls, notifications, ERP, Mail and your app',
    ar: 'هل كل شيء يعمل؟ المراسلة والمكالمات والإشعارات وERP والبريد وتطبيقك',
  },
  {command: '/pending', en: 'Approvals waiting for you', ar: 'الموافقات التي تنتظرك'},
];

const NAME = /^\/[a-z][a-z0-9_-]{0,31}$/i;

// Bootstrap's list, checked; the fallback when the panel sends none (an older panel) or nothing usable.
export function commandsFrom(list: unknown): AssistantCommand[] {
  if (!Array.isArray(list)) return FALLBACK_COMMANDS;
  const ok = list
    .filter(
      (c: any) =>
        c &&
        typeof c.command === 'string' &&
        NAME.test(c.command) &&
        typeof c.en === 'string' &&
        typeof c.ar === 'string',
    )
    .slice(0, 30)
    .map((c: any) => ({
      command: c.command as string,
      en: (c.en as string).slice(0, 200),
      ar: (c.ar as string).slice(0, 200),
      ...(typeof c.who === 'string' ? {who: c.who as string} : {}),
    }));
  return ok.length ? ok : FALLBACK_COMMANDS;
}

// The commands for this chat: the CEO agent's own ones only in the agent's chat.
export const commandsForChat = (list: AssistantCommand[], agentChat: boolean) =>
  list.filter(c => c.who !== 'agent' || agentChat);

// The "/sta" being typed: the whole message so far is one word starting with "/". null otherwise.
export function commandQuery(text: string): string | null {
  const match = /^\s*\/([a-z0-9_-]*)$/i.exec(text || '');
  return match ? match[1].toLowerCase() : null;
}

// What to suggest: the commands starting with what was typed. Nothing once a whole command is typed
// (the person just sends it).
export function matchCommands(list: AssistantCommand[], text: string): AssistantCommand[] {
  const query = commandQuery(text);
  if (query === null) return [];
  const found = list.filter(c => c.command.slice(1).toLowerCase().startsWith(query));
  if (found.length === 1 && found[0].command.toLowerCase() === `/${query}`) return [];
  return found.slice(0, 8);
}

// A message that is a slash command (sent to the assistant): the panel answers it in the phone's language.
export const isCommandText = (text: string) => /^\s*\/[a-z]/i.test(text || '');
