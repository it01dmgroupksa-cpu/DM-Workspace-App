import React, {useState} from 'react';
import {ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {ASSISTANT, BRAND, FORMS_BOT, REQUESTS_BOT, STATEMENTS_BOT, TICKETS_BOT} from '../config';
import {personOf} from '../format';
import {t} from '../i18n';
import {serviceChats} from '../services';
import type {useMessenger} from '../store';
import type {Conversation} from '../types';
import {Avatar} from '../components/Avatar';
import {GeneralRequestSheet} from '../components/GeneralRequestSheet';
import {NewTicketSheet, TicketsSheet} from '../components/TicketSheets';
import {NewStatementSheet, StatementsSheet} from '../components/StatementSheets';
import {FormsSheet, NewFormSheet} from '../components/DmFormSheets';

// The Services tab: a card for each bot this person has a chat with. General requests starts a request or
// shows the latest ones straight from here; the others open their chat. The chats stay in Chats as well.
export function ServicesList({
  messenger,
  onOpen,
}: {
  messenger: ReturnType<typeof useMessenger>['messenger'];
  onOpen: (id: string) => void;
}) {
  const [requestOpen, setRequestOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const config = messenger.state.generalRequests;
  const ticketsConfig = messenger.state.itTickets;
  const [ticketSheet, setTicketSheet] = useState<'new' | 'list' | null>(null);
  const statementsConfig = messenger.state.statements;
  const [soaSheet, setSoaSheet] = useState<'new' | 'list' | null>(null);
  const formsConfig = messenger.state.dmForms;
  const [formSheet, setFormSheet] = useState<'new' | 'list' | null>(null);
  const chats = serviceChats(messenger.convs.values(), messenger.state.bots);

  // The panel posts the newest requests into the bot's chat, which then opens on them.
  async function myRequests(id: string) {
    if (loading) return;
    setLoading(true);
    try {
      await messenger.requestHistory();
      onOpen(id);
    } catch (e: any) {
      Alert.alert(t('app.name'), e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }
  const about = (c: Conversation) =>
    c.peer === REQUESTS_BOT
      ? t(ticketsConfig ? 'services.requests.about.noit' : 'services.requests.about')
      : c.peer === TICKETS_BOT
      ? t('tk.bot.role')
      : c.peer === STATEMENTS_BOT
      ? t('soa.bot.role')
      : c.peer === FORMS_BOT
      ? t('df.bot.role')
      : c.peer === ASSISTANT
      ? t('services.assistant.about')
      : personOf(messenger.people, c.peer!).designation || '';

  return (
    <>
      <ScrollView style={styles.list} contentContainerStyle={styles.content}>
        {chats.map(c => {
          const p = personOf(messenger.people, c.peer!);
          const requests = !!config && c.id === config.conversationId;
          const tickets = !!ticketsConfig && c.id === ticketsConfig.conversationId;
          const soa = !!statementsConfig && c.id === statementsConfig.conversationId;
          const forms = !!formsConfig && c.id === formsConfig.conversationId;
          return (
            <View key={c.id} style={styles.card}>
              <Pressable
                style={({pressed}) => [styles.top, pressed && styles.pressed]}
                onPress={() => onOpen(c.id)}
                accessibilityRole="button"
                accessibilityLabel={p.name}>
                <Avatar person={p} />
                <View style={styles.body}>
                  <Text style={styles.name} numberOfLines={1}>{p.name}</Text>
                  {about(c) ? <Text style={styles.about} numberOfLines={2}>{about(c)}</Text> : null}
                </View>
                {c.unread ? <Text style={styles.badge}>{c.unread > 99 ? '99+' : c.unread}</Text> : null}
              </Pressable>
              <View style={styles.buttons}>
                {requests ? (
                  <>
                    <Pressable style={[styles.btn, styles.main]} onPress={() => setRequestOpen(true)} accessibilityRole="button">
                      <Ionicons name="add-circle-outline" size={20} color="#fff" />
                      <Text style={[styles.label, styles.mainLabel]}>{t('gr.new')}</Text>
                    </Pressable>
                    <Pressable style={styles.btn} onPress={() => myRequests(c.id)} disabled={loading} accessibilityRole="button">
                      {loading ? (
                        <ActivityIndicator size="small" color={BRAND.accent} />
                      ) : (
                        <Ionicons name="time-outline" size={20} color={BRAND.accent} />
                      )}
                      <Text style={styles.label}>{t('services.requests.mine')}</Text>
                    </Pressable>
                  </>
                ) : tickets ? (
                  <>
                    <Pressable style={[styles.btn, styles.main]} onPress={() => setTicketSheet('new')} accessibilityRole="button">
                      <Ionicons name="add-circle-outline" size={20} color="#fff" />
                      <Text style={[styles.label, styles.mainLabel]}>{t('tk.new')}</Text>
                    </Pressable>
                    <Pressable style={styles.btn} onPress={() => setTicketSheet('list')} accessibilityRole="button">
                      <Ionicons name="time-outline" size={20} color={BRAND.accent} />
                      <Text style={styles.label}>{t('tk.mine')}</Text>
                    </Pressable>
                  </>
                ) : soa ? (
                  <>
                    <Pressable style={[styles.btn, styles.main]} onPress={() => setSoaSheet('new')} accessibilityRole="button">
                      <Ionicons name="add-circle-outline" size={20} color="#fff" />
                      <Text style={[styles.label, styles.mainLabel]}>{t('soa.new')}</Text>
                    </Pressable>
                    <Pressable style={styles.btn} onPress={() => setSoaSheet('list')} accessibilityRole="button">
                      <Ionicons name="time-outline" size={20} color={BRAND.accent} />
                      <Text style={styles.label}>{t('soa.mine')}</Text>
                    </Pressable>
                  </>
                ) : forms ? (
                  <>
                    <Pressable style={[styles.btn, styles.main]} onPress={() => setFormSheet('new')} accessibilityRole="button">
                      <Ionicons name="add-circle-outline" size={20} color="#fff" />
                      <Text style={[styles.label, styles.mainLabel]}>{t('df.new')}</Text>
                    </Pressable>
                    <Pressable style={styles.btn} onPress={() => setFormSheet('list')} accessibilityRole="button">
                      <Ionicons name="time-outline" size={20} color={BRAND.accent} />
                      <Text style={styles.label}>{t('df.mine')}</Text>
                    </Pressable>
                  </>
                ) : (
                  <Pressable style={styles.btn} onPress={() => onOpen(c.id)} accessibilityRole="button">
                    <Text style={styles.label}>{t('services.open')}</Text>
                  </Pressable>
                )}
              </View>
            </View>
          );
        })}
        {!chats.length ? <Text style={styles.empty}>{t('services.none')}</Text> : null}
      </ScrollView>
      {config ? <GeneralRequestSheet config={config} open={requestOpen} onClose={() => setRequestOpen(false)} /> : null}
      {formsConfig && formSheet === 'new' ? <NewFormSheet onClose={() => setFormSheet(null)} /> : null}
      {formsConfig && formSheet === 'list' ? <FormsSheet onClose={() => setFormSheet(null)} /> : null}
      {statementsConfig && soaSheet === 'new' ? <NewStatementSheet onClose={() => setSoaSheet(null)} /> : null}
      {statementsConfig && soaSheet === 'list' ? <StatementsSheet onClose={() => setSoaSheet(null)} /> : null}
      {ticketsConfig && ticketSheet === 'new' ? <NewTicketSheet config={ticketsConfig} onClose={() => setTicketSheet(null)} /> : null}
      {ticketsConfig && ticketSheet === 'list' ? <TicketsSheet me={messenger.state.me?.user ?? ''} onClose={() => setTicketSheet(null)} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  list: {flex: 1, backgroundColor: BRAND.bg},
  content: {padding: 12, gap: 12},
  card: {backgroundColor: '#fff', borderRadius: 16, padding: 12, gap: 12},
  top: {flexDirection: 'row', alignItems: 'center', gap: 12},
  pressed: {opacity: 0.6},
  body: {flex: 1, gap: 2},
  name: {fontSize: 16.5, fontWeight: '700', color: BRAND.text},
  about: {fontSize: 13.5, color: BRAND.sub},
  badge: {
    minWidth: 20,
    textAlign: 'center',
    backgroundColor: BRAND.accent,
    color: '#fff',
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 10,
    overflow: 'hidden',
  },
  buttons: {flexDirection: 'row', gap: 8},
  btn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 46,
    paddingHorizontal: 8,
    borderRadius: 14,
    backgroundColor: '#e8eefc',
  },
  main: {backgroundColor: BRAND.accent},
  label: {fontSize: 14.5, fontWeight: '700', color: BRAND.accent},
  mainLabel: {color: '#fff'},
  empty: {textAlign: 'center', color: BRAND.muted, marginTop: 40},
});
