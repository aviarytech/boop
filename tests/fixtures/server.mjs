// Test-only Convex wire-protocol fixture. Never imported by the application.
// Runs beside Vite on loopback; each test owns a separate in-memory account.
import { createServer } from 'vite';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { BUILTIN_TEMPLATES } from '../../convex/lib/templateCatalog.ts';
import { canonical, revision, replayTargets } from '../../shared/replay.ts';
import { getPublicKeyAsync, signAsync } from '@noble/ed25519';
import {
  actionRecordSigningInput, buildActionRecord, canonicalize, ed25519Multikey, encodeSignature,
} from '../../shared/actionRecord.ts';
import { deriveExplorerRows } from '../../src/lib/explorer.ts';
import {
  addCategory, deleteCategory, hasOwnCategories, materialiseCategories, moveCategory, planBoard, renameCategory, setCategoryEmoji,
} from '../../convex/lib/itemCategories.ts';

const TS_ZERO = 'AAAAAAAAAAA=';

// Stand-in for Turnkey's OTP enclave signer. The client verifies the target
// bundle's signature before encrypting a code to it; dev builds accept this key
// via VITE_TURNKEY_TEST_OTP_SIGNER (src/lib/turnkeySession.ts).
const uncompressedP256 = key => {
  const { x, y } = key.export({ format: 'jwk' });
  return `04${Buffer.from(x, 'base64url').toString('hex')}${Buffer.from(y, 'base64url').toString('hex')}`;
};
const otpSigner = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const otpTargetData = Buffer.from(JSON.stringify({
  targetPublic: uncompressedP256(generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey),
}));
const OTP_ENCRYPTION_TARGET_BUNDLE = JSON.stringify({
  enclaveQuorumPublic: uncompressedP256(otpSigner.publicKey),
  data: otpTargetData.toString('hex'),
  dataSignature: sign('sha256', otpTargetData, { key: otpSigner.privateKey, dsaEncoding: 'der' }).toString('hex'),
});
const accounts = new Map();
const sockets = new Set();
const user = {
  _id: 'users:e2e', _creationTime: 1, turnkeySubOrgId: 'e2e-account',
  email: 'e2e@example.test', did: 'did:webvh:e2e:boop.ad:user-e2e', displayName: 'E2E User',
};

// Test-only Ed25519 key standing in for the fixture user's Turnkey assertion key
// (#orig-1 of their did:webvh). The fixture DID's domain serves no did.jsonl,
// so the browser shows signed records as not independently verified here.
const SIGNING_SEED = new Uint8Array(32).fill(7);
const signingKey = ed25519Multikey(await getPublicKeyAsync(SIGNING_SEED));

const listAttested = list => ({ listId: list._id, ...(list.assetDid ? { listAssetDid: list.assetDid } : {}), before: null });
const itemAttested = (account, item) => {
  const list = account.lists.find(l => l._id === item.listId);
  return { ...(list ? listAttested(list) : { listId: item.listId, before: null }), itemId: item._id };
};

// Mirrors convex/lib/actionRecords.ts recordActions, except the status can be
// seeded via options.actionRecordStatus. Shape matches convex/actionRecords.ts evidence().
async function recordAction(account, change, attested) {
  const status = account.options.actionRecordStatus ?? 'unsigned';
  const author = { did: user.did, ...(status === 'signed' ? { verificationMethod: `${user.did}#orig-1`, versionId: '1-fixture' } : {}) };
  const signedAt = status === 'signed' ? Date.now() : undefined;
  const { payload, digest } = buildActionRecord(change, author, signedAt);
  const record = { _id: `actionRecords:${++account.nextId}`, payload, digest, status,
    attested: canonicalize({ ...attested, occurredAt: Date.now(), userId: user._id, credential: { kind: 'session', id: `actorSessions:${account.key}` } }),
    listId: attested.listId, ownerUserId: user._id };
  if (attested.itemId) record.itemId = attested.itemId;
  if (status === 'signed') Object.assign(record, {
    signature: encodeSignature(await signAsync(actionRecordSigningInput(payload), SIGNING_SEED)),
    publicKeyMultibase: signingKey, verificationMethod: author.verificationMethod, signedAt,
  });
  if (status === 'failed') record.error = 'bad_signature';
  account.actionRecords.unshift(record);
}

function mockAnchors(account, listId) {
  return listId === 'lists:mocklist0' ? (account.options.anchors ?? []).map((a, i) => ({
    _id: `bitcoinAnchors:mock${i}`, _creationTime: 10 + i, listId, contentHash: '0'.repeat(64),
    requestedByDid: user.did, createdAt: 10 + i, inscribedAt: 20 + i, ...(a.status === 'confirmed' ? { confirmedAt: 30 + i } : {}), ...a,
  })) : [];
}

async function seed(options) {
  const key = randomUUID();
  const token = `e2e.${Buffer.from(JSON.stringify({ sub: key, exp: Math.floor(Date.now() / 1000) + 86400 })).toString('base64url')}.fixture`;
  const lists = Array.from({ length: options.lists ?? 0 }, (_, i) => ({
    _id: `lists:mocklist${i}`, _creationTime: i + 1, name: `Test List ${i + 1}`,
    // Seeded lists are already Originals, so no page asks to re-mint them.
    ownerDid: user.did, assetDid: `did:vh:fixture-${i}`, createdAt: i + 1,
    ...(i === 0 && options.itemCategories ? { itemCategories: options.itemCategories } : {}),
    ...(i === 0 && options.itemViewMode ? { itemViewMode: options.itemViewMode } : {}),
  }));
  // The first list's tags; items name theirs, as the API does.
  const tags = (options.tags ?? []).map((tag, i) => ({
    _id: `tags:mocktag${i}`, _creationTime: i + 1, listId: 'lists:mocklist0',
    name: tag.name, color: tag.color, createdByDid: user.did, createdAt: i + 1,
  }));
  const tagIdOf = name => {
    const tag = tags.find(t => t.name === name);
    if (!tag) throw new Error(`No fixture tag named ${name}`);
    return tag._id;
  };
  const items = (options.items ?? []).map((item, i) => ({
    _id: `items:mockitem${i}`, _creationTime: i + 1, listId: 'lists:mocklist0',
    name: item.name, checked: item.checked ?? false, createdByDid: user.did,
    createdAt: i + 1, updatedAt: item.updatedAt ?? i + 1, order: item.order ?? i,
    ...(item.description !== undefined ? { description: item.description } : {}),
    ...(item.priority ? { priority: item.priority } : {}),
    ...(item.url !== undefined ? { url: item.url } : {}),
    ...(item.columnEnteredAt !== undefined ? { columnEnteredAt: item.columnEnteredAt } : {}),
    ...(item.needsBrianTo ? { needsBrianTo: item.needsBrianTo } : {}),
    ...(item.groceryAisle ? { groceryAisle: item.groceryAisle } : {}),
    ...(item.tags?.length ? { tags: item.tags.map(tagIdOf) } : {}),
    ...(item.checked ? { checkedByDid: user.did, checkedAt: i + 1 } : {}),
  }));
  const comments = (options.comments ?? []).map((c, i) => ({
    ...c, _id: `comments:mock${i}`, _creationTime: i + 1, createdAt: Date.now(), userDid: user.did,
  }));
  const account = { key, token, options, lists, items, tags, comments, published: options.published ?? false,
    sequence: 0, receipts: [], calls: [], errors: [], refusals: [], nextId: 0, offline: false, dropReplayResponses: 0,
    actionRecords: [], heldBoardSetups: [] };
  for (const list of lists) await recordAction(account, { action: 'list.created', subject: { createdAt: list.createdAt },
    after: { name: list.name, kind: 'list' } }, listAttested(list));
  for (const item of items) await recordAction(account, { action: 'item.created', subject: { listId: item.listId },
    after: { name: item.name } }, itemAttested(account, item));
  account.explorerRows = await deriveExplorerRows({
    lists, sites: [], hostnamesBySite: new Map(), publicationsByList: new Map(), activitiesByList: new Map(), assigneesByList: new Map(),
    anchorsByList: new Map(lists.map(l => [l._id, mockAnchors(account, l._id)])),
  });
  accounts.set(token, account);
  return account;
}

function query(account, path, args) {
  switch (path) {
    case 'auth:getUserByTurnkeyId': return user;
    case 'lists:getUserLists': return account.lists;
    case 'lists:getList': return account.lists.find(l => l._id === args.listId) ?? null;
    case 'items:getListItems': return account.items.filter(i => i.listId === args.listId);
    case 'items:getListItemsForReplay': return {
      items: account.items.filter(i => i.listId === args.listId),
      acknowledgments: account.receipts.filter(r => args.operationIds.includes(r.operationId)).map(r => r.ack),
      sequence: account.sequence,
    };
    case 'items:getItemForEditor': {
      const item = account.items.find(i => i._id === args.itemId);
      return item ? { itemId: item._id, name: item.name, description: item.description ?? '',
        canEdit: account.options.listRole !== 'viewer', accessCheckedAt: Date.now() } : null;
    }
    case 'items:getItemForSync': {
      // Production throws resourceUnavailable() for missing and unreadable items alike.
      const item = account.items.find(i => i._id === args.itemId);
      if (!item) throw Object.assign(new Error('Resource unavailable'), { errorData: { kind: 'auth', code: 'FORBIDDEN', message: 'Resource unavailable' } });
      return item;
    }
    case 'items:getOfflineAccount': return { accountId: user.turnkeySubOrgId, did: user.did };
    case 'items:getOfflineAccess': return [...new Set([...args.listIds, ...(args.items ?? []).map(i => i.listId)])].map(listId => {
      const canRead = account.lists.some(l => l._id === listId);
      const locators = (args.items ?? []).filter(i => i.listId === listId);
      const present = id => canRead && account.items.some(i => i._id === id && i.listId === listId);
      return { listId, canRead, canEdit: canRead, checkedAt: Date.now(),
        presentItemIds: locators.filter(i => present(i.itemId)).map(i => i.itemId),
        missingItemIds: locators.filter(i => !present(i.itemId)).map(i => i.itemId) };
    });
    case 'items:getOfflineDraftAccess': return args.resources.map(resource => ({ ...resource, checkedAt: Date.now(),
      canEdit: resource.kind === 'note' ? account.lists.some(l => l._id === resource.id) : account.items.some(i => i._id === resource.id && account.lists.some(l => l._id === i.listId)) }));
    case 'listGrants:getMyListAccess': return { ownerDid: user.did, role: account.lists.some(l => l._id === args.listId) ? (account.options.listRole ?? 'owner') : null };
    case 'users:getMyPublicDisplayName': return { displayName: null };
    case 'billing:getUserPlan': return 'free';
    case 'billing:getUserSubscription': return null;
    case 'publication:getPublicList': return null; // No published DID in the visitor fixture.
    case 'publication:getPublicationStatus': return account.published ? {
      status: 'active', webvhDid: `${user.did}/resources/list-${args.listId}`,
      publishedAt: 1, publishedByDid: user.did,
    } : null;
    case 'publication:isBookmarked': return false;
    case 'users:getUsersByDids': return Object.fromEntries(args.dids.map(did => [did, { displayName: user.displayName, email: user.email }]));
    case 'users:getUserStats': return { totalItems: account.items.length, completedItems: account.items.filter(i => i.checked).length };
    case 'referrals:getReferralStats': return { referralCount: 0, totalCredits: 0, earnedMonths: 0 };
    case 'referrals:getReferralCode': return { code: 'e2e-code' };
    case 'notifications:hasSubscription': return false;
    // No device signer in E2E: lists created here stay unminted, and nothing is
    // ever submitted. A did:cel assetDid would be a legacy list.
    case 'originalsHost:getOriginalStatus': {
      const lists = args.listIds.map(id => account.lists.find(l => l._id === id)).filter(Boolean);
      return {
        unminted: lists.filter(l => !l.assetDid).map(l => l._id),
        legacy: lists.filter(l => l.assetDid && !l.assetDid.startsWith('did:vh:')).map(l => l._id),
      };
    }
    case 'originalsHost:getAccepted': return null;
    case 'actionRecords:getListActionRecords': return account.actionRecords.filter(r => r.listId === args.listId && !r.itemId);
    case 'actionRecords:getItemActionRecords': return account.actionRecords.filter(r => r.itemId === args.itemId);
    case 'bitcoinAnchors:getListAnchors': return mockAnchors(account, args.listId);
    // Derived once at seed time by the app's own deriveExplorerRows, so anchors get the real record check.
    case 'originals:listOwnedOriginals': return account.explorerRows;
    case 'listGrants:getSharedWithMe':
    case 'listGrants:getListGrants':
    case 'invitations:getListInvitations':
    case 'invitations:getPendingInvitations':
    case 'publication:getUserBookmarkIds':
    case 'categories:getUserCategories':
    case 'templates:getPublicTemplates':
    case 'templates:getUserTemplates':
    case 'attachments:getAttachmentUrls':
    case 'bitcoinAnchors:getItemAnchors':
    case 'items:getSubItems': return [];
    case 'comments:getItemComments': return account.comments.filter(c => c.itemId === args.itemId);
    case 'tags:getListTags': return account.tags.filter(t => t.listId === args.listId);
    default: throw new Error(`Unimplemented fixture query: ${path}`);
  }
}

// Mirrors convex/lib/replay.ts: receipts are keyed by operation ID, and the
// expected revision (or the acknowledged predecessor's revision) is checked in
// the same step as the write. Client clocks are never consulted.
const REPLAY_TYPES = {
  'items:addItemReplay': 'addItem', 'items:checkItemReplay': 'checkItem', 'items:uncheckItemReplay': 'uncheckItem',
  'items:updateItemReplay': 'updateItem', 'items:removeItemReplay': 'removeItem', 'items:reorderItemsReplay': 'reorderItem',
  'items:batchCheckItemsReplay': 'batchCheckItems', 'items:batchUncheckItemsReplay': 'batchUncheckItems',
  'items:batchDeleteItemsReplay': 'batchDeleteItems', 'lists:createListReplay': 'createList',
  'lists:renameListReplay': 'renameList', 'lists:deleteListReplay': 'deleteList',
};
class ReplayConflict extends Error {
  constructor(message) { super(message); this.errorData = { code: 'REPLAY_CONFLICT', message }; }
}
const findDoc = (account, id) => account.items.find(i => i._id === id) ?? account.lists.find(l => l._id === id);

async function mutation(account, path, args) {
  if (!args.replay) return apply(account, path.replace(/Replay$/, ''), args);
  const operation = REPLAY_TYPES[path];
  if (!operation) throw new Error(`Unimplemented fixture replay: ${path}`);
  const { authToken: _authToken, replay, ...payload } = args;
  const fingerprint = await revision({ operation, payload, expected: replay.expected });
  const previous = account.receipts.find(r => r.operationId === replay.operationId);
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new Error('Operation ID reused with different content');
    return previous.ack;
  }
  const targets = replayTargets(operation, payload);
  if (canonical([...targets].sort()) !== canonical(replay.expected.map(e => e.id).sort())) throw new ReplayConflict('Missing expected revision. Review this saved edit before applying it.');
  for (const expected of replay.expected) {
    let wanted = expected.revision;
    if (expected.predecessor) {
      const prior = account.receipts.find(r => r.operationId === expected.predecessor);
      if (!prior?.ack.revisions[expected.id]) throw new ReplayConflict('A preceding local edit has not been acknowledged.');
      wanted = prior.ack.revisions[expected.id];
    }
    const doc = findDoc(account, expected.id);
    if (!doc || await revision(doc) !== wanted) throw new ReplayConflict('This item changed on the server. Your edit is saved for review.');
  }
  const result = await apply(account, path.replace(/Replay$/, ''), payload);
  const revisions = {};
  for (const id of targets) revisions[id] = await revision(findDoc(account, id) ?? null);
  if (typeof result === 'string' && (operation === 'addItem' || operation === 'createList')) revisions[result] = await revision(findDoc(account, result));
  const ack = { operationId: replay.operationId, result, revisions, sequence: ++account.sequence };
  account.receipts.push({ operationId: replay.operationId, fingerprint, ack });
  return ack;
}

async function apply(account, endpoint, args) {
  let result = null;
  const item = account.items.find(i => i._id === args.itemId);
  const list = account.lists.find(l => l._id === args.listId);
  switch (endpoint) {
    case 'actorSession:establish': break;
    case 'clientCapabilities:report': break; // report-only; nothing to keep
    case 'referrals:redeemReferral': {
      account.referralRedeemed = true;
      result = {success:true};
      break;
    }
    case 'templates:createListFromTemplate': {
      if (account.options.pendingReferralCode && !account.referralRedeemed) throw new Error('Template created before referral redemption');
      if (args.expectedOwnerDid && args.expectedOwnerDid !== user.did) throw new Error('Account changed');
      const template = BUILTIN_TEMPLATES.find(t => t.id === args.builtinId);
      if (!template) throw new Error('Template not found');
      const previous = account.lists.find(l => l.creationKey === args.creationKey);
      if (previous) { result = previous._id; break; }
      if (account.options.failCreateList || account.lists.length >= 5) throw new Error('PLAN_LIMIT: Free plan allows a maximum of 5 lists');
      result = `lists:created${++account.nextId}`;
      account.lists.push({ _id: result, _creationTime: Date.now(), name: args.listName,
        creationKey: args.creationKey, ownerDid: user.did, createdAt: Date.now() });
      account.items.push(...template.items.map((item, i) => ({ ...item, _id: `items:template${++account.nextId}`,
        _creationTime: Date.now(), listId: result, checked: false, createdByDid: user.did, createdAt: Date.now(), order: i })));
      const origin = { kind: 'template', source: `builtin:${args.builtinId}` };
      const created = account.lists.at(-1);
      await recordAction(account, { action: 'list.created', subject: { createdAt: created.createdAt },
        after: { name: created.name, kind: 'list' } }, { ...listAttested(created), origin });
      for (const item of account.items.filter(i => i.listId === result)) {
        await recordAction(account, { action: 'item.created', subject: { listId: item.listId },
          after: { name: item.name } }, { ...itemAttested(account, item), origin });
      }
      break;
    }
    case 'lists:createList': {
      if (account.options.failCreateList) throw new Error('PLAN_LIMIT: Free plan allows a maximum of 5 lists');
      result = `lists:created${++account.nextId}`;
      // The list's Original is minted later, by the owner's device.
      account.lists.push({ _id: result, _creationTime: Date.now(), name: args.name,
        ownerDid: user.did, createdAt: args.createdAt });
      await recordAction(account, { action: 'list.created', subject: { createdAt: args.createdAt },
        after: { name: args.name, kind: args.kind ?? 'list' } }, listAttested(account.lists.at(-1)));
      break;
    }
    case 'lists:renameList':
      if (!list) throw new Error('List not found');
      await recordAction(account, { action: 'list.renamed', subject: { listId: list._id },
        after: { name: args.name } }, { ...listAttested(list), before: { name: list.name } });
      list.name = args.name;
      break;
    case 'lists:deleteList':
      account.lists = account.lists.filter(l => l._id !== args.listId);
      account.actionRecords = account.actionRecords.filter(r => r.listId !== args.listId);
      break;
    case 'comments:addComment': {
      result = `comments:reply${++account.nextId}`;
      account.comments.push({ _id: result, _creationTime: Date.now(), itemId: args.itemId,
        userDid: user.did, createdAt: Date.now(), text: args.text });
      break;
    }
    case 'items:addItem': {
      result = `items:created${++account.nextId}`;
      account.items.push({ _id: result, _creationTime: Date.now(), listId: args.listId,
        name: args.name, checked: false, createdByDid: user.did,
        createdAt: args.createdAt, updatedAt: args.createdAt,
        order: Number.isFinite(args.order) ? args.order : account.items.length,
        ...(args.groceryAisle ? { groceryAisle: args.groceryAisle } : {}),
        ...(args.tagIds?.length ? { tags: args.tagIds } : {}) });
      await recordAction(account, { action: 'item.created', subject: { listId: args.listId },
        after: { name: args.name } }, itemAttested(account, account.items.at(-1)));
      break;
    }
    case 'items:checkItem':
    case 'items:uncheckItem':
      if (!item) throw new Error('Item not found');
      await recordAction(account, endpoint === 'items:checkItem'
        ? { action: 'item.completed', subject: { itemId: item._id }, after: { checked: true } }
        : { action: 'item.reopened', subject: { itemId: item._id }, after: { checked: false } },
        { ...itemAttested(account, item), before: { checked: item.checked },
          ...(endpoint === 'items:checkItem' && Number.isFinite(args.checkedAt) ? { checkedAt: args.checkedAt } : {}) });
      item.checked = endpoint === 'items:checkItem';
      // Mirrors convex/items.ts: the checker is the authenticated actor.
      item.checkedByDid = item.checked ? user.did : undefined;
      item.checkedAt = item.checked ? (Number.isFinite(args.checkedAt) ? args.checkedAt : Date.now()) : undefined;
      item.updatedAt = Date.now();
      break;
    case 'items:updateItem': {
      if (!item) throw new Error('Item not found');
      // Mirrors convex/items.ts updateItem for the fields the app sends; undefined leaves a field alone.
      const { itemId: _itemId, userDid: _userDid, legacyDid: _legacyDid, authToken: _authToken, ...changes } = args;
      const allowed = ['name', 'description', 'priority', 'dueDate', 'url', 'groceryAisle', 'order'];
      for (const [field, value] of Object.entries(changes)) {
        if (!allowed.includes(field)) throw new Error(`Fixture updateItem does not model ${field}`);
        if (value !== undefined) item[field] = value;
      }
      item.updatedAt = Date.now();
      break;
    }
    case 'lists:updateItemViewMode':
      if (!list) throw new Error('List not found');
      list.itemViewMode = args.itemViewMode;
      break;
    // Mirrors convex/itemCategories.ts: materialise the list's set, apply one pure edit, persist.
    case 'itemCategories:addListCategory':
    case 'itemCategories:renameListCategory':
    case 'itemCategories:setListCategoryEmoji':
    case 'itemCategories:moveListCategory':
    case 'itemCategories:deleteListCategory': {
      if (!list) throw new Error('List not found');
      const set = materialiseCategories(list.itemCategories, list.customAisles);
      const op = endpoint.split(':')[1];
      list.itemCategories = op === 'addListCategory' ? addCategory(set, args.name, args.emoji)
        : op === 'renameListCategory' ? renameCategory(set, args.categoryId, args.name)
        : op === 'setListCategoryEmoji' ? setCategoryEmoji(set, args.categoryId, args.emoji)
        : op === 'moveListCategory' ? moveCategory(set, args.categoryId, args.direction)
        : deleteCategory(set, args.categoryId);
      if (op === 'deleteListCategory') {
        for (const i of account.items) if (i.listId === list._id && i.groceryAisle === args.categoryId) i.groceryAisle = 'other';
      }
      break;
    }
    case 'itemCategories:setUpBoard': {
      // Mirrors convex/itemCategories.ts setUpBoard. The fixture account only holds
      // lists it can edit, so any other list is the actorMutation's FORBIDDEN.
      if (!list) throw Object.assign(new Error('Resource unavailable'), { errorData: { kind: 'auth', code: 'FORBIDDEN', message: 'Resource unavailable' } });
      if (hasOwnCategories(list.itemCategories)) throw new Error('This list already has its own columns');
      const open = account.items.filter(i => i.listId === list._id && !i.checked && !i.parentId);
      const previous = materialiseCategories(undefined, list.customAisles);
      const legacy = new Set((list.customAisles ?? []).map(c => c.id));
      const inUse = new Set(open.map(i => i.groceryAisle).filter(Boolean));
      const { categories: set, columnFor } = planBoard(args.columns, previous, inUse, legacy);
      let filed = 0;
      for (const i of open) {
        const column = columnFor(i.groceryAisle);
        if (column === i.groceryAisle) continue;
        i.groceryAisle = column;
        filed += 1;
      }
      list.itemCategories = set;
      list.itemViewMode = 'board';
      result = { filed, kept: open.length - filed, columns: set.map(c => c.id) };
      break;
    }
    case 'items:removeItem':
      account.items = account.items.filter(i => i._id !== args.itemId);
      account.actionRecords = account.actionRecords.filter(r => r.itemId !== args.itemId);
      break;
    case 'publication:publishList': account.published = true; break;
    case 'publication:unpublishList': account.published = false; break;
    case 'referrals:getOrCreateReferralCode': result = 'e2e-code'; break;
    default: throw new Error(`Unimplemented fixture mutation: ${endpoint}`);
  }
  return result;
}

function transition(ws, newVersion = ws.data.version) {
  const account = ws.data.account;
  const ready = [...ws.data.queries].filter(([, { path }]) =>
    path !== 'items:getItemForEditor' || !account.options.holdNote);
  const modifications = ready.map(([queryId, { path, args }]) => {
    try {
      return { type: 'QueryUpdated', queryId, value: query(account, path, args), logLines: [] };
    } catch (error) {
      if (!error.errorData) account.errors.push(error.message);
      return { type: 'QueryFailed', queryId, errorMessage: error.message, logLines: [],
        ...(error.errorData ? { errorData: error.errorData } : {}) };
    }
  });
  ws.send(JSON.stringify({ type: 'Transition',
    startVersion: { querySet: ws.data.version, ts: TS_ZERO, identity: 0 },
    endVersion: { querySet: newVersion, ts: TS_ZERO, identity: 0 }, modifications }));
  ws.data.version = newVersion;
}

const backend = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request, server) {
    const url = new URL(request.url);
    if (/\/api\/[^/]+\/sync$/.test(url.pathname)) {
      if (server.upgrade(request, { data: { queries: new Map(), version: 0, account: null, pending: Promise.resolve() } })) return;
    }
    if (url.pathname === '/__e2e/seed' && request.method === 'POST') {
      const account = await seed(await request.json());
      return Response.json({ token: account.token, user, otpEncryptionTargetBundle: OTP_ENCRYPTION_TARGET_BUNDLE });
    }
    if (url.pathname === '/__e2e/start') {
      const account = accounts.get(url.searchParams.get('token'));
      const path = url.searchParams.get('path');
      if (!account || !path?.startsWith('/') || path.startsWith('//')) return new Response('Invalid fixture', { status: 400 });
      const storage = { 'poo-cookie-consent': 'declined' };
      if (account.options.pendingReferralCode) storage['poo-referral-code'] = account.options.pendingReferralCode;
      if (account.options.authenticated !== false) {
        storage['lisa-auth-state'] = JSON.stringify({ token: account.token, user });
        storage['lisa-jwt-token'] = account.token;
      }
      if (!account.options.onboarding) {
        storage['poo_onboarding_v1'] = 'done';
        storage['boop:onboarding_demo_created'] = 'done';
      }
      if (account.options.inviteNudgeDone !== false) storage['boop:onboarding_invite_nudge_done'] = 'done';
      // Read by the test-only script below: stands in for a plain-HTTP origin, where crypto.subtle is absent.
      storage['e2e:insecure-context'] = account.options.insecureContext ? '1' : '0';
      Object.assign(storage, account.options.storage ?? {});
      const literal = value => JSON.stringify(value).replaceAll('<', '\\u003c');
      return new Response(`<script>for (const [k,v] of Object.entries(${literal(storage)})) localStorage.setItem(k,v); location.replace(${literal(path)});</script>`, {
        headers: { 'content-type': 'text/html' },
      });
    }
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '');
    const account = accounts.get(token);
    if (url.pathname === '/__e2e/state' && account) {
      return Response.json({ lists: account.lists, items: account.items, calls: account.calls,
        errors: account.errors, refusals: account.refusals, published: account.published, receipts: account.receipts.map(r => r.ack) });
    }
    if (url.pathname === '/__e2e/network' && account && request.method === 'POST') {
      // A backend outage for this account only: live sockets drop, and new ones
      // are closed as soon as they identify the account, until it is restored.
      const { online, dropReplayResponses } = await request.json();
      account.offline = !online;
      if (dropReplayResponses !== undefined) account.dropReplayResponses = dropReplayResponses;
      if (account.offline) for (const socket of sockets) if (socket.data.account === account) socket.close();
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/__e2e/collaborator-edit' && account && request.method === 'POST') {
      // Another member's write, committed without any of this client's receipts.
      const { itemId, changes } = await request.json();
      const item = account.items.find(i => i._id === itemId);
      if (!item) return new Response('Unknown item', { status: 404 });
      Object.assign(item, changes, { updatedAt: Date.now() });
      for (const socket of sockets) if (socket.data.account === account) transition(socket);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/__e2e/release-note' && account && request.method === 'POST') {
      account.options.holdNote = false;
      for (const socket of sockets) if (socket.data.account === account) transition(socket);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/__e2e/resume-template' && account && request.method === 'POST') {
      account.options.loseTemplateResponseOnce = false;
      return new Response(null, {status:204});
    }
    if (url.pathname === '/__e2e/release-board-setup' && account && request.method === 'POST') {
      // Lets held setUpBoard calls run; 409 if none has arrived, so a test can't release too early.
      if (account.heldBoardSetups.length === 0) return new Response('Nothing held', { status: 409 });
      for (const release of account.heldBoardSetups.splice(0)) release();
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/__e2e/refusals' && request.method === 'POST' && account) {
      // Hands the refusals seen so far to the test and forgets them.
      return Response.json(account.refusals.splice(0));
    }
    if (url.pathname === '/__e2e/account' && request.method === 'DELETE' && account) {
      accounts.delete(token);
      return new Response(null, { status: 204 });
    }
    return new Response('Unknown test endpoint', { status: 404 });
  },
  websocket: {
    open(ws) { sockets.add(ws); },
    close(ws) { sockets.delete(ws); },
    message(ws, raw) {
      // Keep mutations and query-set changes ordered, like Convex's stream.
      ws.data.pending = ws.data.pending.then(async () => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'Connect' || msg.type === 'Authenticate' || msg.type === 'Event') return;
        const args = msg.args?.[0] ?? {};
        if (args.authToken) ws.data.account = accounts.get(args.authToken);
        if (ws.data.account?.offline) { ws.close(); return; }
        if (msg.type === 'ModifyQuerySet') {
          for (const mod of msg.modifications) {
            if (mod.type === 'Remove') ws.data.queries.delete(mod.queryId);
            else {
              const queryArgs = mod.args?.[0] ?? {};
              if (queryArgs.authToken) ws.data.account = accounts.get(queryArgs.authToken);
              if (ws.data.account?.offline) { ws.close(); return; }
              ws.data.queries.set(mod.queryId, { path: mod.udfPath, args: queryArgs });
            }
          }
          transition(ws, msg.newVersion);
          return;
        }
        if (msg.type === 'Mutation') {
          const account = ws.data.account;
          try {
            if (!account) throw new Error('No seeded test account');
            account.calls.push({ path: msg.udfPath, args });
            if (msg.udfPath === 'itemCategories:setUpBoard' && account.options.holdBoardSetup) {
              // The call is in flight from the page's point of view until the test releases it.
              await new Promise(resolve => account.heldBoardSetups.push(resolve));
            }
            const result = await mutation(account, msg.udfPath, args);
            if (msg.udfPath === 'templates:createListFromTemplate' && account.options.loseTemplateResponseOnce) {
              // The write committed, but the caller receives an error instead
              // of its acknowledgment. Keep failing retries until the test resumes.
              ws.send(JSON.stringify({ type: 'MutationResponse', requestId: msg.requestId, success: false, result: 'Fixture: committed response lost', logLines: [] }));
              return;
            }
            if (args.replay && account.dropReplayResponses > 0) {
              // The write and its receipt committed; the connection dies first.
              account.dropReplayResponses--;
              for (const socket of sockets) if (socket !== ws && socket.data.account === account) transition(socket);
              ws.close();
              return;
            }
            ws.send(JSON.stringify({ type: 'MutationResponse', requestId: msg.requestId, success: true, result, ts: TS_ZERO, logLines: [] }));
            for (const socket of sockets) if (socket.data.account === account) transition(socket);
          } catch (error) {
            // A ConvexError (like CategoryError) carries its data to the client, as in production.
            const errorData = error.errorData ?? (error.data && typeof error.data === 'object' ? error.data : undefined);
            // Refusals a person can read (CategoryError) are kept apart so a test must claim them;
            // any it doesn't claim still fail the run, like other unexpected errors.
            if (errorData?.code === 'CATEGORY') account?.refusals.push(errorData.message);
            else if (!error.message.startsWith('PLAN_LIMIT') && !errorData) account?.errors.push(error.message);
            ws.send(JSON.stringify({ type: 'MutationResponse', requestId: msg.requestId, success: false, result: error.message,
              ...(errorData ? { errorData } : {}), logLines: [] }));
          }
          return;
        }
        throw new Error(`Unimplemented fixture message: ${msg.type}`);
      }).catch(error => {
        ws.data.account?.errors.push(error.message);
        console.error(error);
      });
    },
  },
});

const backendUrl = `http://127.0.0.1:${backend.port}`;
Object.assign(process.env, {
  VITE_CONVEX_URL: backendUrl, VITE_CONVEX_HTTP_URL: backendUrl,
  VITE_TURNKEY_TEST_OTP_SIGNER: uncompressedP256(otpSigner.publicKey),
  VITE_STRIPE_PRO_MONTHLY_PRICE_ID: 'price_e2e_monthly',
  VITE_STRIPE_PRO_YEARLY_PRICE_ID: 'price_e2e_yearly',
  VITE_STRIPE_TEAM_PRICE_ID: 'price_e2e_team',
  VITE_WEBVH_DOMAIN: 'boop.ad', VITE_POSTHOG_KEY: '', VITE_POSTHOG_API_KEY: '', VITE_SENTRY_DSN: '',
});
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
if (!Number.isInteger(port) || port <= 0) throw new Error('Expected --port from the E2E runner');
// Test-only: a page seeded with insecureContext loses crypto.subtle before the app loads, as on plain HTTP.
const insecureContext = {
  name: 'e2e-insecure-context',
  transformIndexHtml: () => [{ tag: 'script', injectTo: 'head-prepend',
    children: "if (localStorage.getItem('e2e:insecure-context') === '1') Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined, configurable: true });" }],
};
const vite = await createServer({ plugins: [insecureContext], server: { host: '127.0.0.1', port, strictPort: true,
  proxy: { '/__e2e': backendUrl } } });
await vite.listen();
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
  await vite.close();
  backend.stop(true);
  process.exit(0);
});
