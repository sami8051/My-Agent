import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  DEFAULT_PHONE_MESSAGES_PREFS,
  PHONE_MESSAGES_PRIVACY_NOTE,
  SUPPORTED_MESSAGE_APPS,
  buildCatchUpDigest,
  filterPhoneMessage,
  isBankOrFinancialMessage,
  isOtpMessage,
  normalizePhoneMessagesPrefs,
  prepareReplyDraft,
  type IncomingPhoneMessage,
  type PhoneMessagesPrefs,
} from '../src/lib/phone-messages.ts';

const root = new URL('..', import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, root), 'utf8');

const SMS_PACKAGE = 'com.google.android.apps.messaging';
const WHATSAPP_PACKAGE = 'com.whatsapp';

function enabledPrefs(packages: string[]): PhoneMessagesPrefs {
  return { enabled: true, allowedPackages: packages };
}

function message(overrides: Partial<IncomingPhoneMessage>): IncomingPhoneMessage {
  return {
    id: 'msg-1',
    packageName: SMS_PACKAGE,
    sender: 'Sam',
    body: 'See you at 7 for dinner',
    receivedAt: '2027-01-01T10:00:00.000Z',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Defaults and constants
// ---------------------------------------------------------------------------

test('phone messages default OFF with no allowed apps, exact privacy note and app list', () => {
  assert.deepEqual(DEFAULT_PHONE_MESSAGES_PREFS, { enabled: false, allowedPackages: [] });
  assert.equal(
    PHONE_MESSAGES_PRIVACY_NOTE,
    'Off by default. Only apps you choose are read. Verification codes and bank messages are blocked on this phone and never leave it.',
  );
  const labels = SUPPORTED_MESSAGE_APPS.map((app) => app.label);
  for (const label of ['SMS / Messages', 'WhatsApp', 'Telegram', 'Gmail', 'Slack', 'Signal']) {
    assert.ok(labels.includes(label), `includes ${label}`);
  }
  const packages = SUPPORTED_MESSAGE_APPS.map((app) => app.packageName);
  assert.equal(new Set(packages).size, packages.length, 'package names are unique');
  for (const app of SUPPORTED_MESSAGE_APPS) {
    assert.ok(app.id.length > 0);
    assert.ok(app.packageName.length > 0);
    assert.ok(['sms', 'chat', 'mail'].includes(app.kind));
  }
});

// ---------------------------------------------------------------------------
// 2. English AND Persian OTP detection
// ---------------------------------------------------------------------------

test('isOtpMessage detects English and Persian verification codes', () => {
  const otpSamples = [
    'Your verification code is 123456',
    'G-884120',
    'OTP 445566',
    'Use passcode 908172 to sign in',
    'Your 2FA code is 112233',
    'Your login code: 776655',
    'Security code 445566',
    'This is a one-time code 1234',
    'کد تایید 482910',
    'کد تأیید 482910',
    'رمز پویا 991822',
    'رمز یکبار مصرف 554433',
    'رمز یک بار مصرف 554433',
    'کد ورود 123456',
    'کد فعال‌سازی 778899',
    'کد امنیتی 3456',
  ];
  for (const sample of otpSamples) {
    assert.equal(isOtpMessage(sample), true, `OTP detected: ${sample}`);
  }
  assert.equal(isOtpMessage('', ''), false);
  assert.equal(isOtpMessage('Let us meet at 7 for dinner'), false);
  assert.equal(isOtpMessage('Happy birthday Sam!'), false);
});

test('H5: isOtpMessage catches common English and Persian code phrasings with digits', () => {
  const otpSamples = [
    'Your code is 123456',
    'Code: 123456',
    'Use code 482193 to continue',
    'Your PIN is 4821',
    '123456 is your code',
    'Your pin: 9001',
    'Enter OTP 551234 now',
    'کد شما: ۱۲۳۴۵',
    'کد: 482193',
    'رمز شما 4321 است',
    'کد ورود شما 987654',
  ];
  for (const sample of otpSamples) {
    assert.equal(isOtpMessage(sample), true, `OTP detected: ${sample}`);
  }
  // A keyword with no 4-8 digit token is not treated as an OTP by the new rule.
  assert.equal(isOtpMessage('Use the code on the door to enter'), false);
  assert.equal(isOtpMessage('کد تخفیف را در سایت وارد کنید'), false);
  assert.equal(isOtpMessage('Call me at 5551234 tomorrow'), false);
});

// ---------------------------------------------------------------------------
// 3. English AND Persian bank/financial detection
// ---------------------------------------------------------------------------

test('isBankOrFinancialMessage detects English and Persian bank alerts', () => {
  const bankSamples = [
    'بانک ملت: برداشت 500,000 ریال، مانده 1,200,000 ریال',
    'Your card ending 4242 was debited $19.99',
    'Your account was credited $250.00',
    'Withdrawal of 10000 from your account',
    'Your balance is 12,000,000 IRR',
    'Do not share your CVV with anyone',
    'IBAN transfer received',
    'SWIFT payment confirmed',
    'Transaction alert: purchase approved',
    'Fraud alert: unusual activity',
    'واریز 10,000,000 ریال به حساب شما',
    'موجودی حساب شما 500000 ریال است',
    'کارت شما مسدود شد',
    'شبا: IR123456789012345678901234',
    'حساب بانکی شما بسته شد',
    'رمز دوم پویا صادر شد',
  ];
  for (const sample of bankSamples) {
    assert.equal(isBankOrFinancialMessage(sample), true, `bank message detected: ${sample}`);
  }
  assert.equal(isBankOrFinancialMessage(''), false);
  assert.equal(isBankOrFinancialMessage('See you tomorrow at the park'), false);
  assert.equal(isBankOrFinancialMessage('Dinner was great, thank you'), false);
});

test('H5: isBankOrFinancialMessage catches common financial wording', () => {
  const bankSamples = [
    'Your account was charged $40',
    'Payment sent to Sam',
    'Transfer successful: $120',
    'Deposit received for $500',
    'Direct debit of $25 was taken',
    'پرداخت موفق: 500,000 ریال',
    'انتقال وجه با موفقیت انجام شد',
    'کسر از حساب: 120,000 ریال',
  ];
  for (const sample of bankSamples) {
    assert.equal(isBankOrFinancialMessage(sample), true, `bank message detected: ${sample}`);
  }
  assert.equal(isBankOrFinancialMessage('Let us charge ahead with the plan'), false);
});

// ---------------------------------------------------------------------------
// 4. filterPhoneMessage
// ---------------------------------------------------------------------------

test('filterPhoneMessage denies when off, when app is not allowed, and for OTP/bank always', () => {
  const personal = message({});
  assert.deepEqual(filterPhoneMessage(DEFAULT_PHONE_MESSAGES_PREFS, personal), {
    allowed: false,
    reason: 'disabled',
  });

  const prefs = enabledPrefs([SMS_PACKAGE]);
  assert.deepEqual(
    filterPhoneMessage(prefs, message({ packageName: WHATSAPP_PACKAGE })),
    { allowed: false, reason: 'app_not_allowed' },
  );

  // OTP and bank filters cannot be bypassed even for an enabled, allowed app.
  assert.deepEqual(
    filterPhoneMessage(prefs, message({ body: 'Your verification code is 123456' })),
    { allowed: false, reason: 'otp_code' },
  );
  assert.deepEqual(
    filterPhoneMessage(prefs, message({ body: 'کد تایید 482910' })),
    { allowed: false, reason: 'otp_code' },
  );
  assert.deepEqual(
    filterPhoneMessage(prefs, message({ body: 'Your card ending 4242 was debited $19.99' })),
    { allowed: false, reason: 'bank_financial' },
  );
  assert.deepEqual(
    filterPhoneMessage(prefs, message({ body: 'بانک ملت: برداشت 500,000 ریال، مانده 1,200,000 ریال' })),
    { allowed: false, reason: 'bank_financial' },
  );
  // H5 phrasings never leave the phone even when the app is enabled.
  for (const body of ['Your code is 123456', 'کد شما: ۱۲۳۴۵', 'Your PIN is 4821']) {
    assert.deepEqual(filterPhoneMessage(prefs, message({ body })), {
      allowed: false,
      reason: 'otp_code',
    });
  }
  for (const body of ['Your account was charged $40', 'Payment sent', 'انتقال وجه انجام شد']) {
    assert.deepEqual(filterPhoneMessage(prefs, message({ body })), {
      allowed: false,
      reason: 'bank_financial',
    });
  }

  // A normal personal message from an enabled, allowed app passes.
  assert.deepEqual(filterPhoneMessage(prefs, personal), { allowed: true });
});

// ---------------------------------------------------------------------------
// 5. buildCatchUpDigest
// ---------------------------------------------------------------------------

test('buildCatchUpDigest keeps only allowed messages and never leaks blocked text', () => {
  const prefs = enabledPrefs([SMS_PACKAGE]);
  const messages: IncomingPhoneMessage[] = [
    message({ id: 'ok-1', body: 'See you at 7 for dinner' }),
    message({ id: 'otp-1', body: 'Your verification code is 123456' }),
    message({ id: 'otp-fa', body: 'رمز پویا 991822' }),
    message({ id: 'bank-1', body: 'Your card ending 4242 was debited $19.99' }),
    message({ id: 'bank-fa', body: 'بانک ملت: برداشت 500,000 ریال، مانده 1,200,000 ریال' }),
    message({ id: 'other-app', packageName: WHATSAPP_PACKAGE, body: 'Private chat message' }),
  ];
  const digest = buildCatchUpDigest(prefs, messages);
  assert.equal(digest.items.length, 1);
  assert.equal(digest.items[0]?.id, 'ok-1');
  assert.equal(digest.items[0]?.body, 'See you at 7 for dinner');
  assert.equal(digest.items[0]?.appLabel, 'SMS / Messages');
  assert.equal(digest.blockedOtp, 2);
  assert.equal(digest.blockedBank, 2);
  assert.equal(digest.blockedCount, 5);

  const serialized = JSON.stringify(digest);
  for (const secret of [
    '123456',
    '991822',
    '4242',
    '19.99',
    '500,000',
    'برداشت',
    'Private chat message',
  ]) {
    assert.equal(serialized.includes(secret), false, `digest does not leak ${secret}`);
  }

  const empty = buildCatchUpDigest(DEFAULT_PHONE_MESSAGES_PREFS, messages);
  assert.equal(empty.items.length, 0);
  assert.equal(empty.blockedOtp, 0);
  assert.equal(empty.blockedBank, 0);
  assert.equal(empty.blockedCount, messages.length);
});

// ---------------------------------------------------------------------------
// 6. prepareReplyDraft
// ---------------------------------------------------------------------------

test('prepareReplyDraft always requires an explicit tap and validates text', () => {
  const draft = prepareReplyDraft({
    sender: 'Sam',
    appLabel: 'SMS / Messages',
    replyText: '  On my way  ',
  });
  assert.equal(draft.ok, true);
  assert.equal(draft.autoSend, false);
  assert.equal(draft.requiresTap, true);
  if (draft.ok) {
    assert.equal(draft.text, 'On my way');
    assert.ok(draft.summary.includes('Sam'));
    assert.ok(draft.summary.includes('SMS / Messages'));
  }

  const empty = prepareReplyDraft({ sender: 'Sam', appLabel: 'WhatsApp', replyText: '   ' });
  assert.equal(empty.ok, false);
  assert.equal(empty.autoSend, false);
  assert.equal(empty.requiresTap, true);

  const tooLong = prepareReplyDraft({
    sender: 'Sam',
    appLabel: 'WhatsApp',
    replyText: 'a'.repeat(1001),
  });
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.autoSend, false);
  assert.equal(tooLong.requiresTap, true);

  const limit = prepareReplyDraft({
    sender: 'Sam',
    appLabel: 'WhatsApp',
    replyText: 'a'.repeat(1000),
  });
  assert.equal(limit.ok, true);
  assert.equal(limit.autoSend, false);
  assert.equal(limit.requiresTap, true);
});

// ---------------------------------------------------------------------------
// 7. normalizePhoneMessagesPrefs
// ---------------------------------------------------------------------------

test('normalizePhoneMessagesPrefs falls back to OFF and drops unknown or duplicate apps', () => {
  for (const raw of [null, undefined, 'text', 42, [], {}]) {
    assert.deepEqual(normalizePhoneMessagesPrefs(raw), DEFAULT_PHONE_MESSAGES_PREFS);
  }
  const parsed = normalizePhoneMessagesPrefs({
    enabled: true,
    allowedPackages: [
      SMS_PACKAGE,
      SMS_PACKAGE,
      WHATSAPP_PACKAGE,
      'com.example.unknown',
      '   ',
      42,
    ],
    extra: 'ignored',
  });
  assert.deepEqual(parsed, {
    enabled: true,
    allowedPackages: [SMS_PACKAGE, WHATSAPP_PACKAGE],
  });
  assert.deepEqual(
    normalizePhoneMessagesPrefs({ enabled: 'yes', allowedPackages: [WHATSAPP_PACKAGE] }),
    { enabled: false, allowedPackages: [WHATSAPP_PACKAGE] },
  );
});

// ---------------------------------------------------------------------------
// 8. Source checks and version 1.9.8 (versionCode 48)
// ---------------------------------------------------------------------------

test('phone messages screen, settings link and storage follow the privacy rules', () => {
  const screen = read('src/app/phone-messages.tsx');
  assert.ok(screen.includes('title="Phone messages"'));
  assert.ok(screen.includes('ScreenHeader'));
  assert.ok(screen.includes('SafeAreaView'));
  assert.ok(screen.includes('PHONE_MESSAGES_PRIVACY_NOTE'));
  assert.ok(screen.includes('Allow reading chosen apps'));
  assert.ok(screen.includes('SUPPORTED_MESSAGE_APPS.map'));
  assert.ok(screen.includes('Switch'));
  assert.ok(screen.includes('disabled={!prefs.enabled}'));
  assert.ok(screen.includes('On-phone filter check'));
  assert.ok(screen.includes('Blocked on phone (OTP)'));
  assert.ok(screen.includes('Blocked on phone (Bank)'));
  assert.ok(screen.includes("'Allowed'"));
  assert.ok(screen.includes('loadPhoneMessagesPrefs'));
  assert.ok(screen.includes('savePhoneMessagesPrefs'));
  assert.ok(screen.includes('loadBlockedCounters'));
  assert.equal(screen.includes('KeyboardAvoider'), false);
  assert.equal(screen.includes('<Sheet'), false);
  assert.equal(/TODO|FIXME/.test(screen), false);

  const settings = read('src/app/settings.tsx');
  assert.ok(settings.includes("router.push('/phone-messages')"));
  assert.ok(settings.includes('Phone messages'));
  assert.ok(
    settings.includes(
      'Notifications and SMS for chosen apps (codes and bank messages stay on this phone)',
    ),
  );

  const storage = read('src/lib/phone-messages-storage.ts');
  assert.ok(storage.includes('AsyncStorage'));
  assert.ok(storage.includes('PHONE_MESSAGES_PREFS_KEY'));
  assert.ok(storage.includes('PHONE_MESSAGES_BLOCKED_KEY'));
  assert.ok(storage.includes('loadPhoneMessagesPrefs'));
  assert.ok(storage.includes('savePhoneMessagesPrefs'));
  assert.ok(storage.includes('loadBlockedCounters'));
  assert.ok(storage.includes('saveBlockedCounters'));
  assert.ok(storage.includes('addBlockedCounters'));
  assert.equal(storage.includes('IncomingPhoneMessage'), false);
  assert.equal(storage.includes('msg.body'), false);
  assert.equal(/TODO|FIXME/.test(storage), false);

  const logic = read('src/lib/phone-messages.ts');
  assert.equal(/TODO|FIXME/.test(logic), false);
});

test('version is 1.9.8 (versionCode 48) in package.json, app.json and build.gradle', () => {
  const pkg = JSON.parse(read('package.json')) as {
    version: string;
    dependencies: Record<string, string>;
  };
  assert.equal(pkg.version, '1.9.8');
  assert.ok('@react-native-async-storage/async-storage' in pkg.dependencies);
  const appJson = JSON.parse(read('app.json')) as {
    expo: { version: string; android: { versionCode: number } };
  };
  assert.equal(appJson.expo.version, '1.9.8');
  assert.equal(appJson.expo.android.versionCode, 48);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 48'));
  assert.ok(gradle.includes('versionName "1.9.8"'));
});
