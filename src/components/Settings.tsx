/**
 * Settings panel component.
 * Uses Panel for slide-up drawer experience.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useSettings } from '../hooks/useSettings';
import { useNotifications } from '../hooks/useNotifications';
import { useAuth } from '../hooks/useAuth';
import { ReferralInviteCurrentUser } from './ReferralInvite';
import { AgentEnrollmentCode } from './AgentEnrollmentCode';
import { ApiKeysSection } from './ApiKeysSection';
import type { SettingsSection } from '../lib/settingsSections';
import { AGENT_ENROLLMENT_CODES_ENABLED, ONEKEEP_SIGNIN_ENABLED } from '../lib/featureFlags';
import { OneKeepLink } from './OneKeepLink';
import { LlmModeSetting } from './AppearanceControl';
import { supportsHaptics } from '../lib/haptics';
import { supportsPushNotifications } from '../lib/notifications';
import { biometrics } from '../lib/biometrics';
import { checkForUpdateAndApply, clearAllCachesAndReload } from '../lib/sw-registration';
import { Panel } from './ui/Panel';
import { Icon, type IconName } from './ui/Icon';
import { useMutation, useQuery } from "../lib/authenticatedConvex";
import { api } from '../../convex/_generated/api';
import { useToast } from '../hooks/useToast';
import { useFocusTrap } from '../hooks/useFocusTrap';

interface SettingsProps {
  onClose: () => void;
  /** Scroll to this section when the panel opens. */
  initialSection?: SettingsSection | null;
}

/** A row's icon: one muted tile so every setting reads the same. */
function RowIcon({ name, tone = 'muted' }: { name: IconName; tone?: 'muted' | 'danger' }) {
  return (
    <span
      className={`flex items-center justify-center w-9 h-9 rounded-xl shrink-0 ${
        tone === 'danger'
          ? 'bg-red-100/70 text-red-600 dark:bg-red-900/30 dark:text-red-400'
          : 'bg-[var(--boop-card)] text-[var(--boop-muted)] shadow-[0_0_0_1px_var(--boop-line)]'
      }`}
    >
      <Icon name={name} className="w-[18px] h-[18px]" />
    </span>
  );
}

/** Asks before Settings closes while a new API key is still on screen. */
function UnsavedKeyPrompt({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  // Keeps Tab inside the prompt. Escape is left to the Panel, which treats it as "stay".
  const dialogRef = useFocusTrap<HTMLDivElement>({ onEscape: () => {} });
  return (
    <div className="fixed inset-0 z-[150] flex items-end sm:items-center justify-center bg-black/50" onClick={onStay}>
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="unsaved-key-title"
        aria-describedby="unsaved-key-message"
        className="w-full sm:max-w-md bg-[var(--boop-card)] rounded-t-2xl sm:rounded-2xl p-6 space-y-4"
        onClick={e => e.stopPropagation()}
      >
        <h3 id="unsaved-key-title" className="text-lg font-bold text-[var(--boop-ink)]">You haven't saved this key</h3>
        <p id="unsaved-key-message" className="text-sm text-[var(--boop-muted)]">
          If you close Settings now, you won't be able to see this API key again. The key still works until you revoke it.
        </p>
        <div className="flex gap-3">
          <button
            autoFocus
            onClick={onStay}
            className="flex-1 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-semibold"
          >
            Go back to the key
          </button>
          <button
            onClick={onLeave}
            className="flex-1 py-2 rounded-xl border border-[var(--boop-line)] text-[var(--boop-ink)] font-medium"
          >
            Close anyway
          </button>
        </div>
      </div>
    </div>
  );
}

export function Settings({ onClose, initialSection = null }: SettingsProps) {
  const { darkMode, toggleDarkMode, llmMode, hapticsEnabled, setHapticsEnabled, biometricLockEnabled, setBiometricLockEnabled, haptic } = useSettings();
  const { user, logout } = useAuth();
  const { addToast } = useToast();
  const {
    permission: notificationPermission,
    isEnabled: notificationsEnabled,
    isLoading: notificationsLoading,
    reminderMinutes,
    toggleNotifications,
    setReminderMinutes,
  } = useNotifications({ userDid: user?.did ?? null });

  const [biometricsAvailable, setBiometricsAvailable] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackBody, setFeedbackBody] = useState('');
  const [feedbackCategory, setFeedbackCategory] = useState<'bug' | 'feature' | 'praise' | 'confusion' | 'churn_risk'>('feature');
  const [feedbackSubmitting, setFeedbackSubmitting] = useState(false);

  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<'idle' | 'checking' | 'updating' | 'current'>('idle');

  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  // A new API key is on screen and can't be shown again: ask before closing.
  const unsavedKeyRef = useRef(false);
  const [leavePromptOpen, setLeavePromptOpen] = useState(false);
  const handleUnsavedKeyChange = useCallback((unsaved: boolean) => {
    unsavedKeyRef.current = unsaved;
    if (!unsaved) setLeavePromptOpen(false);
  }, []);
  // What "Close anyway" should do: close, or finish the action that asked
  // (sign out, go to Profile).
  const afterLeaveRef = useRef<(() => void) | null>(null);
  // Returns true when Settings may close now. Otherwise opens the prompt, or
  // closes it if it's already open (Escape on the prompt means "stay").
  const mayClose = useCallback((after?: () => void) => {
    if (!unsavedKeyRef.current) return true;
    setLeavePromptOpen(open => {
      afterLeaveRef.current = open ? null : after ?? null;
      return !open;
    });
    return false;
  }, []);
  const panelMayClose = useCallback(() => mayClose(), [mayClose]);
  const requestClose = () => {
    if (mayClose()) onClose();
  };
  const stayWithKey = () => {
    afterLeaveRef.current = null;
    setLeavePromptOpen(false);
    requestAnimationFrame(() => {
      document.querySelector<HTMLInputElement>('#settings-api-keys input[aria-label="New API key"]')?.focus();
    });
  };
  const leaveAnyway = () => {
    const after = afterLeaveRef.current;
    afterLeaveRef.current = null;
    setLeavePromptOpen(false);
    if (after) after();
    else onClose();
  };
  const navigate = useNavigate();
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [logoutSubmitting, setLogoutSubmitting] = useState(false);

  const convexUser = useQuery(
    api.auth.getUserByTurnkeyId,
    user?.turnkeySubOrgId ? { turnkeySubOrgId: user.turnkeySubOrgId } : 'skip'
  );
  const submitFeedback = useMutation(api.feedback.submit);
  const deleteUserData = useMutation(api.users.deleteUserData);

  useEffect(() => {
    biometrics.isAvailable().then(setBiometricsAvailable);
  }, []);

  useEffect(() => {
    if (!initialSection) return;
    // After the panel has rendered its content.
    const frame = requestAnimationFrame(() => {
      document.getElementById(`settings-${initialSection}`)?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [initialSection]);

  const handleFeedbackSubmit = async () => {
    if (!feedbackBody.trim() || !convexUser?._id) return;
    setFeedbackSubmitting(true);
    try {
      await submitFeedback({ userId: convexUser._id, body: feedbackBody.trim(), category: feedbackCategory });
      addToast("Thanks, we'll read this today.", 'info');
      setFeedbackBody('');
      setFeedbackCategory('feature');
      setFeedbackOpen(false);
    } finally {
      setFeedbackSubmitting(false);
    }
  };

  const handleLogout = async () => {
    if (!mayClose(() => void signOut())) return;
    await signOut();
  };

  const signOut = async () => {
    haptic('medium');
    setLogoutSubmitting(true);
    try {
      await logout();
    } catch (error) {
      console.error('[Settings] Logout cleanup failed:', error);
    } finally {
      onClose();
    }
  };

  const handleDeleteAccount = async () => {
    if (!convexUser?._id) return;
    setDeleteSubmitting(true);
    try {
      await deleteUserData({ userId: convexUser._id });
      await logout();
    } catch {
      addToast('Failed to delete account. Please try again.', 'error');
      setDeleteSubmitting(false);
    }
  };

  const handleCheckForUpdate = async () => {
    haptic('light');
    setUpdateChecking(true);
    setUpdateStatus('checking');
    try {
      const found = await checkForUpdateAndApply();
      if (found) {
        setUpdateStatus('updating');
        // The controllerchange listener in sw-registration will reload the page
      } else {
        setUpdateStatus('current');
        setTimeout(() => setUpdateStatus('idle'), 3000);
      }
    } catch {
      setUpdateStatus('idle');
    } finally {
      setUpdateChecking(false);
    }
  };

  const handleForceRefresh = async () => {
    haptic('medium');
    setUpdateStatus('updating');
    await clearAllCachesAndReload();
  };

  const handleToggle = (current: boolean, setter: (v: boolean) => void) => {
    haptic('light');
    setter(!current);
  };

  const header = (
    <>
      <h2 id="settings-title" className="text-xl font-bold text-[var(--boop-ink)]">
        Settings
      </h2>
      <button
        onClick={requestClose}
        className="p-2 text-[var(--boop-dim)] hover:text-[var(--boop-muted)] rounded-lg hover:bg-[color-mix(in_oklch,var(--boop-ink)_7%,var(--boop-panel))] transition-colors"
        aria-label="Close settings"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </>
  );

  const footer = (
    <div className="p-4 bg-[var(--boop-panel)]">
      <button
        onClick={requestClose}
        className="w-full py-3 bg-amber-500 hover:bg-amber-600 text-white rounded-xl font-semibold transition-colors"
      >
        Done
      </button>
    </div>
  );

  return (
    <>
    {feedbackOpen && (
      <div className="fixed inset-0 z-[150] flex items-end sm:items-center justify-center bg-black/50" onClick={() => setFeedbackOpen(false)}>
        <div
          className="w-full sm:max-w-md bg-[var(--boop-card)] rounded-t-2xl sm:rounded-2xl p-6 space-y-4"
          onClick={e => e.stopPropagation()}
        >
          <h3 className="text-lg font-bold text-[var(--boop-ink)]">Send Feedback</h3>

          <div>
            <label className="block text-sm font-medium text-[var(--boop-ink)] mb-1">Category</label>
            <select
              value={feedbackCategory}
              onChange={e => setFeedbackCategory(e.target.value as typeof feedbackCategory)}
              className="w-full px-3 py-2 bg-[var(--boop-panel)] text-[var(--boop-ink)] rounded-lg border-0 focus:ring-2 focus:ring-amber-500"
            >
              <option value="bug">Bug Report</option>
              <option value="feature">Feature Request</option>
              <option value="praise">Praise</option>
              <option value="confusion">Confusion / UX issue</option>
              <option value="churn_risk">Thinking of leaving</option>
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-[var(--boop-ink)] mb-1">Your feedback</label>
            <textarea
              value={feedbackBody}
              onChange={e => setFeedbackBody(e.target.value)}
              placeholder="Tell us anything..."
              rows={4}
              className="w-full px-3 py-2 bg-[var(--boop-panel)] text-[var(--boop-ink)] rounded-lg border-0 focus:ring-2 focus:ring-amber-500 resize-none"
            />
          </div>

          <div className="flex gap-3">
            <button
              onClick={() => setFeedbackOpen(false)}
              className="flex-1 py-2 rounded-xl border border-[var(--boop-line)] text-[var(--boop-ink)] font-medium"
            >
              Cancel
            </button>
            <button
              onClick={handleFeedbackSubmit}
              disabled={!feedbackBody.trim() || feedbackSubmitting}
              className="flex-1 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {feedbackSubmitting ? 'Sending…' : 'Submit'}
            </button>
          </div>
        </div>
      </div>
    )}
    {deleteConfirmOpen && (
      <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50" onClick={() => { if (!deleteSubmitting) setDeleteConfirmOpen(false); }}>
        <div
          className="w-full sm:max-w-md bg-[var(--boop-card)] rounded-t-2xl sm:rounded-2xl p-6 space-y-4"
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-center gap-3">
            <RowIcon name="alert" tone="danger" />
            <h3 className="text-lg font-bold text-[var(--boop-ink)]">Delete my data</h3>
          </div>
          <p className="text-sm text-[var(--boop-muted)]">
            This permanently deletes your account, all lists, items, and personal data. This cannot be undone.
          </p>
          <div>
            <label className="block text-sm font-medium text-[var(--boop-ink)] mb-1">
              Type <span className="font-mono font-bold">delete</span> to confirm
            </label>
            <input
              type="text"
              value={deleteConfirmText}
              onChange={e => setDeleteConfirmText(e.target.value)}
              placeholder="delete"
              autoCapitalize="none"
              className="w-full px-3 py-2 bg-[var(--boop-panel)] text-[var(--boop-ink)] rounded-lg border-0 focus:ring-2 focus:ring-red-500"
            />
          </div>
          <div className="flex gap-3">
            <button
              onClick={() => { setDeleteConfirmOpen(false); setDeleteConfirmText(''); }}
              disabled={deleteSubmitting}
              className="flex-1 py-2 rounded-xl border border-[var(--boop-line)] text-[var(--boop-ink)] font-medium disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              onClick={handleDeleteAccount}
              disabled={deleteConfirmText !== 'delete' || deleteSubmitting}
              className="flex-1 py-2 rounded-xl bg-red-500 hover:bg-red-600 text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {deleteSubmitting ? 'Deleting…' : 'Delete everything'}
            </button>
          </div>
        </div>
      </div>
    )}
    {leavePromptOpen && <UnsavedKeyPrompt onStay={stayWithKey} onLeave={leaveAnyway} />}
    <Panel
      isOpen={true}
      beforeClose={panelMayClose}
      onClose={onClose}
      header={header}
      footer={footer}
      ariaLabelledBy="settings-title"
    >
      {/* Settings List */}
      <div className="p-6 space-y-6">
        {/* Appearance Section */}
        <section>
          <h3 className="text-[13px] font-semibold text-[var(--boop-muted)] mb-2">
            Appearance
          </h3>
          
          {/* Dark Mode Toggle */}
          <div className="flex items-center justify-between py-3">
            <div className="flex items-center gap-3">
              <RowIcon name={darkMode ? 'moon' : 'sun'} />
              <div>
                <p className="font-medium text-[var(--boop-ink)]">Dark Mode</p>
                <p className="text-sm text-[var(--boop-muted)]">
                  {darkMode ? 'Currently in dark mode' : 'Currently in light mode'}
                  {llmMode && ' (paused while LLM mode is on)'}
                </p>
              </div>
            </div>
            <button
              onClick={() => handleToggle(darkMode, toggleDarkMode)}
              className={`relative w-14 h-8 rounded-full transition-colors ${
                darkMode ? 'bg-amber-500' : 'bg-[color-mix(in_oklch,var(--boop-ink)_20%,transparent)]'
              }`}
              role="switch"
              aria-checked={darkMode}
              aria-label="Toggle dark mode"
            >
              <div
                className={`absolute top-1 w-6 h-6 bg-white rounded-full shadow-md transition-transform ${
                  darkMode ? 'translate-x-7' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <LlmModeSetting />
        </section>

        {/* Accessibility Section */}
        {supportsHaptics() && (
          <section>
            <h3 className="text-[13px] font-semibold text-[var(--boop-muted)] mb-2">
              Accessibility
            </h3>
            
            {/* Haptic Feedback Toggle */}
            <div className="flex items-center justify-between py-3">
              <div className="flex items-center gap-3">
                <RowIcon name="vibrate" />
                <div>
                  <p className="font-medium text-[var(--boop-ink)]">Haptic Feedback</p>
                  <p className="text-sm text-[var(--boop-muted)]">
                    Vibrate on interactions
                  </p>
                </div>
              </div>
              <button
                onClick={() => handleToggle(hapticsEnabled, setHapticsEnabled)}
                className={`relative w-14 h-8 rounded-full transition-colors ${
                  hapticsEnabled ? 'bg-amber-500' : 'bg-[color-mix(in_oklch,var(--boop-ink)_20%,transparent)]'
                }`}
                role="switch"
                aria-checked={hapticsEnabled}
                aria-label="Toggle haptic feedback"
              >
                <div
                  className={`absolute top-1 w-6 h-6 bg-white rounded-full shadow-md transition-transform ${
                    hapticsEnabled ? 'translate-x-7' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          </section>
        )}

        {/* Security Section */}
        {biometricsAvailable && (
          <section>
            <h3 className="text-[13px] font-semibold text-[var(--boop-muted)] mb-2">
              Security
            </h3>
            
            {/* Biometric Lock Toggle */}
            <div className="flex items-center justify-between py-3">
              <div className="flex items-center gap-3">
                <RowIcon name="lock" />
                <div>
                  <p className="font-medium text-[var(--boop-ink)]">App Lock</p>
                  <p className="text-sm text-[var(--boop-muted)]">
                    Require Face ID / fingerprint on launch
                  </p>
                </div>
              </div>
              <button
                onClick={() => handleToggle(biometricLockEnabled, setBiometricLockEnabled)}
                className={`relative w-14 h-8 rounded-full transition-colors ${
                  biometricLockEnabled ? 'bg-amber-500' : 'bg-[color-mix(in_oklch,var(--boop-ink)_20%,transparent)]'
                }`}
                role="switch"
                aria-checked={biometricLockEnabled}
                aria-label="Toggle app lock"
              >
                <div
                  className={`absolute top-1 w-6 h-6 bg-white rounded-full shadow-md transition-transform ${
                    biometricLockEnabled ? 'translate-x-7' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          </section>
        )}

        {/* Notifications Section */}
        {supportsPushNotifications() && (
          <section>
            <h3 className="text-[13px] font-semibold text-[var(--boop-muted)] mb-2">
              Notifications
            </h3>
            
            {/* TODO: Native mobile push notifications (Capacitor) are initialized in App.tsx
                 This toggle currently handles web push notifications only.
                 Consider adding a separate toggle or combining status for native push. */}
            
            {/* Push Notifications Toggle */}
            <div className="flex items-center justify-between py-3">
              <div className="flex items-center gap-3">
                <RowIcon name="bell" />
                <div>
                  <p className="font-medium text-[var(--boop-ink)]">Push Notifications</p>
                  <p className="text-sm text-[var(--boop-muted)]">
                    {notificationPermission === 'denied' 
                      ? 'Blocked in browser settings'
                      : notificationsEnabled 
                        ? 'Get notified when items are due' 
                        : 'Enable notifications for due dates'}
                  </p>
                </div>
              </div>
              <button
                onClick={async () => {
                  haptic('light');
                  await toggleNotifications();
                }}
                disabled={notificationsLoading || notificationPermission === 'denied'}
                className={`relative w-14 h-8 rounded-full transition-colors ${
                  notificationsEnabled ? 'bg-amber-500' : 'bg-[color-mix(in_oklch,var(--boop-ink)_20%,transparent)]'
                } ${notificationsLoading || notificationPermission === 'denied' ? 'opacity-50 cursor-not-allowed' : ''}`}
                role="switch"
                aria-checked={notificationsEnabled}
                aria-label="Toggle push notifications"
              >
                <div
                  className={`absolute top-1 w-6 h-6 bg-white rounded-full shadow-md transition-transform ${
                    notificationsEnabled ? 'translate-x-7' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* Reminder Time */}
            {notificationsEnabled && (
              <div className="py-3">
                <div className="flex items-center gap-3 mb-3">
                  <RowIcon name="clock" />
                  <div>
                    <p className="font-medium text-[var(--boop-ink)]">Reminder Time</p>
                    <p className="text-sm text-[var(--boop-muted)]">
                      How early to remind you before due date
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 ml-12">
                  {[
                    { value: 15, label: '15m' },
                    { value: 30, label: '30m' },
                    { value: 60, label: '1h' },
                    { value: 120, label: '2h' },
                    { value: 1440, label: '1d' },
                  ].map(({ value, label }) => (
                    <button
                      key={value}
                      onClick={() => {
                        haptic('light');
                        setReminderMinutes(value);
                      }}
                      className={`px-3 py-1.5 text-sm rounded-lg transition-colors ${
                        reminderMinutes === value
                          ? 'bg-amber-500 text-white'
                          : 'bg-[var(--boop-panel)] text-[var(--boop-ink)] hover:bg-[color-mix(in_oklch,var(--boop-ink)_7%,var(--boop-panel))]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Invite Friends Section */}
        <section>
          <h3 className="text-[13px] font-semibold text-[var(--boop-muted)] mb-2">
            Invite Friends
          </h3>
          <div className="p-4 bg-[var(--boop-panel)] rounded-xl">
            <ReferralInviteCurrentUser />
          </div>
        </section>

        {/* Agents Section: off unless VITE_AGENT_ENROLLMENT_CODES=true */}
        {AGENT_ENROLLMENT_CODES_ENABLED && (
          <section>
            <h3 className="text-[13px] font-semibold text-[var(--boop-muted)] mb-2">
              Agents
            </h3>
            <div className="p-4 bg-[var(--boop-panel)] rounded-xl">
              <AgentEnrollmentCode />
            </div>
          </section>
        )}

        {/* 1Keep: off unless VITE_ONEKEEP_SIGNIN=true */}
        {ONEKEEP_SIGNIN_ENABLED && user && (
          <section>
            <h3 className="text-[13px] font-semibold text-[var(--boop-muted)] mb-2">
              1Keep
            </h3>
            <div className="p-4 bg-[var(--boop-panel)] rounded-xl">
              <OneKeepLink key={user.turnkeySubOrgId} />
            </div>
          </section>
        )}

        {/* API keys: for agents and scripts using the v1 API */}
        {user && (
          <section id="settings-api-keys" aria-labelledby="settings-api-keys-title" className="scroll-mt-4">
            <h3 id="settings-api-keys-title" className="text-[13px] font-semibold text-[var(--boop-muted)] mb-2">
              API keys
            </h3>
            <div className="p-4 bg-[var(--boop-panel)] rounded-xl">
              {/* Keyed by account so a shown key never outlives the session that made it. */}
              <ApiKeysSection key={user.turnkeySubOrgId} onUnsavedKeyChange={handleUnsavedKeyChange} />
            </div>
          </section>
        )}

        {/* Account Section */}
        <section>
          <h3 className="text-[13px] font-semibold text-[var(--boop-muted)] mb-2">
            Account
          </h3>
          
          <Link
            to="/profile"
            onClick={e => {
              const goToProfile = () => { haptic('light'); onClose(); };
              if (!mayClose(() => { goToProfile(); navigate('/profile'); })) { e.preventDefault(); return; }
              goToProfile();
            }}
            className="flex items-center justify-between py-3 px-4 bg-[var(--boop-panel)] hover:bg-[color-mix(in_oklch,var(--boop-ink)_7%,var(--boop-panel))] rounded-xl transition-colors"
          >
            <div className="flex items-center gap-3">
              <RowIcon name="user" />
              <div>
                <p className="font-medium text-[var(--boop-ink)]">Your Profile</p>
                <p className="text-sm text-[var(--boop-muted)]">
                  View stats and account details
                </p>
              </div>
            </div>
            <svg className="w-5 h-5 text-[var(--boop-dim)]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>
          <button
            type="button"
            onClick={handleLogout}
            disabled={logoutSubmitting}
            className="flex items-center gap-3 w-full mt-2 py-3 px-4 text-left bg-[var(--boop-panel)] hover:bg-[color-mix(in_oklch,var(--boop-ink)_7%,var(--boop-panel))] rounded-xl transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <svg className="w-6 h-6 shrink-0 text-[var(--boop-muted)]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
            </svg>
            <span className="font-medium text-[var(--boop-ink)]">
              {logoutSubmitting ? 'Logging out…' : 'Log out'}
            </span>
          </button>
        </section>

        {/* Feedback Section */}
        <section>
          <h3 className="text-[13px] font-semibold text-[var(--boop-muted)] mb-2">
            Feedback
          </h3>
          <button
            onClick={() => { haptic('light'); setFeedbackOpen(true); }}
            className="flex items-center justify-between w-full py-3 px-4 bg-[var(--boop-panel)] hover:bg-[color-mix(in_oklch,var(--boop-ink)_7%,var(--boop-panel))] rounded-xl transition-colors"
          >
            <div className="flex items-center gap-3">
              <RowIcon name="message" />
              <div className="text-left">
                <p className="font-medium text-[var(--boop-ink)]">Send Feedback</p>
                <p className="text-sm text-[var(--boop-muted)]">We read every message</p>
              </div>
            </div>
            <svg className="w-5 h-5 text-[var(--boop-dim)]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </section>

        {/* Privacy & Data Section */}
        <section>
          <h3 className="text-[13px] font-semibold text-[var(--boop-muted)] mb-2">
            Privacy & Data
          </h3>
          <div className="space-y-2">
            <a
              href="/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between py-3 px-4 bg-[var(--boop-panel)] hover:bg-[color-mix(in_oklch,var(--boop-ink)_7%,var(--boop-panel))] rounded-xl transition-colors"
            >
              <div className="flex items-center gap-3">
                <RowIcon name="file" />
                <p className="font-medium text-[var(--boop-ink)]">Privacy Policy</p>
              </div>
              <svg className="w-5 h-5 text-[var(--boop-dim)]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
              </svg>
            </a>
            <button
              onClick={() => { haptic('light'); setDeleteConfirmOpen(true); setDeleteConfirmText(''); }}
              className="flex items-center justify-between w-full py-3 px-4 bg-red-50 dark:bg-red-900/20 hover:bg-red-100 dark:hover:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-xl transition-colors"
            >
              <div className="flex items-center gap-3">
                <RowIcon name="trash" tone="danger" />
                <div className="text-left">
                  <p className="font-medium text-red-700 dark:text-red-400">Delete my data</p>
                  <p className="text-sm text-red-500 dark:text-red-500">Permanently erase all your data</p>
                </div>
              </div>
            </button>
          </div>
        </section>

        {/* App Updates Section */}
        {'serviceWorker' in navigator && (
          <section>
            <h3 className="text-[13px] font-semibold text-[var(--boop-muted)] mb-2">
              App Updates
            </h3>
            <div className="space-y-2">
              <button
                onClick={handleCheckForUpdate}
                disabled={updateChecking || updateStatus === 'updating'}
                className="flex items-center justify-between w-full py-3 px-4 bg-[var(--boop-panel)] hover:bg-[color-mix(in_oklch,var(--boop-ink)_7%,var(--boop-panel))] rounded-xl transition-colors disabled:opacity-50"
              >
                <div className="flex items-center gap-3">
                  <RowIcon name={updateStatus === 'current' ? 'checkCircle' : 'refresh'} />
                  <div className="text-left">
                    <p className="font-medium text-[var(--boop-ink)]">Check for Updates</p>
                    <p className="text-sm text-[var(--boop-muted)]">
                      {updateStatus === 'checking' && 'Checking...'}
                      {updateStatus === 'updating' && 'Updating, please wait...'}
                      {updateStatus === 'current' && 'You\'re on the latest version'}
                      {updateStatus === 'idle' && 'Tap to check for a new version'}
                    </p>
                  </div>
                </div>
              </button>
              <button
                onClick={handleForceRefresh}
                disabled={updateStatus === 'updating'}
                className="flex items-center justify-between w-full py-3 px-4 bg-[var(--boop-panel)] hover:bg-[color-mix(in_oklch,var(--boop-ink)_7%,var(--boop-panel))] rounded-xl transition-colors disabled:opacity-50"
              >
                <div className="flex items-center gap-3">
                  <RowIcon name="refresh" />
                  <div className="text-left">
                    <p className="font-medium text-[var(--boop-ink)]">Force Refresh</p>
                    <p className="text-sm text-[var(--boop-muted)]">Clear cache and reload the app</p>
                  </div>
                </div>
              </button>
            </div>
          </section>
        )}

        {/* About Section */}
        <section>
          <h3 className="text-[13px] font-semibold text-[var(--boop-muted)] mb-2">
            About
          </h3>
          
          <div className="bg-[var(--boop-panel)] rounded-xl p-4 border border-[var(--boop-line)]/70 dark:border-transparent">
            <div className="flex items-center gap-3 mb-3">
              <div className="boop-wordmark text-[22px] leading-none">
                <span className="boop-dot" aria-hidden="true" />
                <span>boop</span>
              </div>
              <p className="text-sm text-[var(--boop-muted)] ml-auto">v1.0.0</p>
            </div>
            <p className="text-sm text-[var(--boop-muted)]">
              A calm place for the things you need to do. Powered by Originals Protocol.
            </p>
          </div>
        </section>
      </div>
    </Panel>
    </>
  );
}
