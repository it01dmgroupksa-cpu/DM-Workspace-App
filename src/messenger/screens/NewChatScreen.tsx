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
import {useMessenger} from '../store';
import type {MessengerStack} from '../navigation';
import {Picker, type Target} from '../components/Picker';
import {pickGroupPhoto, type PickedPhoto} from '../groupPhoto';

// One screen for a new direct chat, a new group, and adding people to a group.
export function NewChatScreen({
  route,
  navigation,
}: StackScreenProps<MessengerStack, 'NewChat'>) {
  const {group, addTo} = route.params || {};
  const {messenger} = useMessenger();
  const multiple = !!group || !!addTo;
  const [selected, setSelected] = useState<Target[]>([]);
  const [title, setTitle] = useState('');
  // Optional, for a new group: its picture (square) and description, set right after it is made.
  const [description, setDescription] = useState('');
  const [photo, setPhoto] = useState<PickedPhoto | null>(null);
  const [busy, setBusy] = useState(false);
  const [members, setMembers] = useState<Set<string> | undefined>();
  // People already in the group are left out of the list.
  useEffect(() => {
    if (!addTo) return;
    relay<{members: {user: string}[]}>('conversations.members', {
      conversationId: addTo,
    })
      .then(({members: list}) => setMembers(new Set(list.map(m => m.user))))
      .catch(() => setMembers(new Set()));
  }, [addTo]);

  async function toggle(t: Target) {
    if (!multiple) {
      setBusy(true);
      try {
        const id = await messenger.openDirect(t.user!);
        navigation.replace('Chat', {id});
      } catch (error: any) {
        Alert.alert('Messenger', error.message);
        setBusy(false);
      }
      return;
    }
    setSelected(s =>
      s.some(x => x.user === t.user)
        ? s.filter(x => x.user !== t.user)
        : [...s, t],
    );
  }
  async function choosePhoto() {
    try {
      const picked = await pickGroupPhoto();
      if (picked) setPhoto(picked);
    } catch (error: any) {
      Alert.alert('Group picture', error?.message || 'The picture could not be opened.');
    }
  }
  async function done() {
    const users = selected.map(t => t.user!);
    if (!users.length) return;
    if (group && !title.trim())
      return Alert.alert('New group', 'Give the group a name.');
    setBusy(true);
    try {
      if (addTo) {
        await messenger.groupAction('groups.add', {
          conversationId: addTo,
          users,
        });
        navigation.goBack();
      } else {
        const id = await messenger.createGroup(title.trim(), users);
        // The group exists now; a picture or description that fails is said, not undone.
        const failed: string[] = [];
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
            'New group',
            `The group was made, but its ${failed.join(' and ')} could not be set. Add it from Group info.`,
          );
      }
    } catch (error: any) {
      Alert.alert('Messenger', error.message);
      setBusy(false);
    }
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
        <View style={{flex: 1}}>
          <Text style={styles.heading}>
            {addTo ? 'Add members' : group ? 'New group' : 'New chat'}
          </Text>
          {multiple ? (
            <Text style={styles.sub}>{selected.length} selected</Text>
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
                    ? Alert.alert('Group picture', undefined, [
                        {text: 'Choose another', onPress: choosePhoto},
                        {
                          text: 'Remove picture',
                          style: 'destructive',
                          onPress: () => setPhoto(null),
                        },
                        {text: 'Cancel', style: 'cancel'},
                      ])
                    : choosePhoto()
                }
                disabled={busy}
                style={styles.photo}
                accessibilityLabel={
                  photo ? 'Change group picture' : 'Add group picture'
                }>
                {photo ? (
                  <Image source={{uri: photo.uri}} style={styles.photoImage} />
                ) : (
                  <Ionicons name="camera" size={24} color="#fff" />
                )}
              </Pressable>
              <TextInput
                style={styles.title}
                value={title}
                onChangeText={setTitle}
                placeholder="Group name"
                placeholderTextColor={BRAND.muted}
                maxLength={80}
              />
            </View>
            <TextInput
              style={styles.description}
              value={description}
              onChangeText={setDescription}
              placeholder="Description (optional)"
              placeholderTextColor={BRAND.muted}
              maxLength={500}
              multiline
              accessibilityLabel="Group description"
            />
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
            accessibilityLabel="Done">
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
    right: 20,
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
