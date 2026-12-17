// Fake secrets are joined at runtime so this file itself passes the secret scan.
const { checkFileName, scanLine, addedLines, mask } = require('../scripts/check-secrets');

const j = (...parts) => parts.join('');

describe('check-secrets', () => {
  test('blocks secret files but keeps the debug keystore and env example', () => {
    expect(checkFileName('.env')).toBe('env file');
    expect(checkFileName('app/.env.production')).toBe('env file');
    expect(checkFileName('.env.example')).toBeNull();
    expect(checkFileName('android/app/dm-upload.keystore')).toBe('Android keystore');
    expect(checkFileName('android/app/debug.keystore')).toBeNull();
    expect(checkFileName('AuthKey_ABC123.p8')).toBe('signing key or certificate');
    expect(checkFileName('erpapi.env')).toBe('Durar env file');
    expect(checkFileName('src/messenger/phones.ts')).toBeNull();
  });

  test('finds well-known key shapes', () => {
    const aws = j('AKIA', 'ABCDEFGHIJKLMNOP');
    const gh = j('ghp_', 'a'.repeat(36));
    const pk = j('-----BEGIN ', 'OPENSSH PRIVATE KEY-----');
    const erp = j('Authorization: token ', 'a1b2c3d4e5f6a7b', ':', '0f9e8d7c6b5a4f3');
    expect(scanLine('src/a.ts', `const k = "${aws}";`)[0].rule).toBe('AWS access key');
    expect(scanLine('src/a.ts', gh)[0].rule).toBe('GitHub token');
    expect(scanLine('keys.txt', pk)[0].rule).toBe('private key block');
    expect(scanLine('src/erp.ts', erp)[0].rule).toBe('ERPNext API token');
  });

  test('allows the Firebase key only in the Firebase config file', () => {
    const key = j('AIza', 'S'.repeat(35));
    const line = `"current_key": "${key}"`;
    expect(scanLine('android/app/google-services.json', line)).toEqual([]);
    expect(scanLine('src/config.ts', line)[0].rule).toBe('Google API key');
  });

  test('hard-coded secrets: real-looking values flagged, labels and placeholders not', () => {
    expect(scanLine('src/a.ts', j("password: '", 'Tr0ub4dor&3horse!', "'"))[0].rule).toBe('hard-coded secret');
    expect(scanLine('src/mail/MailScreen.tsx', "password: 'Password',")).toEqual([]);
    expect(scanLine('src/a.ts', "api_key = 'your-api-key-goes-here'")).toEqual([]);
    expect(scanLine('src/a.ts', 'token: "${process.env.EXPO_TOKEN_VALUE}"')).toEqual([]);
  });

  test('allow marker skips a line', () => {
    const aws = j('AKIA', 'ABCDEFGHIJKLMNOP');
    expect(scanLine('src/a.ts', `"${aws}" // secret-scan: allow`)).toEqual([]);
  });

  test('never prints a full value', () => {
    expect(mask('abcdefghijklmnop')).toBe('abcd…(16 chars)');
    expect(mask('short')).toBe('****');
  });

  test('reads added lines and their numbers from a diff', () => {
    const diff = [
      'diff --git a/src/x.ts b/src/x.ts',
      '--- a/src/x.ts',
      '+++ b/src/x.ts',
      '@@ -3,0 +4,2 @@',
      '+one',
      '+two',
      '+++ /dev/null',
    ].join('\n');
    expect(addedLines(diff)).toEqual([
      { file: 'src/x.ts', line: 4, text: 'one' },
      { file: 'src/x.ts', line: 5, text: 'two' },
    ]);
  });
});
