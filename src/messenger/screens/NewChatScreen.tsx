import React, {useEffect, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import type {StackScreenProps} from '@react-navigation/stack';
import {relay, uploadGroupImage} from '../api';
import {BRAND} from '../config';
import {fieldAlign, mirror, t} from '../i18n';
import {useMessenger} from '../store';
import type {MessengerStack} from '../navigation';
import {Picker, type Target} from '../components/Picker';
import {pickGroupPhoto, type PickedPhoto} from '../groupPhoto';
import {createList, knownList, updateList} from '../broadcasts';

// One screen for a new direct chat, a new group, adding people to a group, and making or editing a
// broadcast list (its name and recipients).
export function NewChatScreen({
  route,
  navigation,
}: StackScreenProps<MessengerStack, 'NewChat'>) {
  const {group, addTo, broadcast} = route.params || {};
  const {messenger} = useMessenger();
  const multiple = !!group || !!addTo || !!broadcast;
  // Editing a list: its name and recipients to start from.
  const editing = broadcast && broadcast !== 'new' ? knownList(broadcast) : null;
  const [selected, setSelected] = useState<Target[]>(() =>
    (editing?.members || []).map(user => ({user})),
  );
  const [title, setTitle] = useState(editing?.name || '');
  // Optional, for a new group: its picture (square) and description, set right after it is made.
  const [description, setDescription] = useState('');
  const [photo, setPhoto] = useState<PickedPhoto | null>(null);
  const [busy, setBusy] = useState(false);
  const [members, setMembers] = useState<Set<string> | undefined>();
  // Someone looking for a colleague: a directory more than 10 minutes old is asked for
  // again, so new staff and changed names show without a pull to refresh.
  useEffect(() => {
    void messenger.loadDirectory(false, 10 * 60_000);
  }, [messenger]);
  // People already in the group are left out of the list.
  useEffect(() => {
    if (!addTo) return;
    relay<{members: {user: string}[]}>('conversations.members', {
      conversationId: addTo,
    })
      .then(({members: list}) => setMembers(new Set(list.map(m => m.user))))
      .catch(() => setMembers(new Set()));
  }, [addTo]);

  async function toggle(target: Target) {
    if (!multiple) {
      setBusy(true);
      try {
        const id = await messenger.openDirect(target.user!);
        navigation.replace('Chat', {id});
      } catch (error: any) {
        Alert.alert(t('app.name'), error.message);
        setBusy(false);
      }
      return;
    }
    setSelected(s =>
      s.some(x => x.user === target.user)
        ? s.filter(x => x.user !== target.user)
        : [...s, target],
    );
  }
  async function choosePhoto() {
    try {
      const picked = await pickGroupPhoto();
      if (picked) setPhoto(picked);
    } catch (error: any) {
      Alert.alert(t('group.picture'), error?.message || t('picture.open.failed'));
    }
  }
  async function done() {
    const users = selected.map(x => x.user!);
    if (!users.length) return;
    if (group && !title.trim())
      return Alert.alert(t('new.group'), t('group.name.needed'));
    if (broadcast && !title.trim())
      return Alert.alert(t('new.broadcast'), t('broadcast.name.needed'));
    setBusy(true);
    try {
      if (broadcast) {
        if (editing) {
          await updateList(messenger.people, editing.id, {name: title.trim(), users});
          navigation.goBack();
        } else {
          const list = await createList(messenger.people, title.trim(), users);
          navigation.replace('Broadcast', {id: list.id});
        }
      } else if (addTo) {
        await messenger.groupAction('groups.add', {
          conversationId: addTo,
          users,
        });
        navigation.goBack();
      } else {
        const id = await messenger.createGroup(title.trim(), users);
        // The group exists now; a picture or description that fails is said, not undone.
        const failed: ('picture' | 'description')[] = [];
        if (photo)
          try {
            const file = await uploadGroupImage(id, photo);
            await messenger.groupAction('groups.image', {
              conversationId: id,
              fileId: file.id,
            });
          } catch {
            failed.push('picture');
          }
        if (description.trim())
          try {
            await messenger.groupAction('groups.update', {
              conversationId: id,
              description: description.trim(),
            });
          } catch {
            failed.push('description');
          }
        navigation.replace('Chat', {id});
        if (failed.length)
          Alert.alert(
            t('new.group'),
            failed.length === 2
              ? t('group.made.both.failed')
              : failed[0] === 'picture'
              ? t('group.made.picture.failed')
              : t('group.made.description.failed'),
          );
      }
    } catch (error: any) {
      Alert.alert(t('app.name'), error.message);
      setBusy(false);
    }
  }
  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Pressable
          onPress={() => navigation.goBack()}
          style={{padding: 8}}
          accessibilityLabel={t('back')}>
          <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
        </Pressable>
        <View style={{flex: 1}}>
          <Text style={styles.heading}>
            {broadcast
              ? editing
                ? t('broadcast.edit')
                : t('new.broadcast')
              : addTo
              ? t('add.members')
              : group
              ? t('new.group')
              : t('new.chat')}
          </Text>
          {multiple ? (
            <Text style={styles.sub}>{t('selected', {n: selected.length})}</Text>
          ) : null}
        </View>
      </View>
      <View style={styles.body}>
        {group ? (
          <View style={styles.groupHead}>
            <View style={styles.nameRow}>
              <Pressable
                onPress={() =>
                  photo
                    ? Alert.alert(t('group.picture'), undefined, [
                        {text: t('choose.another'), onPress: choosePhoto},
                        {
                          text: t('remove.picture'),
                          style: 'destructive',
                          onPress: () => setPhoto(null),
                        },
                        {text: t('cancel'), style: 'cancel'},
                      ])
                    : choosePhoto()
                }
                disabled={busy}
                style={styles.photo}
                accessibilityLabel={
                  photo ? t('change.group.picture') : t('add.group.picture')
                }>
                {photo ? (
                  <Image source={{uri: photo.uri}} style={styles.photoImage} />
                ) : (
                  <Ionicons name="camera" size={24} color="#fff" />
                )}
              </Pressable>
              <TextInput
                style={[styles.title, fieldAlign(title)]}
                value={title}
                onChangeText={setTitle}
                placeholder={t('group.name')}
                placeholderTextColor={BRAND.muted}
                maxLength={80}
              />
            </View>
            <TextInput
              style={[styles.description, fieldAlign(description)]}
              value={description}
              onChangeText={setDescription}
              placeholder={t('description.optional')}
              placeholderTextColor={BRAND.muted}
              maxLength={500}
              multiline
              accessibilityLabel={t('group.description')}
            />
          </View>
        ) : null}
        {broadcast ? (
          <View style={styles.groupHead}>
            <View style={styles.nameRow}>
              <View style={[styles.photo, {backgroundColor: BRAND.accent}]}>
                <Ionicons name="megaphone" size={24} color="#fff" />
              </View>
              <TextInput
                style={[styles.title, fieldAlign(title)]}
                value={title}
                onChangeText={setTitle}
                placeholder={t('broadcast.name')}
                placeholderTextColor={BRAND.muted}
                maxLength={100}
              />
            </View>
            <Text style={styles.hint}>{t('broadcast.hint')}</Text>
          </View>
        ) : null}
        {busy && !multiple ? (
          <ActivityIndicator style={{margin: 20}} color={BRAND.navy} />
        ) : null}
        {addTo && !members ? (
          <ActivityIndicator style={{margin: 20}} color={BRAND.navy} />
        ) : (
          <Picker
            people={messenger.people}
            me={messenger.me}
            exclude={members}
            multiple={multiple}
            selected={selected}
            onToggle={toggle}
            version={messenger.peopleVersion()}
            onRefresh={() => messenger.loadDirectory(true)}
          />
        )}
        {multiple && selected.length ? (
          <Pressable
            style={styles.fab}
            onPress={done}
            disabled={busy}
            accessibilityLabel={t('done')}>
            {busy ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Ionicons name="checkmark" size={26} color="#fff" />
            )}
          </Pressable>
        ) : null}
      </View>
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
  sub: {color: '#c7d2e0', fontSize: 12.5},
  body: {flex: 1, backgroundColor: '#fff'},
  groupHead: {padding: 12, paddingBottom: 0, gap: 8},
  hint: {color: BRAND.sub, fontSize: 13, lineHeight: 18},
  nameRow: {flexDirection: 'row', alignItems: 'center', gap: 12},
  photo: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: BRAND.muted,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  photoImage: {width: 52, height: 52},
  title: {
    flex: 1,
    borderBottomWidth: 2,
    borderBottomColor: BRAND.accent,
    fontSize: 17,
    paddingVertical: 8,
    color: BRAND.text,
  },
  description: {
    borderBottomWidth: 1,
    borderBottomColor: BRAND.line,
    fontSize: 15,
    paddingVertical: 6,
    maxHeight: 90,
    color: BRAND.text,
  },
  fab: {
    position: 'absolute',
    end: 20,
    bottom: 26,
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
  },
});
