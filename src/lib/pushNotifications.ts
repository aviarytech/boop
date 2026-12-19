/**
 * Capacitor returns an APNs token on iOS and an FCM token on Android.
 */

import { Capacitor } from '@capacitor/core';

/**
 * Initialize push notification listeners (native only).
 * For web, use the useNotifications hook instead.
 * Call registerNativePushToken separately after getting the convex client + userDid.
 */
export async function initPushNotifications() {
  if (!Capacitor.isNativePlatform()) return;

  const { PushNotifications } = await import('@capacitor/push-notifications');

  const permResult = await PushNotifications.requestPermissions();
  if (permResult.receive !== 'granted') {
    console.log('Push notification permission not granted');
    return;
  }

  PushNotifications.addListener('registration', (token) => {
    // Token will be sent to Convex via registerNativePushToken
    // Store it for later registration
    window.__boopAPNsToken = token.value;
  });

  PushNotifications.addListener('registrationError', (error) => {
    console.error('Push registration error:', error);
  });

  PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
    const data = action.notification.data;
    if (data?.listId) {
      const query = data.itemId ? `?itemId=${encodeURIComponent(data.itemId)}` : '';
      window.location.href = `/list/${encodeURIComponent(data.listId)}${query}`;
    }
  });
  await PushNotifications.register();
}

/**
 * Register the native device token with Convex.
 * Call after auth is established and convex client is available.
 */
export async function registerNativePushToken(
  convexMutation: (args: { userDid: string; token: string; platform: 'ios' | 'android' | 'web' }) => Promise<unknown>,
  userDid: string
) {
  const token = window.__boopAPNsToken;
  if (!token) return;

  await convexMutation({
    userDid,
    token,
    platform: Capacitor.getPlatform() === 'android' ? 'android' : 'ios',
  });
}

export async function getDeliveredNotifications() {
  if (!Capacitor.isNativePlatform()) return [];
  const { PushNotifications } = await import('@capacitor/push-notifications');
  const { notifications } = await PushNotifications.getDeliveredNotifications();
  return notifications;
}

// Extend window for APNs token storage
declare global {
  interface Window {
    __boopAPNsToken?: string;
  }
}
