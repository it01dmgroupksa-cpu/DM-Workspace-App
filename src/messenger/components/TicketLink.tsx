import React, {useState} from 'react';
import {Pressable, StyleSheet, Text} from 'react-native';
import {BRAND} from '../config';
import {t} from '../i18n';
import {ticketAsks} from '../itTickets';
import {TicketsSheet} from './TicketSheets';

// Under the bot's short messages about a ticket ("💬 Nuzair …"): opens that ticket. What someone types in this chat
// reaches nobody, so a question or an answer says "Reply in ticket".
export function TicketLink({name, body, me}: {name: string; body: string; me: string}) {
  const [open, setOpen] = useState(false);
  const asks = ticketAsks(body);
  const label = t(asks ? 'tk.link.reply' : 'tk.card.open');
  return (
    <>
      <Pressable style={[styles.button, !asks && styles.plain]} onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={label}>
        <Text style={asks ? styles.text : styles.plainText}>{label}</Text>
      </Pressable>
      {open ? <TicketsSheet me={me} first={name} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  button: {alignSelf: 'flex-start', backgroundColor: BRAND.accent, borderRadius: 18, paddingHorizontal: 16, minHeight: 40, justifyContent: 'center', borderWidth: 1, borderColor: BRAND.accent, marginTop: 8},
  text: {color: '#fff', fontWeight: '600'},
  plain: {backgroundColor: 'transparent', borderColor: BRAND.line},
  plainText: {color: BRAND.text, fontWeight: '600'},
});
