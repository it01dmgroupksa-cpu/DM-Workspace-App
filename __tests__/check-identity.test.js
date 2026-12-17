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

  test('flags internal host names', () => {
    expect(scan(`'${j('ec2-', '52-14-200-9')}.me-south-1.compute.amazonaws.com'`)).toEqual(['server host name']);
    expect(scan(`ubuntu@${j('ip-', '10-0-1-5')}`)).toEqual(['internal host name']);
    expect(scan(`url: 'http://${j('ucm.', 'office.lan')}:8089/api'`)).toEqual(['internal host name']);
    expect(scan(`'https://${j('erp.', 'internal')}/app'`)).toEqual(['internal host name']);
    expect(scan('"$(SRCROOT)/.xcode.env.local"; obj.internal = 1')).toEqual([]);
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
  });
});
