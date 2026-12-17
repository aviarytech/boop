/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as actionRecords from "../actionRecords.js";
import type * as activity from "../activity.js";
import type * as activityHttp from "../activityHttp.js";
import type * as actorSession from "../actorSession.js";
import type * as adminGrants from "../adminGrants.js";
import type * as agentEnrollment from "../agentEnrollment.js";
import type * as agentReadHttp from "../agentReadHttp.js";
import type * as apiKeys from "../apiKeys.js";
import type * as apiKeysHttp from "../apiKeysHttp.js";
import type * as assignees from "../assignees.js";
import type * as assigneesHttp from "../assigneesHttp.js";
import type * as attachmentDownload from "../attachmentDownload.js";
import type * as attachments from "../attachments.js";
import type * as auth from "../auth.js";
import type * as authInternal from "../authInternal.js";
import type * as authSessions from "../authSessions.js";
import type * as billing from "../billing.js";
import type * as billingActions from "../billingActions.js";
import type * as billingHttp from "../billingHttp.js";
import type * as bitcoinAnchors from "../bitcoinAnchors.js";
import type * as categories from "../categories.js";
import type * as categoriesHttp from "../categoriesHttp.js";
import type * as clientCapabilities from "../clientCapabilities.js";
import type * as cloudflare from "../cloudflare.js";
import type * as commentDelivery from "../commentDelivery.js";
import type * as comments from "../comments.js";
import type * as commentsHttp from "../commentsHttp.js";
import type * as crons from "../crons.js";
import type * as dev from "../dev.js";
import type * as didLogValidation from "../didLogValidation.js";
import type * as didLogs from "../didLogs.js";
import type * as didLogsHttp from "../didLogsHttp.js";
import type * as didResources from "../didResources.js";
import type * as didResourcesHttp from "../didResourcesHttp.js";
import type * as feedback from "../feedback.js";
import type * as githubWebhook from "../githubWebhook.js";
import type * as http from "../http.js";
import type * as invitationMail from "../invitationMail.js";
import type * as invitations from "../invitations.js";
import type * as itemCategories from "../itemCategories.js";
import type * as items from "../items.js";
import type * as itemsHttp from "../itemsHttp.js";
import type * as lib_actionRecords from "../lib/actionRecords.js";
import type * as lib_actor from "../lib/actor.js";
import type * as lib_analytics from "../lib/analytics.js";
import type * as lib_anchorSnapshot from "../lib/anchorSnapshot.js";
import type * as lib_apiKeyHelpers from "../lib/apiKeyHelpers.js";
import type * as lib_assignments from "../lib/assignments.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_authError from "../lib/authError.js";
import type * as lib_authUser from "../lib/authUser.js";
import type * as lib_authenticated from "../lib/authenticated.js";
import type * as lib_authorDidLog from "../lib/authorDidLog.js";
import type * as lib_bucket from "../lib/bucket.js";
import type * as lib_bucketKeys from "../lib/bucketKeys.js";
import type * as lib_clientAuth from "../lib/clientAuth.js";
import type * as lib_commentFields from "../lib/commentFields.js";
import type * as lib_didLogAuth from "../lib/didLogAuth.js";
import type * as lib_githubEvent from "../lib/githubEvent.js";
import type * as lib_httpResponses from "../lib/httpResponses.js";
import type * as lib_itemCategories from "../lib/itemCategories.js";
import type * as lib_itemFields from "../lib/itemFields.js";
import type * as lib_itemTags from "../lib/itemTags.js";
import type * as lib_jwt from "../lib/jwt.js";
import type * as lib_listGrants from "../lib/listGrants.js";
import type * as lib_noteBody from "../lib/noteBody.js";
import type * as lib_noteConflict from "../lib/noteConflict.js";
import type * as lib_observability from "../lib/observability.js";
import type * as lib_oneKeep from "../lib/oneKeep.js";
import type * as lib_originalsSubmission from "../lib/originalsSubmission.js";
import type * as lib_permissions from "../lib/permissions.js";
import type * as lib_planError from "../lib/planError.js";
import type * as lib_publicDisplayName from "../lib/publicDisplayName.js";
import type * as lib_replay from "../lib/replay.js";
import type * as lib_session from "../lib/session.js";
import type * as lib_sessionTokens from "../lib/sessionTokens.js";
import type * as lib_sitePlans from "../lib/sitePlans.js";
import type * as lib_templateCatalog from "../lib/templateCatalog.js";
import type * as listGrants from "../listGrants.js";
import type * as lists from "../lists.js";
import type * as listsHttp from "../listsHttp.js";
import type * as migrations_bucketBackfill from "../migrations/bucketBackfill.js";
import type * as migrations_remintUserDidDb from "../migrations/remintUserDidDb.js";
import type * as notes from "../notes.js";
import type * as notificationActions from "../notificationActions.js";
import type * as notifications from "../notifications.js";
import type * as oneKeep from "../oneKeep.js";
import type * as oneKeepHttp from "../oneKeepHttp.js";
import type * as oneKeepMail from "../oneKeepMail.js";
import type * as originals from "../originals.js";
import type * as originalsHost from "../originalsHost.js";
import type * as presence from "../presence.js";
import type * as presenceHttp from "../presenceHttp.js";
import type * as publication from "../publication.js";
import type * as rateLimits from "../rateLimits.js";
import type * as referrals from "../referrals.js";
import type * as siteActions from "../siteActions.js";
import type * as siteAssets from "../siteAssets.js";
import type * as siteInternals from "../siteInternals.js";
import type * as sites from "../sites.js";
import type * as sitesHttp from "../sitesHttp.js";
import type * as tags from "../tags.js";
import type * as templates from "../templates.js";
import type * as userHttp from "../userHttp.js";
import type * as users from "../users.js";
import type * as waitlist from "../waitlist.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  actionRecords: typeof actionRecords;
  activity: typeof activity;
  activityHttp: typeof activityHttp;
  actorSession: typeof actorSession;
  adminGrants: typeof adminGrants;
  agentEnrollment: typeof agentEnrollment;
  agentReadHttp: typeof agentReadHttp;
  apiKeys: typeof apiKeys;
  apiKeysHttp: typeof apiKeysHttp;
  assignees: typeof assignees;
  assigneesHttp: typeof assigneesHttp;
  attachmentDownload: typeof attachmentDownload;
  attachments: typeof attachments;
  auth: typeof auth;
  authInternal: typeof authInternal;
  authSessions: typeof authSessions;
  billing: typeof billing;
  billingActions: typeof billingActions;
  billingHttp: typeof billingHttp;
  bitcoinAnchors: typeof bitcoinAnchors;
  categories: typeof categories;
  categoriesHttp: typeof categoriesHttp;
  clientCapabilities: typeof clientCapabilities;
  cloudflare: typeof cloudflare;
  commentDelivery: typeof commentDelivery;
  comments: typeof comments;
  commentsHttp: typeof commentsHttp;
  crons: typeof crons;
  dev: typeof dev;
  didLogValidation: typeof didLogValidation;
  didLogs: typeof didLogs;
  didLogsHttp: typeof didLogsHttp;
  didResources: typeof didResources;
  didResourcesHttp: typeof didResourcesHttp;
  feedback: typeof feedback;
  githubWebhook: typeof githubWebhook;
  http: typeof http;
  invitationMail: typeof invitationMail;
  invitations: typeof invitations;
  itemCategories: typeof itemCategories;
  items: typeof items;
  itemsHttp: typeof itemsHttp;
  "lib/actionRecords": typeof lib_actionRecords;
  "lib/actor": typeof lib_actor;
  "lib/analytics": typeof lib_analytics;
  "lib/anchorSnapshot": typeof lib_anchorSnapshot;
  "lib/apiKeyHelpers": typeof lib_apiKeyHelpers;
  "lib/assignments": typeof lib_assignments;
  "lib/auth": typeof lib_auth;
  "lib/authError": typeof lib_authError;
  "lib/authUser": typeof lib_authUser;
  "lib/authenticated": typeof lib_authenticated;
  "lib/authorDidLog": typeof lib_authorDidLog;
  "lib/bucket": typeof lib_bucket;
  "lib/bucketKeys": typeof lib_bucketKeys;
  "lib/clientAuth": typeof lib_clientAuth;
  "lib/commentFields": typeof lib_commentFields;
  "lib/didLogAuth": typeof lib_didLogAuth;
  "lib/githubEvent": typeof lib_githubEvent;
  "lib/httpResponses": typeof lib_httpResponses;
  "lib/itemCategories": typeof lib_itemCategories;
  "lib/itemFields": typeof lib_itemFields;
  "lib/itemTags": typeof lib_itemTags;
  "lib/jwt": typeof lib_jwt;
  "lib/listGrants": typeof lib_listGrants;
  "lib/noteBody": typeof lib_noteBody;
  "lib/noteConflict": typeof lib_noteConflict;
  "lib/observability": typeof lib_observability;
  "lib/oneKeep": typeof lib_oneKeep;
  "lib/originalsSubmission": typeof lib_originalsSubmission;
  "lib/permissions": typeof lib_permissions;
  "lib/planError": typeof lib_planError;
  "lib/publicDisplayName": typeof lib_publicDisplayName;
  "lib/replay": typeof lib_replay;
  "lib/session": typeof lib_session;
  "lib/sessionTokens": typeof lib_sessionTokens;
  "lib/sitePlans": typeof lib_sitePlans;
  "lib/templateCatalog": typeof lib_templateCatalog;
  listGrants: typeof listGrants;
  lists: typeof lists;
  listsHttp: typeof listsHttp;
  "migrations/bucketBackfill": typeof migrations_bucketBackfill;
  "migrations/remintUserDidDb": typeof migrations_remintUserDidDb;
  notes: typeof notes;
  notificationActions: typeof notificationActions;
  notifications: typeof notifications;
  oneKeep: typeof oneKeep;
  oneKeepHttp: typeof oneKeepHttp;
  oneKeepMail: typeof oneKeepMail;
  originals: typeof originals;
  originalsHost: typeof originalsHost;
  presence: typeof presence;
  presenceHttp: typeof presenceHttp;
  publication: typeof publication;
  rateLimits: typeof rateLimits;
  referrals: typeof referrals;
  siteActions: typeof siteActions;
  siteAssets: typeof siteAssets;
  siteInternals: typeof siteInternals;
  sites: typeof sites;
  sitesHttp: typeof sitesHttp;
  tags: typeof tags;
  templates: typeof templates;
  userHttp: typeof userHttp;
  users: typeof users;
  waitlist: typeof waitlist;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
