import React, {memo} from 'react';
import {ActivityIndicator, Alert, Image, Platform, Pressable, StyleSheet, Text, View} from 'react-native';
import Svg, {Circle} from 'react-native-svg';
import {Ionicons} from '@expo/vector-icons';
import {ASSISTANT, BRAND, TICKETS_BOT} from '../config';
import {
  callEntry,
  fileSize,
  hue,
  personOf,
  pinEntry,
  systemText,
  ticks,
  time,
} from '../format';
import type {Conversation, FileInfo, Message, Person} from '../types';
import {RichText} from './RichText';
import {AssistantText} from './AssistantText';
import {LinkCard} from './LinkCard';
import {Highlight} from './Highlight';
import {SwipeToReply} from './SwipeToReply';
import {VoicePlayer} from './VoicePlayer';
import {AgentCard} from './AgentCard';
import {TravelCard} from './TravelCard';
import {SignalCard} from './SignalCard';
import {DocumentCard} from './DocumentCard';
import {DeliveryCard} from './DeliveryCard';
import {TransferCard} from './TransferCard';
import {isDeliveryCard, isTransferCard} from '../deliveries';
import {SampleBoardCard} from './SampleBoardCard';
import {isSampleBoard} from '../sampleBoards';
import {StatementCard} from './StatementCard';
import {isStatementCard} from '../statements';
import {TicketCard} from './TicketCard';
import {TicketLink} from './TicketLink';
import {isTicketCard, ticketNumber} from '../itTickets';
import {isDocumentApproval} from '../documents';
import {isReminder, ReminderCard, reminderItems} from './PendingList';
import {PollCard} from './Poll';
import {LocationCard} from './LocationCard';
import {saveFile, useSaving} from '../downloads';
import {useMessengerActions} from '../store';
import {mirror, t} from '../i18n';
import {ChatImage, mediaLength} from './ChatImage';
import {selectable} from '../selection';
import {META_FONT_LIMIT, useBubbleSizes} from './bubbleSizes';
import {emojify} from './Emoji';

// Which link of a file a picture shows: the photo itself, or a video's poster frame.
const photoLink = (file: FileInfo) => file.url;
const posterLink = (file: FileInfo) => file.thumbnail;

type Props = {
  m: Message;
  me: string;
  conv: Conversation;
  people: Map<string, Person>;
  first: boolean;
  highlight?: boolean;
  // Holding a message selects it; while messages are being selected (selecting), tapping
  // or holding one adds it to the selection or takes it out (ChatScreen decides which).
  onSelect: (m: Message) => void;
  selecting?: boolean;
  selected?: boolean;
  onView: (m: Message) => void;
  onQuote: (id: string) => void;
  onRetry: (m: Message) => void;
  onCallBack: (video: boolean) => void;
  onOriginal: (m: Message) => void;
  // 0–1 while this message's file uploads.
  progress?: number;
  // This person approves air tickets: the approval card shows its buttons.
  travelApprover?: boolean;
  // Polls: my answer, and whether I can still answer (not after leaving the chat).
  onVote?: (m: Message, options: number[]) => void;
  canVote?: boolean;
  // Tapping a sticker: add it to (or remove it from) my favourites.
  onSticker?: (m: Message) => void;
  // Tapping the reactions under a message: who reacted with what.
  onReactions?: (m: Message) => void;
  // Swiping the message right replies to it (not given in a chat I've left).
  onReply?: (m: Message) => void;
  // Forward on an approval card (other messages are held, then forwarded from the bar at the top).
  onForward?: (m: Message) => void;
  // The chat's search, given only to the messages it matches: marked in the text and file name.
  match?: string;
};

// A photo or video on its way: the picture from this phone, a ring that fills with the
// upload, and a Retry button if it failed, as on WhatsApp.
function PendingMedia({
  m,
  progress,
  onRetry,
}: {
  m: Message;
  progress?: number;
  onRetry: (m: Message) => void;
}) {
  const uri = m.upload!.uri;
  const video = /^video\//.test(m.upload!.mime);
  const {media} = useBubbleSizes();
  const [ratio, setRatio] = React.useState(video ? 1.78 : 1.33);
  // Android's image loader draws a frame of a video file on the phone. iOS's would read the
  // whole video into memory and fail, so an iPhone shows a camera icon until the panel's poster.
  const [noFrame, setNoFrame] = React.useState(Platform.OS !== 'android');
  React.useEffect(() => {
    if (video) return;
    let live = true;
    Image.getSize(
      uri,
      (w, h) => live && w && h && setRatio(Math.max(0.6, Math.min(1.8, w / h))),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [uri, video]);
  const R = 20;
  const C = 2 * Math.PI * R;
  const pct = progress !== undefined && progress < 1 ? progress : undefined;
  return (
    <View style={[styles.image, styles.pending, {width: media, aspectRatio: ratio}]}>
      {video && noFrame ? (
        <View style={[StyleSheet.absoluteFill, styles.pendingVideo]}>
          <Ionicons name="videocam" size={40} color="rgba(255,255,255,0.7)" />
        </View>
      ) : video ? (
        <Image source={{uri}} style={StyleSheet.absoluteFill} onError={() => setNoFrame(true)} />
      ) : (
        <Image source={{uri}} style={StyleSheet.absoluteFill} blurRadius={m.failed ? 0 : 2} />
      )}
      <View style={styles.pendingShade}>
        {m.failed ? (
          <Pressable
            accessibilityLabel={t('retry')}
            style={styles.retry}
            onPress={() => onRetry(m)}>
            <Ionicons name="refresh" size={18} color="#fff" />
            <Text style={styles.retryText}>{t('retry')}</Text>
          </Pressable>
        ) : pct !== undefined ? (
          <Svg width={48} height={48} viewBox="0 0 48 48">
            <Circle cx={24} cy={24} r={R} stroke="rgba(255,255,255,0.35)" strokeWidth={4} fill="rgba(0,0,0,0.35)" />
            <Circle
              cx={24}
              cy={24}
              r={R}
              stroke="#fff"
              strokeWidth={4}
              fill="none"
              strokeLinecap="round"
              strokeDasharray={`${C} ${C}`}
              strokeDashoffset={C * (1 - pct)}
              transform="rotate(-90 24 24)"
            />
          </Svg>
        ) : (
          <ActivityIndicator color="#fff" size="large" />
        )}
        <Text style={styles.pendingText}>
          {m.failed
            ? t('not.sent')
            : pct !== undefined
            ? t('sending.pct', {pct: Math.round(pct * 100)})
            : t('sending')}
        </Text>
      </View>
    </View>
  );
}

// How long a hold takes to open a message's menu.
const HOLD = 300;

function Ticks({state}: {state: ReturnType<typeof ticks>}) {
  if (!state) return null;
  if (state === 'pending')
    return <Ionicons name="time-outline" size={13} color={BRAND.muted} testID="tick-pending" />;
  if (state === 'failed')
    return <Ionicons name="alert-circle" size={15} color={BRAND.danger} testID="tick-failed" />;
  return (
    <Ionicons
      name={state === 'sent' ? 'checkmark' : 'checkmark-done'}
      size={15}
      color={state === 'read' ? BRAND.read : BRAND.muted}
      testID={`tick-${state}`}
    />
  );
}

// One message in the chat. While messages are being selected, a layer over the whole row
// takes every tap (photos, links, voice notes and swipes do nothing then) and tints the row
// when the message is selected, as in WhatsApp. The message itself (BubbleContent) doesn't
// redraw when only its selection changes.
export const Bubble = memo(function Bubble({selected, ...props}: Props) {
  const {m, selecting, onSelect} = props;
  const can = selectable(m);
  return (
    <View>
      <BubbleContent {...props} />
      {selecting ? (
        <Pressable
          style={[StyleSheet.absoluteFill, can && selected && styles.selectedRow]}
          onPress={can ? () => onSelect(m) : undefined}
          onLongPress={can ? () => onSelect(m) : undefined}
          delayLongPress={HOLD}
          accessibilityRole={can ? 'checkbox' : undefined}
          accessibilityState={can ? {checked: !!selected} : undefined}
          accessibilityLabel={can ? (selected ? t('message.selected') : t('message.select')) : undefined}
        />
      ) : null}
    </View>
  );
});

const BubbleContent = memo(function BubbleContent({
  m,
  me,
  conv,
  people,
  first,
  highlight,
  onSelect,
  selecting,
  onView,
  onQuote,
  onRetry,
  onCallBack,
  onOriginal,
  progress,
  travelApprover,
  onVote,
  canVote,
  onSticker,
  onReactions,
  onReply,
  onForward,
  match,
}: Omit<Props, 'selected'>) {
  // Links expire: a download asks for a working one first.
  const actions = useMessengerActions();
  // Photo, video and file widths from the screen (shared by every bubble).
  const {media} = useBubbleSizes();
  // An approval card from the CEO agent: its own bubble with Approve / Reject.
  if (m.sender === ASSISTANT && m.agent?.requestId && !m.deleted) return <AgentCard m={m} />;
  // An air ticket sent for the CEO's approval.
  if (m.approval?.doctype === 'Travel Request' && !m.deleted) return <TravelCard m={m} isApprover={!!travelApprover} />;
  // A CEO signal given to someone: only they get Actioned / Send justification.
  if (m.approval?.doctype === 'CEO Signal' && !m.deleted) return <SignalCard m={m} me={me} />;
  // A delivery note's warehouse or driver card (Dispatch and transport groups).
  if (isDeliveryCard(m.approval) && !m.deleted) return <DeliveryCard m={m} />;
  if (isTransferCard(m.approval) && !m.deleted) return <TransferCard m={m} />;
  // A salesman's sample board request, in the board maker's chat: Prepared / Reject.
  if (isSampleBoard(m.approval) && !m.deleted) return <SampleBoardCard m={m} onView={onView} />;
  // A statement (SOA) request, in the reviewer's chat with the Statements bot.
  if (isStatementCard(m.approval) && !m.deleted) return <StatementCard m={m} />;
  // An IT support ticket: one card that follows it.
  if (isTicketCard(m.approval) && !m.deleted) return <TicketCard m={m} me={me} onView={onView} />;
  // A Sales Order, Quotation, Purchase Order or vehicle expense in its approvals group.
  if (isDocumentApproval(m.approval) && !m.deleted) return <DocumentCard m={m} onForward={onForward} />;
  // Durar Assistant's reminder of approval cards still waiting for me (its text is the fallback).
  if (isReminder(m.approval) && !m.deleted && reminderItems(m.approval).length) return <ReminderCard m={m} />;
  if (m.kind === 'system') {
    const call = callEntry(m);
    const pinned = pinEntry(m);
    const text = systemText(m, me, people);
    if (pinned)
      return (
        <Pressable
          style={styles.sysWrap}
          onPress={() => onQuote(pinned.messageId)}>
          <View style={styles.sys}>
            <Ionicons name="pin" size={13} color={BRAND.sub} />
            <Text style={styles.sysText}>{text}</Text>
          </View>
        </Pressable>
      );
    if (call)
      return (
        <Pressable
          style={styles.sysWrap}
          onPress={() => onCallBack(!!call.video)}>
          <View style={styles.sys}>
            <Ionicons
              name={call.video ? 'videocam' : 'call'}
              size={14}
              color={
                call.reason !== 'completed' && m.sender !== me
                  ? BRAND.danger
                  : BRAND.sub
              }
            />
            <Text
              style={[
                styles.sysText,
                call.reason !== 'completed' &&
                  m.sender !== me && {color: BRAND.danger},
              ]}>
              {text}
            </Text>
            <Text style={styles.sysTime} maxFontSizeMultiplier={META_FONT_LIMIT}>
              {time(m.createdAt)}
            </Text>
          </View>
        </Pressable>
      );
    return (
      <View style={styles.sysWrap}>
        <View style={styles.sys}>
          <Text style={styles.sysText}>{text}</Text>
        </View>
      </View>
    );
  }
  const mine = m.sender === me;
  const sender = personOf(people, m.sender);
  const f = m.file;
  // A photo or video still on its way shows itself (see PendingMedia).
  const pendingMedia = !!f && !f.url && !!m.upload?.uri && !m.upload.voice && /^(image|video)\//.test(m.upload.mime);
  const shown = m.translation?.body || m.body;
  const state = mine ? ticks(m, conv) : null;
  // "@Name" for each person mentioned, and "@all". Mentions of me stand out.
  const mentionNames = [
    ...(m.mentions || []).map(u => '@' + personOf(people, u).name),
    ...(m.mentionAll ? ['@all'] : []),
  ].map(n => n.slice(1));
  const meNames = [
    '@' + personOf(people, me).name,
    ...(m.mentionAll ? ['@all'] : []),
  ];
  const mentionsMe = !mine && (m.mentionAll || !!m.mentions?.includes(me));
  // Holding anywhere on the message selects it: the bubble, its picture, file, quote or
  // link, and the empty space beside it, as in WhatsApp.
  const hold = () => selectable(m) && onSelect(m);
  // Only a message on the server can be replied to. The swipe is off (not taken away, so
  // nothing in the row is drawn again) while messages are being selected.
  const swipe = (row: React.ReactElement) =>
    onReply && !m.deleted && !m.pending && !m.failed ? (
      <SwipeToReply onReply={() => onReply(m)} enabled={!selecting}>
        {row}
      </SwipeToReply>
    ) : (
      row
    );
  // A sticker: the picture on its own, no bubble, the time in a small chip, as in WhatsApp.
  if (m.sticker && f && !m.deleted) {
    const uri = f.url || m.upload?.uri;
    return swipe(
      <Pressable
        onLongPress={hold}
        delayLongPress={HOLD}
        style={[styles.row, mine ? styles.right : styles.left, first && {marginTop: 8}]}>
        {conv.kind === 'group' && !mine && first ? (
          <Text style={[styles.who, styles.stickerWho, {color: `hsl(${hue(m.sender)}, 55%, 38%)`}]}>
            {sender.name}
          </Text>
        ) : null}
        {m.reply ? (
          <Pressable
            style={[styles.quote, styles.stickerQuote]}
            onLongPress={hold}
            delayLongPress={HOLD}
            onPress={() => onQuote(m.reply!.id)}>
            <Text style={styles.quoteWho}>
              {m.reply.sender === me ? t('you') : personOf(people, m.reply.sender).name}
            </Text>
            <Text numberOfLines={1} style={styles.quoteText}>
              {m.reply.deleted ? t('deleted.message') : emojify(m.reply.body || m.reply.file || t('attachment'), 13)}
            </Text>
          </Pressable>
        ) : null}
        <Pressable
          onPress={() => (m.failed ? onRetry(m) : f.url ? onSticker?.(m) : undefined)}
          onLongPress={hold}
          delayLongPress={HOLD}
          style={[styles.sticker, highlight && styles.flash]}
          accessibilityLabel={m.forwarded ? t('sticker.forwarded') : t('sticker')}>
          {f.url ? (
            <ChatImage m={m} pick={photoLink} style={styles.stickerImage} resizeMode="contain" />
          ) : uri ? (
            <Image source={{uri}} style={styles.stickerImage} resizeMode="contain" />
          ) : null}
          <View style={[styles.stickerMeta, mine ? {end: 2} : {start: 2}]}>
            {m.forwarded ? <Ionicons name="arrow-redo" size={11} color="#fff" style={mirror()} /> : null}
            <Text style={styles.stickerTime} maxFontSizeMultiplier={META_FONT_LIMIT}>
              {time(m.createdAt)}
            </Text>
            {mine ? <Ticks state={state} /> : null}
          </View>
          {progress !== undefined && !m.failed ? (
            <View style={styles.stickerProgress}>
              <View style={[styles.fill, {width: `${Math.round(progress * 100)}%`}]} />
            </View>
          ) : null}
        </Pressable>
        {m.failed ? (
          <Text style={styles.failed}>
            {m.error ? t('not.sent.reason', {reason: m.error}) : t('not.sent.dot')} {t('tap.retry')}
          </Text>
        ) : null}
        {m.reactions?.length ? (
          <Pressable
            accessibilityLabel={t('reactions')}
            hitSlop={6}
            onPress={() => onReactions?.(m)}
            onLongPress={hold}
            delayLongPress={HOLD}
            style={[styles.reactions, mine ? {alignSelf: 'flex-end'} : {alignSelf: 'flex-start'}]}>
            <Text style={{fontSize: 13}}>
              {emojify([...new Set(m.reactions.map(r => r.emoji))].join(' '), 13)}
              {m.reactions.length > 1 ? ` ${m.reactions.length}` : ''}
            </Text>
          </Pressable>
        ) : null}
      </Pressable>
    );
  }
  return swipe(
    <Pressable
      onLongPress={hold}
      delayLongPress={HOLD}
      style={[
        styles.row,
        mine ? styles.right : styles.left,
        first && {marginTop: 8},
      ]}>
      <Pressable
        onLongPress={hold}
        onPress={() => m.failed && onRetry(m)}
        delayLongPress={HOLD}
        style={[
          styles.bubble,
          mine ? styles.mine : styles.theirs,
          mentionsMe && styles.mentioned,
          highlight && styles.flash,
        ]}>
        {conv.kind === 'group' && !mine && first ? (
          <Text
            style={[styles.who, {color: `hsl(${hue(m.sender)}, 55%, 38%)`}]}>
            {sender.name}
          </Text>
        ) : null}
        {m.deleted ? (
          <Text style={styles.deleted}>
            <Ionicons name="ban-outline" size={13} /> {t('message.deleted')}
          </Text>
        ) : (
          <>
            {m.byAssistant && m.sender !== ASSISTANT ? (
              <View style={styles.tag}>
                <Ionicons name="sparkles" size={12} color={BRAND.accent} />
                <Text style={styles.tagText}>{t('sent.by.assistant')}</Text>
              </View>
            ) : null}
            {m.forwarded ? (
              <View style={styles.tag}>
                <Ionicons
                  name="arrow-redo-outline"
                  size={12}
                  color={BRAND.muted}
                  style={mirror()}
                />
                <Text
                  style={[
                    styles.tagText,
                    {color: BRAND.muted, fontStyle: 'italic'},
                  ]}>
                  {t('forwarded')}
                </Text>
              </View>
            ) : null}
            {m.reply ? (
              <Pressable
                style={styles.quote}
                onLongPress={hold}
                delayLongPress={HOLD}
                onPress={() => onQuote(m.reply!.id)}>
                <Text style={styles.quoteWho}>
                  {m.reply.sender === me
                    ? t('you')
                    : personOf(people, m.reply.sender).name}
                </Text>
                <Text numberOfLines={2} style={styles.quoteText}>
                  {m.reply.deleted
                    ? t('deleted.message')
                    : emojify(m.reply.body || m.reply.file || t('attachment'), 13)}
                </Text>
              </Pressable>
            ) : null}
            {pendingMedia ? (
              <PendingMedia m={m} progress={progress} onRetry={onRetry} />
            ) : f && !f.url ? (
              <View style={[styles.file, {width: media}]}>
                <Ionicons
                  name={m.failed ? 'alert-circle' : 'cloud-upload-outline'}
                  size={20}
                  color={m.failed ? BRAND.danger : BRAND.sub}
                />
                <View style={styles.grow}>
                  <Text numberOfLines={1} style={styles.fileName}>
                    {m.kind === 'voice' ? t('voice.message') : f.name}
                  </Text>
                  <Text style={styles.fileSize}>
                    {m.failed
                      ? t('not.sent')
                      : progress !== undefined
                      ? t('uploading.pct', {pct: Math.round(progress * 100), size: fileSize(f.size)})
                      : t('waiting.send', {size: fileSize(f.size)})}
                  </Text>
                  {progress !== undefined && !m.failed ? (
                    <View style={styles.track}>
                      <View
                        style={[
                          styles.fill,
                          {width: `${Math.round(progress * 100)}%`},
                        ]}
                      />
                    </View>
                  ) : null}
                </View>
              </View>
            ) : f && m.kind === 'image' ? (
              <Pressable onPress={() => onView(m)} onLongPress={hold} delayLongPress={HOLD}>
                <ChatImage
                  m={m}
                  pick={photoLink}
                  style={[
                    styles.image,
                    {
                      width: media,
                      aspectRatio:
                        f.width && f.height
                          ? Math.max(0.6, Math.min(1.8, f.width / f.height))
                          : 1.33,
                    },
                  ]}
                />
              </Pressable>
            ) : f && m.kind === 'voice' ? (
              <VoicePlayer m={m} me={me} memberCount={conv.memberCount} />
            ) : f && /^video\//.test(f.mime || '') ? (
              // The poster frame and length come from the panel a few seconds after sending.
              <Pressable
                onPress={() => onView(m)}
                onLongPress={hold}
                delayLongPress={HOLD}
                style={[
                  styles.video,
                  {width: media},
                  f.width && f.height
                    ? {height: undefined, aspectRatio: Math.max(0.6, Math.min(1.8, f.width / f.height))}
                    : null,
                ]}>
                {f.thumbnail ? (
                  <ChatImage
                    m={m}
                    pick={posterLink}
                    boxStyle={StyleSheet.absoluteFill}
                    style={styles.poster}
                    fallback={<View style={styles.posterGone} />}
                  />
                ) : null}
                <View style={styles.play}>
                  <Ionicons name="play" size={28} color="#fff" style={{marginLeft: 3}} />
                </View>
                {f.duration !== undefined ? (
                  <View style={styles.videoMeta}>
                    <Ionicons name="videocam" size={13} color="#fff" />
                    <Text style={styles.videoMetaText}>{mediaLength(f.duration)}</Text>
                    <Text style={[styles.videoMetaText, styles.grow, {textAlign: 'right'}]}>
                      {fileSize(f.size)}
                    </Text>
                  </View>
                ) : (
                  <Text style={styles.videoName} numberOfLines={1}>
                    {f.name} · {fileSize(f.size)}
                  </Text>
                )}
              </Pressable>
            ) : f ? (
              // A PDF opens in Messenger's viewer; another file is saved only when the panel allows it.
              <Pressable
                style={[styles.file, {width: media}]}
                onLongPress={hold}
                delayLongPress={HOLD}
                onPress={() =>
                  f.mime === 'application/pdf'
                    ? onView(m)
                    : f.canDownload !== false
                    ? saveFile(f, actions ? () => actions.freshFile(m) : undefined).catch(error =>
                        Alert.alert(t('download'), error.message),
                      )
                    : Alert.alert(t('downloads.not.permitted'))
                }>
                <Ionicons name="document-text" size={26} color={BRAND.accent} />
                <View style={{flex: 1}}>
                  <Text numberOfLines={1} style={styles.fileName}>
                    <Highlight text={f.name} match={match} />
                  </Text>
                  <FileSizeLine file={f} />
                </View>
                {f.mime === 'application/pdf' ? (
                  <Ionicons name="eye-outline" size={20} color={BRAND.sub} />
                ) : f.canDownload !== false ? (
                  <FileSaveIcon file={f} />
                ) : null}
              </Pressable>
            ) : null}
            {m.kind === 'poll' && m.poll ? (
              <PollCard
                m={m}
                me={me}
                people={people}
                canVote={!!canVote && !!onVote}
                onVote={(msg, options) => onVote?.(msg, options)}
              />
            ) : m.kind === 'location' && m.location ? (
              <LocationCard location={m.location} onHold={hold} holdDelay={HOLD} />
            ) : shown ? (
              m.sender === ASSISTANT ? (
                <AssistantText text={shown} names={mentionNames} meNames={meNames} onHold={hold} match={match} />
              ) : (
                <RichText text={shown} names={mentionNames} meNames={meNames} onHold={hold} match={match} />
              )
            ) : null}
            {m.link ? <LinkCard link={m.link} mine={mine} onHold={hold} /> : null}
            {m.sender === TICKETS_BOT && ticketNumber(m.body) ? <TicketLink name={ticketNumber(m.body)} body={m.body} me={me} /> : null}
            {m.translation ? (
              <Pressable style={styles.tag} onPress={() => onOriginal(m)} onLongPress={hold} delayLongPress={HOLD}>
                <Ionicons name="language" size={12} color={BRAND.muted} />
                <Text style={[styles.tagText, {color: BRAND.muted}]}>
                  {m.translation.lang === 'ar' ? t('translated.ar') : t('translated.en')} ·{' '}
                  <Text style={{color: BRAND.accent}}>{t('show.original')}</Text>
                </Text>
              </Pressable>
            ) : null}
          </>
        )}
        <View style={styles.meta}>
          {m.editedAt && !m.deleted ? (
            <Text style={styles.metaText} maxFontSizeMultiplier={META_FONT_LIMIT}>
              {t('edited')}
            </Text>
          ) : null}
          <Text style={styles.metaText} maxFontSizeMultiplier={META_FONT_LIMIT}>
            {time(m.createdAt)}
          </Text>
          {mine ? <Ticks state={state} /> : null}
        </View>
        {m.failed ? (
          <Text style={styles.failed}>
            {m.error ? t('not.sent.reason', {reason: m.error}) : t('not.sent.dot')}
            {pendingMedia ? '' : ` ${t('tap.retry')}`}
          </Text>
        ) : null}
      </Pressable>
      {m.reactions?.length ? (
        <Pressable
          accessibilityLabel={t('reactions')}
          hitSlop={6}
          onPress={() => onReactions?.(m)}
          onLongPress={hold}
          delayLongPress={HOLD}
          style={[
            styles.reactions,
            mine ? {alignSelf: 'flex-end'} : {alignSelf: 'flex-start'},
          ]}>
          <Text style={{fontSize: 13}}>
            {emojify([...new Set(m.reactions.map(r => r.emoji))].join(' '), 13)}
            {m.reactions.length > 1 ? ` ${m.reactions.length}` : ''}
          </Text>
        </Pressable>
      ) : null}
    </Pressable>
  );
});

// A file's size line; "Downloading…" while it saves, so nobody taps it again (downloads.ts).
function FileSizeLine({file}: {file: FileInfo}) {
  const busy = useSaving(file);
  return (
    <Text style={[styles.fileSize, busy && styles.fileBusy]}>
      {file.mime === 'application/pdf' ? 'PDF · ' : ''}
      {fileSize(file.size)}
      {busy ? ` · ${t('download.busy')}` : ''}
    </Text>
  );
}
function FileSaveIcon({file}: {file: FileInfo}) {
  return useSaving(file) ? (
    <ActivityIndicator size="small" color={BRAND.accent} accessibilityLabel={t('download.busy')} />
  ) : (
    <Ionicons name="download-outline" size={20} color={BRAND.sub} />
  );
}

const styles = StyleSheet.create({
  grow: {flex: 1},
  mentioned: {backgroundColor: '#fff8e8'},
  track: {
    height: 3,
    borderRadius: 2,
    backgroundColor: BRAND.line,
    marginTop: 4,
    overflow: 'hidden',
  },
  fill: {height: 3, backgroundColor: BRAND.accent},
  row: {paddingHorizontal: 10, marginTop: 2},
  left: {alignItems: 'flex-start'},
  right: {alignItems: 'flex-end'},
  bubble: {
    maxWidth: '82%',
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingTop: 6,
    paddingBottom: 4,
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowRadius: 1,
    shadowOffset: {width: 0, height: 1},
    elevation: 1,
  },
  mine: {backgroundColor: BRAND.mine},
  theirs: {backgroundColor: BRAND.theirs},
  flash: {borderWidth: 2, borderColor: '#f59e0b'},
  selectedRow: {backgroundColor: 'rgba(2, 132, 199, 0.2)'},
  who: {fontSize: 13, fontWeight: '700', marginBottom: 2},
  deleted: {fontStyle: 'italic', color: BRAND.muted},
  tag: {flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 2},
  tagText: {fontSize: 11.5, fontWeight: '600', color: BRAND.accent, flexShrink: 1},
  quote: {
    borderStartWidth: 3,
    borderStartColor: BRAND.accent,
    backgroundColor: 'rgba(0,0,0,0.05)',
    borderRadius: 6,
    padding: 6,
    marginBottom: 4,
  },
  quoteWho: {fontWeight: '700', color: BRAND.accent, fontSize: 12.5},
  quoteText: {color: BRAND.sub, fontSize: 13},
  image: {
    borderRadius: 8,
    marginBottom: 3,
    backgroundColor: '#dde3e6',
  },
  video: {
    height: 150,
    borderRadius: 8,
    backgroundColor: '#1f2c33',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 3,
  },
  poster: {width: '100%', height: '100%', borderRadius: 8},
  posterGone: {position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: 8, backgroundColor: '#1f2c33'},
  play: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  videoMeta: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingTop: 10,
    paddingBottom: 5,
    borderBottomLeftRadius: 8,
    borderBottomRightRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.3)',
  },
  videoMetaText: {color: '#fff', fontSize: 12, fontWeight: '600'},
  videoName: {
    position: 'absolute',
    bottom: 6,
    left: 8,
    right: 8,
    color: '#fff',
    fontSize: 12,
  },
  file: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 8,
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.05)',
    marginBottom: 3,
  },
  fileName: {color: BRAND.text, fontWeight: '600', flexShrink: 1},
  fileSize: {color: BRAND.muted, fontSize: 12},
  fileBusy: {color: BRAND.accent},
  meta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 4,
    marginTop: 1,
  },
  metaText: {fontSize: 11, color: BRAND.muted},
  failed: {color: BRAND.danger, fontSize: 11.5, marginTop: 2},
  pending: {overflow: 'hidden', backgroundColor: '#1f2a30'},
  pendingVideo: {alignItems: 'center', justifyContent: 'center', backgroundColor: '#1f2a30'},
  pendingShade: {position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: 'rgba(0,0,0,0.2)'},
  pendingText: {color: '#fff', fontSize: 12, fontWeight: '600', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, overflow: 'hidden', backgroundColor: 'rgba(0,0,0,0.45)'},
  retry: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 9, borderRadius: 20, backgroundColor: 'rgba(0,0,0,0.6)'},
  retryText: {color: '#fff', fontWeight: '700', fontSize: 14},
  reactions: {
    marginTop: -4,
    backgroundColor: '#fff',
    borderRadius: 12,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderWidth: 1,
    borderColor: BRAND.line,
  },
  sysWrap: {alignItems: 'center', marginVertical: 6},
  sys: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#fff',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    maxWidth: '86%',
  },
  sysText: {
    color: BRAND.sub,
    fontSize: 12.5,
    textAlign: 'center',
    flexShrink: 1,
  },
  sysTime: {color: BRAND.muted, fontSize: 11},
  sticker: {width: 160, height: 160, borderRadius: 10},
  stickerImage: {width: 160, height: 160},
  stickerWho: {marginStart: 4},
  stickerQuote: {maxWidth: 220, backgroundColor: '#fff'},
  stickerMeta: {
    position: 'absolute',
    bottom: 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(0,0,0,0.35)',
    borderRadius: 9,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  stickerTime: {fontSize: 11, color: '#fff'},
  stickerProgress: {
    position: 'absolute',
    left: 20,
    right: 20,
    top: 76,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(0,0,0,0.15)',
    overflow: 'hidden',
  },
});
