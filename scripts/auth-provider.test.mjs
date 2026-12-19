import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { ConvexError } from 'convex/values';
import { pathToFileURL } from 'node:url';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const { renderHook, cleanup, act } = await import('@testing-library/react');
const turnkeyCalls = [];
const turnkeyDefaults = { complete: async () => ({ clean: true, findings: [] }) };
const state = globalThis.__authProviderTest = { platform: 'web', storage: new Map(), establish: async () => {}, authorDid: [], ensureAuthorDid: async () => ({ status: 'current', did: 'did:webvh:x' }), turnkeyCalls, turnkey: { ...turnkeyDefaults } };
state.convex = { mutation: (...args) => state.establish(...args), query: (...args) => state.query(...args) };
state.query = async () => null;
await build({entryPoints:['src/hooks/useAuth.tsx'],outfile:'tmp/auth-provider-test.mjs',bundle:true,jsx:'automatic',platform:'node',format:'esm',external:['react','react/jsx-runtime','convex/server','convex/values'],plugins:[{
  name:'auth-provider-fixtures', setup(b) {
    b.onResolve({filter:/^(@capacitor\/core|convex\/react|\.\.?\/.*(storageAdapter|useAuthorDid|authorIdentity|convexUrls|analytics|turnkeySession))$/}, args=>({path:args.path.split('/').at(-1),namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({resolveDir:`${process.cwd()}/src/lib`,contents:({
      core:'export const Capacitor={getPlatform:()=>globalThis.__authProviderTest.platform,isNativePlatform:()=>globalThis.__authProviderTest.platform!=="web"};',
      react:'export function useConvex(){return globalThis.__authProviderTest.convex;}',
      storageAdapter:'export const storageAdapter={get:async k=>globalThis.__authProviderTest.storage.get(k)??null,set:async(k,v)=>globalThis.__authProviderTest.storage.set(k,v),remove:async k=>globalThis.__authProviderTest.storage.delete(k)};',
      useAuthorDid:'export const useAuthorDid=(user,token,onAdopted)=>{globalThis.__authProviderTest.authorDid.push({user,token,onAdopted});};',
      authorIdentity:'export const clearCurrentAuthor=()=>{globalThis.__authProviderTest.turnkeyCalls.push(["clearAuthor"]);};export const ensureAuthorDid=async(...args)=>{globalThis.__authProviderTest.turnkeyCalls.push(["ensureAuthorDid",...args]);return globalThis.__authProviderTest.ensureAuthorDid(...args);};',
      convexUrls:'export const getConvexHttpUrl=()=>"https://auth.example.test";',
      analytics:'export const identifyUser=()=>{};export const resetAnalytics=()=>{};',
      turnkeySession:`import { TimeoutError } from "./authTimeout"; globalThis.__authProviderTest.TimeoutError = TimeoutError; const t=()=>globalThis.__authProviderTest;
        export const encryptOtpForSession=async(code,bundle)=>{t().turnkeyCalls.push(['encrypt',code,bundle]);return {encryptedOtpBundle:'sealed:'+bundle,publicKey:'session-pub'};};
        export const discardSessionKey=async k=>{t().turnkeyCalls.push(['discard',k]);};
        export const completeTurnkeyLogin=async p=>{t().turnkeyCalls.push(['login',p]);return t().turnkey.complete(p);};
        export const startTurnkeySessionRefresh=s=>{t().turnkeyCalls.push(['refresh',s]);return()=>{};};
        export const clearTurnkeySession=async()=>{t().turnkeyCalls.push(['clear']);};`,
    })[path]}));
  }
}]});
const {AuthProvider,useAuth}=await import(pathToFileURL(`${process.cwd()}/tmp/auth-provider-test.mjs`));
const user={turnkeySubOrgId:'owner',email:'owner@example.test',did:'did:webvh:owner',displayName:'Owner'};
const token=`header.${btoa(JSON.stringify({exp:Math.floor(Date.now()/1000)+30*86400}))}.signature`;
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const flush=()=>act(async()=>{await Promise.resolve();});
const fetchBefore=globalThis.fetch;
afterEach(()=>{cleanup();globalThis.fetch=fetchBefore;state.storage.clear();state.platform='web';state.establish=async()=>{};state.authorDid.length=0;state.query=async()=>null;state.ensureAuthorDid=async()=>({status:'current',did:'did:webvh:x'});turnkeyCalls.length=0;state.turnkey={...turnkeyDefaults};});
function seed(){state.storage.set('lisa-auth-state',JSON.stringify({user,token}));state.storage.set('lisa-jwt-token',token);}

async function withEstablishClock(run) {
  const originalSet=globalThis.setTimeout,originalClear=globalThis.clearTimeout;
  const timers=new Map();let next=0;
  globalThis.setTimeout=(fn,delay,...args)=>{
    if(delay===15_000){const id={authTimer:++next};timers.set(id,fn);return id;}
    return originalSet(fn,delay,...args);
  };
  globalThis.clearTimeout=id=>{if(!timers.delete(id))originalClear(id);};
  try {await run({timers,expire:()=>{
    assert.equal(timers.size,1,'one bounded session verification is pending');
    const [id,fn]=timers.entries().next().value;timers.delete(id);fn();
  }});} finally {globalThis.setTimeout=originalSet;globalThis.clearTimeout=originalClear;}
}

for(const flow of ['restore','OTP']){
  test(`${flow} timeout releases authentication, permits logout and login, and ignores late completion`,async()=>{
    await withEstablishClock(async({timers,expire})=>{
      const pending=deferred();state.establish=()=>pending.promise;
      const nextUser={...user,did:'did:webvh:next-owner',email:'next@example.test'};
      const nextToken=`header.${btoa(JSON.stringify({exp:Math.floor(Date.now()/1000)+86400}))}.next-signature`;
      let loginResult={user,token};
      globalThis.fetch=async url=>Response.json(url.endsWith('/auth/initiate')?{sessionId:'otp-session',otpEncryptionTargetBundle:'target'}:loginResult);
      if(flow==='restore')seed();
      const {result}=renderHook(()=>useAuth(),{wrapper:AuthProvider});await flush();
      let verificationRejected;
      if(flow==='OTP'){
        await act(async()=>result.current.startOtp(user.email));
        await act(async()=>{
          verificationRejected=assert.rejects(result.current.verifyOtp('123456'),/Session verification timed out/);
          await Promise.resolve();
        });
      }
      assert.equal(result.current.isLoading,true);assert.equal(result.current.token,null);
      await assert.rejects(()=>result.current.startOtp(user.email),/already in progress/);
      await act(async()=>{expire();await verificationRejected;});
      assert.equal(result.current.isLoading,false);assert.equal(result.current.isAuthenticated,false);
      assert.equal(result.current.token,null);assert.equal(state.storage.size,0);assert.equal(timers.size,0);

      await act(async()=>result.current.logout());
      assert.equal(result.current.isLoading,false);
      state.establish=async()=>{};loginResult={user:nextUser,token:nextToken};
      await act(async()=>result.current.startOtp(nextUser.email));
      await act(async()=>result.current.verifyOtp('654321'));
      assert.equal(result.current.token,nextToken);assert.equal(result.current.user.did,nextUser.did);
      assert.equal(result.current.isLoading,false);assert.equal(timers.size,0);
      await act(async()=>pending.resolve());
      assert.equal(result.current.token,nextToken);assert.equal(result.current.user.did,nextUser.did);
      assert.equal(state.storage.get('lisa-jwt-token'),nextToken);
      assert.equal(JSON.parse(state.storage.get('lisa-auth-state')).user.did,nextUser.did);
    });
  });
}

for(const outcome of ['accepted','rejected']){
  test(`session verification cancels its timeout when ${outcome}`,async()=>{
    await withEstablishClock(async({timers})=>{
      seed();const pending=deferred();
      state.establish=async()=>{await pending.promise;if(outcome==='rejected')throw new Error('revoked session');};
      const {result}=renderHook(()=>useAuth(),{wrapper:AuthProvider});await flush();
      assert.equal(timers.size,1);
      await act(async()=>pending.resolve());
      assert.equal(result.current.isLoading,false);assert.equal(timers.size,0);
      assert.equal(result.current.isAuthenticated,outcome==='accepted');
    });
  });
}

test('restore exposes credentials only after the server accepts the session',async()=>{
  seed();const pending=deferred();state.establish=()=>pending.promise;
  const {result}=renderHook(()=>useAuth(),{wrapper:AuthProvider});await flush();
  assert.equal(result.current.token,null);assert.equal(result.current.isLoading,true);
  await act(async()=>pending.resolve());assert.equal(result.current.token,token);assert.equal(result.current.isAuthenticated,true);assert.equal(result.current.isLoading,false);
});
test('failed restore removes persisted credentials and leaves private queries signed out',async()=>{
  seed();state.establish=async()=>{throw new Error('revoked session')};
  const {result}=renderHook(()=>useAuth(),{wrapper:AuthProvider});await flush();
  assert.equal(result.current.token,null);assert.equal(result.current.isAuthenticated,false);assert.equal(result.current.isLoading,false);assert.equal(state.storage.size,0);
});
test('OTP cannot persist or expose a token when session establishment fails',async()=>{
  globalThis.fetch=async url=>Response.json(url.endsWith('/auth/initiate')?{sessionId:'otp-session',otpEncryptionTargetBundle:'target'}:{user,token});
  const {result}=renderHook(()=>useAuth(),{wrapper:AuthProvider});await flush();
  await act(async()=>result.current.startOtp(user.email));
  state.establish=async()=>{throw new Error('session rejected')};
  await act(async()=>assert.rejects(()=>result.current.verifyOtp('123456'),/session rejected/));
  assert.equal(result.current.token,null);assert.equal(result.current.isAuthenticated,false);assert.equal(state.storage.size,0);
});
test('a failed sign-in whose Turnkey login also failed leaves the device\'s other Turnkey session alone', async () => {
  state.turnkey.complete = async () => { throw new Error('turnkey rejected'); };
  globalThis.fetch = async url => Response.json(url.endsWith('/auth/initiate') ? { sessionId: 'otp-session', otpEncryptionTargetBundle: 'target' } : { user, token, turnkey: { verificationToken: 'vt', subOrgId: user.turnkeySubOrgId } });
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
  await act(async () => result.current.startOtp(user.email));
  state.establish = async () => { throw new Error('session rejected'); };
  await act(async () => assert.rejects(() => result.current.verifyOtp('123456'), /session rejected/));
  assert.ok(!turnkeyCalls.some(c => c[0] === 'clear'), 'another tab\'s session is not revoked');
});

test('a stored token found expired at restore clears the Turnkey session too', async () => {
  const expired = `header.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 60 }))}.signature`;
  state.storage.set('lisa-auth-state', JSON.stringify({ user, token: expired })); state.storage.set('lisa-jwt-token', expired);
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
  assert.equal(result.current.isAuthenticated, false);
  assert.ok(turnkeyCalls.some(c => c[0] === 'clear'));
});

test('a boop sign-in that fails after the Turnkey login leaves no Turnkey session behind', async () => {
  globalThis.fetch = async url => Response.json(url.endsWith('/auth/initiate') ? { sessionId: 'otp-session', otpEncryptionTargetBundle: 'target' } : { user, token, turnkey: { verificationToken: 'vt', subOrgId: user.turnkeySubOrgId } });
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
  await act(async () => result.current.startOtp(user.email));
  state.establish = async () => { throw new Error('session rejected'); };
  await act(async () => assert.rejects(() => result.current.verifyOtp('123456'), /session rejected/));
  assert.ok(turnkeyCalls.some(c => c[0] === 'login'));
  assert.ok(turnkeyCalls.some(c => c[0] === 'clear'), 'the Turnkey session is cleared');
});
test('logout drops credentials immediately and serializes the next login until its response settles',async()=>{
  seed();const pending=deferred();let logoutRequest;
  globalThis.fetch=async(url,options)=>{logoutRequest={url,options};return pending.promise;};
  const {result}=renderHook(()=>useAuth(),{wrapper:AuthProvider});await flush();
  let logout;await act(async()=>{logout=result.current.logout();await Promise.resolve();});
  assert.equal(result.current.token,null);assert.equal(result.current.isAuthenticated,false);assert.equal(result.current.isLoading,true);assert.equal(state.storage.size,0);
  assert.equal(logoutRequest.options.headers.Authorization,`Bearer ${token}`);
  await assert.rejects(()=>result.current.startOtp(user.email),/already in progress/);
  await act(async()=>{pending.resolve(new Response(null,{status:204}));await logout;});assert.equal(result.current.isLoading,false);
  globalThis.fetch=async()=>Response.json({sessionId:'new-otp',otpEncryptionTargetBundle:'target'});
  await act(async()=>result.current.startOtp(user.email));
});

test('the mounted provider expires a long session at its deadline and clears persisted credentials',async()=>{
  seed();
  const originalNow=Date.now, originalSet=globalThis.setTimeout, originalClear=globalThis.clearTimeout;
  let now=Date.now(),next=0;const timers=new Map();
  Date.now=()=>now;
  globalThis.setTimeout=(fn,delay,...args)=>{
    if(delay>100000){const id={expiryTimer:++next};timers.set(id,{fn,at:now+delay});return id;}
    return originalSet(fn,delay,...args);
  };
  globalThis.clearTimeout=id=>{if(!timers.delete(id))originalClear(id);};
  try {
    const {result,unmount}=renderHook(()=>useAuth(),{wrapper:AuthProvider});await flush();
    assert.equal(result.current.token,token);
    const fireNext=async()=>{const [id,timer]=timers.entries().next().value;timers.delete(id);now=timer.at;await act(async()=>timer.fn());};
    await fireNext();assert.equal(result.current.token,token);
    await fireNext();assert.equal(result.current.token,null);assert.equal(result.current.isAuthenticated,false);assert.equal(state.storage.size,0);
    unmount();
  } finally {Date.now=originalNow;globalThis.setTimeout=originalSet;globalThis.clearTimeout=originalClear;}
});

for (const platform of ['ios', 'android', 'web']) {
  test(`${platform} OTP sends the platform so the server selects the session lifetime`, async () => {
    state.platform = platform;
    let verifyBody;
    globalThis.fetch = async (url, options) => {
      if (url.endsWith('/auth/initiate')) return Response.json({sessionId:'otp-session',otpEncryptionTargetBundle:'target'});
      verifyBody = JSON.parse(options.body);
      return Response.json({user, token});
    };
    const {result} = renderHook(() => useAuth(), {wrapper:AuthProvider});
    await flush();
    await act(async () => result.current.startOtp(user.email));
    await act(async () => result.current.verifyOtp('123456'));
    assert.equal(verifyBody.platform, platform);
  });
}

test('a persistent mobile session restores without immediately expiring and clears on logout', async () => {
  state.platform = 'ios';
  const persistent = `header.${btoa(JSON.stringify({sessionType:'mobile_persistent',iat:Math.floor(Date.now()/1000) - 60,jti:'device'}))}.signature`;
  state.storage.set('lisa-auth-state', JSON.stringify({user,token:persistent}));
  const {result} = renderHook(() => useAuth(), {wrapper:AuthProvider});
  await flush();
  assert.equal(result.current.token, persistent);
  assert.equal(state.storage.get('lisa-jwt-token'), persistent);
  globalThis.fetch = async () => new Response(null, {status:204});
  await act(async () => result.current.logout());
  assert.equal(result.current.isAuthenticated, false);
  assert.equal(state.storage.size, 0);
});

test('a legacy phone session older than a year is cleared at restore', async () => {
  state.platform = 'ios';
  const old = `header.${btoa(JSON.stringify({sessionType:'mobile_persistent',iat:Math.floor(Date.now()/1000) - 366*86400,jti:'device'}))}.signature`;
  state.storage.set('lisa-auth-state', JSON.stringify({user,token:old})); state.storage.set('lisa-jwt-token', old);
  const {result} = renderHook(() => useAuth(), {wrapper:AuthProvider});
  await flush();
  assert.equal(result.current.isAuthenticated, false);
  assert.equal(state.storage.size, 0);
});

test('a phone re-establishes its session when the app returns to the foreground', async () => {
  state.platform = 'android'; seed();
  const calls = [];
  state.establish = async (_ref, args) => { calls.push(args); };
  const {result} = renderHook(() => useAuth(), {wrapper:AuthProvider});
  await flush();
  assert.equal(result.current.token, token);
  calls.length = 0;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(calls.length, 0);
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(calls, [{ authToken: token }]);
  // A failed refresh does not sign the phone out; the server decides on the next call.
  state.establish = async () => { throw new Error('offline'); };
  document.dispatchEvent(new Event('visibilitychange'));
  await flush();
  assert.equal(result.current.token, token);
  delete document.visibilityState;
});

test('a phone signed out while the app was away signs out here when it returns', async () => {
  state.platform = 'ios'; seed();
  const {result} = renderHook(() => useAuth(), {wrapper:AuthProvider});
  await flush();
  assert.equal(result.current.token, token);
  state.establish = async () => { throw new ConvexError({kind:'auth',code:'INVALID_TOKEN',message:'Invalid or expired token'}); };
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  try {
    document.dispatchEvent(new Event('visibilitychange'));
    await flush(); await flush();
    assert.equal(result.current.token, null);
    assert.equal(result.current.isAuthenticated, false);
    assert.equal(state.storage.size, 0);
    assert.ok(turnkeyCalls.some(c => c[0] === 'clear'));
  } finally { delete document.visibilityState; }
});

test('a refusal that arrives after the session changed leaves the new one alone', async () => {
  state.platform = 'ios'; seed();
  const {result} = renderHook(() => useAuth(), {wrapper:AuthProvider});
  await flush();
  assert.equal(result.current.token, token);
  const pending = deferred();
  state.establish = () => pending.promise;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  try {
    document.dispatchEvent(new Event('visibilitychange'));
    globalThis.fetch = async () => new Response(null, {status:204});
    await act(async () => result.current.logout());
    // Someone else signs in on this phone before the slow answer lands.
    seed();
    const clearsBefore = turnkeyCalls.filter(c => c[0] === 'clear').length;
    pending.resolve(Promise.reject(new ConvexError({kind:'auth',code:'INVALID_TOKEN',message:'Invalid or expired token'})));
    await flush(); await flush();
    assert.equal(state.storage.size, 2, 'The next account stays stored');
    assert.equal(turnkeyCalls.filter(c => c[0] === 'clear').length, clearsBefore, 'and keeps its Turnkey session');
  } finally { delete document.visibilityState; }
});

test('a web session does not re-establish on foreground', async () => {
  seed();
  const calls = [];
  state.establish = async (_ref, args) => { calls.push(args); };
  renderHook(() => useAuth(), {wrapper:AuthProvider});
  await flush();
  calls.length = 0;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(calls.length, 0);
});

test('mobile restore keeps credentials on connection failure and retries before exposing them', async () => {
  state.platform = 'android'; seed();
  state.establish = async () => { throw new Error('Connection lost'); };
  const originalSet = globalThis.setTimeout;
  let retry;
  globalThis.setTimeout = (fn, delay, ...args) => {
    if (delay === 5000) { retry = fn; return 123; }
    return originalSet(fn, delay, ...args);
  };
  try {
    const {result} = renderHook(() => useAuth(), {wrapper:AuthProvider});
    await flush();
    assert.equal(state.storage.size, 2);
    assert.equal(result.current.token, null);
    assert.equal(result.current.isLoading, true);
    assert.equal(typeof retry, 'function');
    state.establish = async () => {};
    await act(async () => retry());
    assert.equal(result.current.token, token);
    assert.equal(result.current.isLoading, false);
  } finally { globalThis.setTimeout = originalSet; }
});

test('mobile restore clears a definitively rejected session', async () => {
  state.platform = 'ios'; seed();
  state.establish = async () => { throw new ConvexError({kind:'auth',code:'INVALID_TOKEN',message:'Revoked'}); };
  const {result} = renderHook(() => useAuth(), {wrapper:AuthProvider});
  await flush();
  assert.equal(result.current.token, null);
  assert.equal(result.current.isLoading, false);
  assert.equal(state.storage.size, 0);
});

// #286: the server refuses every call from an account without a DID, so a new
// account's OTP sign-up finishes only once its author DID exists (minted
// through the Turnkey session). A restore, or an account with a DID, mints
// nothing in useAuth; useAuthorDid moves it later. (#236: only a DID the
// server took is adopted.)
test('OTP sign-up of a new account adopts its author DID before finishing', async () => {
  const fresh = { ...user, did: null };
  state.ensureAuthorDid = async () => ({ status: 'adopted', did: 'did:webvh:NEW:boop.ad:user-owner' });
  globalThis.fetch = async url => url.endsWith('/auth/initiate')
    ? Response.json({ sessionId: 'otp-session', otpEncryptionTargetBundle: 'target' })
    : Response.json({ user: fresh, token, turnkey: { verificationToken: 'vt', subOrgId: user.turnkeySubOrgId } });
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
  await act(async () => result.current.startOtp(user.email));
  await act(async () => result.current.verifyOtp('123456'));
  assert.equal(result.current.user?.did, 'did:webvh:NEW:boop.ad:user-owner');
  assert.equal(JSON.parse(state.storage.get('lisa-auth-state')).user.did, 'did:webvh:NEW:boop.ad:user-owner');
});

test('OTP sign-up of a new account fails, signed out, when its author DID can\'t be made', async () => {
  const fresh = { ...user, did: null };
  state.ensureAuthorDid = async () => ({ status: 'not-ready' });
  globalThis.fetch = async url => url.endsWith('/auth/initiate')
    ? Response.json({ sessionId: 'otp-session', otpEncryptionTargetBundle: 'target' })
    : Response.json({ user: fresh, token, turnkey: { verificationToken: 'vt', subOrgId: user.turnkeySubOrgId } });
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
  await act(async () => result.current.startOtp(user.email));
  await act(async () => assert.rejects(() => result.current.verifyOtp('123456'), /couldn't finish setting up/));
  assert.equal(result.current.isAuthenticated, false);
  assert.equal(state.storage.size, 0);
  assert.ok(turnkeyCalls.some(c => c[0] === 'clear'), 'its Turnkey session is cleared too');
});

test('a stored legacy DID the server holds (did:key) is kept at restore, from the server', async () => {
  const legacy = { ...user, did: 'did:temp:owner' };
  state.storage.set('lisa-auth-state', JSON.stringify({ user: legacy, token })); state.storage.set('lisa-jwt-token', token);
  state.query = async () => ({ did: 'did:key:z6MkLegacy' });
  globalThis.fetch = async () => new Response(null, { status: 204 });
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush(); await flush();
  assert.equal(result.current.isAuthenticated, true);
  assert.equal(result.current.user.did, 'did:key:z6MkLegacy');
  assert.equal(JSON.parse(state.storage.get('lisa-auth-state')).user.did, 'did:key:z6MkLegacy');
});

test('native: a transient failure asking the server for the DID keeps the session', async () => {
  state.platform = 'ios';
  const legacy = { ...user, did: 'did:temp:owner' };
  state.storage.set('lisa-auth-state', JSON.stringify({ user: legacy, token })); state.storage.set('lisa-jwt-token', token);
  state.query = async () => { throw new state.TimeoutError('Session verification timed out'); };
  globalThis.fetch = async () => new Response(null, { status: 204 });
  renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush(); await flush();
  assert.ok(state.storage.has('lisa-auth-state'), 'not signed out');
  assert.ok(!turnkeyCalls.some(c => c[0] === 'clear'));
});

test('native: a server error from the DID lookup is an answer, not something to retry forever', async () => {
  state.platform = 'ios';
  const legacy = { ...user, did: 'did:temp:owner' };
  state.storage.set('lisa-auth-state', JSON.stringify({ user: legacy, token })); state.storage.set('lisa-jwt-token', token);
  state.query = async () => { throw new Error('[CONVEX Q(auth:getUserByTurnkeyId)] Server Error'); };
  globalThis.fetch = async () => new Response(null, { status: 204 });
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush(); await flush();
  assert.equal(result.current.isLoading, false);
  assert.equal(state.storage.size, 0);
});

test('OTP sign-in on a legacy did:key needs no author DID first', async () => {
  state.ensureAuthorDid = async () => { throw new Error('must not be called'); };
  globalThis.fetch = async url => url.endsWith('/auth/initiate')
    ? Response.json({ sessionId: 'otp-session', otpEncryptionTargetBundle: 'target' })
    : Response.json({ user: { ...user, did: 'did:key:z6MkLegacy' }, token });
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
  await act(async () => result.current.startOtp(user.email));
  await act(async () => result.current.verifyOtp('123456'));
  assert.equal(result.current.user.did, 'did:key:z6MkLegacy');
});

test('a stored session for an account without a DID is dropped, and the server session revoked', async () => {
  const stale = { ...user, did: 'did:temp:owner' };
  state.storage.set('lisa-auth-state', JSON.stringify({ user: stale, token })); state.storage.set('lisa-jwt-token', token);
  const calls = [];
  globalThis.fetch = async (url) => { calls.push(url.split('/').slice(3).join('/')); return new Response(null, { status: 204 }); };
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush(); await flush();
  assert.equal(result.current.isAuthenticated, false);
  assert.equal(state.storage.size, 0);
  assert.ok(calls.includes('auth/logout'));
});

test('a failed sign-up revokes the session /auth/verify issued', async () => {
  state.ensureAuthorDid = async () => ({ status: 'not-ready' });
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(url.split('/').slice(3).join('/'));
    return url.endsWith('/auth/initiate')
      ? Response.json({ sessionId: 'otp-session', otpEncryptionTargetBundle: 'target' })
      : url.endsWith('/auth/verify') ? Response.json({ user: { ...user, did: null }, token, turnkey: { verificationToken: 'vt', subOrgId: user.turnkeySubOrgId } })
      : new Response(null, { status: 204 });
  };
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
  await act(async () => result.current.startOtp(user.email));
  await act(async () => assert.rejects(() => result.current.verifyOtp('123456')));
  await flush();
  assert.ok(calls.includes('auth/logout'));
});

for (const flow of ['restore', 'OTP']) {
  test(`${flow}: an account that has a DID mints nothing in useAuth; a move comes only from useAuthorDid`, async () => {
    const calls = [];
    globalThis.fetch = async (url) => {
      calls.push(url.split('/').slice(3).join('/'));
      if (url.endsWith('/auth/initiate')) return Response.json({ sessionId: 'otp-session', otpEncryptionTargetBundle: 'target' });
      if (url.endsWith('/auth/verify')) return Response.json({ user, token });
      return Response.json({ ok: true });
    };
    if (flow === 'restore') seed();
    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
    if (flow === 'OTP') { await act(async () => result.current.startOtp(user.email)); await act(async () => result.current.verifyOtp('123456')); }
    await flush();
    assert.ok(!calls.some(c => /updateDID|did\/log|remintDid/.test(c)));
    assert.ok(!turnkeyCalls.some(c => c[0] === 'ensureAuthorDid'));
    assert.equal(result.current.user?.did, user.did);
    const last = state.authorDid.at(-1);
    await act(async () => last.onAdopted('did:webvh:NEW:boop.ad:user-owner'));
    assert.equal(result.current.user?.did, 'did:webvh:NEW:boop.ad:user-owner');
  });
}

// #286: the code is encrypted on this device with its own Turnkey session key,
// and only this device redeems the verification token for a Turnkey session.
test('OTP verification sends only the encrypted bundle and completes the Turnkey login on this device', async () => {
  let verifyBody;
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/auth/initiate')) return Response.json({ sessionId: 'otp-session', otpEncryptionTargetBundle: 'enclave-target' });
    verifyBody = JSON.parse(options.body);
    return Response.json({ user, token, turnkey: { verificationToken: 'vt', subOrgId: user.turnkeySubOrgId } });
  };
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
  await act(async () => result.current.startOtp(user.email));
  await act(async () => result.current.verifyOtp('123456'));
  assert.equal(verifyBody.encryptedOtpBundle, 'sealed:enclave-target');
  assert.ok(!('code' in verifyBody), 'the plaintext code never leaves the device');
  assert.deepEqual(verifyBody.clientCapabilities, ['did-capability-relationships'], 'the build reports that it parses the tolerated DID shape (plans/002 D13)');
  assert.ok(!JSON.stringify(verifyBody).includes('123456'));
  assert.deepEqual(turnkeyCalls.find(c => c[0] === 'encrypt'), ['encrypt', '123456', 'enclave-target']);
  assert.deepEqual(turnkeyCalls.find(c => c[0] === 'login')[1], { verificationToken: 'vt', subOrgId: user.turnkeySubOrgId, publicKey: 'session-pub' });
  assert.ok(turnkeyCalls.some(c => c[0] === 'refresh' && c[1] === user.turnkeySubOrgId), 'silent refresh starts for the signed-in author');
  assert.equal(result.current.isAuthenticated, true);
});

test('a failed Turnkey login does not block sign-in and discards the unused session key', async () => {
  state.turnkey.complete = async () => { throw new Error('turnkey down'); };
  globalThis.fetch = async url => url.endsWith('/auth/initiate')
    ? Response.json({ sessionId: 'otp-session', otpEncryptionTargetBundle: 'target' })
    : Response.json({ user, token, turnkey: { verificationToken: 'vt', subOrgId: user.turnkeySubOrgId } });
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
  await act(async () => result.current.startOtp(user.email));
  await act(async () => result.current.verifyOtp('123456'));
  assert.equal(result.current.isAuthenticated, true);
  assert.deepEqual(turnkeyCalls.filter(c => c[0] === 'discard'), [['discard', 'session-pub']]);
});

test('a rejected code discards the session key it was bound to', async () => {
  globalThis.fetch = async url => url.endsWith('/auth/initiate')
    ? Response.json({ sessionId: 'otp-session', otpEncryptionTargetBundle: 'target' })
    : Response.json({ error: "That code didn't work." }, { status: 400 });
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
  await act(async () => result.current.startOtp(user.email));
  await act(async () => assert.rejects(() => result.current.verifyOtp('000000'), /didn't work/));
  assert.deepEqual(turnkeyCalls.filter(c => c[0] === 'discard'), [['discard', 'session-pub']]);
  assert.ok(!turnkeyCalls.some(c => c[0] === 'login'));
});

test('a Turnkey login that times out keeps its session key: the login may still land', async () => {
  state.turnkey.complete = async () => { throw new state.TimeoutError('Turnkey login timed out'); };
  globalThis.fetch = async url => url.endsWith('/auth/initiate')
    ? Response.json({ sessionId: 'otp-session', otpEncryptionTargetBundle: 'target' })
    : Response.json({ user, token, turnkey: { verificationToken: 'vt', subOrgId: user.turnkeySubOrgId } });
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
  await act(async () => result.current.startOtp(user.email));
  await act(async () => result.current.verifyOtp('123456'));
  assert.equal(result.current.isAuthenticated, true);
  assert.deepEqual(turnkeyCalls.filter(c => c[0] === 'discard'), []);
});

test('logout clears boop first and Turnkey even when the logout endpoint fails', async () => {
  seed();
  globalThis.fetch = async () => { throw new Error('offline'); };
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
  await act(async () => result.current.logout());
  assert.equal(state.storage.size, 0);
  assert.ok(turnkeyCalls.some(c => c[0] === 'clear'));
});

test('logout clears the Turnkey session', async () => {
  seed();
  globalThis.fetch = async () => new Response(null, { status: 204 });
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush();
  await act(async () => result.current.logout());
  assert.ok(turnkeyCalls.some(c => c[0] === 'clear'));
  assert.ok(turnkeyCalls.some(c => c[0] === 'clearAuthor'), 'the author signer is forgotten');
});

// plans/002 D13 (#286 P2b): a restored session never passes /auth/verify, so it
// reports its capabilities itself. The report can't affect the session.
for (const outcome of ['accepted', 'refused']) {
  test(`a restored session reports its capabilities, and stays signed in when the report is ${outcome}`, async () => {
    seed(); state.platform = 'ios';
    const mutations = [];
    state.establish = async (_ref, args) => {
      mutations.push(args);
      if ('clientCapabilities' in args && outcome === 'refused') throw new Error('Could not find public function for clientCapabilities:report');
    };
    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider }); await flush(); await flush();
    assert.deepEqual(mutations, [
      { authToken: token },
      { authToken: token, clientCapabilities: ['did-capability-relationships'], platform: 'ios' },
    ]);
    assert.equal(result.current.isAuthenticated, true);
    assert.equal(result.current.token, token);
    assert.equal(state.storage.get('lisa-jwt-token'), token);
  });
}
