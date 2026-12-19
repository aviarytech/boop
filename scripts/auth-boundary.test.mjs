import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { SignJWT } from 'jose';
import { getFunctionName } from 'convex/server';
import { ConvexError, convexToJson, jsonToConvex } from 'convex/values';
import { createHash } from 'node:crypto';

process.env.JWT_SECRET = 'boundary-test-secret-not-a-deployed-credential';
const names = ['apiKeys','apiKeysHttp','notes','items','lists','originalsHost','publication','attachments','activity','assignees','presence','comments','tags','itemCategories','auth','authSessions','actorSession','didResources','itemsHttp','listsHttp','agentReadHttp','users','bitcoinAnchors','siteActions','siteInternals','sites','siteAssets','billing','referrals','feedback','notificationActions','categories','templates','notifications','lib/httpResponses','http','rateLimits','clientCapabilities','waitlist','lib/sessionTokens'];
await build({ entryPoints: names.map(n => `convex/${n}.ts`), outdir: 'tmp/auth-boundary-test', define: { 'process.env.NODE_ENV': '"production"' }, bundle: true, platform: 'node', format: 'esm', outExtension: { '.js': '.mjs' }, external: ['convex/*','@originals/*','@turnkey/*','didwebvh-ts','@noble/*'] });
const modules = Object.fromEntries(await Promise.all(names.map(async n => [n, await import(pathToFileURL(`${process.cwd()}/tmp/auth-boundary-test/${n}.mjs`))])));
const call = (module, name, ctx, args) => modules[module][name]._handler(ctx, args);
async function token(subject = 'owner', options = {}) {
  return new SignJWT({ email: `${subject}@example.test` }).setProtectedHeader({ alg: 'HS256' })
    .setSubject(subject).setIssuer('originals-auth').setAudience('originals-api')
    .setExpirationTime(options.exp ?? '1h').sign(new TextEncoder().encode(options.secret ?? process.env.JWT_SECRET));
}
const ownerToken = await token(), strangerToken = await token('stranger');
function fixture({ published = false, migrated = false, keyScopes = ['lists:read','items:read','items:write'], revokedAt } = {}) {
  const rows = {
    users: [{ _id: 'U1', turnkeySubOrgId: 'owner', did: 'did:owner', legacyDid: migrated ? 'did:legacy' : undefined, email: 'owner@example.test' }, { _id: 'U2', turnkeySubOrgId: 'stranger', did: 'did:stranger', email: 'stranger@example.test' }],
    lists: [{ _id: 'L1', ownerDid: migrated ? 'did:legacy' : 'did:owner', name: 'Private', createdAt: 1, assetDid: 'did:list' }, { _id: 'L2', ownerDid: 'did:other', name: 'Other private', createdAt: 2 }],
    items: [{ _id: 'I1', listId: 'L1', name: 'Secret', checked: false, createdAt: 1, createdByDid: 'did:owner', vcProofs: [], priority: 'high' }, { _id: 'I2', listId: 'L2', name: 'Other secret', checked: false, createdAt: 1, vcProofs: [] }],
    publications: published ? [{ _id: 'P1', listId: 'L1', webvhDid: 'did:webvh:public', status: 'active' }] : [],
    agentApiKeys: [{ _id: 'K1', ownerDid: migrated ? 'did:legacy' : 'did:owner', keyHash: createHash('sha256').update('valid-key').digest('hex'), scopes: keyScopes, revokedAt }],
    accessSessions: [ownerToken,strangerToken].map((t,i) => ({_id:`S${i}`,tokenHash:createHash("sha256").update(t).digest("hex"),subject:i ? "stranger" : "owner",expiresAt:Date.now()+3600000})),
    bookmarks: [], listEnvelopes: [], subscriptions: [], referrals: [], categories: [], bitcoinAnchors: [],
  };
  let next = 1;
  const find = id => Object.values(rows).flat().find(row => row._id === id) ?? null;
  const ctx = { rows, db: {
    get: async id => find(id),
    patch: async (id, patch) => { const row = find(id); assert.ok(row, `missing ${id}`); Object.assign(row, patch); },
    insert: async (table, values) => { const row = { ...values, _id: `new${next++}` }; (rows[table] ??= []).push(row); return row._id; },
    delete: async id => { for (const table of Object.values(rows)) { const at = table.findIndex(row => row._id === id); if(at >= 0) table.splice(at,1); } },
    query: table => {
      let predicates = [];
      const q = {
        // Convex index order puts a missing field before every number.
        withIndex: (_index, fn) => { const b = { eq: (key,value) => { predicates.push(row => row[key] === value); return b; }, gte: (key,value) => { predicates.push(row => row[key] !== undefined && row[key] >= value); return b; }, gt: (key,value) => { predicates.push(row => row[key] !== undefined && row[key] > value); return b; }, lte: (key,value) => { predicates.push(row => row[key] === undefined || row[key] <= value); return b; } }; fn?.(b); return q; },
        order: () => q,
        filter: fn => { const b = { field: key => row => row[key], eq: (left,right) => row => (typeof left === 'function' ? left(row) : left) === right, or: (...ps) => row => ps.some(p => p(row)), and: (...ps) => row => ps.every(p => p(row)) }; predicates.push(fn(b)); return q; },
        collect: async () => (rows[table] ?? []).filter(row => predicates.every(p => p(row))),
        take: async count => (await q.collect()).slice(0,count),
        first: async () => (await q.collect())[0] ?? null,
        unique: async () => (await q.collect())[0] ?? null,
      }; return q;
    },
  }, scheduler: { runAfter: async () => {}, runAt: async () => {} } };
  ctx.runQuery = ctx.runMutation = async (ref,args) => { const [mod,fn] = getFunctionName(ref).split(':'); return call(mod,fn,ctx,args); };
  return ctx;
}

test('asserted owner without credentials cannot complete an item', async () => {
  const ctx = fixture();
  await assert.rejects(() => call('items','checkItem',ctx,{ itemId:'I1', checkedByDid:'did:owner', checkedAt:10 }), /auth|token/i);
  assert.equal(ctx.rows.items[0].checked,false);
});
test('forged current, legacy, and wallet identities never confer access', async () => {
  for (const field of ['checkedByDid','legacyDid','walletDid']) {
    const ctx = fixture({ migrated:true });
    await assert.rejects(() => call('items','checkItem',ctx,{ authToken:strangerToken, itemId:'I1', checkedAt:10, [field]: field === 'checkedByDid' ? 'did:owner' : 'did:legacy' }), /assertion|authorized/i);
    assert.equal(ctx.rows.items[0].checked,false);
  }
});
test('anonymous and unrelated authenticated callers cannot read private list surfaces', async () => {
  const reads = [ ['lists','getList',{listId:'L1'}], ['originalsHost','getAccepted',{listId:'L1'}], ['originalsHost','getOriginalStatus',{listIds:['L1']}], ['items','getListItems',{listId:'L1'}], ['items','getItemForSync',{itemId:'I1'}], ['items','getSubItems',{parentId:'I1'}], ['attachments','getAttachmentUrls',{itemId:'I1'}], ['activity','getListActivity',{listId:'L1'}], ['presence','getListPresence',{listId:'L1'}], ['assignees','getItemAssignees',{itemId:'I1'}], ['comments','getCommentCount',{itemId:'I1'}], ['bitcoinAnchors','getListDataForAnchor',{listId:'L1'}] ];
  for (const [mod,fn,args] of reads) for (const authToken of [undefined,strangerToken]) {
    if(fn==='getList' && authToken){assert.equal(await call(mod,fn,fixture(),{...args,authToken}),null);continue;}
    await assert.rejects(() => call(mod,fn,fixture(),{...args,authToken}), /auth|token/i, `${mod}.${fn}`);
  }
});
test('invalid signatures and expired sessions are rejected', async () => {
  for (const authToken of [await token('owner',{secret:'wrong'}), await token('owner',{exp:1})])
    await assert.rejects(() => call('lists','getUserLists',fixture(),{authToken}), /token/i);
});
test('authenticated browser and agent editing use server attribution, including migrated accounts', async () => {
  for (const migrated of [false,true]) for (const credentials of [{authToken:ownerToken},{apiKey:'valid-key'}]) {
    const ctx=fixture({migrated});
    const lists=await call('lists','getUserLists',ctx,credentials); assert.equal(lists.length,1);
    await call('items','checkItem',ctx,{...credentials,itemId:'I1',checkedAt:10});
    assert.equal(ctx.rows.items[0].checked,true); assert.equal(ctx.rows.items[0].checkedByDid,'did:owner');
    await call('items','uncheckItem',ctx,{...credentials,itemId:'I1'}); assert.equal(ctx.rows.items[0].checked,false);
  }
});
test('revoked and unknown keys fail even alongside a valid JWT', async () => {
  for(const [apiKey,revokedAt] of [['valid-key',0],['unknown',undefined]])
    await assert.rejects(() => call('items','checkItem',fixture({revokedAt}),{apiKey,authToken:ownerToken,itemId:'I1',checkedAt:10}),/API key/);
});
test('scopes apply equally to direct and internal operations, and revocation is rechecked', async () => {
  const ctx=fixture({keyScopes:['lists:read']});
  await call('lists','getUserListsInternal',ctx,{apiKey:'valid-key'});
  for(const fn of ['checkItem','checkItemInternal']) await assert.rejects(() => call('items',fn,ctx,{apiKey:'valid-key',itemId:'I1',checkedAt:10}),/Missing scope/);
  await assert.rejects(() => call('items','getListItems',ctx,{apiKey:'valid-key',listId:'L1'}),/Missing scope/);
  ctx.rows.agentApiKeys[0].revokedAt=Date.now();
  await assert.rejects(() => call('lists','getUserListsInternal',ctx,{apiKey:'valid-key'}),/API key/);
});
test('key creation defaults to reads and only grants explicitly requested writes', async () => {
  const ctx = fixture();
  const mint = scopes => call('apiKeysHttp', 'createApiKey', ctx, new Request('https://fixture.invalid/api/v1/keys', {
    method: 'POST', headers: { Authorization: 'Bearer ' + ownerToken },
    body: JSON.stringify({label: 'Agent', scopes}),
  }));
  for (const scopes of [[], null, 'lists:write', ['*'], ['unknown']]) {
    assert.equal((await mint(scopes)).status, 400);
  }
  assert.equal(ctx.rows.agentApiKeys.length, 1);
  for (const [requested, expected] of [
    [undefined, ['lists:read','items:read']],
    [['lists:write','*','unknown'], ['lists:write']],
    [['items:write'], ['items:write']],
  ]) {
    const response = await mint(requested);
    assert.equal(response.status, 200);
    const {id} = await response.json();
    assert.deepEqual(ctx.rows.agentApiKeys.find(row => row._id === id).scopes, expected);
  }
});

test('legacy item keys cannot change list structure through direct, internal or replay calls', async () => {
  const ctx = fixture({keyScopes: ['lists:read','items:read','items:write']});
  const auth = {apiKey: 'valid-key'};
  assert.equal((await call('lists','getList',ctx,{...auth,listId:'L1'})).canEdit, false);
  for (const [mod, fn, args] of [
    ['lists','createList',{name:'Copy',createdAt:1}],
    ['lists','renameList',{listId:'L1',name:'Changed'}],
    ['lists','deleteList',{listId:'L1'}],
    ['categories','setListCategory',{listId:'L1'}],
    ['notes','updateNoteBody',{listId:'L1',body:'Changed'}],
    ['itemCategories','setUpBoard',{listId:'L1',columns:[{name:'Ready',emoji:''}]}],
    ['templates','createListFromTemplate',{builtinId:'packing',listName:'Copy',creationKey:'test'}],
  ]) {
    for (const suffix of mod === 'lists' ? ['', 'Internal', 'Replay'] : ['', 'Internal']) {
      await assert.rejects(() => call(mod,fn+suffix,ctx,{...auth,...args}), /Missing scope: lists:write/);
    }
  }
  assert.equal(ctx.rows.lists.length, 2);
  assert.equal(ctx.rows.lists[0].name, 'Private');
  ctx.rows.agentApiKeys[0].scopes = ['lists:write'];
  await assert.rejects(() => call('templates','updateTemplate',ctx,{...auth,templateId:'T',isPublic:true}), /Missing scope: lists:read/);
  await assert.rejects(() => call('notes','updateNoteBody',ctx,{...auth,listId:'L1',body:'new',expectedBody:''}), /Missing scope: lists:read/);
  ctx.rows.agentApiKeys[0].scopes = ['lists:write','lists:read'];
  assert.equal((await call('lists','getList',ctx,{...auth,listId:'L1'})).canEdit, true);
  await assert.rejects(() => call('templates','createListFromTemplate',ctx,auth), /Missing scope: items:write/);
  await assert.rejects(() => call('templates','createFromList',ctx,{...auth,listId:'L1'}), /Missing scope: items:read/);
  await assert.rejects(() => call('publication','publishList',ctx,{...auth,listId:'L1'}), /Missing scope: [*]/);
});

test('published reads remain public, outsider editing is denied, and unpublishing removes public access', async () => {
  const ctx=fixture({published:true});
  assert.ok(await call('publication','getPublicList',ctx,{webvhDid:'did:webvh:public'}));
  await assert.rejects(() => call('didResources','checkSharedItem',ctx,{listId:'L1',itemId:'I1'}),/Authentication/);
  await assert.rejects(() => call('items','checkItem',ctx,{authToken:strangerToken,itemId:'I1',checkedAt:10}), /Resource unavailable/);
  assert.equal(ctx.rows.items[0].checked,false);
  await call('publication','bookmarkList',ctx,{authToken:strangerToken,listId:'L1'});
  await call('publication','unpublishList',ctx,{authToken:ownerToken,listId:'L1'});
  assert.equal(await call('publication','getPublicList',ctx,{webvhDid:'did:webvh:public'}),null);
  assert.deepEqual(await call('lists','getUserLists',ctx,{authToken:strangerToken}),[]);
  assert.deepEqual(await call('items','getHighPriorityItems',ctx,{authToken:strangerToken}),[]);
  await assert.rejects(() => call('items','uncheckItem',ctx,{authToken:strangerToken,itemId:'I1'}),/Resource unavailable/);
});
test('private resource aliases cannot bypass publication protection', async () => {
  const ctx=fixture();
  assert.equal(await call('didResources','getPublicList',ctx,{listId:'L1',ownerDid:'did:owner'}),null);
  assert.equal(await call('didResources','getPublishedListForPath',ctx,{listId:'L1',userPath:'owner'}),null);
  assert.deepEqual(await call('didResources','getPublicListItems',ctx,{listId:'L1'}),[]);
});
test('bookmarks remain actor-owned across unpublishing, migration, and republication', async () => {
  const ctx=fixture({published:true});
  ctx.rows.users[1].legacyDid='did:old-stranger';
  ctx.rows.bookmarks=[
    {_id:'owner-bookmark',userDid:'did:owner',listId:'L1'},
    {_id:'legacy-bookmark',userDid:'did:old-stranger',listId:'L1'},
  ];
  assert.equal(await call('publication','isBookmarked',ctx,{authToken:strangerToken,listId:'L1'}),true);
  assert.equal((await call('publication','getPublicationStatus',ctx,{authToken:strangerToken,listId:'L1'})).status,'active');
  await call('publication','unpublishList',ctx,{authToken:ownerToken,listId:'L1'});
  assert.equal(await call('publication','isBookmarked',ctx,{authToken:strangerToken,listId:'L1'}),true);
  assert.equal(await call('publication','getPublicationStatus',ctx,{authToken:strangerToken,listId:'L1'}),null);
  assert.equal(await call('publication','getPublicationStatus',ctx,{authToken:strangerToken,listId:'missing'}),null);
  assert.equal((await call('publication','getPublicationStatus',ctx,{authToken:ownerToken,listId:'L1'})).status,'unpublished');
  await assert.rejects(()=>call('items','getListItems',ctx,{authToken:strangerToken,listId:'L1'}),/Resource unavailable/);

  ctx.rows.bookmarks.push({_id:'current-bookmark',userDid:'did:stranger',listId:'L1'});
  await call('publication','unbookmarkList',ctx,{authToken:strangerToken,listId:'L1'});
  assert.deepEqual(ctx.rows.bookmarks.map(b=>b._id),['owner-bookmark']);
  assert.equal(await call('publication','isBookmarked',ctx,{authToken:strangerToken,listId:'L1'}),false);
  await call('publication','publishList',ctx,{authToken:ownerToken,listId:'L1',webvhDid:'did:owner/resources/list-L1'});
  assert.equal(await call('publication','isBookmarked',ctx,{authToken:strangerToken,listId:'L1'}),false);
  assert.deepEqual(await call('lists','getUserLists',ctx,{authToken:strangerToken}),[]);
  assert.ok(await call('publication','getPublicList',ctx,{webvhDid:'did:owner/resources/list-L1'}));
  await call('publication','bookmarkList',ctx,{authToken:strangerToken,listId:'L1'});
  assert.equal(await call('publication','isBookmarked',ctx,{authToken:strangerToken,listId:'L1'}),true);

  ctx.rows.lists=[];
  assert.equal(await call('publication','getPublicationStatus',ctx,{authToken:ownerToken,listId:'L1'}),null);
  await call('publication','unbookmarkList',ctx,{authToken:strangerToken,listId:'L1'});
  assert.deepEqual(ctx.rows.bookmarks.map(b=>b._id),['owner-bookmark']);
});
test('bookmark state and publication status still require authentication and scopes', async () => {
  for (const fn of ['isBookmarked','unbookmarkList','getPublicationStatus']) {
    await assert.rejects(()=>call('publication',fn,fixture(),{listId:'L1'}),/Authentication/);
    await assert.rejects(()=>call('publication',fn,fixture({keyScopes:[]}),{apiKey:'valid-key',listId:'L1'}),/Missing scope/);
    await assert.rejects(()=>call('publication',fn,fixture(),{authToken:strangerToken,userDid:'did:owner',listId:'L1'}),/assertion/);
  }
});
test('migrated owners can publish and edit categories, strangers cannot publish', async () => {
  const ctx=fixture({migrated:true});
  await assert.rejects(() => call('publication','publishList',ctx,{authToken:strangerToken,listId:'L1',webvhDid:'did:legacy/resources/list-L1',publisherDid:'did:legacy'}),/assertion/);
  await call('itemCategories','addListCategory',ctx,{authToken:ownerToken,listId:'L1',name:'Travel',emoji:'🧳'});
  // The publication DID must be the publisher's own resource DID for this list.
  for (const webvhDid of ['did:pub','did:stranger/resources/list-L1','did:owner/resources/list-L2'])
    await assert.rejects(() => call('publication','publishList',ctx,{authToken:ownerToken,listId:'L1',webvhDid}),/own resource DID/);
  assert.equal(ctx.rows.publications.length,0);
  await call('publication','publishList',ctx,{authToken:ownerToken,listId:'L1',webvhDid:'did:legacy/resources/list-L1'});
  assert.equal(ctx.rows.publications[0].publishedByDid,'did:owner');
});
test('attachment registration is authorized and bound to the target item', async () => {
  const ctx=fixture(); const args={itemId:'I1',bucketKey:'attachments/I1/file.png',contentType:'image/png',size:10,sha256:'abc'};
  await assert.rejects(() => call('attachments','addAttachment',ctx,{...args,userDid:'did:owner'}),/Authentication/);
  await assert.rejects(() => call('attachments','addAttachment',ctx,{...args,authToken:ownerToken,bucketKey:'attachments/I2/file.png'}),/key/);
  await call('attachments','addAttachment',ctx,{...args,authToken:ownerToken}); assert.equal(ctx.rows.items[0].attachments.length,1);
});
test('batch operations refuse a mixed unauthorized list before any write', async () => {
  const ctx=fixture();
  await assert.rejects(() => call('items','batchCheckItems',ctx,{authToken:ownerToken,itemIds:['I1','I2'],checkedAt:10}),/Resource unavailable/);
  assert.equal(ctx.rows.items[0].checked,false);
});
test('account and OTP storage cannot be used to forge a login or legacy link', async () => {
  const ctx=fixture();
  await assert.rejects(() => call('auth','upsertUser',ctx,{turnkeySubOrgId:'attacker',email:'attacker@example.test',legacyDid:'did:owner'}),/Authentication/);
  await assert.rejects(() => call('auth','upsertUser',ctx,{authToken:strangerToken,turnkeySubOrgId:'stranger',email:'stranger@example.test',legacyDid:'did:owner'}),/Resource unavailable/);
  await assert.rejects(() => call('authSessions','markSessionVerified',ctx,{sessionId:'stolen',subOrgId:'owner'}),/Authentication/);
  await assert.rejects(() => call('auth','getUserByTurnkeyId',ctx,{authToken:strangerToken,turnkeySubOrgId:'owner'}),/Resource unavailable/);
  assert.equal((await call('auth','getUserByTurnkeyId',ctx,{authToken:ownerToken,turnkeySubOrgId:'owner'})).did,'did:owner');
});
test('HTTP writes and reads execute the same authenticated internal boundary', async () => {
  for(const credential of [{Authorization:`Bearer ${ownerToken}`},{'X-API-Key':'valid-key'}]) {
    const ctx=fixture({migrated:true});
    const response=await modules.itemsHttp.checkItem._handler(ctx,new Request('https://test/api/items/check',{method:'POST',headers:{'Content-Type':'application/json',...credential},body:JSON.stringify({itemId:'I1',checkedByDid:'did:forged'})}));
    assert.equal(response.status,200);assert.equal(ctx.rows.items[0].checkedByDid,'did:owner');
    const read=await modules.agentReadHttp.getLists._handler(ctx,new Request('https://test/api/v1/lists',{headers:credential}));assert.equal(read.status,200);
  }
  for(const keyScopes of [[],['items:read']]) {
    const ctx=fixture({keyScopes}); const response=await modules.itemsHttp.checkItem._handler(ctx,new Request('https://test/api/items/check',{method:'POST',headers:{'X-API-Key':'valid-key'},body:JSON.stringify({itemId:'I1'})}));
    assert.equal(response.status,403);assert.equal(ctx.rows.items[0].checked,false);
  }
});

test('session logout and scheduled expiry invalidate private reads and prevent re-establishment', async () => {
  const ctx=fixture();
  await call('lists','getList',ctx,{authToken:ownerToken,listId:'L1'});
  await call('actorSession','revoke',ctx,{authToken:ownerToken});
  await assert.rejects(() => call('lists','getList',ctx,{authToken:ownerToken,listId:'L1'}),/Authentication/);
  await assert.rejects(() => call('actorSession','establish',ctx,{authToken:ownerToken}),/token/);
  ctx.rows.accessSessions[1].expiresAt=1;
  await call('actorSession','expire',ctx,{id:'S1'});
  assert.equal(ctx.rows.accessSessions.some(s=>s._id==='S1'),false);
  await assert.rejects(() => call('lists','getUserLists',ctx,{authToken:strangerToken}),/Authentication/);
});
test('existing valid JWT clients can establish a cache-aware session without asserting identity', async () => {
  const ctx=fixture();ctx.rows.accessSessions=[];
  await assert.rejects(() => call('lists','getUserLists',ctx,{authToken:ownerToken}),/restore your session/);
  await call('actorSession','establish',ctx,{authToken:ownerToken});
  assert.equal((await call('lists','getUserLists',ctx,{authToken:ownerToken})).length,1);
  assert.equal(ctx.rows.accessSessions[0].subject,'owner');
});

test('attachment capabilities reject forged callers and cross-item removal before storage access', async () => {
  const ctx=fixture();ctx.rows.items[0].attachments=[{key:'attachments/I1/file.png',contentType:'image/png',size:10,sha256:'abc'}];
  const actionCtx={runQuery:ctx.runQuery,runMutation:ctx.runMutation};
  await assert.rejects(() => call('attachments','generateUploadUrl',actionCtx,{itemId:'I1',userDid:'did:owner',contentType:'image/png',byteLength:10}),/Authentication/);
  await assert.rejects(() => call('attachments','generateUploadUrl',actionCtx,{authToken:strangerToken,itemId:'I1',contentType:'image/png',byteLength:10}),/Resource unavailable/);
  await assert.rejects(() => call('attachments','removeAttachment',actionCtx,{authToken:ownerToken,itemId:'I1',bucketKey:'attachments/I2/file.png'}),/Resource unavailable/);
});
test('agent combined read preserves indistinguishable missing/private responses', async () => {
  const ctx=fixture();
  for (const listId of ['L2','missing']) {
    const response=await modules.agentReadHttp.getListWithItems._handler(ctx,new Request(`https://test/api/v1/lists/items?listId=${listId}`,{headers:{'X-API-Key':'valid-key'}}));
    assert.equal(response.status,404);
  }
});

test('missing parents and deleted lists never authorize retained private data', async()=>{
  const ctx=fixture();ctx.rows.items.push({_id:'child',listId:'L1',parentId:'I1',name:'Private child'});
  await call('items','removeItem',ctx,{authToken:ownerToken,itemId:'I1'});
  await assert.rejects(()=>call('items','getSubItems',ctx,{authToken:strangerToken,parentId:'I1'}),/Resource unavailable/);
  ctx.rows.activities=[{_id:'A1',listId:'L1',metadata:{note:'Private note'}}];
  ctx.rows.bitcoinAnchors=[{_id:'B1',listId:'L1',status:'pending',stateSnapshot:'Private snapshot'}];
  await call('lists','deleteList',ctx,{authToken:ownerToken,listId:'L1'});
  await assert.rejects(()=>call('activity','getListActivity',ctx,{authToken:strangerToken,listId:'L1'}),/Resource unavailable/);
  assert.deepEqual(await call('bitcoinAnchors','getPendingAnchors',ctx,{authToken:strangerToken}),[]);
  assert.equal(await call('lists','getList',ctx,{authToken:ownerToken,listId:'L1'}),null);
  await assert.rejects(()=>call('items','getItemForSync',ctx,{authToken:ownerToken,itemId:'I1'}),/Resource unavailable/);
});

test('site publication and signing actions reject forged owner and signing identities', async()=>{
  const ctx=fixture();const actionCtx={runQuery:ctx.runQuery,runMutation:ctx.runMutation};
  ctx.rows.sites=[{_id:'site1',ownerDid:'did:owner'}];
  for (const name of ['replaceSiteFile','migrateVerifiedCustomDomain','requestCustomHostname']) {
    await assert.rejects(()=>call('siteActions',name,actionCtx,{authToken:strangerToken,ownerDid:'did:owner',siteId:'site1',bucketKey:'known',hostname:'example.test'}),/assertion/);
  }
  await assert.rejects(()=>call('siteActions','replaceSiteFile',actionCtx,{authToken:strangerToken,siteId:'site1',bucketKey:'known'}),/not found/i);
  await assert.rejects(()=>call('siteActions','createSiteFromUpload',actionCtx,{authToken:ownerToken,bucketKey:'attachments/I2/private.html'}),/upload key/i);
});
test('account-id callers cannot bypass the authenticated boundary through billing, referrals or feedback', async()=>{
  for(const [mod,fn] of [['billing','getUserPlan'],['referrals','getReferralCode'],['feedback','submit']]) {
    await assert.rejects(()=>call(mod,fn,fixture(),{authToken:strangerToken,userId:'U1',body:'Forged',category:'bug'}),/Resource unavailable/);
    await assert.rejects(()=>call(mod,fn,fixture(),{userId:'U1',body:'Forged',category:'bug'}),/Authentication/);
  }
});

test('upload references cannot traverse from an authorized prefix into private objects', async()=>{
  const ctx=fixture(), actionCtx={runQuery:ctx.runQuery,runMutation:ctx.runMutation};
  for (const suffix of ['../../attachments/I2/private.html','../victim.html','x/../../../private.html']) {
    await assert.rejects(()=>call('siteActions','createSiteFromUpload',actionCtx,{authToken:ownerToken,bucketKey:`siteFiles/${encodeURIComponent('did:owner')}/${suffix}`}),/upload key/);
    await assert.rejects(()=>call('attachments','addAttachment',ctx,{authToken:ownerToken,itemId:'I1',bucketKey:`attachments/I1/${suffix}`,contentType:'image/png',size:10,sha256:'abc'}),/attachment key/);
  }
  assert.equal(ctx.rows.items[0].attachments,undefined);
});
test('referral redemption binds the referee account to the authenticated user',async()=>{
  await assert.rejects(()=>call('referrals','redeemReferral',fixture(),{authToken:strangerToken,refereeUserId:'U1',code:'known'}),/Resource unavailable/);
  assert.deepEqual(await call('referrals','redeemReferral',fixture(),{authToken:ownerToken,refereeUserId:'U1',code:'invalid'}),{success:false,reason:'invalid_code'});
});

test('migrated accounts retain their saved categories, templates, sites, and push subscriptions', async()=>{
  const ctx=fixture({migrated:true});
  ctx.rows.categories=[{_id:'C1',ownerDid:'did:legacy',name:'Saved',order:1}];
  ctx.rows.listTemplates=[{_id:'T1',ownerDid:'did:legacy',name:'Saved',items:[]}];
  ctx.rows.sites=[{_id:'site1',ownerDid:'did:legacy'}];
  ctx.rows.pushTokens=[{_id:'push1',userDid:'did:legacy',token:'old-device'}];
  for(const [mod,fn] of [['categories','getUserCategories'],['templates','getUserTemplates'],['sites','listSites'],['notifications','getUserSubscriptions']]) {
    assert.equal((await call(mod,fn,ctx,{authToken:ownerToken})).length,1);
    assert.equal((await call(mod,fn,ctx,{authToken:strangerToken})).length,0);
  }
  await call('categories','renameCategory',ctx,{authToken:ownerToken,categoryId:'C1',name:'Renamed'});
  assert.equal(ctx.rows.categories[0].name,'Renamed');
  await call('notifications','unregisterPushToken',ctx,{authToken:ownerToken,token:'old-device'});
  assert.equal(ctx.rows.pushTokens.length,0);
});

test('session establishment is idempotent and premature or missing expiry callbacks are harmless',async()=>{
  const ctx=fixture(),count=ctx.rows.accessSessions.length;
  await call('actorSession','establish',ctx,{authToken:ownerToken});
  await call('actorSession','establish',ctx,{authToken:ownerToken});
  assert.equal(ctx.rows.accessSessions.length,count);
  await call('actorSession','expire',ctx,{id:'S0'});
  await call('actorSession','expire',ctx,{id:'missing'});
  assert.equal(ctx.rows.accessSessions.length,count);
  assert.equal((await call('lists','getUserLists',ctx,{authToken:ownerToken})).length,1);
});
test('session cleanup is bounded and preserves live sessions and unexpired revocation tombstones',async()=>{
  const ctx=fixture();
  await call('actorSession','revoke',ctx,{authToken:strangerToken});
  const expiresAt=Date.now()-1000;
  ctx.rows.accessSessions.push(...Array.from({length:105},(_,i)=>({
    _id:`expired${i}`,tokenHash:`expired-hash-${i}`,subject:'owner',expiresAt,
    ...(i%2===0?{revokedAt:expiresAt-1000}:{}),
  })));
  assert.equal(await call('actorSession','cleanupExpiredSessions',ctx,{}),100);
  assert.equal(ctx.rows.accessSessions.filter(s=>s.expiresAt===expiresAt).length,5);
  assert.equal(ctx.rows.accessSessions.some(s=>s._id==='S0'),true);
  assert.equal(ctx.rows.accessSessions.some(s=>s._id==='S1'&&s.revokedAt!==undefined),true);
  await assert.rejects(()=>call('actorSession','establish',ctx,{authToken:strangerToken}),/token/);
  assert.equal((await call('lists','getUserLists',ctx,{authToken:ownerToken})).length,1);
  assert.equal(await call('actorSession','cleanupExpiredSessions',ctx,{}),5);
  assert.equal(await call('actorSession','cleanupExpiredSessions',ctx,{}),0);
  assert.deepEqual(ctx.rows.accessSessions.map(s=>s._id),['S0','S1']);
});

// Production strips ordinary Error messages; authorization data must survive RPC.
test('private resource denials preserve structured authorization data across RPC', async () => {
  for (const [module, name, args] of [
    ['items','getItemForSync',{itemId:'I1'}],
    ['items','checkItem',{itemId:'I1',checkedAt:10}],
    ['lists','renameList',{listId:'L1',name:'Renamed'}],
    ['lists','deleteList',{listId:'L1'}],
  ]) {
    const ctx=fixture({published:name==='renameList'||name==='deleteList'});
    await assert.rejects(() => call(module,name,ctx,{...args,authToken:strangerToken}), error => {
      assert.ok(error instanceof ConvexError);
      const received=new ConvexError(jsonToConvex(convexToJson(error.data)));
      assert.equal(received.data.kind,'auth');assert.equal(received.data.code,'FORBIDDEN');
      assert.equal(received.data.message,"Resource unavailable");return true;
    });
  }
});

test('missing and inaccessible resources have identical production RPC responses', async () => {
  for (const [module,name,field,existing,extra] of [
    ['items','getItemForSync','itemId','I1',{}],
    ['items','checkItem','itemId','I1',{checkedAt:10}],
    ['items','getListItems','listId','L1',{}],
  ]) {
    const data=[];
    for (const id of [existing,'missing']) {
      await assert.rejects(()=>call(module,name,fixture(),{authToken:strangerToken,[field]:id,...extra}),error=>{
        assert.ok(error instanceof ConvexError);
        data.push(jsonToConvex(convexToJson(error.data)));return true;
      });
    }
    assert.deepEqual(data[0],data[1]);
    assert.deepEqual(data[0],{kind:'auth',code:'FORBIDDEN',message:'Resource unavailable'});
  }
});

test('single-list reads return the same empty result for missing and inaccessible lists',async()=>{
  for(const listId of ['L1','missing'])assert.equal(await call('lists','getList',fixture(),{authToken:strangerToken,listId}),null);
});

test('demotion conceals unknown and inaccessible parent IDs before changing an owned item',async()=>{
  for(const fn of ['demoteItem','demoteItemInternal']) {
    const errors=[];
    for(const newParentId of ['missing','I2']) {
      const ctx=fixture();const before=structuredClone(ctx.rows.items);
      await assert.rejects(()=>call('items',fn,ctx,{authToken:ownerToken,itemId:'I1',newParentId}),error=>{
        assert.ok(error instanceof ConvexError);errors.push(jsonToConvex(convexToJson(error.data)));return true;
      });
      assert.deepEqual(ctx.rows.items,before);
    }
    assert.deepEqual(errors[0],errors[1]);
    assert.deepEqual(errors[0],{kind:'auth',code:'FORBIDDEN',message:'Resource unavailable'});
    const ctx=fixture({migrated:true});
    ctx.rows.items.push({_id:'parent',listId:'L1',name:'Parent',createdAt:1});
    await call('items',fn,ctx,{authToken:ownerToken,itemId:'I1',newParentId:'parent'});
    assert.equal(ctx.rows.items[0].parentId,'parent');
  }
});

test('comment deletion conceals missing, orphaned, and inaccessible comments and requires current edit authority even for the author',async()=>{
  const errors=[];
  for(const commentId of ['missing','private','orphan']) {
    const ctx=fixture();
    ctx.rows.comments=[{_id:'private',itemId:'I2',userDid:'did:other',text:'Private'},
      {_id:'orphan',itemId:'missing-item',userDid:'did:other',text:'Orphan'}];
    const before=structuredClone(ctx.rows.comments);
    await assert.rejects(()=>call('comments','deleteComment',ctx,{authToken:ownerToken,commentId}),error=>{
      assert.ok(error instanceof ConvexError);errors.push(jsonToConvex(convexToJson(error.data)));return true;
    });
    assert.deepEqual(ctx.rows.comments,before);
  }
  assert.ok(errors.every(e=>JSON.stringify(e)===JSON.stringify(errors[0])));
  assert.deepEqual(errors[0],{kind:'auth',code:'FORBIDDEN',message:'Resource unavailable'});
  for(const [author,itemId] of [['did:owner','I2'],['did:legacy','I2'],['did:other','I1']]) {
    const ctx=fixture({migrated:true});ctx.rows.comments=[{_id:'comment',itemId,userDid:author,text:'Comment'}];
    if(itemId === 'I2') {
      await assert.rejects(() => call('comments','deleteComment',ctx,{authToken:ownerToken,commentId:'comment'}), /Resource unavailable/);
      assert.equal(ctx.rows.comments.length,1);
    } else {
      await call('comments','deleteComment',ctx,{authToken:ownerToken,commentId:'comment'});
      assert.deepEqual(ctx.rows.comments,[]);
    }
  }
  const shared=fixture({published:true});shared.rows.comments=[{_id:'comment',itemId:'I1',userDid:'did:owner',text:'Shared'}];
  await assert.rejects(() => call('comments','deleteComment',shared,{authToken:strangerToken,commentId:'comment'}), /Resource unavailable/);
  assert.equal(shared.rows.comments.length,1);
});

test('identity assertion RPC errors retain their authentication status over HTTP',async()=>{
  const ctx=fixture();let received;
  await assert.rejects(()=>call('items','checkItem',ctx,{authToken:ownerToken,itemId:'I1',checkedAt:10,checkedByDid:'did:stranger'}),error=>{
    assert.ok(error instanceof ConvexError);received=new ConvexError(jsonToConvex(convexToJson(error.data)));return true;
  });
  assert.equal(received.data.code,'UNAUTHORIZED');
  const response=modules['lib/httpResponses'].handlerErrorResponse(new Request('https://test/api/items/check'),received,'Failed');
  assert.equal(response.status,401);assert.deepEqual(await response.json(),{error:'Authentication required'});
  assert.equal(ctx.rows.items[0].checked,false);
});

const DAY = 86400000;
const signMobile = ({ jti = 'mobile-device', sessionType = 'mobile', iat, exp } = {}) => {
  const jwt = new SignJWT({email:'owner@example.test',sessionType})
    .setProtectedHeader({alg:'HS256'}).setSubject('owner').setIssuedAt(iat).setJti(jti)
    .setIssuer('originals-auth').setAudience('originals-api');
  if (exp !== undefined) jwt.setExpirationTime(exp);
  return jwt.sign(new TextEncoder().encode(process.env.JWT_SECRET));
};
const sessionRow = (ctx, authToken) => ctx.rows.accessSessions.find(s => s.tokenHash === createHash('sha256').update(authToken).digest('hex'));
async function atTime(offsetMs, fn) {
  const originalNow = Date.now;
  Date.now = () => originalNow() + offsetMs;
  try { return await fn(); } finally { Date.now = originalNow; }
}

test('new phone sessions are signed with a one-year expiry', async () => {
  const { signSessionToken, MOBILE_SESSION_SECONDS } = modules['lib/sessionTokens'];
  const [phone, web] = await Promise.all([signSessionToken('owner', 'owner@example.test', true), signSessionToken('owner', 'owner@example.test')]);
  const claims = t => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
  assert.equal(claims(phone).sessionType, 'mobile');
  assert.equal(claims(phone).exp - claims(phone).iat, MOBILE_SESSION_SECONDS);
  assert.equal(claims(web).sessionType, undefined);
  assert.equal(claims(web).exp - claims(web).iat, 30 * 86400);
});

test('a phone session unused for 90 days is signed out and cannot be established again', async () => {
  const authToken = await signMobile({ exp: '365d' });
  const ctx = fixture();
  const scheduled = [];
  ctx.scheduler.runAt = async (at, ref, args) => { scheduled.push([at, getFunctionName(ref), args]); };
  await call('actorSession','establish',ctx,{authToken});
  const record = sessionRow(ctx, authToken);
  assert.ok(record.idleExpiresAt > Date.now() + 89 * DAY && record.idleExpiresAt <= Date.now() + 90 * DAY);
  assert.deepEqual(scheduled.map(([, name]) => name).sort(), ['actorSession:endIdle', 'actorSession:expire']);
  assert.equal((await call('lists','getUserLists',ctx,{authToken})).length, 1);
  await atTime(91 * DAY, async () => {
    // Refused at once, before the scheduled sign-out has run.
    await assert.rejects(() => call('lists','getUserLists',ctx,{authToken}), /Authentication/);
    await call('actorSession','endIdle',ctx,{id:record._id});
    assert.ok(record.revokedAt !== undefined);
    await call('actorSession','expire',ctx,{id:record._id});
    assert.ok(ctx.rows.accessSessions.includes(record), 'The revoked row stays until the token expires');
    await assert.rejects(() => call('actorSession','establish',ctx,{authToken}), /token/);
  });
});

test('opening the app pushes the idle deadline back, at most once a day', async () => {
  const authToken = await signMobile({ exp: '365d' });
  const ctx = fixture();
  const scheduled = [];
  ctx.scheduler.runAt = async (_at, ref) => { scheduled.push(getFunctionName(ref)); };
  await call('actorSession','establish',ctx,{authToken});
  const record = sessionRow(ctx, authToken);
  const first = record.idleExpiresAt;
  await atTime(3600000, () => call('actorSession','establish',ctx,{authToken}));
  assert.equal(record.idleExpiresAt, first, 'No rewrite within a day');
  await atTime(60 * DAY, () => call('actorSession','establish',ctx,{authToken}));
  assert.ok(record.idleExpiresAt >= first + 59 * DAY);
  // A moved deadline schedules nothing new: reads and the cleanup sweep enforce it.
  assert.deepEqual(scheduled.sort(), ['actorSession:endIdle', 'actorSession:expire']);
  await atTime(100 * DAY, async () => {
    // The endIdle scheduled for the first deadline is now a no-op.
    await call('actorSession','endIdle',ctx,{id:record._id});
    assert.equal(record.revokedAt, undefined);
    assert.equal((await call('lists','getUserLists',ctx,{authToken})).length, 1);
  });
});

test('phone sessions end at their token expiry however often they are used', async () => {
  const authToken = await signMobile({ exp: '365d' });
  const ctx = fixture();
  ctx.scheduler.runAt = async () => {};
  await call('actorSession','establish',ctx,{authToken});
  const record = sessionRow(ctx, authToken);
  for (let day = 80; day < 365; day += 80) await atTime(day * DAY, () => call('actorSession','establish',ctx,{authToken}));
  assert.ok(record.idleExpiresAt <= record.expiresAt, 'The idle deadline never outlives the token');
  await atTime(366 * DAY, async () => {
    await assert.rejects(() => call('lists','getUserLists',ctx,{authToken}), /Authentication/);
    await assert.rejects(() => call('actorSession','establish',ctx,{authToken}), /token/);
  });
});

test('legacy phone sessions signed without exp expire a year after issue', async () => {
  const authToken = await signMobile({ sessionType: 'mobile_persistent' });
  const ctx = fixture();
  ctx.scheduler.runAt = async () => {};
  await call('actorSession','establish',ctx,{authToken});
  const record = sessionRow(ctx, authToken);
  const { iat } = JSON.parse(Buffer.from(authToken.split('.')[1], 'base64url').toString());
  assert.equal(record.expiresAt, (iat + 365 * 86400) * 1000);
  assert.ok(record.idleExpiresAt !== undefined);
  // One issued over a year ago is refused outright.
  const old = await signMobile({ sessionType: 'mobile_persistent', jti: 'old-device', iat: Math.floor(Date.now() / 1000) - 366 * 86400 });
  await assert.rejects(() => call('actorSession','establish',ctx,{authToken:old}), /token/);
  // And only the legacy phone type may omit exp.
  const webNoExp = await signMobile({ sessionType: 'web', jti: 'web-no-exp' });
  await assert.rejects(() => call('actorSession','establish',ctx,{authToken:webNoExp}), /token/);
});

test('a legacy row without limits gets them on the next app open or from the backfill', async () => {
  const [opened, untouched, revoked] = await Promise.all(['opened', 'untouched', 'revoked'].map(jti => signMobile({ sessionType: 'mobile_persistent', jti })));
  const ctx = fixture();
  ctx.scheduler.runAt = async () => {};
  const hash = t => createHash('sha256').update(t).digest('hex');
  ctx.rows.accessSessions.push(
    { _id: 'L-opened', tokenHash: hash(opened), subject: 'owner' },
    { _id: 'L-untouched', tokenHash: hash(untouched), subject: 'owner' },
    { _id: 'L-revoked', tokenHash: hash(revoked), subject: 'owner', revokedAt: Date.now() },
  );
  await call('actorSession','establish',ctx,{authToken:opened});
  const row = id => ctx.rows.accessSessions.find(s => s._id === id);
  assert.ok(row('L-opened').expiresAt !== undefined && row('L-opened').idleExpiresAt !== undefined);
  assert.equal(await call('actorSession','backfillMobileSessionLimits',ctx,{}), 2);
  assert.equal(await call('actorSession','backfillMobileSessionLimits',ctx,{}), 0);
  assert.ok(row('L-untouched').expiresAt >= Date.now() + 364 * DAY && row('L-untouched').idleExpiresAt !== undefined);
  assert.ok(row('L-revoked').expiresAt !== undefined && row('L-revoked').idleExpiresAt === undefined);
  await assert.rejects(() => call('actorSession','establish',ctx,{authToken:revoked}), /token/);
  assert.equal((await call('lists','getUserLists',ctx,{authToken:untouched})).length, 1);
});

test('session cleanup signs out idle phone sessions whose callback was missed', async () => {
  const authToken = await signMobile({ exp: '365d' });
  const ctx = fixture();
  ctx.scheduler.runAt = async () => {};
  await call('actorSession','establish',ctx,{authToken});
  const record = sessionRow(ctx, authToken);
  await atTime(91 * DAY, () => call('actorSession','cleanupExpiredSessions',ctx,{}));
  assert.ok(record.revokedAt !== undefined);
  assert.ok(ctx.rows.accessSessions.includes(record));
  // Signed-out rows keep their old deadline for up to a year: the sweep's index
  // range must exclude them rather than read and discard them every minute.
  const { readFileSync } = await import('node:fs');
  const source = readFileSync('convex/actorSession.ts', 'utf8');
  const sweep = source.slice(source.indexOf('export const cleanupExpiredSessions'), source.indexOf('export const backfillMobileSessionLimits'));
  assert.match(sweep, /withIndex\("by_live_idle_expires_at", q => q\.eq\("revokedAt", undefined\)/);
  assert.doesNotMatch(sweep.slice(sweep.indexOf('by_live_idle_expires_at')), /\.filter\(/);
  assert.match(readFileSync('convex/schema.ts', 'utf8'), /index\("by_live_idle_expires_at", \["revokedAt", "idleExpiresAt"\]\)/);
});

test('logout still ends a phone session at once', async () => {
  const authToken = await signMobile({ exp: '365d' });
  const ctx = fixture();
  ctx.scheduler.runAt = async () => {};
  await call('actorSession','establish',ctx,{authToken});
  await call('actorSession','revoke',ctx,{authToken});
  await assert.rejects(() => call('lists','getUserLists',ctx,{authToken}), /Authentication/);
  await assert.rejects(() => call('actorSession','establish',ctx,{authToken}), /token/);
});

test('session cleanup keeps persistent mobile sessions and their revocations', async () => {
  const sign = jti => new SignJWT({email:'owner@example.test',sessionType:'mobile_persistent'})
    .setProtectedHeader({alg:'HS256'}).setSubject('owner').setIssuedAt().setJti(jti)
    .setIssuer('originals-auth').setAudience('originals-api')
    .sign(new TextEncoder().encode(process.env.JWT_SECRET));
  const [liveToken, revokedToken] = await Promise.all([sign('live-device'), sign('revoked-device')]);
  const ctx = fixture();
  ctx.scheduler.runAt = async () => {};
  await call('actorSession','establish',ctx,{authToken:liveToken});
  await call('actorSession','establish',ctx,{authToken:revokedToken});
  await call('actorSession','revoke',ctx,{authToken:revokedToken});
  ctx.rows.accessSessions.push({_id:'expired-web',tokenHash:'expired-web-hash',subject:'owner',expiresAt:Date.now()-1000});
  assert.equal(await call('actorSession','cleanupExpiredSessions',ctx,{}),1);
  assert.equal(ctx.rows.accessSessions.some(s=>s._id==='expired-web'),false);
  assert.equal((await call('lists','getUserLists',ctx,{authToken:liveToken})).length,1);
  await assert.rejects(()=>call('actorSession','establish',ctx,{authToken:revokedToken}),/token/);
});

test('DID attribution exposes only display names to unrelated signed-in callers', async () => {
  for (const identity of [null, { subject: 'stranger' }]) {
    const ctx = fixture();
    ctx.auth = { getUserIdentity: async () => identity };
    ctx.rows.users[0].displayName = 'Public attribution';
    const result = await call('users', 'getUsersByDids', ctx, { authToken: strangerToken,
      dids: ['did:owner', 'did:stranger', 'did:unknown-person'],
    });
    assert.deepEqual(result, {
      'did:owner': { displayName: 'Public attribution' },
      'did:stranger': { displayName: null },
      'did:unknown-person': { displayName: 'unknown-' },
    });
    assert.ok(!JSON.stringify(result).includes('example.test'));
  }
});

test('DID attribution refuses anonymous callers, bounds its input and uses the DID index', async () => {
  const ctx = fixture();
  await assert.rejects(() => call('users','getUsersByDids',ctx,{ dids: ['did:owner'] }), /auth/i);
  await assert.rejects(() => call('users','getUsersByDids',ctx,{ authToken: 'forged', dids: ['did:owner'] }), /token|auth/i);
  const tooMany = Array.from({ length: 201 }, (_, i) => `did:person-${i}`);
  await assert.rejects(() => call('users','getUsersByDids',ctx,{ authToken: strangerToken, dids: tooMany }), /at most 200/);
  // Repeats count once.
  const repeated = await call('users','getUsersByDids',ctx,{ authToken: strangerToken, dids: Array(500).fill('did:owner') });
  assert.deepEqual(Object.keys(repeated), ['did:owner']);
  // An items:read API key may look names up too.
  assert.ok('did:owner' in await call('users','getUsersByDids',ctx,{ apiKey: 'valid-key', dids: ['did:owner'] }));
  const { readFileSync } = await import('node:fs');
  const source = readFileSync('convex/users.ts', 'utf8');
  const body = source.slice(source.indexOf('getUsersByDids'), source.indexOf('Get aggregate statistics'));
  assert.match(body, /withIndex\("by_did"/);
  assert.doesNotMatch(body, /\.filter\(/, 'No table scan per DID');
});

test('historical email-derived names are masked for others but preserved for authenticated self', async () => {
  const ctx = fixture();
  ctx.rows.users[0].displayName = 'owner';
  ctx.rows.users[1].displayName = 'Public author';
  const before = structuredClone(ctx.rows.users);
  for (const identity of [null, { subject: 'stranger' }]) {
    ctx.auth = { getUserIdentity: async () => identity };
    assert.deepEqual(await call('users', 'getUsersByDids', ctx, { authToken: strangerToken, dids: ['did:owner', 'did:stranger'] }), {
      'did:owner': { displayName: null },
      'did:stranger': { displayName: 'Public author' },
    });
  }
  const self = await call('auth', 'getUserByTurnkeyId', ctx, { turnkeySubOrgId: 'owner', authToken: ownerToken });
  assert.equal(self.email, 'owner@example.test');
  assert.equal(self.displayName, 'owner');
  assert.deepEqual(ctx.rows.users, before);
});

test('OTP HTTP signup stores neutral attribution and returning login preserves self names and email', async () => {
  for (const existingName of [undefined, 'owner', 'Public author']) {
    const ctx = fixture();
    if (existingName === undefined) ctx.rows.users = ctx.rows.users.filter(u => u.turnkeySubOrgId !== 'owner');
    else ctx.rows.users[0].displayName = existingName;
    ctx.rows.authSessions = [{
      _id: 'otp', sessionId: 'signup-session', email: 'owner@example.test',
      subOrgId: 'owner', otpId: 'verified-otp', timestamp: Date.now(),
      verified: false, expiresAt: Date.now() + 60000,
    }];
    ctx.runAction = async (ref) => {
      switch (getFunctionName(ref)) {
        case 'authInternal:verifyAuth': return { verified: true, email: 'owner@example.test', subOrgId: 'owner', verificationToken: 'client-bound' };
        case 'authInternal:createAuthToken': return { token: ownerToken, cookieValue: 'fixture' };
        default: assert.fail(`Unexpected action ${getFunctionName(ref)}`);
      }
    };
    const [verify] = modules.http.default.lookup('/auth/verify', 'POST');
    const response = await verify._handler(ctx, new Request('https://test/auth/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'signup-session', encryptedOtpBundle: 'sealed-code' }),
    }));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.turnkey, { verificationToken: 'client-bound', subOrgId: 'owner' });
    const user = ctx.rows.users.find(u => u.turnkeySubOrgId === 'owner');
    assert.equal(user.displayName, existingName ?? 'boop user');
    assert.equal(user.email, 'owner@example.test');
    assert.equal(body.user.email, user.email);
    assert.equal(body.user.displayName, user.displayName);
    // New accounts receive their DID after OTP login; exercise lookup on that row.
    if (!user.did) await ctx.db.patch(user._id, { did: 'did:new-account' });
    assert.deepEqual(await call('users', 'getUsersByDids', ctx, { authToken: strangerToken, dids: [user.did] }), {
      [user.did]: { displayName: existingName === 'owner' ? null : user.displayName },
    });
  }
});

test('all anonymous attribution masks historical owner and current/legacy creator names and preserves public names', async () => {
  for (const deliberateNames of [false, true]) for (const identity of [null, { subject: 'stranger' }]) {
    const ctx = fixture({ published: true });
    ctx.auth = { getUserIdentity: async () => identity };
    ctx.rows.users[0].email = 'private.owner@example.test';
    ctx.rows.users[0].displayName = deliberateNames ? 'List curator' : 'private.owner';
    ctx.rows.users[1].email = 'private.creator@example.test';
    ctx.rows.users[1].displayName = deliberateNames ? 'Contributor' : 'private.creator';
    ctx.rows.users.push({
      _id: 'U3', did: 'did:migrated', legacyDid: 'did:old-contributor',
      email: 'private.migrated@example.test',
      displayName: deliberateNames ? 'Migrated contributor' : 'private.migrated',
    });
    ctx.rows.items = [
      { _id: 'I1', listId: 'L1', name: 'Owner item', createdByDid: 'did:owner', createdAt: 1 },
      { _id: 'I2', listId: 'L1', name: 'Contributor item', createdByDid: 'did:stranger', createdAt: 2 },
      { _id: 'I3', listId: 'L1', name: 'Migrated item', createdByDid: 'did:old-contributor', createdAt: 3 },
      { _id: 'I4', listId: 'L1', name: 'Unknown item', createdByDid: 'did:missing', createdAt: 4 },
    ];
    const before = structuredClone(ctx.rows.users);
    const result = await call('publication', 'getPublicList', ctx, { webvhDid: 'did:webvh:public' });
    assert.equal(result.list.ownerName, deliberateNames ? 'List curator' : 'Unknown');
    assert.deepEqual(result.items.map(item => item.createdByName), deliberateNames
      ? ['List curator', 'Contributor', 'Migrated contributor', 'Unknown']
      : ['Unknown', 'Unknown', 'Unknown', 'Unknown']);
    const profiles = await call('users', 'getUsersByDids', ctx, { authToken: strangerToken, dids: ['did:owner', 'did:stranger', 'did:migrated'] });
    assert.deepEqual(Object.values(profiles).map(user => user.displayName), deliberateNames
      ? ['List curator', 'Contributor', 'Migrated contributor'] : [null, null, null]);
    for (const prefix of ['private.owner', 'private.creator', 'private.migrated']) {
      assert.ok(!JSON.stringify({ result, profiles }).includes(prefix));
    }
    assert.deepEqual(ctx.rows.users, before, 'Public reads must not rewrite private profiles');
  }
});

// plans/002 D13 (#286 P2b): builds say whether they parse the tolerated DID
// shape. The server only records it; no value of it changes a sign-in.
async function signIn(ctx, extra = {}) {
  ctx.rows.authSessions = [{
    _id: 'otp', sessionId: 'signin', email: 'owner@example.test', subOrgId: 'owner', otpId: 'verified-otp',
    timestamp: Date.now(), verified: false, expiresAt: Date.now() + 60000,
  }];
  ctx.runAction = async (ref) => {
    switch (getFunctionName(ref)) {
      case 'authInternal:verifyAuth': return { verified: true, email: 'owner@example.test', subOrgId: 'owner', verificationToken: 'client-bound' };
      case 'authInternal:createAuthToken': return { token: ownerToken, cookieValue: 'fixture' };
      default: assert.fail(`Unexpected action ${getFunctionName(ref)}`);
    }
  };
  const [verify] = modules.http.default.lookup('/auth/verify', 'POST');
  const response = await verify._handler(ctx, new Request('https://test/auth/verify', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: 'signin', encryptedOtpBundle: 'sealed-code', ...extra }),
  }));
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie') };
}
const CAPABILITY = 'did-capability-relationships';
const reportsOf = ctx => (ctx.rows.clientCapabilityReports ?? []).map(({ subject, platform, capabilities }) => ({ subject, platform, capabilities }));

test('/auth/verify answers every build the same and records what it declared', async () => {
  const old = await signIn(fixture());
  assert.equal(old.status, 200, 'a build that sends no clientCapabilities still signs in');
  for (const [extra, recorded] of [
    [{}, { platform: 'unknown', capabilities: [] }],
    [{ platform: 'ios' }, { platform: 'ios', capabilities: [] }],
    [{ platform: 'web', clientCapabilities: [CAPABILITY] }, { platform: 'web', capabilities: [CAPABILITY] }],
    [{ platform: 'android', clientCapabilities: ['zeta', CAPABILITY, CAPABILITY, 'Not A Name', 7, null, { a: 1 }] }, { platform: 'android', capabilities: [CAPABILITY, 'zeta'] }],
    [{ platform: 'plan9', clientCapabilities: [] }, { platform: 'unknown', capabilities: [] }],
    [{ clientCapabilities: CAPABILITY }, { platform: 'unknown', capabilities: [] }],
    [{ clientCapabilities: { length: 1, 0: CAPABILITY } }, { platform: 'unknown', capabilities: [] }],
    [{ clientCapabilities: Array.from({ length: 500 }, (_, i) => `cap-${i}`) }, null],
  ]) {
    const ctx = fixture();
    const answer = await signIn(ctx, extra);
    assert.deepEqual(answer, old, JSON.stringify(extra).slice(0, 80));
    const reports = reportsOf(ctx);
    assert.equal(reports.length, 1);
    if (recorded) assert.deepEqual(reports[0], { subject: 'owner', ...recorded });
    else assert.equal(reports[0].capabilities.length, 16, 'a long list is cut, not refused');
  }
});

test('/auth/verify signs in even when the capability report cannot be stored', async () => {
  const old = await signIn(fixture());
  const ctx = fixture();
  const run = ctx.runMutation;
  ctx.runMutation = async (ref, args) => {
    if (getFunctionName(ref) === 'clientCapabilities:recordInternal') throw new Error('table unavailable');
    return run(ref, args);
  };
  const errors = console.error;
  console.error = () => {};
  try { assert.deepEqual(await signIn(ctx, { clientCapabilities: [CAPABILITY] }), old); }
  finally { console.error = errors; }
  assert.deepEqual(reportsOf(ctx), []);
});

test('a restored session reports its capabilities for its own account only', async () => {
  const ctx = fixture();
  const report = args => call('clientCapabilities', 'report', ctx, args);
  for (const authToken of [undefined, 'forged', await token('owner', { secret: 'another-secret' }), await token('nobody')]) {
    await assert.rejects(() => report({ authToken, clientCapabilities: [CAPABILITY], platform: 'ios' }), /auth|token|session/i);
  }
  assert.deepEqual(reportsOf(ctx), []);

  await report({ authToken: ownerToken, clientCapabilities: [], platform: 'ios' });
  await report({ authToken: strangerToken, clientCapabilities: [CAPABILITY], platform: 'ios' });
  assert.deepEqual(reportsOf(ctx), [
    { subject: 'owner', platform: 'ios', capabilities: [] },
    { subject: 'stranger', platform: 'ios', capabilities: [CAPABILITY] },
  ]);

  // The same build again writes nothing until the row is hours old; an updated build is recorded at once.
  const row = ctx.rows.clientCapabilityReports[0];
  row.lastSeenAt -= 60_000;
  const seen = row.lastSeenAt;
  await report({ authToken: ownerToken, clientCapabilities: [], platform: 'ios' });
  assert.equal(row.lastSeenAt, seen);
  row.lastSeenAt -= 7 * 3600_000;
  await report({ authToken: ownerToken, clientCapabilities: [], platform: 'ios' });
  assert.ok(row.lastSeenAt > seen);
  row.lastSeenAt = seen;
  await report({ authToken: ownerToken, clientCapabilities: [CAPABILITY], platform: 'ios' });
  assert.deepEqual(row.capabilities, [CAPABILITY]);
  assert.ok(row.lastSeenAt > seen);
  assert.equal(ctx.rows.clientCapabilityReports.length, 2, 'one row per account and platform');
});

test('adoption is the share of recently seen builds, and of accounts, that declare the capability', async () => {
  const ctx = fixture();
  const day = 86400_000, now = Date.now();
  const seen = (subject, platform, capable, daysAgo) => ({ _id: `${subject}-${platform}`, subject, platform, capabilities: capable ? [CAPABILITY] : [], lastSeenAt: now - daysAgo * day });
  ctx.rows.clientCapabilityReports = [
    seen('a', 'web', true, 1), seen('a', 'ios', false, 2),   // one platform behind: not a ready account
    seen('b', 'web', true, 3),
    seen('c', 'android', true, 10),
    seen('d', 'ios', false, 20),
    seen('e', 'ios', true, 45),                              // outside both windows
  ];
  ctx.rows.accessSessions = [
    { _id: 'P1', tokenHash: 'p1', subject: 'a' },                       // native, never expires, old build
    { _id: 'P2', tokenHash: 'p2', subject: 'e' },                       // reported capable
    { _id: 'P3', tokenHash: 'p3', subject: 'silent' },                  // never reported
    { _id: 'P4', tokenHash: 'p4', subject: 'gone', revokedAt: now },    // signed out
    { _id: 'W1', tokenHash: 'w1', subject: 'b', expiresAt: now + day }, // web
  ];
  const result = await call('clientCapabilities', 'adoption', ctx, {});
  assert.equal(result.capability, CAPABILITY);
  assert.equal(result.truncated, false);
  const [week, month] = result.windows;
  assert.deepEqual([week.days, month.days], [7, 30]);
  assert.deepEqual(week.installs, { total: 3, withCapability: 2, share: 2 / 3 });
  assert.deepEqual(week.accounts, { total: 2, withCapability: 1, share: 0.5 });
  assert.deepEqual(week.byPlatform, { web: { total: 2, withCapability: 2, share: 1 }, ios: { total: 1, withCapability: 0, share: 0 } });
  assert.deepEqual(month.installs, { total: 5, withCapability: 3, share: 0.6 });
  assert.deepEqual(month.accounts, { total: 4, withCapability: 2, share: 0.5 });
  assert.deepEqual(result.persistentSessions, { accounts: 3, withoutCapability: 2 });

  const { formatAdoption } = await import('./client-capability-adoption.mjs');
  const printed = formatAdoption(result);
  assert.match(printed, /Last 7 days\n  accounts with every platform ready: 50\.0% \(1 of 2\)\n  installs \(account and platform\):    66\.7% \(2 of 3\)/);
  assert.match(printed, /Last 30 days\n  accounts with every platform ready: 50\.0% \(2 of 4\)/);
  assert.match(printed, /ios:\s+0\.0% \(0 of 1\)/);
  assert.match(printed, /3 accounts, 2 with no native build/);
  assert.ok(!printed.includes('WARNING'));

  const empty = await call('clientCapabilities', 'adoption', fixture(), { days: [1] });
  assert.match(formatAdoption(empty), /accounts with every platform ready: none seen/);
  assert.deepEqual(empty.windows, [{ days: 1, installs: { total: 0, withCapability: 0, share: null }, byPlatform: {}, accounts: { total: 0, withCapability: 0, share: null } }]);
});

// #286: relaying a plaintext code would let the backend finish a Turnkey login
// with a key of its choosing, so an old client's code is refused unread.
test('/auth/verify refuses a plaintext OTP code without calling Turnkey', async () => {
  const ctx = fixture();
  ctx.rows.authSessions = [{
    _id: 'otp', sessionId: 'old-client', email: 'owner@example.test', subOrgId: 'owner', otpId: 'otp',
    timestamp: Date.now(), verified: false, expiresAt: Date.now() + 60000,
  }];
  ctx.runAction = async (ref) => assert.fail(`Unexpected action ${getFunctionName(ref)}`);
  const [verify] = modules.http.default.lookup('/auth/verify', 'POST');
  const response = await verify._handler(ctx, new Request('https://test/auth/verify', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: 'old-client', code: '123456' }),
  }));
  assert.equal(response.status, 426);
  assert.match((await response.json()).error, /update/);
});

test('the waitlist spends a shared budget before touching the table and bounds what it stores', async () => {
  // Internal since R-019: no anonymous caller reaches it.
  assert.equal(modules.waitlist.joinWaitlist.isInternal, true);
  assert.equal(modules.waitlist.joinWaitlist.isPublic, undefined);
  const ctx = fixture();
  ctx.rows.waitlist = []; ctx.rows.rateLimits = [];
  const join = args => call('waitlist','joinWaitlist',ctx,args);
  await assert.rejects(() => join({ email: `${'a'.repeat(250)}@example.test` }), /Invalid email/);
  await assert.rejects(() => join({ email: 'no-at-sign.example' }), /Invalid email/);
  await assert.rejects(() => join({ email: 'ok@example.test', source: 'x'.repeat(65) }), /Invalid source/);
  for (const hidden of ['a\u0000b@c.d', 'x\u200b@y.z', 'x@y\u007f.z', 'x\ufeff@y.z', 'x@y\u2060.z', 'x\u0085@y.z']) {
    await assert.rejects(() => join({ email: hidden }), /Invalid email/);
  }
  assert.equal(ctx.rows.rateLimits.length, 0, 'Malformed input spends nothing');
  const { RATE_LIMITS } = modules.rateLimits;
  for (let i = 0; i < RATE_LIMITS.waitlistJoin.maxAttempts; i++) assert.deepEqual(await join({ email: `p${i}@example.test` }), { alreadyJoined: false });
  await assert.rejects(() => join({ email: 'one-more@example.test' }), error => error.data?.code === 'RATE_LIMITED');
  // Repeats of a known address spend the budget too, so the dedupe can't be probed freely.
  await assert.rejects(() => join({ email: 'p0@example.test' }), error => error.data?.code === 'RATE_LIMITED');
  assert.equal(ctx.rows.waitlist.length, RATE_LIMITS.waitlistJoin.maxAttempts);
  await atTime(RATE_LIMITS.waitlistJoin.windowMs + 1, async () => {
    assert.deepEqual(await join({ email: 'P0@Example.test ' }), { alreadyJoined: true });
  });
});
