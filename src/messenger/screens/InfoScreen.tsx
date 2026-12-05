import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import {useFocusEffect} from '@react-navigation/native';
import type {StackScreenProps} from '@react-navigation/stack';
import {relay, uploadGroupImage} from '../api';
import {ASSISTANT, BRAND} from '../config';
import {convTitle, lastSeen, muted, personOf} from '../format';
import {useMessenger} from '../store';
import {useCalls} from '../calls';
import type {MessengerStack} from '../navigation';
import type {Person} from '../types';
import {Avatar} from '../components/Avatar';
import {Sheet, type SheetItem} from '../components/Sheet';
import {ReportModal, type ReportTarget} from '../components/ReportModal';
import {MediaRow} from './MediaScreen';
import {
  canEditInfo,
  filterMembers,
  onlyAdminsEdit,
  MEMBER_SEARCH_FROM,
  MUTE_CHOICES,
  muteUntil,
  mutedLabel,
  sortMembers,
  type Member,
} from '../groupInfo';
import {pickGroupPhoto} from '../groupPhoto';
import {fieldAlign, flipIcon, mirror, t, type StringKey} from '../i18n';

type SheetState =
  | {kind: 'member'; member: Member}
  | {kind: 'mute'}
  | {kind: 'editInfo'}
  | null;

// Contact info for a direct chat; group info, members and admin settings for a group.
export function InfoScreen({
  route,
  navigation,
}: StackScreenProps<MessengerStack, 'Info'>) {
  const {id} = route.params;
  const {messenger} = useMessenger();
  const calls = useCalls();
  const me = messenger.me;
  const c = messenger.convs.get(id);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState<SheetState>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [reporting, setReporting] = useState<ReportTarget | null>(null);

  // Leaving the group (exit, removed by an admin, or the group deleted) goes back to the
  // chat list, as in WhatsApp: this screen has nothing left to show or change.
  const gone = useRef(false);
  const backToList = useCallback(() => {
    if (gone.current) return;
    gone.current = true;
    navigation.popToTop();
  }, [navigation]);
  const was = useRef({had: !!c, left: !!c?.left});
  const exists = !!c;
  const left = !!c?.left;
  useEffect(() => {
    const before = was.current;
    was.current = {had: before.had || exists, left};
    if (before.had && (!exists || (left && !before.left))) backToList();
  }, [exists, left, backToList]);

  const load = useCallback(() => {
    if (c?.kind !== 'group' || gone.current) return;
    relay<{members: Member[]; people: Record<string, Person>}>(
      'conversations.members',
      {conversationId: id},
    )
      .then(result => {
        for (const [user, p] of Object.entries(result.people || {}))
          if (!messenger.people.get(user)?.employee)
            messenger.people.set(user, {...messenger.people.get(user), ...p});
        setMembers(result.members);
      })
      .catch(error => {
        if (!gone.current) Alert.alert(t('app.name'), error.message);
      });
  }, [c?.kind, id, messenger]);
  useFocusEffect(load); // again after "Add members"

  if (!c) return null;
  // Admins, then me, then by name; filtered by the search field (people is updated in place,
  // so this is worked out on every draw rather than memoised).
  const nameFor = (u: string) => personOf(messenger.people, u);
  const shown = members
    ? filterMembers(sortMembers(members, me, nameFor), query, me, nameFor)
    : null;

  const isGroup = c.kind === 'group';
  const admin = isGroup && c.role === 'admin' && !c.left;
  const editor = canEditInfo(c);
  const adminsEdit = isGroup && onlyAdminsEdit(c);
  const peer = c.peer ? personOf(messenger.people, c.peer) : undefined;
  const act = (operation: string, data: Record<string, unknown>) =>
    messenger
      .groupAction(operation, {conversationId: id, ...data})
      .then(load)
      .catch(error => Alert.alert(t('app.name'), error.message));
  const change = (data: Record<string, unknown>) =>
    messenger
      .settings(id, data)
      .catch(error => Alert.alert(t('app.name'), error.message));
  const saveInfo = (data: {title?: string; description?: string}) =>
    messenger.groupAction('groups.update', {conversationId: id, ...data});
  // A direct chat with a colleague (not my own notes or the assistant) can be
  // reported and blocked (App Store guideline 1.2).
  const person =
    c.kind === 'direct' && peer && peer.user !== ASSISTANT && peer.user !== me
      ? peer
      : undefined;
  const isBlocked = !!person && messenger.isBlocked(person.user);
  function toggleBlock() {
    if (!person) return;
    if (isBlocked)
      return messenger
        .unblock(person.user)
        .catch(error => Alert.alert(t('unblock'), error.message));
    Alert.alert(
      t('block.q', {name: person.name}),
      t('block.body', {name: person.name}),
      [
        {text: t('cancel'), style: 'cancel'},
        {
          text: t('block'),
          style: 'destructive',
          onPress: () =>
            messenger
              .block(person.user)
              .catch(error => Alert.alert(t('block'), error.message)),
        },
      ],
    );
  }

  // Whoever may edit the group's info (all members, or only admins) changes its picture.
  async function choosePhoto() {
    try {
      const picked = await pickGroupPhoto();
      if (!picked) return;
      setPhotoBusy(true);
      const file = await uploadGroupImage(id, picked);
      await messenger.groupAction('groups.image', {
        conversationId: id,
        fileId: file.id,
      });
    } catch (error: any) {
      Alert.alert(t('group.picture'), error?.message || t('group.picture.failed'));
    } finally {
      setPhotoBusy(false);
    }
  }
  function photoMenu() {
    Alert.alert(t('group.picture'), undefined, [
      {text: t('choose.gallery'), onPress: choosePhoto},
      ...(c?.image
        ? [
            {
              text: t('remove.picture'),
              style: 'destructive' as const,
              onPress: () =>
                messenger
                  .groupAction('groups.image', {
                    conversationId: id,
                    fileId: null,
                  })
                  .catch(error => Alert.alert(t('app.name'), error.message)),
            },
          ]
        : []),
      {text: t('cancel'), style: 'cancel' as const},
    ]);
  }
  function exitGroup() {
    Alert.alert(t('exit.group.q'), undefined, [
      {text: t('cancel'), style: 'cancel'},
      {
        text: t('exit'),
        style: 'destructive',
        onPress: () =>
          messenger
            .groupAction('groups.leave', {conversationId: id})
            .then(backToList)
            .catch(error => Alert.alert(t('app.name'), error.message)),
      },
    ]);
  }

  // A member's profile: Message and Call for everyone; admins also manage them.
  function memberItems(m: Member): SheetItem[] {
    const p = personOf(messenger.people, m.user);
    const direct = [...messenger.convs.values()].find(
      x => x.kind === 'direct' && x.peer === m.user,
    );
    const callsEnabled = !!messenger.state.limits?.callsEnabled;
    const call = (video: boolean) =>
      messenger
        .openDirect(m.user)
        .then(cid => calls.start(cid, video))
        .catch(error => Alert.alert(t('app.name'), error.message));
    const items: SheetItem[] = [
      {
        label: t('message.person', {name: p.name}),
        icon: 'chatbubble-outline',
        onPress: () =>
          messenger
            .openDirect(m.user)
            .then(cid => navigation.push('Chat', {id: cid}))
            .catch(error => Alert.alert(t('app.name'), error.message)),
      },
    ];
    if (callsEnabled)
      items.push(
        {label: t('call.voice'), icon: 'call-outline', onPress: () => call(false)},
        {label: t('call.video'), icon: 'videocam-outline', onPress: () => call(true)},
      );
    if (direct)
      items.push({
        label: t('view.contact.info'),
        icon: 'person-circle-outline',
        onPress: () => navigation.push('Info', {id: direct.id}),
      });
    if (admin)
      items.push(
        m.role === 'admin'
          ? {
              label: t('dismiss.admin'),
              icon: 'shield-outline',
              onPress: () => act('groups.admin', {user: m.user, admin: false}),
            }
          : {
              label: t('make.admin'),
              icon: 'shield-checkmark-outline',
              onPress: () => act('groups.admin', {user: m.user, admin: true}),
            },
        {
          label: t('remove.person', {name: p.name}),
          icon: 'person-remove-outline',
          danger: true,
          onPress: () =>
            Alert.alert(t('remove.person.q', {name: p.name}), undefined, [
              {text: t('cancel'), style: 'cancel'},
              {
                text: t('remove'),
                style: 'destructive',
                onPress: () => act('groups.remove', {user: m.user}),
              },
            ]),
        },
      );
    return items;
  }
  function memberHeader(m: Member) {
    const p = personOf(messenger.people, m.user);
    const work = [p.designation, p.department].filter(Boolean).join(' · ');
    return (
      <View style={styles.sheetHead}>
        <Avatar person={p} size={64} />
        <Text style={styles.sheetName}>{p.name}</Text>
        {work ? <Text style={styles.small}>{work}</Text> : null}
        {m.user.includes('@') ? (
          <Text style={styles.small} selectable>
            {m.user}
          </Text>
        ) : null}
        <Text style={styles.small}>{lastSeen(p)}</Text>
        {m.role === 'admin' ? <Text style={styles.tag}>{t('group.admin')}</Text> : null}
      </View>
    );
  }
  const sheetItems = (): SheetItem[] => {
    if (!sheet) return [];
    if (sheet.kind === 'member') return memberItems(sheet.member);
    if (sheet.kind === 'mute')
      return MUTE_CHOICES.map(choice => ({
        label: t(choice.label),
        icon: 'notifications-off-outline',
        onPress: () => change({mutedUntil: muteUntil(choice.hours)}),
      }));
    return [
      {
        label: t('all.members'),
        icon: adminsEdit ? 'radio-button-off' : 'radio-button-on',
        onPress: () => adminsEdit && act('groups.update', {onlyAdminsEdit: false}),
      },
      {
        label: t('only.admins'),
        icon: adminsEdit ? 'radio-button-on' : 'radio-button-off',
        onPress: () => !adminsEdit && act('groups.update', {onlyAdminsEdit: true}),
      },
    ];
  };
  const sheetHeader =
    sheet?.kind === 'member' ? (
      memberHeader(sheet.member)
    ) : sheet?.kind === 'editInfo' ? (
      <View style={styles.sheetIntro}>
        <Text style={styles.sheetTitle}>{t('edit.group.info')}</Text>
        <Text style={styles.small}>{t('edit.group.info.who')}</Text>
      </View>
    ) : sheet?.kind === 'mute' ? (
      <View style={styles.sheetIntro}>
        <Text style={styles.sheetTitle}>{t('mute.notifications')}</Text>
        <Text style={styles.small}>{t('mute.private')}</Text>
      </View>
    ) : undefined;

  const mutedNow = muted(c);
  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Pressable
          onPress={() => navigation.goBack()}
          style={{padding: 8}}
          accessibilityLabel={t('back')}>
          <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
        </Pressable>
        <Text style={styles.heading}>
          {isGroup ? t('group.info') : t('contact.info')}
        </Text>
      </View>
      <ScrollView
        style={styles.body}
        contentContainerStyle={{paddingBottom: 40}}
        keyboardShouldPersistTaps="handled">
        <View style={styles.profile}>
          {editor ? (
            <Pressable
              onPress={photoMenu}
              disabled={photoBusy}
              accessibilityLabel={t('change.group.picture')}>
              <Avatar group groupId={c.id} image={c.image} size={96} />
              <View style={styles.camera}>
                {photoBusy ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Ionicons name="camera" size={16} color="#fff" />
                )}
              </View>
            </Pressable>
          ) : (
            <Avatar
              person={peer}
              group={isGroup}
              groupId={c.id}
              image={c.image}
              size={96}
            />
          )}
          {isGroup ? (
            <EditableText
              label="field.group.name"
              value={c.title}
              canEdit={editor}
              maxLength={100}
              required
              textStyle={styles.title}
              inputStyle={styles.titleEdit}
              onSave={title => saveInfo({title})}
              center
            />
          ) : (
            <Text style={styles.title}>{convTitle(c, messenger.people)}</Text>
          )}
          <Text style={styles.sub}>
            {isGroup
              ? `${t('group')} · ${t('members', {n: members?.length ?? c.memberCount})}`
              : peer?.user === ASSISTANT
              ? t('assistant.role')
              : [peer?.designation, peer?.department]
                  .filter(Boolean)
                  .join(' · ')}
          </Text>
          {peer && peer.user !== ASSISTANT ? (
            <Text style={styles.sub}>{lastSeen(peer)}</Text>
          ) : null}
          {isGroup && !c.left && !editor ? (
            <Text style={styles.small}>{t('only.admins.edit')}</Text>
          ) : null}
        </View>

        {isGroup && (editor || c.description) ? (
          <View style={styles.card}>
            <EditableText
              label="field.description"
              value={c.description || ''}
              placeholder={t('add.group.description')}
              canEdit={editor}
              maxLength={500}
              multiline
              textStyle={styles.desc}
              inputStyle={styles.desc}
              onSave={description => saveInfo({description})}
            />
          </View>
        ) : null}

        {admin ? (
          <View style={styles.card}>
            <Text style={styles.section}>{t('group.settings')}</Text>
            <View style={styles.toggle}>
              <Text style={styles.rowText}>{t('only.admins.send.setting')}</Text>
              <Switch
                value={!!c.onlyAdminsSend}
                onValueChange={v => act('groups.update', {onlyAdminsSend: v})}
                trackColor={{true: BRAND.accent}}
              />
            </View>
            <Pressable
              style={styles.toggle}
              onPress={() => setSheet({kind: 'editInfo'})}
              accessibilityLabel={t('edit.group.info')}>
              <View style={{flex: 1}}>
                <Text style={styles.rowText}>{t('edit.group.info')}</Text>
                <Text style={styles.small}>
                  {adminsEdit ? t('only.admins') : t('all.members')} · {t('edit.group.info.what')}
                </Text>
              </View>
              <Ionicons name={flipIcon('chevron-forward')} size={18} color={BRAND.muted} />
            </Pressable>
          </View>
        ) : null}

        <MediaRow
          conversationId={id}
          onOpen={() => navigation.navigate('Media', {id})}
        />

        {isGroup ? (
          <View style={styles.card}>
            <Text style={styles.section}>
              {members ? t('members', {n: members.length}) : t('members.title')}
            </Text>
            {members && members.length > MEMBER_SEARCH_FROM ? (
              <View style={styles.search}>
                <Ionicons name="search" size={17} color={BRAND.muted} />
                <TextInput
                  style={[styles.searchInput, fieldAlign(query)]}
                  value={query}
                  onChangeText={setQuery}
                  placeholder={t('search.members')}
                  placeholderTextColor={BRAND.muted}
                  accessibilityLabel={t('search.members')}
                  autoCorrect={false}
                />
                {query ? (
                  <Pressable onPress={() => setQuery('')} accessibilityLabel={t('clear.search')}>
                    <Ionicons name="close-circle" size={17} color={BRAND.muted} />
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            {admin && !query ? (
              <Pressable
                style={styles.member}
                onPress={() => navigation.navigate('NewChat', {addTo: id})}>
                <View style={styles.add}>
                  <Ionicons name="person-add" size={20} color="#fff" />
                </View>
                <Text style={[styles.rowText, {fontWeight: '600'}]}>
                  {t('add.members')}
                </Text>
              </Pressable>
            ) : null}
            {!members ? (
              <ActivityIndicator style={{margin: 16}} color={BRAND.navy} />
            ) : null}
            {shown && query && !shown.length ? (
              <Text style={[styles.small, {padding: 16}]}>
                {t('no.members.match', {q: query.trim()})}
              </Text>
            ) : null}
            {shown?.map(m => {
              const p = personOf(messenger.people, m.user);
              return (
                <Pressable
                  key={m.user}
                  style={styles.member}
                  disabled={m.user === me}
                  accessibilityLabel={m.user === me ? t('you') : p.name}
                  onPress={() => setSheet({kind: 'member', member: m})}>
                  <Avatar person={p} size={42} />
                  <View style={{flex: 1}}>
                    <Text style={styles.rowText} numberOfLines={1}>
                      {m.user === me ? t('you') : p.name}
                    </Text>
                    {p.designation ? (
                      <Text style={styles.small} numberOfLines={1}>
                        {p.designation}
                      </Text>
                    ) : null}
                  </View>
                  {m.role === 'admin' ? (
                    <Text style={styles.tag}>{t('admin')}</Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        ) : null}

        <View style={styles.card}>
          <Pressable
            style={styles.action}
            accessibilityLabel={
              mutedNow ? t('unmute.notifications') : t('mute.notifications')
            }
            onPress={() =>
              mutedNow ? change({mutedUntil: null}) : setSheet({kind: 'mute'})
            }>
            <Ionicons
              name={
                mutedNow ? 'notifications-outline' : 'notifications-off-outline'
              }
              size={21}
              color={BRAND.sub}
            />
            <View style={{flex: 1}}>
              <Text style={styles.rowText}>
                {mutedNow ? t('unmute.notifications') : t('mute.notifications')}
              </Text>
              {mutedNow ? (
                <Text style={styles.small}>{mutedLabel(c.mutedUntil)}</Text>
              ) : null}
            </View>
          </Pressable>
          <Pressable
            style={styles.action}
            onPress={() =>
              Alert.alert(
                t('clear.messages.q'),
                t('clear.messages.body'),
                [
                  {text: t('cancel'), style: 'cancel'},
                  {
                    text: t('clear'),
                    style: 'destructive',
                    onPress: () => change({clear: true}),
                  },
                ],
              )
            }>
            <Ionicons name="trash-outline" size={21} color={BRAND.danger} />
            <Text style={[styles.rowText, {color: BRAND.danger}]}>
              {t('clear.messages')}
            </Text>
          </Pressable>
          {person ? (
            <Pressable
              style={styles.action}
              onPress={toggleBlock}
              accessibilityLabel={
                isBlocked
                  ? t('unblock.person', {name: person.name})
                  : t('block.person', {name: person.name})
              }>
              <Ionicons
                name={isBlocked ? 'checkmark-circle-outline' : 'ban-outline'}
                size={21}
                color={BRAND.danger}
              />
              <Text style={[styles.rowText, {color: BRAND.danger}]}>
                {isBlocked
                  ? t('unblock.person', {name: person.name})
                  : t('block.person', {name: person.name})}
              </Text>
            </Pressable>
          ) : null}
          {person ? (
            <Pressable
              style={styles.action}
              onPress={() =>
                setReporting({
                  user: person.user,
                  name: person.name,
                  conversationId: id,
                })
              }>
              <Ionicons name="flag-outline" size={21} color={BRAND.danger} />
              <Text style={[styles.rowText, {color: BRAND.danger}]}>
                {t('report.person', {name: person.name})}
              </Text>
            </Pressable>
          ) : null}
          {isGroup && !c.left ? (
            <Pressable
              style={styles.action}
              accessibilityLabel={t('exit.group')}
              onPress={exitGroup}>
              <Ionicons name="exit-outline" size={21} color={BRAND.danger} style={mirror()} />
              <Text style={[styles.rowText, {color: BRAND.danger}]}>
                {t('exit.group')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </ScrollView>
      <Sheet
        visible={!!sheet}
        onClose={() => setSheet(null)}
        header={sheetHeader}
        items={sheetItems()}
      />
      <ReportModal
        target={reporting}
        blocked={isBlocked}
        onBlock={user => messenger.block(user)}
        onClose={() => setReporting(null)}
      />
    </SafeAreaView>
  );
}

// A group's name or description: shown as text with a pencil; the pencil opens the field with
// Save (✓) and Cancel. While saving the field shows a spinner; on an error the typed text
// stays and the reason shows under it.
function EditableText({
  label,
  value,
  placeholder,
  canEdit,
  maxLength,
  multiline,
  required,
  center,
  textStyle,
  inputStyle,
  onSave,
}: {
  // The field's name in messages ("The group name can't be empty").
  label: StringKey;
  value: string;
  placeholder?: string;
  canEdit: boolean;
  maxLength: number;
  multiline?: boolean;
  required?: boolean;
  center?: boolean;
  textStyle: any;
  inputStyle: any;
  onSave: (value: string) => Promise<unknown>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // Someone else may lose the right to edit while the field is open (an admin restricted it).
  useEffect(() => {
    if (!canEdit) setEditing(false);
  }, [canEdit]);
  function start() {
    setDraft(value);
    setError('');
    setEditing(true);
  }
  function cancel() {
    if (saving) return;
    setEditing(false);
    setError('');
  }
  async function save() {
    const next = draft.trim();
    if (required && !next) return setError(t('field.empty', {field: t(label)}));
    if (next === value.trim()) return cancel();
    setSaving(true);
    setError('');
    try {
      await onSave(next);
      setEditing(false);
    } catch (e: any) {
      setError(e?.message || t('field.not.saved', {field: t(label)}));
    } finally {
      setSaving(false);
    }
  }
  const cap = t(label).charAt(0).toUpperCase() + t(label).slice(1);
  if (!editing)
    return (
      <View style={[styles.editRow, center && styles.editRowCenter]}>
        <Text
          style={[
            textStyle,
            center ? {flexShrink: 1} : {flex: 1},
            !value && {color: BRAND.muted},
          ]}>
          {value || (canEdit ? placeholder : '')}
        </Text>
        {canEdit ? (
          <Pressable
            onPress={start}
            hitSlop={10}
            style={styles.pencil}
            accessibilityLabel={t('field.edit', {field: t(label)})}>
            <Ionicons name="pencil" size={18} color={BRAND.accent} />
          </Pressable>
        ) : null}
      </View>
    );
  return (
    <View style={{alignSelf: 'stretch', paddingHorizontal: center ? 16 : 0}}>
      <View style={styles.editRow}>
        <TextInput
          style={[inputStyle, styles.editing, fieldAlign(draft)]}
          value={draft}
          onChangeText={text => {
            setDraft(text);
            if (error) setError('');
          }}
          maxLength={maxLength}
          multiline={multiline}
          autoFocus
          editable={!saving}
          placeholder={placeholder}
          placeholderTextColor={BRAND.muted}
          accessibilityLabel={cap}
          onSubmitEditing={multiline ? undefined : save}
        />
        {saving ? (
          <ActivityIndicator style={styles.pencil} color={BRAND.accent} />
        ) : (
          <>
            <Pressable
              onPress={save}
              hitSlop={8}
              style={styles.pencil}
              accessibilityLabel={t('field.save', {field: t(label)})}>
              <Ionicons name="checkmark" size={24} color={BRAND.accent} />
            </Pressable>
            <Pressable
              onPress={cancel}
              hitSlop={8}
              style={styles.pencil}
              accessibilityLabel={t('field.cancel', {field: t(label)})}>
              <Ionicons name="close" size={24} color={BRAND.muted} />
            </Pressable>
          </>
        )}
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Text style={styles.counter}>
        {draft.length}/{maxLength}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: BRAND.navy},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 6,
    paddingVertical: 8,
  },
  heading: {color: '#fff', fontSize: 18, fontWeight: '700'},
  body: {flex: 1, backgroundColor: BRAND.bg},
  camera: {
    position: 'absolute',
    end: 0,
    bottom: 0,
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: BRAND.navy,
    borderWidth: 2,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  profile: {
    alignItems: 'center',
    backgroundColor: '#fff',
    paddingVertical: 22,
    gap: 6,
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
    color: BRAND.text,
    textAlign: 'center',
    paddingHorizontal: 16,
  },
  titleEdit: {
    flex: 1,
    fontSize: 20,
    fontWeight: '700',
    color: BRAND.text,
    paddingVertical: 4,
  },
  editRow: {flexDirection: 'row', alignItems: 'center', gap: 4},
  editRowCenter: {justifyContent: 'center', paddingHorizontal: 16},
  editing: {
    flex: 1,
    borderBottomWidth: 2,
    borderBottomColor: BRAND.accent,
  },
  pencil: {padding: 8},
  error: {color: BRAND.danger, fontSize: 13, paddingHorizontal: 16, paddingTop: 4},
  counter: {
    color: BRAND.muted,
    fontSize: 11.5,
    textAlign: 'right',
    paddingHorizontal: 16,
  },
  sub: {color: BRAND.muted, fontSize: 14},
  card: {backgroundColor: '#fff', marginTop: 10, paddingVertical: 6},
  desc: {
    fontSize: 15,
    color: BRAND.text,
    paddingHorizontal: 16,
    paddingVertical: 10,
    minHeight: 44,
  },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  section: {
    color: BRAND.accent,
    fontWeight: '700',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 4,
    paddingHorizontal: 12,
    borderRadius: 20,
    backgroundColor: BRAND.bg,
  },
  searchInput: {flex: 1, fontSize: 15, color: BRAND.text, paddingVertical: 8},
  member: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  add: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowText: {fontSize: 15.5, color: BRAND.text, flexShrink: 1},
  small: {fontSize: 13, color: BRAND.muted},
  tag: {
    fontSize: 11.5,
    color: BRAND.accent,
    borderWidth: 1,
    borderColor: BRAND.accent,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  sheetHead: {
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 22,
    paddingTop: 12,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: BRAND.line,
  },
  sheetName: {fontSize: 18, fontWeight: '700', color: BRAND.text, marginTop: 6},
  sheetIntro: {
    paddingHorizontal: 22,
    paddingTop: 12,
    paddingBottom: 8,
    gap: 2,
  },
  sheetTitle: {fontSize: 16, fontWeight: '700', color: BRAND.text},
});
