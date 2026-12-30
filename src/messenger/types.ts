import type {AssistantCommand} from './assistantCommands';

export type Person = {
  user: string;
  employee?: string;
  name: string;
  department?: string;
  designation?: string;
  image?: string;
  lastSeenAt?: string | null;
};
export type FileInfo = {
  id?: string;
  name: string;
  mime?: string;
  size: number;
  width?: number;
  height?: number;
  url?: string;
  // When url (and thumbnail) stop working; the store asks for fresh ones before (links.ts).
  // Missing on an older panel: the expiry is read from the link itself.
  expiresAt?: string;
  // A video's poster frame (a JPEG link signed like url), once the panel has made it.
  thumbnail?: string;
  // Seconds, for videos, voice notes and audio, once the panel has read the file.
  duration?: number;
  // The panel's file rule (lib/messenger/file-policy.ts): false means "don't offer saving it".
  // Missing (an older panel) means it may be saved. The panel refuses a download either way.
  canDownload?: boolean;
};
export type Poll = {
  multiple: boolean;
  options: {id: number; text: string}[];
  // at: when they voted (panels from 2026-12-12 on); missing for older panels.
  votes: {user: string; option: number; at?: string}[];
  // An anonymous poll (the prayer polls): seeVoters is false for members who are not
  // group admins; the panel then sends other voters as "anonymous-<n>".
  anonymous?: boolean;
  seeVoters?: boolean;
};
// A shared location (kind "location"): where the sender was, as their phone found it
// (accuracy in metres). The panel's lib/messenger/store.ts, Location.
export type MessageLocation = {lat: number; lng: number; accuracy?: number; address?: string};
// The panel's POLL_LIMITS: checked here first so a poll is never refused after it shows.
export const POLL_LIMITS = {question: 255, option: 100, minOptions: 2, maxOptions: 12} as const;
export type LinkPreview = {
  url: string;
  title: string;
  description: string | null;
  site: string;
  image: {url: string; expiresAt: string} | null;
};
export type Message = {
  id: string;
  conversationId: string;
  sender: string;
  clientId?: string;
  kind: 'text' | 'image' | 'file' | 'voice' | 'system' | 'poll' | 'location';
  // A sticker (kind "image"): shown on its own, without a bubble, as in WhatsApp.
  sticker?: boolean;
  body: string;
  // A poll (kind "poll"; body is the question): its options, whether several answers
  // are allowed, and every vote (the panel's lib/messenger/store.ts, Poll).
  poll?: Poll | null;
  // A location (kind "location"; body is its address or coordinates, for older apps).
  location?: MessageLocation | null;
  forwarded?: boolean;
  byAssistant?: boolean;
  // Posted by the CEO agent: its chat, and the answer's run or the approval card's request.
  agent?: {chatId: string; runId?: string; requestId?: string} | null;
  // A card from ERP (an air ticket Travel Request, a CEO Signal): the snapshot the panel keeps current.
  approval?: {doctype: string; name: string; state: string; [key: string]: unknown} | null;
  createdAt: string;
  cursor?: string;
  editedAt?: string | null;
  deleted?: boolean;
  file?: FileInfo | null;
  // A link preview the panel fetched for the first web address in a text message. Missing on
  // older messages and older panels: treated as null. image is a signed Messenger file link.
  link?: LinkPreview | null;
  reply?: {
    id: string;
    sender: string;
    body?: string;
    file?: string;
    deleted?: boolean;
  } | null;
  reactions: {user: string; emoji: string}[];
  // A voice note: who played it and when (the panel's messages.played). The sender gets
  // everyone; anyone else only their own play. Missing on older notes and older panels:
  // then nothing is shown either way.
  played?: {user: string; at: string}[];
  // Employees named with @, and whether it was "@all" (group admins only).
  mentions?: string[];
  mentionAll?: boolean;
  translation?: {lang: 'ar' | 'en'; body: string} | null;
  // Only on this phone, until the panel confirms.
  pending?: boolean;
  failed?: boolean;
  // Only on this phone: put there from a notification, until the panel's own copy replaces it.
  // Never saved.
  seeded?: boolean;
  error?: string; // why the server refused it
  upload?: {
    uri: string;
    name: string;
    mime: string;
    size: number;
    voice: boolean;
  };
};
// One numbered change from the panel's change log (the panel's lib/messenger/changes.ts):
// relay changes.since pages them, and the live stream carries the number (seq) on its message,
// read and conversation events. A message arrives once, in its latest state.
export type Change =
  | {type: 'message'; message: Message; seq: number}
  | {
      type: 'read';
      conversationId: string;
      user: string;
      readAt?: string;
      deliveredAt?: string;
      seq: number;
    }
  // hidden: a message this person deleted for themselves on another device.
  | {type: 'conversation'; conversationId: string; hidden?: Hidden; seq: number};
export type Hidden = {id: string; createdAt: string};
// reset: the log no longer reaches back that far (or the number is past its newest): catch up
// in full instead. more: another page follows, after last.
export type ChangesPage = {changes: Change[]; last: number; more: boolean; reset: boolean};
export type ActionButton = {
  id: string;
  label: string;
  labelAr: string;
  icon: 'in' | 'out' | 'prayer_out' | 'prayer_in' | 'log_in' | 'log_out' | 'break_out' | 'break_in';
  tone: 'work' | 'prayer' | 'break';
};
export type Conversation = {
  id: string;
  kind: 'direct' | 'group';
  title: string;
  description?: string;
  peer?: string | null;
  role: 'admin' | 'member';
  left?: boolean;
  onlyAdminsSend?: boolean;
  // "Edit group info": true (every group's start) when only admins may change the name,
  // description and picture; false once an admin opened it to all members. Missing (an older
  // panel) is read as only admins (groupInfo.ts).
  onlyAdminsEdit?: boolean;
  // A group's picture: a signed link to one of the chat's own images.
  image?: string | null;
  pinned: boolean;
  archived: boolean;
  mutedUntil?: string | null;
  unread: number;
  // Until when I have read this chat (the server's time): the first unread message is the
  // first one from someone else after it.
  readAt?: string | null;
  // Marked unread by hand from the chat list (shows a dot until the chat is opened).
  markedUnread?: boolean;
  // Someone @mentioned me in what I haven't read yet.
  mentioned?: boolean;
  memberCount: number;
  othersReadAt?: string | null;
  othersDeliveredAt?: string | null;
  createdAt: string;
  // When I last cleared this chat (on any device; null: never, missing: an older panel).
  // Messages from then or before aren't mine to see any more.
  clearedAt?: string | null;
  // Group action buttons (Check in / Check out / Prayer out / Prayer in), set on the panel's Groups page.
  // Missing or null: none. lastTap: my newest tap in this chat (the panel's lib/messenger/action-buttons.ts).
  buttons?: ActionButton[] | null;
  lastTap?: {id: string; button: string; at: string} | null;
  // Which order the buttons follow: office (already in: Check out first) or shift (each day starts logged out:
  // Log in first). Missing (older panel): office.
  buttonRules?: 'office' | 'shift' | null;
  // The Biometric button beside them: the panel sends true only to the office group's admins (biometric-logs.ts).
  biometric?: boolean;
  last?: {
    id: string;
    sender: string;
    kind: string;
    body?: string;
    file?: string;
    deleted?: boolean;
    sticker?: boolean;
    at: string;
  } | null;
};
export type Call = {
  id: string;
  conversationId: string;
  conversationKind: 'direct' | 'group';
  // A group call's group name (null for a direct call; absent from an older panel).
  conversationTitle?: string | null;
  video: boolean;
  startedBy: string;
  startedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  endReason: 'completed' | 'missed' | 'declined' | null;
  // The panel's one call lifecycle (lib/messenger/calls.ts). Absent from an older panel.
  status?: 'ringing' | 'active' | 'declined' | 'missed' | 'completed';
  members: {
    user: string;
    state: 'ringing' | 'joined' | 'declined' | 'left' | 'missed';
    // When one of their devices confirmed it is ringing (calls.ringing / the push's
    // ackUrl). Absent from a panel that doesn't track it yet.
    ringingAt?: string | null;
    // Rung again in a group call: the id that ring went out under (Android rings each
    // id once). Answering with it joins this call.
    ringId?: string | null;
  }[];
};
export type Limits = {
  body: number;
  fileBytes: number;
  editMinutes: number;
  deleteForAllHours: number;
  translation: boolean;
  callsEnabled: boolean;
  // Wave calls (the office Grandstream phones): who has an extension (employee -> extension).
  // Their one-to-one chat shows a Wave button that rings their desk phone and Wave app.
  waveEnabled?: boolean;
  waveLinks?: Record<string, string>;
  // This person approves air tickets (gets the card's buttons).
  travelApprover?: boolean;
  // Only the people the panel names create groups; everyone else doesn't see "New group".
  canCreateGroups?: boolean;
  // Broadcast lists (the same people as New group): missing on an older panel, so no menu entry.
  canBroadcast?: boolean;
  // The Durar Assistant's slash commands (/help, /status ...), suggested in its chat (assistantCommands.ts).
  assistantCommands?: AssistantCommand[];
};

// An approval card the CEO agent prepared: the panel's write-request view
// (apps/ceopanel/lib/ai/write-requests.ts, RequestView), read through messenger.cards.
export type AgentCard = {
  id: string;
  tool: string;
  channel?: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'restricted';
  execution: 'waiting' | 'ready' | 'executed' | 'failed' | 'unsupported';
  preview?: {
    title: string;
    reason?: string;
    company?: string;
    target?: {doctype: string; name: string};
    currentChecked?: boolean;
    changes?: {field: string; old?: string; new: string}[];
    details?: {label: string; value: string}[];
  };
  error?: string;
  result?: {name: string; modified: string; detail?: string};
  coordination?: {status: string; report: string | null; updatedAt: string};
};
