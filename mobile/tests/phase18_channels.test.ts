import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';

import { ApiClient, ApiError, type FetchLike } from '../src/api/client.ts';
import {
  CHANNELS_OLDER_SERVER_MESSAGE,
  CHANNELS_SERVER_MANAGED_MESSAGE,
  CHANNELS_SUBTITLE_DEFAULT,
  channelErrorMessage,
  channelLinkStateLabel,
  channelName,
  channelStatusLabel,
  channelSubtitle,
  isChannelPairingId,
  isChannelsOlderServer,
  pairingCodeFromUrl,
  parseChannelChange,
  parseChannelLinkStatus,
  parseChannelSettings,
  telegramConnectBody,
  validateWebhookUrl,
  whatsappCloudBody,
  whatsappLinkedBody,
} from '../src/lib/channels.ts';
import {
  PAYMENTS_OLDER_SERVER_MESSAGE,
  PAYMENT_CLOSED_MESSAGE,
  PAYMENT_UNAVAILABLE_MESSAGE,
  isPaymentsOlderServer,
  parsePaymentRequest,
  parsePaymentStatus,
  paymentApprovalCopy,
  paymentCardText,
  paymentDestinationText,
  paymentErrorMessage,
  paymentOriginText,
  paymentRequestIdFromLink,
  paymentStatusLabel,
  paymentStatusMessage,
  validateSecurityCode,
} from '../src/lib/payments.ts';

const root = new URL('..', import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, root), 'utf8');
const FSI = '\u2068';
const PDI = '\u2069';
const PENDING_ID = '77777777-7777-4777-8777-777777777777';

// ---------------------------------------------------------------------------
// 1. Pure channel logic
// ---------------------------------------------------------------------------

test('parseChannelSettings reads channels, errors and partial answers safely', () => {
  const full = parseChannelSettings({
    ready: true,
    channels: [
      {
        provider: 'telegram',
        enabled: true,
        mode: 'polling',
        accountName: 'My bot',
        accountHandle: '@my_bot',
        pairedUser: 'Alex',
        pairedUsername: 'alex',
        allowedUserId: '123456789',
        webhookStatus: 'registered',
      },
      {
        provider: 'whatsapp',
        enabled: true,
        managed: true,
        mode: 'linked',
        connectionState: 'connected',
        error: 'Nod could not reach WhatsApp.',
      },
      { provider: '', enabled: true },
      { provider: 'telegram', enabled: true, mode: 'weird', connectionState: 'bad' },
    ],
  });
  assert.ok(full);
  assert.equal(full.ready, true);
  assert.equal(full.channels.length, 3);
  assert.equal(full.channels[0]?.provider, 'telegram');
  assert.equal(full.channels[0]?.allowedUserId, '123456789');
  assert.equal(full.channels[1]?.managed, true);
  assert.equal(full.channels[1]?.connectionState, 'connected');
  assert.equal(full.channels[1]?.error, 'My Agent could not reach WhatsApp.');
  assert.equal(full.channels[2]?.mode, undefined);
  assert.equal(full.channels[0]?.mode, 'polling');

  const partial = parseChannelSettings({ ready: false, channels: 'bad' });
  assert.deepEqual(partial, { ready: false, channels: [] });
  assert.equal(parseChannelSettings(null), null);
  assert.equal(parseChannelSettings('bad'), null);
  assert.equal(parseChannelSettings([]), null);

  const link = parseChannelLinkStatus({
    pairingId: randomUUID(),
    state: 'awaiting_scan',
    qr: '2@payload',
    expiresAt: '2026-12-31T12:00:00.000Z',
    rescan: true,
    accountName: 'Alex',
    accountHandle: '+15550001111',
    error: 'Nod is waiting for a scan.',
  });
  assert.ok(link);
  assert.equal(link?.state, 'awaiting_scan');
  assert.equal(link?.qr, '2@payload');
  assert.equal(link?.rescan, true);
  assert.equal(link?.error, 'My Agent is waiting for a scan.');
  assert.equal(parseChannelLinkStatus({ state: 'bad' }), null);
  assert.equal(parseChannelLinkStatus(null), null);

  const change = parseChannelChange({
    ok: true,
    channel: { provider: 'telegram', enabled: true, pairingExpiresAt: '2026-12-31T12:00:00.000Z' },
    pairingUrl: 'https://t.me/my_bot?start=abcdefghijklmnopqrstuvwxyz012345',
  });
  assert.ok(change);
  assert.equal(change?.ok, true);
  assert.equal(change?.channel.provider, 'telegram');
  assert.ok(change?.pairingUrl?.startsWith('https://t.me/'));
  assert.equal(parseChannelChange({ ok: true, channel: { provider: 'telegram' }, pairingUrl: 'javascript:alert(1)' })?.pairingUrl, undefined);
  assert.equal(parseChannelChange({ ok: true }), null);
  assert.equal(parseChannelChange(null), null);
});

test('channel status labels and the Settings subtitle stay calm', () => {
  assert.equal(channelName('telegram'), 'Telegram');
  assert.equal(channelName('whatsapp'), 'WhatsApp');
  assert.equal(channelName('slack'), 'Slack');
  assert.equal(channelName(''), 'Channel');

  assert.equal(channelStatusLabel({ provider: 'telegram', enabled: false }), 'Off');
  assert.equal(channelStatusLabel({ provider: 'telegram', enabled: true, managed: true }), 'Managed by server');
  assert.equal(
    channelStatusLabel({ provider: 'telegram', enabled: true, allowedUserId: '42', mode: 'polling' }),
    'Connected',
  );
  assert.equal(
    channelStatusLabel({
      provider: 'telegram',
      enabled: true,
      allowedUserId: '42',
      mode: 'webhook',
      webhookStatus: 'registered',
    }),
    'Connected',
  );
  assert.equal(
    channelStatusLabel({
      provider: 'telegram',
      enabled: true,
      allowedUserId: '42',
      mode: 'webhook',
      webhookStatus: 'manual_setup',
    }),
    'Needs reconnect',
  );
  assert.equal(
    channelStatusLabel({
      provider: 'telegram',
      enabled: true,
      mode: 'polling',
      pairingExpiresAt: '2999-01-01T00:00:00.000Z',
    }),
    'Pairing',
  );
  assert.equal(
    channelStatusLabel(
      { provider: 'telegram', enabled: true, mode: 'polling', pairingExpiresAt: '2020-01-01T00:00:00.000Z' },
      Date.parse('2026-12-31T00:00:00.000Z'),
    ),
    'Needs reconnect',
  );
  assert.equal(
    channelStatusLabel({ provider: 'telegram', enabled: true, mode: 'webhook', webhookStatus: 'registration_pending', allowedUserId: '42' }),
    'Pairing',
  );
  assert.equal(
    channelStatusLabel({ provider: 'whatsapp', enabled: true, mode: 'linked', connectionState: 'connected' }),
    'Connected',
  );
  assert.equal(
    channelStatusLabel({ provider: 'whatsapp', enabled: true, mode: 'linked', connectionState: 'awaiting_scan' }),
    'Pairing',
  );
  assert.equal(
    channelStatusLabel({ provider: 'whatsapp', enabled: true, mode: 'linked', connectionState: 'disconnected' }),
    'Needs reconnect',
  );
  assert.equal(
    channelStatusLabel({ provider: 'whatsapp', enabled: true, mode: 'linked', connectionState: 'logged_out' }),
    'Needs reconnect',
  );
  assert.equal(
    channelStatusLabel({ provider: 'whatsapp', enabled: true, mode: 'linked', connectionState: 'expired' }),
    'Needs reconnect',
  );
  assert.equal(
    channelStatusLabel({ provider: 'whatsapp', enabled: true, mode: 'linked', connectionState: 'failed' }),
    'Needs reconnect',
  );
  assert.equal(
    channelStatusLabel({ provider: 'whatsapp', enabled: true, mode: 'linked' }),
    'Pairing',
  );
  assert.equal(
    channelStatusLabel({ provider: 'whatsapp', enabled: true, mode: 'webhook', webhookStatus: 'manual_setup' }),
    'Connected',
  );
  assert.equal(channelLinkStateLabel('connected'), 'Connected');
  assert.equal(channelLinkStateLabel('awaiting_scan'), 'Waiting for scan');
  assert.equal(channelLinkStateLabel('logged_out'), 'Signed out');

  assert.equal(channelSubtitle(null), CHANNELS_SUBTITLE_DEFAULT);
  assert.equal(
    channelSubtitle({
      ready: true,
      channels: [
        { provider: 'telegram', enabled: true, allowedUserId: '42', mode: 'polling' },
        { provider: 'whatsapp', enabled: false },
      ],
    }),
    'Telegram connected · WhatsApp off',
  );
  assert.equal(
    channelSubtitle({
      ready: true,
      channels: [
        { provider: 'telegram', enabled: true, managed: true },
        { provider: 'whatsapp', enabled: true, mode: 'linked', connectionState: 'awaiting_scan' },
      ],
    }),
    'Telegram managed by server · WhatsApp pairing',
  );
  assert.equal(
    channelSubtitle({
      ready: true,
      channels: [
        { provider: 'telegram', enabled: false },
        { provider: 'whatsapp', enabled: true, mode: 'linked', connectionState: 'failed' },
      ],
    }),
    'Telegram off · WhatsApp needs reconnect',
  );
});

test('channel input builders mirror the engine strict schemas', () => {
  assert.deepEqual(telegramConnectBody({ botToken: ' 123456789:AAF_mock_token_value ' }), {
    ok: true,
    body: { botToken: '123456789:AAF_mock_token_value' },
  });
  const fromReply = telegramConnectBody({
    botToken: 'Use this token to access the HTTP API:\n123456789:AAF_mock_token_value',
  });
  assert.deepEqual(fromReply, { ok: true, body: { botToken: '123456789:AAF_mock_token_value' } });
  assert.equal(telegramConnectBody({ botToken: '' }).ok, false);
  assert.equal(telegramConnectBody({ botToken: 'not-a-token' }).ok, false);
  assert.equal(
    telegramConnectBody({
      botToken: '123456789:AAF_mock_token_value',
      webhookUrl: 'https://example.com/api/webhooks/telegram',
    }).ok,
    true,
  );
  assert.equal(
    telegramConnectBody({
      botToken: '123456789:AAF_mock_token_value',
      webhookUrl: 'http://example.com/api/webhooks/telegram',
    }).ok,
    false,
  );
  assert.equal(
    telegramConnectBody({
      botToken: '123456789:AAF_mock_token_value',
      webhookUrl: 'https://example.com/other',
    }).ok,
    false,
  );
  assert.equal(validateWebhookUrl('', 'telegram').ok, true);
  assert.equal(validateWebhookUrl('https://localhost/api/webhooks/telegram', 'telegram').ok, false);

  assert.deepEqual(whatsappLinkedBody(true), {
    ok: true,
    body: { mode: 'linked', policyConfirmed: true },
  });
  assert.equal(whatsappLinkedBody(false).ok, false);

  const cloudDraft = {
    accessToken: 'EAAGmockcloudtoken123',
    appSecret: 'a'.repeat(32),
    phoneNumberId: '123456789012345',
    allowedNumber: '15551234567',
    verifyToken: 'verify_token_1234567890',
    policyConfirmed: true,
  };
  const cloud = whatsappCloudBody(cloudDraft);
  assert.ok(cloud.ok);
  if (cloud.ok) {
    assert.deepEqual(cloud.body, {
      accessToken: cloudDraft.accessToken,
      appSecret: cloudDraft.appSecret,
      phoneNumberId: cloudDraft.phoneNumberId,
      allowedNumber: cloudDraft.allowedNumber,
      verifyToken: cloudDraft.verifyToken,
      policyConfirmed: true,
    });
  }
  assert.equal(whatsappCloudBody({ ...cloudDraft, policyConfirmed: false }).ok, false);
  assert.equal(whatsappCloudBody({ ...cloudDraft, accessToken: 'short' }).ok, false);
  assert.equal(whatsappCloudBody({ ...cloudDraft, appSecret: 'not-hex' }).ok, false);
  assert.equal(whatsappCloudBody({ ...cloudDraft, phoneNumberId: 'abc' }).ok, false);
  assert.equal(whatsappCloudBody({ ...cloudDraft, allowedNumber: '12' }).ok, false);
  assert.equal(whatsappCloudBody({ ...cloudDraft, verifyToken: 'short' }).ok, false);
  assert.equal(
    whatsappCloudBody({ ...cloudDraft, webhookUrl: 'https://example.com' }).ok,
    false,
  );

  assert.equal(
    pairingCodeFromUrl('https://t.me/my_bot?start=abcdefghijklmnopqrstuvwxyz012345'),
    'abcdefghijklmnopqrstuvwxyz012345',
  );
  assert.equal(
    pairingCodeFromUrl('https://wa.me/15550001111?text=abcdefghijklmnopqrstuvwxyz012345'),
    'abcdefghijklmnopqrstuvwxyz012345',
  );
  assert.equal(pairingCodeFromUrl('https://example.com/start=abc'), null);
  assert.equal(pairingCodeFromUrl('not a url'), null);
  assert.equal(isChannelPairingId(randomUUID()), true);
  assert.equal(isChannelPairingId('not-a-uuid'), false);
});

test('channel errors: older server 404/405, 409 managed and fallback keep calm words', () => {
  assert.equal(isChannelsOlderServer(new ApiError('http', 'Not found.', 404)), true);
  assert.equal(isChannelsOlderServer(new ApiError('http', 'No.', 405)), true);
  assert.equal(isChannelsOlderServer(new ApiError('http', 'Bad.', 400)), false);
  assert.equal(isChannelsOlderServer(null), false);
  assert.equal(channelErrorMessage(new ApiError('http', 'Not found.', 404)), CHANNELS_OLDER_SERVER_MESSAGE);
  assert.equal(
    channelErrorMessage(new ApiError('http', 'This channel is managed by the server environment.', 409)),
    'This channel is managed by the server environment.',
  );
  assert.equal(channelErrorMessage(new ApiError('http', '', 409)), CHANNELS_SERVER_MANAGED_MESSAGE);
  assert.equal(channelErrorMessage(new ApiError('http', 'Server broke.', 500), 'fallback'), 'Server broke.');
  assert.equal(channelErrorMessage(new Error(''), 'fallback'), 'fallback');
  assert.equal(channelErrorMessage(null, 'fallback'), 'fallback');
});

// ---------------------------------------------------------------------------
// 2. Pure payment request logic
// ---------------------------------------------------------------------------

test('parsePaymentStatus and parsePaymentRequest read engine shapes safely', () => {
  for (const status of ['pending', 'entering', 'completed', 'failed', 'expired'] as const) {
    assert.deepEqual(parsePaymentStatus({ status }), { status });
  }
  assert.deepEqual(parsePaymentStatus({ status: 'expired', notEntered: true }), {
    status: 'expired',
    notEntered: true,
  });
  assert.deepEqual(parsePaymentStatus({ status: 'consumed' }), { status: 'expired' });
  assert.deepEqual(parsePaymentStatus({ status: 'superseded' }), { status: 'expired' });
  assert.equal(parsePaymentStatus({}), null);
  assert.equal(parsePaymentStatus(null), null);

  const request = parsePaymentRequest({
    origin: 'https://shop.example.com',
    amount: '$42.50',
    card: 'Visa ••4242',
    destinations: ['https://shop.example.com/checkout', 'https://pay.example.com', ''],
    extra: 'ignored',
  });
  assert.deepEqual(request, {
    origin: 'https://shop.example.com',
    amount: '$42.50',
    card: 'Visa ••4242',
    destinations: ['https://shop.example.com/checkout', 'https://pay.example.com'],
  });
  assert.equal(parsePaymentRequest({ origin: '', amount: '$1', card: 'Visa' }), null);
  assert.equal(parsePaymentRequest({ origin: 'https://a.example', amount: '$1' }), null);
  assert.equal(parsePaymentRequest(null), null);

  assert.equal(paymentOriginText('https://shop.example.com'), `${FSI}https://shop.example.com${PDI}`);
  assert.equal(paymentCardText('Nod card'), `${FSI}My Agent card${PDI}`);
  assert.equal(
    paymentDestinationText('https://shop.example.com/checkout'),
    `${FSI}https://shop.example.com/checkout${PDI}`,
  );
  assert.equal(paymentDestinationText('Nod shop'), `${FSI}My Agent shop${PDI}`);
});

test('validateSecurityCode accepts exactly 3 or 4 digits and rejects anything else', () => {
  assert.deepEqual(validateSecurityCode('123'), { ok: true, value: '123' });
  assert.deepEqual(validateSecurityCode('1234'), { ok: true, value: '1234' });
  assert.deepEqual(validateSecurityCode(' 123 '), { ok: true, value: '123' });
  for (const bad of ['', '  ', '12', '12345', '12a', 'abc', '12 34', '123456', '١٢٣']) {
    const result = validateSecurityCode(bad);
    assert.equal(result.ok, false, `${JSON.stringify(bad)} must be rejected`);
    if (!result.ok) assert.ok(result.error.length > 0);
  }
});

test('payment approval copy, status labels, messages and errors use plain words', () => {
  const copy = paymentApprovalCopy({
    origin: 'https://shop.example.com',
    amount: '$42.50',
    card: 'Visa ••4242',
    destinations: ['https://shop.example.com/checkout'],
  });
  assert.equal(copy.title, 'Approve this payment?');
  assert.ok(copy.message.includes('$42.50'));
  assert.ok(copy.message.includes(`https://shop.example.com`));
  assert.ok(copy.message.includes(FSI));
  assert.ok(copy.message.includes('My Agent'));
  assert.equal(/(?<![A-Za-z])Nod(?![A-Za-z])/.test(copy.message), false);

  assert.equal(paymentStatusLabel('pending'), 'Waiting for your code');
  assert.match(paymentStatusLabel('entering'), /entering/);
  assert.match(paymentStatusLabel('completed'), /submitted/);
  assert.match(paymentStatusLabel('failed'), /finish/);
  assert.match(paymentStatusLabel('expired'), /closed/);
  assert.match(paymentStatusMessage('pending'), /website, amount and card/);
  assert.match(paymentStatusMessage('entering'), /Do not submit it again/);
  assert.match(paymentStatusMessage('completed'), /Do not submit it again/);
  assert.match(paymentStatusMessage('failed'), /did not finish/);
  assert.match(paymentStatusMessage('failed', true), /not entered/);
  assert.match(paymentStatusMessage('expired'), /no longer open/);
  assert.match(paymentStatusMessage('expired', true), /not entered/);

  assert.equal(isPaymentsOlderServer(new ApiError('http', 'Not found.', 404)), true);
  assert.equal(isPaymentsOlderServer(new ApiError('http', 'No.', 405)), true);
  assert.equal(isPaymentsOlderServer(new ApiError('http', 'Bad.', 400)), false);
  assert.equal(isPaymentsOlderServer(null), false);
  assert.equal(paymentErrorMessage(new ApiError('http', 'Not found.', 404)), PAYMENTS_OLDER_SERVER_MESSAGE);
  assert.equal(
    paymentErrorMessage(new ApiError('http', PAYMENT_UNAVAILABLE_MESSAGE, 404)),
    PAYMENT_UNAVAILABLE_MESSAGE,
  );
  assert.equal(
    paymentErrorMessage(new ApiError('http', '', 409)),
    PAYMENT_CLOSED_MESSAGE,
  );
  assert.equal(
    paymentErrorMessage(new ApiError('http', 'This payment needs a fresh secure request.', 409)),
    'This payment needs a fresh secure request.',
  );
  assert.equal(paymentErrorMessage(new ApiError('http', 'Check the payment fields.', 400)), 'Check the payment fields.');
  assert.equal(paymentErrorMessage(new ApiError('http', 'Server broke.', 500), 'fallback'), 'Server broke.');
  assert.equal(paymentErrorMessage(new Error(''), 'fallback'), 'fallback');
  assert.equal(paymentErrorMessage(null, 'fallback'), 'fallback');
});

test('paymentRequestIdFromLink reads server paths, server URLs and myagent links', () => {
  const id = PENDING_ID;
  assert.equal(paymentRequestIdFromLink(`/payment-requests/${id}`), id);
  assert.equal(paymentRequestIdFromLink(`/payments/${id}`), id);
  assert.equal(paymentRequestIdFromLink(`https://pc.example:4311/payment-requests/${id}`), id);
  assert.equal(paymentRequestIdFromLink(`https://pc.example:4311/payments/${id}?x=1`), id);
  assert.equal(paymentRequestIdFromLink(`myagent://payment/${id}`), id);
  assert.equal(paymentRequestIdFromLink(`myagent:///payment/${id}`), id);
  assert.equal(paymentRequestIdFromLink(`myagent://payment-requests/${id}`), id);
  assert.equal(paymentRequestIdFromLink(`/payment/${id}`), id);
  assert.equal(paymentRequestIdFromLink('/payment-requests/not-a-uuid'), null);
  assert.equal(paymentRequestIdFromLink('https://pc.example/payment-requests/not-a-uuid'), null);
  assert.equal(paymentRequestIdFromLink('myagent://other/' + id), null);
  assert.equal(paymentRequestIdFromLink('https://pc.example/prepared/' + id), null);
  assert.equal(paymentRequestIdFromLink(''), null);
});

// ---------------------------------------------------------------------------
// 3. Source checks: safety, naming and version
// ---------------------------------------------------------------------------

function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `could not find ${start} ... ${end}`);
  return source.slice(from, to);
}

test('new screens keep KeyboardAvoider out of Sheets, confirm removals and mask secrets', () => {
  const channels = read('src/app/channels.tsx');
  const payment = read('src/app/payment/[id].tsx');
  const settings = read('src/app/settings.tsx');
  const libChannels = read('src/lib/channels.ts');
  const libPayments = read('src/lib/payments.ts');
  const client = read('src/api/client.ts');

  for (const source of [channels, payment]) {
    assert.ok(source.includes('<RequireSession>'));
    assert.ok(source.includes('<SafeAreaView'));
    assert.ok(source.includes('<KeyboardAvoider>'));
    assert.equal(source.includes('Sheet'), false, 'no Sheet in the new screens');
    assert.ok(source.indexOf('<KeyboardAvoider>') < source.indexOf('<ScrollView'));
    assert.equal(/console\.(log|warn|error|debug)/.test(source), false, 'no logging of secrets');
    assert.equal(/(?<![A-Za-z])Nod(?![A-Za-z])/.test(source), false, 'text says My Agent, not Nod');
    assert.ok(source.includes('My Agent'));
  }
  for (const source of [libChannels, libPayments]) {
    assert.equal(/console\.(log|warn|error|debug)/.test(source), false);
  }

  // Masked secret inputs and no code/token in URLs.
  assert.ok(channels.includes('secureTextEntry'));
  assert.ok(channels.includes('botToken'));
  assert.ok(channels.includes('accessToken'));
  assert.ok(channels.includes('appSecret'));
  assert.ok(channels.includes('verifyToken'));
  assert.ok(payment.includes('secureTextEntry'));
  assert.ok(payment.includes('keyboardType="number-pad"'));
  assert.ok(payment.includes('maxLength={4}'));
  for (const source of [channels, payment, client]) {
    assert.equal(/\?[^'"`\s]*\b(code|token|key)=/.test(source), false, 'no secret in a URL');
  }

  // Confirmation before removing a channel.
  const confirmRemove = between(channels, 'const confirmRemove', 'const copyPairing');
  assert.ok(confirmRemove.includes('alert('));
  assert.ok(confirmRemove.includes("text: 'Cancel', style: 'cancel'"));
  assert.ok(confirmRemove.includes("style: 'destructive'"));
  assert.ok(confirmRemove.includes('void removeChannel(provider)'));
  const removeChannel = between(channels, 'const removeChannel', 'const confirmRemove');
  assert.ok(removeChannel.includes('api.removeChannelSettings(provider)'));
  assert.equal(channels.includes('onPress={() => void removeChannel('), false);
  assert.ok(channels.includes("router") || channels.includes("useApp"));

  // Confirmation before submitting a payment code; code is cleared before alert and on unmount.
  const confirmApprove = between(payment, 'const confirmApprove', 'const refuse');
  assert.ok(confirmApprove.includes("setCode('')"));
  assert.ok(confirmApprove.indexOf("setCode('')") < confirmApprove.indexOf('alert('));
  assert.ok(confirmApprove.includes('paymentApprovalCopy(request)'));
  assert.ok(confirmApprove.includes('style: \'destructive\''));
  assert.ok(confirmApprove.includes('void sendCode(value)'));
  const sendCode = between(payment, 'const sendCode', 'const confirmApprove');
  assert.ok(sendCode.includes('api.submitPaymentCode(id, value)'));
  const unmountBlock = between(payment, 'useEffect(', 'const load');
  assert.ok(unmountBlock.includes("setCode('')"));
  assert.ok(payment.includes('Refuse / Cancel'));
  assert.ok(payment.includes('label="Approve & pay"'));
  assert.ok(payment.includes('isolateBidi('));
  assert.ok(payment.includes('renameEngineText('));
  assert.ok(payment.includes('paymentOriginText(request.origin)'));
  assert.ok(payment.includes('paymentDestinationText(destination)'));

  // Settings entry point and live subtitle.
  assert.ok(settings.includes('<Heading>Channels</Heading>'));
  assert.ok(settings.includes("router.push('/channels')"));
  assert.ok(settings.includes('channelSubtitle('));
  assert.ok(settings.includes('.getChannelSettings()'));

  // Deep links for payment requests in chat, notifications and incoming links.
  assert.ok(read('src/app/+native-intent.tsx').includes('paymentRequestIdFromLink(path)'));
  assert.ok(read('src/components/ui.tsx').includes("router.push({ pathname: '/payment/[id]', params: { id: paymentId } })"));
  assert.ok(read('src/app/_layout.tsx').includes('paymentRequestIdFromLink'));
});

test('version is 1.9.5 (versionCode 45) in package.json, app.json, build.gradle and the pinned tests', () => {
  const pkg = JSON.parse(read('package.json')) as { version: string; dependencies: Record<string, string> };
  assert.equal(pkg.version, '1.9.5');
  assert.equal('expo-clipboard' in pkg.dependencies, true);
  const appJson = JSON.parse(read('app.json')) as { expo: { version: string; android: { versionCode: number } } };
  assert.equal(appJson.expo.version, '1.9.5');
  assert.equal(appJson.expo.android.versionCode, 45);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 45'));
  assert.ok(gradle.includes('versionName "1.9.5"'));
  for (const file of [
    'tests/phase19t.test.ts',
    'tests/phase19w.test.ts',
    'tests/phase18_trust.test.ts',
    'tests/phase18_account.test.ts',
  ]) {
    const source = read(file);
    assert.ok(source.includes('1.9.5'), `${file} pins version 1.9.5`);
    assert.ok(source.includes('45'), `${file} pins versionCode 45`);
  }
});

// ---------------------------------------------------------------------------
// 4. Real HTTP contract tests against dev/mock-server.mjs
// ---------------------------------------------------------------------------

const port = 44000 + Math.floor(Math.random() * 400);
const oldPort = port + 400;
const token = 'mock-token-4311';
const baseUrl = `http://127.0.0.1:${port}`;
const oldBaseUrl = `http://127.0.0.1:${oldPort}`;
let server: ChildProcess | null = null;
let oldServer: ChildProcess | null = null;

async function waitForPort(p: number): Promise<void> {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${p}/api/state`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The mock server did not start.');
}

function makeClient(base = baseUrl, fetchImpl?: FetchLike): ApiClient {
  return new ApiClient(
    () => ({ baseUrl: base, token }),
    fetchImpl ?? ((target, init) => fetch(target, init)),
  );
}

async function statusOf(run: () => Promise<unknown>): Promise<number | 'throw'> {
  try {
    await run();
    return 'throw';
  } catch (caught) {
    return caught instanceof ApiError && caught.status !== null ? caught.status : 'throw';
  }
}

before(async () => {
  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000', MOCK_RESET: '1' },
    stdio: 'ignore',
  });
  oldServer = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(oldPort), MOCK_KEEPALIVE_MS: '60000', MOCK_OLD: '1' },
    stdio: 'ignore',
  });
  await Promise.all([waitForPort(port), waitForPort(oldPort)]);
});

after(() => {
  server?.kill();
  oldServer?.kill();
});

test('all 9 channel endpoint pairs answer realistic engine shapes through ApiClient', async () => {
  const client = makeClient();

  // 1. GET /api/channel-settings
  const initial = parseChannelSettings(await client.getChannelSettings());
  assert.ok(initial);
  assert.equal(initial?.ready, true);
  const initialTelegram = initial?.channels.find((item) => item.provider === 'telegram');
  const initialWhatsapp = initial?.channels.find((item) => item.provider === 'whatsapp');
  assert.equal(channelStatusLabel(initialTelegram!), 'Connected');
  assert.equal(channelStatusLabel(initialWhatsapp!), 'Off');
  assert.equal(channelSubtitle(initial), 'Telegram connected · WhatsApp off');

  // 2. PUT /api/channel-settings/:provider (validation 400, then Telegram connect)
  assert.equal(
    await statusOf(() => client.saveChannelSettings('telegram', { botToken: 'not-a-token' })),
    400,
  );
  assert.equal(await statusOf(() => client.saveChannelSettings('unknown', {})), 400);
  const telegramBody = telegramConnectBody({ botToken: '123456789:AAF_mock_token_value' });
  assert.ok(telegramBody.ok);
  if (!telegramBody.ok) return;
  const saved = parseChannelChange(await client.saveChannelSettings('telegram', telegramBody.body));
  assert.ok(saved?.ok);
  assert.equal(saved?.channel.provider, 'telegram');
  assert.equal(saved?.channel.enabled, true);
  assert.equal(saved?.channel.mode, 'polling');
  assert.equal(saved?.channel.accountHandle, '@bot123456789');
  assert.ok(saved?.pairingUrl?.startsWith('https://t.me/bot123456789?start='));
  assert.match(pairingCodeFromUrl(saved?.pairingUrl) ?? '', /^[A-Za-z0-9_-]{32}$/);
  const afterTelegram = parseChannelSettings(await client.getChannelSettings());
  assert.equal(
    channelStatusLabel(afterTelegram!.channels.find((item) => item.provider === 'telegram')!),
    'Pairing',
  );

  // 5. POST /api/channel-settings/telegram/pairing
  const telegramPairing = parseChannelChange(await client.startTelegramPairing());
  assert.ok(telegramPairing?.pairingUrl);
  assert.match(pairingCodeFromUrl(telegramPairing?.pairingUrl) ?? '', /^[A-Za-z0-9_-]{32}$/);

  // 4. POST /api/channel-settings/:provider/reconnect
  const reconnected = parseChannelChange(await client.reconnectChannel('telegram'));
  assert.equal(reconnected?.ok, true);
  assert.equal(reconnected?.channel.enabled, true);

  // WhatsApp linked mode (PUT /api/channel-settings/whatsapp)
  assert.equal(whatsappLinkedBody(false).ok, false);
  assert.equal(
    await statusOf(() => client.saveChannelSettings('whatsapp', { mode: 'linked', policyConfirmed: false })),
    400,
  );
  const linkedBody = whatsappLinkedBody(true);
  assert.ok(linkedBody.ok);
  if (!linkedBody.ok) return;
  const linked = parseChannelChange(await client.saveChannelSettings('whatsapp', linkedBody.body));
  assert.equal(linked?.ok, true);
  assert.equal(linked?.channel.mode, 'linked');
  assert.equal(linked?.channel.connectionState, 'awaiting_scan');
  assert.equal(channelStatusLabel(linked!.channel), 'Pairing');

  // 6. GET /api/channel-settings/whatsapp/pairing with Cache-Control: no-store
  const seenHeaders: string[] = [];
  const headerClient = makeClient(baseUrl, async (target, init) => {
    const response = await fetch(target, init);
    seenHeaders.push(response.headers.get('cache-control') ?? '');
    return response;
  });
  const link = parseChannelLinkStatus(await headerClient.getWhatsappPairing());
  assert.ok(link);
  assert.equal(link?.state, 'awaiting_scan');
  assert.equal(link?.qr, '2@mock-whatsapp-qr-payload');
  assert.equal(isChannelPairingId(link?.pairingId), true);
  assert.equal(seenHeaders[seenHeaders.length - 1], 'no-store');
  assert.equal(channelLinkStateLabel(link!.state), 'Waiting for scan');

  // 7. POST /api/channel-settings/whatsapp/pairing
  assert.equal(await statusOf(() => client.restartWhatsappPairing('not-a-uuid')), 400);
  const restarted = parseChannelLinkStatus(await client.restartWhatsappPairing(link!.pairingId!));
  assert.ok(restarted);
  assert.equal(restarted?.state, 'awaiting_scan');
  assert.notEqual(restarted?.pairingId, link?.pairingId);
  assert.equal(await statusOf(() => client.restartWhatsappPairing(link!.pairingId!)), 400);

  // Simulate the scan completing, then verify Connected and phone pairing.
  await client.request('/mock/channel-whatsapp-state', {
    method: 'POST',
    body: { state: 'connected' },
  });
  const connectedSettings = parseChannelSettings(await client.getChannelSettings());
  const connectedWhatsapp = connectedSettings?.channels.find((item) => item.provider === 'whatsapp');
  assert.equal(channelStatusLabel(connectedWhatsapp!), 'Connected');

  // 9. POST /api/channel-settings/whatsapp/phone
  const phonePairing = parseChannelChange(await client.startWhatsappPhonePairing());
  assert.equal(phonePairing?.ok, true);
  assert.ok(phonePairing?.pairingUrl?.startsWith('https://wa.me/15550001111?text='));
  assert.match(pairingCodeFromUrl(phonePairing?.pairingUrl) ?? '', /^[A-Za-z0-9_-]{32}$/);

  // 8. DELETE /api/channel-settings/whatsapp/pairing
  assert.equal(await statusOf(() => client.cancelWhatsappPairing('not-a-uuid')), 400);
  const cancelled = parseChannelChange(await client.cancelWhatsappPairing(restarted!.pairingId!));
  assert.equal(cancelled?.ok, true);
  assert.equal(cancelled?.channel.enabled, false);
  const afterCancel = parseChannelSettings(await client.getChannelSettings());
  assert.equal(
    channelStatusLabel(afterCancel!.channels.find((item) => item.provider === 'whatsapp')!),
    'Off',
  );

  // WhatsApp Meta Cloud API mode with validation.
  assert.equal(
    await statusOf(() => client.saveChannelSettings('whatsapp', { accessToken: 'x' })),
    400,
  );
  const cloudBody = whatsappCloudBody({
    accessToken: 'EAAGmockcloudtoken123',
    appSecret: 'a'.repeat(32),
    phoneNumberId: '123456789012345',
    allowedNumber: '15551234567',
    verifyToken: 'verify_token_1234567890',
    webhookUrl: 'https://example.com/api/webhooks/whatsapp',
    policyConfirmed: true,
  });
  assert.ok(cloudBody.ok);
  if (!cloudBody.ok) return;
  const cloud = parseChannelChange(await client.saveChannelSettings('whatsapp', cloudBody.body));
  assert.equal(cloud?.ok, true);
  assert.equal(cloud?.channel.mode, 'webhook');
  assert.equal(cloud?.channel.webhookStatus, 'manual_setup');
  assert.equal(cloud?.channel.webhookUrl, 'https://example.com/api/webhooks/whatsapp');
  assert.equal(channelStatusLabel(cloud!.channel), 'Connected');

  // 409 server_managed on PUT, DELETE and Telegram pairing.
  await client.request('/mock/channel-managed', {
    method: 'POST',
    body: { provider: 'telegram', managed: true },
  });
  assert.equal(
    await statusOf(() => client.saveChannelSettings('telegram', { botToken: '123456789:AAF_mock_token_value' })),
    409,
  );
  assert.equal(await statusOf(() => client.removeChannelSettings('telegram')), 409);
  assert.equal(await statusOf(() => client.startTelegramPairing()), 409);
  await client.request('/mock/channel-managed', {
    method: 'POST',
    body: { provider: 'telegram', managed: false },
  });

  await client.request('/mock/channel-managed', {
    method: 'POST',
    body: { provider: 'whatsapp', managed: true },
  });
  assert.equal(
    await statusOf(() => client.saveChannelSettings('whatsapp', linkedBody.body)),
    409,
  );
  assert.equal(await statusOf(() => client.cancelWhatsappPairing(randomUUID())), 409);
  await client.request('/mock/channel-managed', {
    method: 'POST',
    body: { provider: 'whatsapp', managed: false },
  });

  // 3. DELETE /api/channel-settings/:provider
  const removedTelegram = parseChannelChange(await client.removeChannelSettings('telegram'));
  assert.equal(removedTelegram?.ok, true);
  assert.equal(removedTelegram?.channel.enabled, false);
  const removedWhatsapp = parseChannelChange(await client.removeChannelSettings('whatsapp'));
  assert.equal(removedWhatsapp?.channel.enabled, false);
  const finalSettings = parseChannelSettings(await client.getChannelSettings());
  assert.equal(
    channelStatusLabel(finalSettings!.channels.find((item) => item.provider === 'telegram')!),
    'Off',
  );
  assert.equal(
    channelStatusLabel(finalSettings!.channels.find((item) => item.provider === 'whatsapp')!),
    'Off',
  );
});

test('all 3 payment request endpoint pairs answer realistic engine shapes through ApiClient', async () => {
  const client = makeClient();
  const pendingId = PENDING_ID;

  // 10. GET /api/payment-requests/:id/status
  const pendingStatus = parsePaymentStatus(await client.getPaymentRequestStatus(pendingId));
  assert.deepEqual(pendingStatus, { status: 'pending' });
  for (const [id, expected] of [
    ['88888888-8888-4888-8888-888888888888', { status: 'expired', notEntered: true }],
    ['99999999-9999-4999-8999-999999999999', { status: 'failed' }],
    ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', { status: 'entering' }],
    ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', { status: 'completed' }],
  ] as const) {
    assert.deepEqual(parsePaymentStatus(await client.getPaymentRequestStatus(id)), expected);
  }
  assert.equal(await statusOf(() => client.getPaymentRequestStatus('not-a-uuid')), 404);
  assert.equal(await statusOf(() => client.getPaymentRequestStatus(randomUUID())), 404);
  assert.equal(await statusOf(() => client.getPaymentRequest('not-a-uuid')), 404);
  assert.equal(await statusOf(() => client.getPaymentRequest(randomUUID())), 409);

  // 11. GET /api/payment-requests/:id
  const details = parsePaymentRequest(await client.getPaymentRequest(pendingId));
  assert.deepEqual(details, {
    origin: 'https://shop.example.com',
    amount: '$42.50',
    card: 'Visa ••4242',
    destinations: ['https://shop.example.com/checkout', 'https://pay.example.com'],
  });
  assert.equal(
    await statusOf(() => client.getPaymentRequest('88888888-8888-4888-8888-888888888888')),
    409,
  );
  assert.equal(
    await statusOf(() => client.getPaymentRequest('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')),
    409,
  );

  // 12. POST /api/payment-requests/:id validation, 409 and success
  assert.equal(await statusOf(() => client.submitPaymentCode(pendingId, '12')), 400);
  assert.equal(await statusOf(() => client.submitPaymentCode(pendingId, '12345')), 400);
  assert.equal(await statusOf(() => client.submitPaymentCode(pendingId, 'abc')), 400);
  assert.equal(await statusOf(() => client.submitPaymentCode('not-a-uuid', '123')), 400);
  assert.equal(
    await statusOf(() =>
      client.request(`/api/payment-requests/${pendingId}`, {
        method: 'POST',
        body: { code: '123', extra: 1 },
      }),
    ),
    400,
  );
  assert.equal(
    await statusOf(() => client.submitPaymentCode(randomUUID(), '1234')),
    409,
  );
  assert.equal(
    await statusOf(() => client.submitPaymentCode('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '1234')),
    409,
  );

  const seen: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
  const recording = makeClient(baseUrl, async (target, init) => {
    seen.push({
      url: String(target),
      body: typeof init.body === 'string' ? init.body : '',
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    return fetch(target, init);
  });
  assert.deepEqual(await recording.submitPaymentCode(pendingId, '1234'), { ok: true });
  assert.equal(seen[0]?.url, `${baseUrl}/api/payment-requests/${pendingId}`);
  assert.equal(seen[0]?.url.includes('1234'), false, 'the code is never in the URL');
  assert.equal(seen[0]?.url.includes(token), false, 'the token is never in the URL');
  assert.equal(seen[0]?.headers.Authorization, `Bearer ${token}`);
  assert.deepEqual(JSON.parse(seen[0]?.body ?? '{}'), { code: '1234' });

  assert.deepEqual(parsePaymentStatus(await client.getPaymentRequestStatus(pendingId)), {
    status: 'completed',
  });
  assert.equal(await statusOf(() => client.submitPaymentCode(pendingId, '1234')), 409);
  assert.equal(await statusOf(() => client.getPaymentRequest(pendingId)), 409);
});

test('an older server answers 404 for all 12 endpoint pairs so screens show a calm notice', async () => {
  const older = makeClient(oldBaseUrl);
  const uuid = randomUUID();
  assert.equal(await statusOf(() => older.getChannelSettings()), 404);
  assert.equal(await statusOf(() => older.saveChannelSettings('telegram', { botToken: '123456789:AAF_mock_token_value' })), 404);
  assert.equal(await statusOf(() => older.removeChannelSettings('telegram')), 404);
  assert.equal(await statusOf(() => older.reconnectChannel('telegram')), 404);
  assert.equal(await statusOf(() => older.startTelegramPairing()), 404);
  assert.equal(await statusOf(() => older.getWhatsappPairing()), 404);
  assert.equal(await statusOf(() => older.restartWhatsappPairing(uuid)), 404);
  assert.equal(await statusOf(() => older.cancelWhatsappPairing(uuid)), 404);
  assert.equal(await statusOf(() => older.startWhatsappPhonePairing()), 404);
  assert.equal(await statusOf(() => older.getPaymentRequestStatus(uuid)), 404);
  assert.equal(await statusOf(() => older.getPaymentRequest(uuid)), 404);
  assert.equal(await statusOf(() => older.submitPaymentCode(uuid, '123')), 404);
  // Screens turn those generic 404s into the update notice.
  assert.equal(channelErrorMessage(new ApiError('http', 'Not found.', 404)), CHANNELS_OLDER_SERVER_MESSAGE);
  assert.equal(paymentErrorMessage(new ApiError('http', 'Not found.', 404)), PAYMENTS_OLDER_SERVER_MESSAGE);
});
