import {expect, it, jest} from '@jest/globals';
jest.mock('expo-secure-store', () => ({}));
import {errorText, serverText} from '../src/messenger/session';

const msg = (message: string) => JSON.stringify({message});
const credit = JSON.stringify([
  msg('Credit limit has been crossed for customer <strong>Steel Force</strong> (120000/100000)'),
  msg('Please contact any of the following users to extend the credit limits for Steel Force: <br><br><ul><li>Ashfaq &amp; Co</li></ul>'),
]);

it('says every message ERP sent, so a credit limit names who can extend it', () => {
  const words =
    'Credit limit has been crossed for customer Steel Force (120000/100000)\nPlease contact any of the following users to extend the credit limits for Steel Force:\n• Ashfaq & Co';
  expect(serverText(credit)).toBe(words);
  expect(errorText({_server_messages: credit}, 417)).toBe(words);
});
it('falls back as before when ERP sent no message', () => {
  expect(serverText('not json')).toBe('');
  expect(errorText({}, 401)).toMatch(/Sign in again/);
  expect(errorText({exception: 'frappe.exceptions.X: no'}, 500)).toBe('frappe.exceptions.X: no');
});
