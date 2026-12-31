// Local config plugin: exact alarms for local notifications, a small manifest
// and the clock / time-zone receiver that re-plans reminder rings (FIXES-15B H2).
// USE_EXACT_ALARM is allowed because this app is not on Google Play.
// SCHEDULE_EXACT_ALARM is kept up to Android 12. The Firebase messaging service,
// its receiver and the unused Firebase permissions that expo-notifications adds
// are removed with tools:node="remove" because library manifests are merged after
// this manifest and the app sends no push messages. The QR scanner is kept.
const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

const USE_EXACT_ALARM = 'android.permission.USE_EXACT_ALARM';
const SCHEDULE_EXACT_ALARM = 'android.permission.SCHEDULE_EXACT_ALARM';

const REMOVE_SERVICES = [
  'expo.modules.notifications.service.ExpoFirebaseMessagingService',
  'com.google.firebase.messaging.FirebaseMessagingService',
];
const REMOVE_RECEIVERS = ['com.google.firebase.iid.FirebaseInstanceIdReceiver'];
const REMOVE_PERMISSIONS = [
  'android.permission.FOREGROUND_SERVICE',
  'com.google.android.c2dm.permission.RECEIVE',
  'com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE',
];

const TIME_CHANGE_RECEIVER = '.TimeChangeReceiver';
const TIME_CHANGE_ACTIONS = [
  'android.intent.action.TIMEZONE_CHANGED',
  'android.intent.action.TIME_SET',
  'android.intent.action.DATE_CHANGED',
];
const AUDIO_NOISY_RECEIVER = '.AudioNoisyReceiver';

function audioNoisySource(packageName) {
  return `package ${packageName}

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * Pauses the video screen when the headphones are unplugged (FIXES-15B M2).
 * Sends a JS event that the video screen listens for.
 */
class AudioNoisyReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != AudioManager.ACTION_AUDIO_BECOMING_NOISY) return
    val app = context.applicationContext as? MainApplication ?: return
    try {
      val reactContext = app.reactHost.currentReactContext ?: return
      val emitter = reactContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      emitter.emit("myagent:audioBecomingNoisy", Arguments.createMap())
    } catch (_: Throwable) {
      // The app is not in the foreground or JS is not ready.
    }
  }
}
`;
}

function receiverSource(packageName) {
  return `package ${packageName}

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle
import expo.modules.notifications.service.delegates.FirebaseMessagingDelegate

/**
 * Re-plans reminder rings when the phone clock or time zone changes (FIXES-15B H2).
 * Sends a headless task to the same JS task that handles reminder buttons.
 */
class TimeChangeReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action ?: return
    if (action != Intent.ACTION_TIMEZONE_CHANGED &&
      action != Intent.ACTION_TIME_CHANGED &&
      action != Intent.ACTION_DATE_CHANGED
    ) {
      return
    }
    val appContext = context.applicationContext
    val bundle = Bundle().apply {
      putString("kind", "time-change")
      putString("action", action)
    }
    try {
      FirebaseMessagingDelegate.runTaskManagerTasks(appContext, bundle)
    } catch (_: Throwable) {
      // Task manager not ready yet: the foreground re-plan catches up.
    }
  }
}
`;
}

module.exports = function withNotifications(config) {
  config = withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    if (!manifest.$) manifest.$ = {};
    if (!manifest.$['xmlns:tools']) manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';

    const permissions = Array.isArray(manifest['uses-permission']) ? manifest['uses-permission'] : [];
    const hasPermission = (name) =>
      permissions.some(
        (entry) =>
          entry && entry.$ && entry.$['android:name'] === name && entry.$['tools:node'] !== 'remove',
      );

    if (!hasPermission(USE_EXACT_ALARM)) {
      permissions.push({ $: { 'android:name': USE_EXACT_ALARM } });
    }
    // Keep SCHEDULE_EXACT_ALARM only up to Android 12 (API 32).
    const schedule = permissions.find(
      (entry) => entry && entry.$ && entry.$['android:name'] === SCHEDULE_EXACT_ALARM,
    );
    if (schedule) {
      schedule.$['android:maxSdkVersion'] = '32';
    } else {
      permissions.push({
        $: { 'android:name': SCHEDULE_EXACT_ALARM, 'android:maxSdkVersion': '32' },
      });
    }
    for (const name of REMOVE_PERMISSIONS) {
      if (!permissions.some((entry) => entry && entry.$ && entry.$['android:name'] === name)) {
        permissions.push({ $: { 'android:name': name, 'tools:node': 'remove' } });
      }
    }
    manifest['uses-permission'] = permissions;

    const application = manifest.application && manifest.application[0];
    if (application) {
      const services = Array.isArray(application.service) ? application.service : [];
      for (const name of REMOVE_SERVICES) {
        if (!services.some((entry) => entry && entry.$ && entry.$['android:name'] === name)) {
          services.push({ $: { 'android:name': name, 'tools:node': 'remove' } });
        }
      }
      if (services.length > 0) application.service = services;

      const receivers = Array.isArray(application.receiver) ? application.receiver : [];
      for (const name of REMOVE_RECEIVERS) {
        if (!receivers.some((entry) => entry && entry.$ && entry.$['android:name'] === name)) {
          receivers.push({ $: { 'android:name': name, 'tools:node': 'remove' } });
        }
      }
      if (
        !receivers.some(
          (entry) =>
            entry &&
            entry.$ &&
            (entry.$['android:name'] === TIME_CHANGE_RECEIVER ||
              String(entry.$['android:name'] || '').endsWith('.TimeChangeReceiver')),
        )
      ) {
        receivers.push({
          $: { 'android:name': TIME_CHANGE_RECEIVER, 'android:exported': 'true' },
          'intent-filter': [
            {
              action: TIME_CHANGE_ACTIONS.map((action) => ({ $: { 'android:name': action } })),
            },
          ],
        });
      }
      if (
        !receivers.some(
          (entry) =>
            entry &&
            entry.$ &&
            (entry.$['android:name'] === AUDIO_NOISY_RECEIVER ||
              String(entry.$['android:name'] || '').endsWith('.AudioNoisyReceiver')),
        )
      ) {
        receivers.push({
          $: { 'android:name': AUDIO_NOISY_RECEIVER, 'android:exported': 'true' },
          'intent-filter': [
            {
              action: [{ $: { 'android:name': 'android.media.AUDIO_BECOMING_NOISY' } }],
            },
          ],
        });
      }
      if (receivers.length > 0) application.receiver = receivers;
    }
    return cfg;
  });

  // Write the receiver with the same package name, so it works after prebuild.
  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const packageName = cfg.android?.package || 'app.myagent.mobile';
      const dir = path.join(
        cfg.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'java',
        ...packageName.split('.'),
      );
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(path.join(dir, 'TimeChangeReceiver.kt'), receiverSource(packageName), 'utf8');
      await fs.promises.writeFile(path.join(dir, 'AudioNoisyReceiver.kt'), audioNoisySource(packageName), 'utf8');
      return cfg;
    },
  ]);

  return config;
};
