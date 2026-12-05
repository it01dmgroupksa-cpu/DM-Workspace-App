import React, {useCallback, useEffect, useState} from 'react';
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
import * as ImagePicker from 'expo-image-picker';
import {relay, uploadGroupImage} from '../api';
import {ASSISTANT, BRAND} from '../config';
import {convTitle, lastSeen, muted, personOf} from '../format';
import {useMessenger} from '../store';
import type {MessengerStack} from '../navigation';
import type {Person} from '../types';
import {Avatar} from '../components/Avatar';
import {Sheet, type SheetItem} from '../components/Sheet';
import {ReportModal, type ReportTarget} from '../components/ReportModal';
import {MediaRow} from './MediaScreen';

type Member = {user: string; role: 'admin' | 'member'};

// Contact info for a direct chat; group info, members and admin settings for a group.
export function InfoScreen({
  route,
  navigation,
}: StackScreenProps<MessengerStack, 'Info'>) {
  const {id} = route.params;
  const {messenger} = useMessenger();
  const me = messenger.me;
  const c = messenger.convs.get(id);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [title, setTitle] = useState(c?.title || '');
  const [description, setDescription] = useState(c?.description || '');
  const [memberMenu, setMemberMenu] = useState<Member | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [reporting, setReporting] = useState<ReportTarget | null>(null);

  const load = useCallback(() => {
    if (c?.kind !== 'group') return;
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
      .catch(error => Alert.alert('Messenger', error.message));
  }, [c?.kind, id, messenger]);
  useFocusEffect(load); // again after "Add members"
  useEffect(() => {
    setTitle(c?.title || '');
    setDescription(c?.description || '');
  }, [c?.title, c?.description]);
  if (!c) return null;

  const admin = c.kind === 'group' && c.role === 'admin' && !c.left;
  const peer = c.peer ? personOf(messenger.people, c.peer) : undefined;
  const act = (operation: string, data: Record<string, unknown>) =>
    messenger
      .groupAction(operation, {conversationId: id, ...data})
      .then(load)
      .catch(error => Alert.alert('Messenger', error.message));
  const change = (data: Record<string, unknown>) =>
    messenger
      .settings(id, data)
      .catch(error => Alert.alert('Messenger', error.message));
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
        .catch(error => Alert.alert('Unblock', error.message));
    Alert.alert(
      `Block ${person.name}?`,
      `You won't see messages from ${person.name} in any chat, their calls won't ring, and you won't get notifications from this chat. HR is told about the block. You can unblock them here at any time.`,
      [
        {text: 'Cancel', style: 'cancel'},
        {
          text: 'Block',
          style: 'destructive',
          onPress: () =>
            messenger
              .block(person.user)
              .catch(error => Alert.alert('Block', error.message)),
        },
      ],
    );
  }

  // Any member can change the group's picture, not only admins.
  async function choosePhoto() {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.7,
      });
      if (result.canceled) return;
      const a = result.assets[0];
      setPhotoBusy(true);
      const file = await uploadGroupImage(id, {
        uri: a.uri,
        name: a.fileName || `group-${Date.now()}.jpg`,
        mime: a.mimeType || 'image/jpeg',
      });
      await messenger.groupAction('groups.image', {
        conversationId: id,
        fileId: file.id,
      });
    } catch (error: any) {
      Alert.alert('Group picture', error?.message || 'The picture could not be set.');
    } finally {
      setPhotoBusy(false);
    }
  }
  function photoMenu() {
    Alert.alert('Group picture', undefined, [
      {text: 'Choose from gallery', onPress: choosePhoto},
      ...(c?.image
        ? [
            {
              text: 'Remove picture',
              style: 'destructive' as const,
              onPress: () =>
                messenger
                  .groupAction('groups.image', {
                    conversationId: id,
                    fileId: null,
                  })
                  .catch(error => Alert.alert('Messenger', error.message)),
            },
          ]
        : []),
      {text: 'Cancel', style: 'cancel' as const},
    ]);
  }

  function memberItems(m: Member): SheetItem[] {
    const name = personOf(messenger.people, m.user).name;
    return [
      {
        label: `Message ${name}`,
        icon: 'chatbubble-outline',
        onPress: () =>
          messenger
            .openDirect(m.user)
            .then(cid => navigation.push('Chat', {id: cid})),
      },
      m.role === 'admin'
        ? {
            label: 'Dismiss as admin',
            icon: 'shield-outline',
            onPress: () => act('groups.admin', {user: m.user, admin: false}),
          }
        : {
            label: 'Make group admin',
            icon: 'shield-checkmark-outline',
            onPress: () => act('groups.admin', {user: m.user, admin: true}),
          },
      {
        label: `Remove ${name}`,
        icon: 'person-remove-outline',
        danger: true,
        onPress: () =>
          Alert.alert(`Remove ${name}?`, undefined, [
            {text: 'Cancel', style: 'cancel'},
            {
              text: 'Remove',
              style: 'destructive',
              onPress: () => act('groups.remove', {user: m.user}),
            },
          ]),
      },
    ];
  }

  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Pressable
          onPress={() => navigation.goBack()}
          style={{padding: 8}}
          accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={23} color="#fff" />
        </Pressable>
        <Text style={styles.heading}>
          {c.kind === 'group' ? 'Group info' : 'Contact info'}
        </Text>
      </View>
      <ScrollView
        style={styles.body}
        contentContainerStyle={{paddingBottom: 40}}
        keyboardShouldPersistTaps="handled">
        <View style={styles.profile}>
          {c.kind === 'group' && !c.left ? (
            <Pressable
              onPress={photoMenu}
              disabled={photoBusy}
              accessibilityLabel="Change group picture">
              <Avatar
                group
                groupId={c.id}
                image={c.image}
                size={96}
              />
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
              group={c.kind === 'group'}
              groupId={c.id}
              image={c.image}
              size={96}
            />
          )}
          {admin ? (
            <TextInput
              style={styles.titleEdit}
              value={title}
              onChangeText={setTitle}
              maxLength={100}
              onEndEditing={() =>
                title.trim() &&
                title.trim() !== c.title &&
                act('groups.update', {title: title.trim()})
              }
            />
          ) : (
            <Text style={styles.title}>{convTitle(c, messenger.people)}</Text>
          )}
          <Text style={styles.sub}>
            {c.kind === 'group'
              ? `Group · ${members?.length ?? c.memberCount} members`
              : peer?.user === ASSISTANT
              ? 'CEO assistant'
              : [peer?.designation, peer?.department]
                  .filter(Boolean)
                  .join(' · ')}
          </Text>
          {peer && peer.user !== ASSISTANT ? (
            <Text style={styles.sub}>{lastSeen(peer)}</Text>
          ) : null}
        </View>

        {admin ? (
          <View style={styles.card}>
            <TextInput
              style={styles.desc}
              value={description}
              onChangeText={setDescription}
              maxLength={500}
              multiline
              placeholder="Add a group description"
              placeholderTextColor={BRAND.muted}
              onEndEditing={() =>
                description !== (c.description || '') &&
                act('groups.update', {description})
              }
            />
            <View style={styles.toggle}>
              <Text style={styles.rowText}>Only admins can send messages</Text>
              <Switch
                value={!!c.onlyAdminsSend}
                onValueChange={v => act('groups.update', {onlyAdminsSend: v})}
                trackColor={{true: BRAND.accent}}
              />
            </View>
          </View>
        ) : c.description ? (
          <View style={styles.card}>
            <Text style={styles.rowText}>{c.description}</Text>
          </View>
        ) : null}

        <MediaRow
          conversationId={id}
          onOpen={() => navigation.navigate('Media', {id})}
        />

        {c.kind === 'group' ? (
          <View style={styles.card}>
            <Text style={styles.section}>
              {members ? `${members.length} members` : 'Members'}
            </Text>
            {admin ? (
              <Pressable
                style={styles.member}
                onPress={() => navigation.navigate('NewChat', {addTo: id})}>
                <View style={styles.add}>
                  <Ionicons name="person-add" size={20} color="#fff" />
                </View>
                <Text style={[styles.rowText, {fontWeight: '600'}]}>
                  Add members
                </Text>
              </Pressable>
            ) : null}
            {!members ? (
              <ActivityIndicator style={{margin: 16}} color={BRAND.navy} />
            ) : null}
            {members?.map(m => {
              const p = personOf(messenger.people, m.user);
              return (
                <Pressable
                  key={m.user}
                  style={styles.member}
                  disabled={m.user === me}
                  onPress={() =>
                    admin
                      ? setMemberMenu(m)
                      : messenger
                          .openDirect(m.user)
                          .then(cid => navigation.push('Chat', {id: cid}))
                  }>
                  <Avatar person={p} size={42} />
                  <View style={{flex: 1}}>
                    <Text style={styles.rowText} numberOfLines={1}>
                      {m.user === me ? 'You' : p.name}
                    </Text>
                    {p.designation ? (
                      <Text style={styles.small}>{p.designation}</Text>
                    ) : null}
                  </View>
                  {m.role === 'admin' ? (
                    <Text style={styles.tag}>Admin</Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        ) : null}

        <View style={styles.card}>
          <Pressable
            style={styles.action}
            onPress={() =>
              change({
                mutedUntil: muted(c)
                  ? null
                  : new Date(
                      Date.now() + 100 * 365 * 24 * 3_600_000,
                    ).toISOString(),
              })
            }>
            <Ionicons
              name={
                muted(c) ? 'notifications-outline' : 'notifications-off-outline'
              }
              size={21}
              color={BRAND.sub}
            />
            <Text style={styles.rowText}>
              {muted(c) ? 'Unmute notifications' : 'Mute notifications'}
            </Text>
          </Pressable>
          <Pressable
            style={styles.action}
            onPress={() =>
              Alert.alert(
                'Clear messages?',
                'Messages are removed for you only.',
                [
                  {text: 'Cancel', style: 'cancel'},
                  {
                    text: 'Clear',
                    style: 'destructive',
                    onPress: () => change({clear: true}),
                  },
                ],
              )
            }>
            <Ionicons name="trash-outline" size={21} color={BRAND.danger} />
            <Text style={[styles.rowText, {color: BRAND.danger}]}>
              Clear messages
            </Text>
          </Pressable>
          {person ? (
            <Pressable
              style={styles.action}
              onPress={toggleBlock}
              accessibilityLabel={
                isBlocked ? `Unblock ${person.name}` : `Block ${person.name}`
              }>
              <Ionicons
                name={isBlocked ? 'checkmark-circle-outline' : 'ban-outline'}
                size={21}
                color={BRAND.danger}
              />
              <Text style={[styles.rowText, {color: BRAND.danger}]}>
                {isBlocked ? `Unblock ${person.name}` : `Block ${person.name}`}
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
                Report {person.name}
              </Text>
            </Pressable>
          ) : null}
          {c.kind === 'group' && !c.left ? (
            <Pressable
              style={styles.action}
              onPress={() =>
                Alert.alert('Exit group?', undefined, [
                  {text: 'Cancel', style: 'cancel'},
                  {
                    text: 'Exit',
                    style: 'destructive',
                    onPress: () => act('groups.leave', {}),
                  },
                ])
              }>
              <Ionicons name="exit-outline" size={21} color={BRAND.danger} />
              <Text style={[styles.rowText, {color: BRAND.danger}]}>
                Exit group
              </Text>
            </Pressable>
          ) : null}
        </View>
      </ScrollView>
      <Sheet
        visible={!!memberMenu}
        onClose={() => setMemberMenu(null)}
        items={memberMenu ? memberItems(memberMenu) : []}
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
    right: 0,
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
    fontSize: 22,
    fontWeight: '700',
    color: BRAND.text,
    textAlign: 'center',
    borderBottomWidth: 2,
    borderBottomColor: BRAND.accent,
    minWidth: 200,
    paddingVertical: 4,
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
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  section: {
    color: BRAND.accent,
    fontWeight: '700',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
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
});
