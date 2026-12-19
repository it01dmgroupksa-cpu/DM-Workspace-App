// Values the check must catch are joined at runtime, so this file itself passes the identity scan.
const { scanLine, parseAllowlist, phoneKey, mask, addedLines, ipRule } = require('../scripts/check-identity');

const j = (...parts) => parts.join('');
const none = parseAllowlist('');
const scan = (line, list = none) => scanLine('src/a.ts', line, list).map(f => f.rule);

describe('check-identity', () => {
  test('flags email addresses, but not example domains or file names', () => {
    const staff = j('ali.hassan', '@', 'acme-trading', '.com');
    const personal = j('it.desk', '@', 'gmail', '.com');
    expect(scan(`const CEO = ['${staff}'];`)).toEqual(['email address']);
    expect(scan(`// write to ${personal}`)).toEqual(['email address']);
    expect(scan(j("user: 'SARA", '@', "ACME-TRADING.COM '"))).toEqual(['email address']);
    expect(scan("user: 'sara@example.com', other: 'omar@mail.example', x: 'a@b.test'")).toEqual([]);
    expect(scan("require('./icon@2x.png'); import x from '@scope/pkg@1.2.3';")).toEqual([]);
  });

  test('the allowlist: one address, a whole domain with its subdomains', () => {
    const list = parseAllowlist(j('@dm.sa\n', 'help', '@', 'acme-trading.com   # the support mailbox\n'));
    expect(scan("'omar@dm.sa', 'sara.ali@mail-01.dm.sa'", list)).toEqual([]);
    expect(scan(j("'help", '@', "acme-trading.com'"), list)).toEqual([]);
    expect(scan(j("'boss", '@', "acme-trading.com'"), list)).toEqual(['email address']);
    expect(scan(j("'omar", '@', "dm.sa.evil.com'"), list)).toEqual(['email address']);
  });

  test('flags Saudi mobiles in any spelling and international numbers', () => {
    const local = j('05', '67654321');
    expect(scan(`phone: '${local}'`)).toEqual(['phone number']);
    expect(scan(`phone: '${j('056 765', ' 4321')}'`)).toEqual(['phone number']);
    expect(scan(`phone: '${j('9665', '67654321')}'`)).toEqual(['phone number']);
    expect(scan(`call ${j('+966 56', ' 765 4321')} now`)).toEqual(['phone number']);
    expect(scan(`India ${j('+91 98', '765 43210')}`)).toEqual(['phone number']);
    expect(scan(`UAE ${j('00971 5', '0 765 4321')}`)).toEqual(['phone number']);
    // Arabic-Indic digits are digits too.
    expect(scan(`رقمي ${j('٠٥٦٧', '٦٥٤٣٢١')}`)).toEqual(['phone number']);
  });

  test('flags numbers after "=", in query strings and in WhatsApp links', () => {
    const n = j('05', '67654321');
    const intl = j('9665', '67654321');
    expect(scan(`SUPPORT_PHONE=${n}`)).toEqual(['phone number']);
    expect(scan(`WHATSAPP=+${intl}`)).toEqual(['phone number']);
    expect(scan(`const phone = ${n};`)).toEqual(['phone number']);
    expect(scan(`'https://example.com/call?phone=${n}&x=1'`)).toEqual(['phone number']);
    expect(scan(`'https://example.com/call?id=7&phone=${intl}'`)).toEqual(['phone number']);
    expect(scan(`'https://wa.me/${intl}'`)).toEqual(['phone number']);
    expect(scan(`'https://wa.me/+${intl}?text=hi'`)).toEqual(['phone number']);
    expect(scan(`'https://api.whatsapp.com/send?phone=${intl}'`)).toEqual(['phone number']);
    expect(scan(`'whatsapp://send?phone=${intl}'`)).toEqual(['phone number']);
    expect(scan(`tel:${n}`)).toEqual(['phone number']);
    // Still codes, not numbers: a path segment after a word, a document code, a number with a suffix.
    expect(scan(`'https://example.com/a/${n}', 'SO/${n}', 'INV-${n}', 'id=${n}-12'`)).toEqual([]);
  });

  test('leaves document numbers, ids, hashes and allowlisted numbers alone', () => {
    const n = j('05', '67654321');
    expect(scan(`'INV-${n}', '#${n}', 'SO/${n}', '${n}-12', 'x${n}'`)).toEqual([]);
    expect(scan("'SINV-2024-00123', 'COLV-2026-00001', at: 1734005512345, ratio: 0.0567654321")).toEqual([]);
    expect(scan(`"integrity": "sha512-ab+${j('9665', '67654321')}0000=="`)).toEqual([]);
    const list = parseAllowlist('0551234567\n+971 50 123 4567');
    expect(scan("'0551234567', '055 123 4567', '+966 55 123 4567', '966551234567', '+971501234567'", list)).toEqual([]);
    expect(phoneKey('+966 55 123 4567')).toBe(phoneKey('0551234567'));
    expect(phoneKey('00966551234567')).toBe('551234567');
  });

  test('flags internal and public IP addresses, not loopback, versions or documentation ranges', () => {
    expect(scan(`host: '${j('10.', '88.0.2')}'`)).toEqual(['internal IP address']);
    expect(scan(`'${j('192.', '168.1.81')}:8089'`)).toEqual(['internal IP address']);
    expect(scan(`'${j('172.', '20.4.9')}'`)).toEqual(['internal IP address']);
    expect(scan(`ssh ubuntu@${j('52.', '14.200.9')}`)).toEqual(['IP address']);
    expect(scan("'127.0.0.1', '0.0.0.0', '203.0.113.5', '255.255.255.0'")).toEqual([]);
    expect(scan("gem 'activesupport', '>= 6.1.7.5'; version: '1.2.3.4'; a.b.c.1.2.3.4.5")).toEqual([]);
    expect(ipRule([999, 1, 1, 1])).toBeNull();
  });

  test('an address after "=" or "==" is an address: env lines, assignments and comparisons', () => {
    expect(scan(`SERVER_IP=${j('15.', '184.12.34')}`)).toEqual(['IP address']);
    expect(scan(`export const PANEL = "${j('15.', '185.1.1')}";`)).toEqual(['IP address']);
    expect(scan(`const UCM_IP = '${j('10.', '88.0.2')}';`)).toEqual(['internal IP address']);
    expect(scan(`host = ${j('10.', '0.0.5')}`)).toEqual(['internal IP address']);
    expect(scan(`if (ip == '${j('172.', '16.0.1')}') return;`)).toEqual(['internal IP address']);
    expect(scan(`ok = ip === '${j('192.', '168.0.9')}' || ip != '${j('10.', '1.2.3')}'`)).toEqual([
      'internal IP address',
      'internal IP address',
    ]);
  });

  test('versions stay versions: after a range operator, the word version or a "v"', () => {
    const versions = [
      "gem 'rails', '>= 6.1.7.5'",
      "'<= 2.0.0.1', '~> 1.2.3.4', '^1.2.3.4', '~1.2.3.4', '< 7.1.0.0', '> 7.1.0.0'",
      "version: '1.2.3.4'",
      'appVersion = 1.2.3.4',
      'APP_VERSION=1.2.3.4',
      '"version": "1.2.3.4"',
      'v1.2.3.4 and release-v2.3.4.5',
    ];
    for (const line of versions) expect([line, scan(line)]).toEqual([line, []]);
  });

  test('flags internal host names', () => {
    expect(scan(`'${j('ec2-', '52-14-200-9')}.me-south-1.compute.amazonaws.com'`)).toEqual(['server host name']);
    expect(scan(`ubuntu@${j('ip-', '10-0-1-5')}`)).toEqual(['internal host name']);
    expect(scan(`url: 'http://${j('ucm.office', '.lan')}:8089/api'`)).toEqual(['internal host name']);
    expect(scan(`'https://${j('erp.', 'internal')}/app'`)).toEqual(['internal host name']);
    expect(scan('"$(SRCROOT)/.xcode.env.local"; obj.internal = 1')).toEqual([]);
  });

  test('flags Saudi landlines, bracketed prefixes and the 920 and 800 numbers', () => {
    expect(scan(`office ${j('012 765', ' 4321')} ext 3`)).toEqual(['phone number']);
    expect(scan(`tel: '${j('01376', '54321')}'`)).toEqual(['phone number']);
    expect(scan(`tel: '${j('96614', '7654321')}'`)).toEqual(['phone number']);
    expect(scan(`mobile ${j('(056) 765', ' 4321')}`)).toEqual(['phone number']);
    expect(scan(`landline ${j('(017) 765', '-4321')}`)).toEqual(['phone number']);
    expect(scan(`unified ${j('9200', '76543')} or ${j('920 076', ' 543')}`)).toEqual(['phone number', 'phone number']);
    expect(scan(`toll-free ${j('800 765', ' 4321')}`)).toEqual(['phone number']);
    expect(mask('phone number', j('(056) 765', ' 4321'))).toBe('0567…21');
    // Not phone numbers: the digits in order, an area code that doesn't exist, codes and longer numbers.
    expect(scan("const DIGITS = '0123456789'; hex: '0123456789abcdef'")).toEqual([]);
    expect(scan(`'${j('0157', '654321')}', 'INV-${j('0127', '654321')}', '${j('9200', '765432')}'`)).toEqual([]);
    expect(scan(`ratio: 0.${j('0127', '654321')}, '#${j('800', '7654321')}'`)).toEqual([]);
    // The allowlist takes every spelling of a number.
    const list = parseAllowlist(j('012 765', ' 4321\n', '9200', '76543'));
    expect(scan(`'${j('(012) 765', '-4321')}', '${j('96612', '7654321')}', '${j('920 076', ' 543')}'`, list)).toEqual([]);
  });

  test('flags internal host names written as values, not properties in code', () => {
    expect(scan(`host: ${j('db', '.internal')}`)).toEqual(['internal host name']);
    expect(scan(`HOST=${j('panel', '.lan')}\r`)).toEqual(['internal host name']);
    expect(scan(`server: '${j('ucm.office', '.corp')}:8089'`)).toEqual(['internal host name']);
    expect(scan(`see "${j('wiki', '.intranet')}/page"`)).toEqual(['internal host name']);
    expect(scan(`printer = ${j('hp-2', '.local')}`)).toEqual(['internal host name']);
    expect(scan(`nas: ${j('nas.office', '.home.arpa')}`)).toEqual(['internal host name']);
    expect(scan('if (iface.internal && !addr.local) return cfg.lan;')).toEqual([]);
    expect(scan("storage.local.get(); require('./.env.local'); obj.internal = 1")).toEqual([]);
    expect(scan(`HOST=${j('build', '.lan')}`, parseAllowlist(j('build', '.lan')))).toEqual([]);
  });

  test('flags unique local and link-local IPv6 addresses, not other uses of colons', () => {
    expect(scan(`addr: '${j('fd12', ':3456:789a::1')}'`)).toEqual(['internal IP address']);
    expect(scan(`${j('fe80', '::1')}%wlan0`)).toEqual(['internal IP address']);
    expect(scan(j('FDFD', ':1:2:3:4:5:6:7'))).toEqual(['internal IP address']);
    expect(scan("std::string; Foo::class; color: '#fc00ff'; feed::1; ::1; 2001:db8::1")).toEqual([]);
    expect(scan(j('fd12', ':3456::1'), parseAllowlist(j('fd12', ':3456::1')))).toEqual([]);
    expect(mask('internal IP address', j('fd12', ':3456::1'))).toBe('fd12::x');
  });

  test('the marker skips a line; the allowlist file itself is not scanned', () => {
    const staff = j('ali', '@', 'acme-trading.com');
    expect(scan(`'${staff}' // identity-scan: allow`)).toEqual([]);
    expect(scanLine('scripts/identity-allowlist.txt', staff, none)).toEqual([]);
  });

  test('never prints the whole value', () => {
    expect(mask('email address', j('ali.hassan', '@', 'acme-trading.com'))).toBe('a***@acme-trading.com');
    expect(mask('phone number', j('+966 56', ' 765 4321'))).toBe('+966…21');
    expect(mask('internal IP address', j('10.', '88.0.2'))).toBe('10.x.x.x');
    expect(mask('server host name', j('ec2-', '52-14-200-9'))).toBe('ec2-x-x-x-x');
  });

  test('reads the added lines of each commit in git log -p', () => {
    const log = [
      '\x01abc123',
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,0 +5,2 @@',
      '+one',
      '+two',
      '\x01def456',
      '+++ b/README.md',
      '@@ -3 +3 @@',
      '-old',
      '+new',
    ].join('\n');
    expect(addedLines(log)).toEqual([
      { commit: 'abc123', file: 'src/a.ts', line: 5, text: 'one' },
      { commit: 'abc123', file: 'src/a.ts', line: 6, text: 'two' },
      { commit: 'def456', file: 'README.md', line: 3, text: 'new' },
    ]);
  });

  test("this repository's own allowlist lets the tests' made-up values through", () => {
    expect(scanLine('__tests__/x.test.ts', "users: ['omar@dm.sa', 'sara@dm.sa'], phone: '0551234567'")).toEqual([]);
    // The phone-link tests' numbers (__tests__/messenger-richtext.test.ts).
    expect(scanLine('__tests__/x.test.ts', "'011 234 5678', '966112345678', '920000890', '800 124 4444'")).toEqual([]);
    // A storage key built from a made-up address (the outbox tests).
    expect(scanLine('__tests__/x.test.ts', "AsyncStorage.getItem('messenger.other@dm.sa.stickers')")).toEqual([]);
  });
});
