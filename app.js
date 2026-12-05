(() => {
'use strict';
const TIERS = window.TCCC_TIERS;
const LOCATION_DATA = window.TCCC_INSTALLATION_DATA || {catalogVersion:'unknown',commands:[],installations:[]};
const ANALYTICS_SCHEMA_VERSION = 'TCCC_ANALYTICS_3.0';
const APP_VERSION = window.TCCC_BUILD?.versionName;
if(!APP_VERSION) throw new Error('Missing TCCC build version. Ensure version.js loads before app.js.');
const DB_KEY = 'TCCC_SUITE_DB';
const LEGACY_DB_KEYS = ['TCCC_SUITE_V215_DB'];
const TRASH_OUTBOX_PREFIX = 'RAPS_CLASS_TRASH_OUTBOX:';
const LOCAL_COPY_EXCLUSION_PREFIX = 'RAPS_CLASS_LOCAL_EXCLUDED:';
const ROSTER_WITHDRAWAL_PREFIX = 'RAPS_ROSTER_WITHDRAWALS_V1:';
const $ = id => document.getElementById(id);
const deep = x => JSON.parse(JSON.stringify(x));
const now = () => Date.now();
const monoNow = () => (typeof performance !== 'undefined' && Number.isFinite(performance.now?.())) ? performance.now() : null;
const uuid = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);

  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const h = [...bytes].map(b => b.toString(16).padStart(2, '0'));

  return `${h.slice(0,4).join('')}-${h.slice(4,6).join('')}-${h.slice(6,8).join('')}-${h.slice(8,10).join('')}-${h.slice(10,16).join('')}`;
};
const RUNTIME_ID = `runtime-${uuid()}`;
const esc = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const safe = s => String(s||'record').replace(/[^a-z0-9_-]+/gi,'_');
const fmt = ms => { const s=Math.max(0,Math.floor((ms||0)/1000)); return `${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`; };
const wall = ms => ms ? new Date(ms).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'}) : '—';
const iso = ms => ms ? new Date(ms).toISOString() : '';
let db = null;
let currentClassId=null, currentStudentId=null, currentAttemptNo=1;
let observationUndo=null, observationMessage=null;
let rosterFilter='all', rosterSearchTerm='';
let managementFilters={majcom:'',installationId:'',tierId:'',courseType:''};
let homeArea='evaluate';
let tick=null;
const SYNC_LOCAL='LOCAL';
const SYNC_PENDING='PENDING';
const SYNCED='SYNCED';
const LEGACY_FAILURE_MODE_MAP={
  'omitted':'omitted','incorrect-technique':'incorrect','incorrect':'incorrect',
  'delayed':'delayed-sequence','wrong-sequence':'delayed-sequence','timing':'delayed-sequence','delayed-sequence':'delayed-sequence',
  'incomplete':'incomplete','unsafe':'unsafe-other','other':'unsafe-other','unsafe-other':'unsafe-other','unclassified':'unclassified'
};
const LEGACY_CONTRIBUTOR_MAP={
  'knowledge':'knowledge',
  'cue-recognition':'recognition-judgment','judgment':'recognition-judgment','recognition-judgment':'recognition-judgment',
  'psychomotor':'skill-execution','skill-execution':'skill-execution',
  'prioritization':'prioritization-teamwork','communication':'prioritization-teamwork','prioritization-teamwork':'prioritization-teamwork',
  'equipment':'environment-system','stress':'environment-system','scenario':'environment-system','training':'environment-system','evaluator':'environment-system','other':'environment-system','environment-system':'environment-system'
};
const FAILURE_MODE_LABELS={
  'omitted':'Omitted','incorrect':'Incorrect','delayed-sequence':'Delayed / Wrong Sequence','incomplete':'Incomplete','unsafe-other':'Unsafe / Other','unclassified':'Unclassified / review later'
};
const CONTRIBUTOR_LABELS={
  'knowledge':'Knowledge','recognition-judgment':'Recognition / Judgment','skill-execution':'Skill / Execution','prioritization-teamwork':'Prioritization / Teamwork','environment-system':'Environment / System'
};

function ensureSyncMeta(rec,createdFallback=now(),deviceFallback=''){
  if(!rec||typeof rec!=='object')return rec;
  rec.createdAt=rec.createdAt||createdFallback||now();
  rec.modifiedAt=rec.modifiedAt||rec.createdAt;
  rec.deviceId=rec.deviceId||deviceFallback||'';
  rec.lastModifiedDeviceId=rec.lastModifiedDeviceId||rec.deviceId||deviceFallback||'';
  rec.syncStatus=rec.syncStatus||SYNC_LOCAL;
  return rec;
}
function migrateFailureDetail(d){
  if(!d||typeof d!=='object')return d;
  const oldMode=d.mode||'';const oldContributor=d.contributor||'';
  const mode=LEGACY_FAILURE_MODE_MAP[oldMode]||oldMode||'unclassified';
  const contributor=LEGACY_CONTRIBUTOR_MAP[oldContributor]||oldContributor||'';
  if(oldMode&&oldMode!==mode&&!d.legacyMode)d.legacyMode=oldMode;
  if(oldContributor&&oldContributor!==contributor&&!d.legacyContributor)d.legacyContributor=oldContributor;
  d.mode=mode;d.modeLabel=FAILURE_MODE_LABELS[mode]||d.modeLabel||mode;
  d.contributor=contributor;d.contributorLabel=CONTRIBUTOR_LABELS[contributor]||d.contributorLabel||'';
  if(!d.comment&&d.contributingFactor)d.comment=d.contributingFactor;
  return d;
}
function normalizeDb(x){
  if(!x||!Array.isArray(x.classes)) return null;
  x.schemaVersion=5;
  x.deviceId=x.deviceId||`device-${uuid()}`;
  x.createdAt=x.createdAt||now();x.modifiedAt=x.modifiedAt||x.createdAt;x.syncStatus=x.syncStatus||SYNC_LOCAL;
  x.classes.forEach(c=>{
    ensureSyncMeta(c,c.createdAt||now(),x.deviceId);c.deviceId=c.deviceId||x.deviceId;c.lastModifiedDeviceId=c.lastModifiedDeviceId||c.deviceId;c.appVersion=c.appVersion||APP_VERSION;
    c.deletedAt=c.deletedAt||null;
    c.restoredAt=c.restoredAt||null;
    c.cloudSync=c.cloudSync||{enabled:false,status:'local',error:'',createdBy:'',lastSyncedAt:0,localModifiedAt:0,remoteModifiedAt:0};
    c.closedAt=c.closedAt||null;
    c.closedBy=c.closedBy||'';
    c.courseType=c.courseType||'initial';
    c.siteCode=c.siteCode||'';
    c.evaluatorId=c.evaluatorId||'';
    c.scenarioDifficulty=c.scenarioDifficulty||'standard';
    c.scenarioProfile=c.scenarioProfile||'';
    c.curriculumId=c.curriculumId||`TCCC-TIER${c.tierId||''}`;
    c.contentVersion=c.contentVersion||`${c.tierSnapshot?.source||TIERS[c.tierId]?.source||''} | app ${c.appVersion||APP_VERSION}`;
    if(c.tierSnapshot){
      if(Array.isArray(c.tierSnapshot.ratings))c.tierSnapshot.ratings=c.tierSnapshot.ratings.filter(r=>r?.key!=='no');
      if(typeof c.tierSnapshot.instructions==='string')c.tierSnapshot.instructions=c.tierSnapshot.instructions.replace(/PASS \/ FAIL \/ NT \/ N\/O/g,'PASS / FAIL / NT').replace(/N\/O remains unresolved until adjudicated\. ?/g,'Blank criteria remain unresolved until graded. ');
      if(typeof c.tierSnapshot.passRule==='string')c.tierSnapshot.passRule=c.tierSnapshot.passRule.replace('_no_unresolved_no','');
    }
    ensureLocationFields(c);
    (c.students||[]).forEach(st=>{
      ensureSyncMeta(st,st.createdAt||c.createdAt||now(),c.deviceId||x.deviceId);st.deviceId=st.deviceId||c.deviceId||x.deviceId;st.lastModifiedDeviceId=st.lastModifiedDeviceId||st.deviceId;st.classId=st.classId||c.id;st.appVersion=st.appVersion||c.appVersion||APP_VERSION;st.contentVersion=st.contentVersion||c.contentVersion||'';
      st.attempts=st.attempts||{};
      Object.values(st.attempts).filter(Boolean).forEach(a=>{
        ensureSyncMeta(a,a.startedAt||st.createdAt||now(),st.deviceId||c.deviceId||x.deviceId);a.deviceId=a.deviceId||st.deviceId||c.deviceId||x.deviceId;a.lastModifiedDeviceId=a.lastModifiedDeviceId||a.deviceId;a.classId=a.classId||c.id;a.participantId=a.participantId||st.id;a.appVersion=a.appVersion||st.appVersion||c.appVersion||APP_VERSION;a.contentVersion=a.contentVersion||st.contentVersion||c.contentVersion||'';
        a.id=a.id||uuid();
        a.ntReasons=a.ntReasons||{};
        a.failureDetails=a.failureDetails||{};
        a.observations=a.observations||{};
        a.methods=a.methods||{};
        a.stamps=a.stamps||{};
        a.notes=a.notes||{};
        a.noteOpen=a.noteOpen||{};
        a.observeMode=a.observeMode!==undefined?a.observeMode:(a.fieldMode!==undefined?a.fieldMode:true);
        a.fieldMode=a.observeMode; // compatibility with v2.x backups
        a.remediation=a.remediation||null;
        a.cloudEvaluatorUserId=a.cloudEvaluatorUserId||'';
        a.startedByUserId=a.startedByUserId||a.cloudEvaluatorUserId||'';
        a.startedByDeviceId=a.startedByDeviceId||a.deviceId||'';
        a.timerForced=a.timerForced||{};
        a.legacyRatings=a.legacyRatings||{};
        Object.entries(a.ratings||{}).forEach(([itemId,rating])=>{
          if(rating==='no'){
            a.legacyRatings[itemId]={rating:'no',method:a.methods?.[itemId]||'',stamp:a.stamps?.[itemId]||null,migratedAt:now(),migratedBy:APP_VERSION};
            delete a.ratings[itemId];
          }
        });
        Object.values(a.failureDetails).forEach(migrateFailureDetail);
        Object.values(a.timers||{}).forEach(store=>(store.instances||[]).forEach(xi=>{
          if(xi.finalDurationMs===undefined)xi.finalDurationMs=null;
          if(xi.runtimeId===undefined)xi.runtimeId=null;
          if(xi.wallStartMono===undefined)xi.wallStartMono=null;
          if(xi.activeStartedMono===undefined)xi.activeStartedMono=null;
          if(xi.pauseStartedMono===undefined)xi.pauseStartedMono=null;
        }));
      });
    });
    if(c.closedAt)c.status='closed';
    else if(!c.status||c.status==='active') c.status=(c.students||[]).some(st=>Object.values(st.attempts||{}).some(a=>a?.startedAt))?'active':'draft';
  });
  return x;
}
// ---------- Device storage ----------
// IndexedDB is the durable store: every save also writes each class as its own
// record there. localStorage stays the fast, synchronous startup cache. When the
// cache is full, closed or fully synchronized classes are kept in IndexedDB only
// (a small stub stays in the cache); anything with unsynced work always stays in
// both. Startup opens from the cache and restores IndexedDB-only classes moments
// later, or the whole database if the cache was cleared.
const IDB_NAME='raps-local-v1',IDB_CLASSES='classes',IDB_META='meta';
const idbPendingHydration=new Set();
let idbHandle=null,idbWriteChain=Promise.resolve(),idbUnavailable=false;
// Durable writes wait for startup restore: an early save must never mistake an
// empty or partial startup database for deletions and erase the durable copy.
let idbHydrationGate=Promise.resolve(),idbQueued=null;
function idbOpen(){
  if(idbUnavailable||typeof indexedDB==='undefined')return Promise.resolve(null);
  return idbHandle||=new Promise(resolve=>{
    let req;
    try{req=indexedDB.open(IDB_NAME,1);}catch{idbUnavailable=true;resolve(null);return;}
    req.onupgradeneeded=()=>{const d=req.result;if(!d.objectStoreNames.contains(IDB_CLASSES))d.createObjectStore(IDB_CLASSES,{keyPath:'id'});if(!d.objectStoreNames.contains(IDB_META))d.createObjectStore(IDB_META);};
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>{idbUnavailable=true;resolve(null);};
    req.onblocked=()=>resolve(null);
  });
}
function idbDone(tx){return new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve(true);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('IndexedDB write aborted'));});}
// Mirror the whole database: upsert present classes, remove classes that are
// gone, but never remove a class that is still waiting to be restored.
function idbMirror(snapshot){
  // Coalesce bursts of saves (each grading tap) into one write of the latest state.
  const pending=idbQueued!==null;
  idbQueued=JSON.parse(JSON.stringify(snapshot));
  if(pending)return idbWriteChain;
  idbWriteChain=idbWriteChain.catch(()=>{}).then(()=>idbHydrationGate).then(async()=>{
    const copy=idbQueued;idbQueued=null;
    const d=await idbOpen();if(!d)return false;
    const tx=d.transaction([IDB_CLASSES,IDB_META],'readwrite'),classes=tx.objectStore(IDB_CLASSES);
    const present=new Set((copy.classes||[]).map(c=>c.id));
    const keys=await new Promise((resolve,reject)=>{const r=classes.getAllKeys();r.onsuccess=()=>resolve(r.result||[]);r.onerror=()=>reject(r.error);});
    for(const key of keys)if(!present.has(key)&&!idbPendingHydration.has(key))classes.delete(key);
    for(const c of copy.classes||[])classes.put(c);
    const meta={...copy};delete meta.classes;tx.objectStore(IDB_META).put(meta,'db');
    await idbDone(tx);
    window.rapsDeviceStorage={...(window.rapsDeviceStorage||{}),durableAt:now(),error:''};
    return true;
  }).catch(error=>{
    console.warn('IndexedDB mirror failed',error);
    window.rapsDeviceStorage={...(window.rapsDeviceStorage||{}),error:'Durable device storage did not save the latest change.'};
    return false;
  });
  return idbWriteChain;
}
function classArchivableFromCache(c){
  if(!c||idbPendingHydration.has(c.id))return false;
  if(readRosterWithdrawals(c.id).length||readTrashOutbox(c.id))return false;
  for(const s of c.students||[])for(const a of Object.values(s.attempts||{})){
    if(!a||a.cloudShellOnly)continue;
    if(a.startedAt&&!a.finalizedAt&&!a.voidedAt)return false;
    if(a.pendingServerClaim||a.pendingServerFinalization||a.syncConflict)return false;
    if(!isClassClosed(c)&&String(a.cloudGrading?.status||'synced')!=='synced')return false;
  }
  if(isClassClosed(c))return true;
  return c.cloudSync?.enabled===true&&c.cloudSync?.status==='synced'&&c.cloudRosterSync?.status==='synced';
}
function compactCacheSnapshot(snapshot){
  const stub=c=>({id:c.id,archivedToDevice:true,name:c.name||'',closedAt:c.closedAt||null,modifiedAt:c.modifiedAt||0});
  const classes=(snapshot.classes||[]).map(c=>classArchivableFromCache(c)?stub(c):c);
  for(const id of idbPendingHydration)if(!classes.some(c=>c.id===id))classes.push({id,archivedToDevice:true});
  return {...snapshot,classes};
}
// The single write path for the class database.
function writeDbSnapshot(snapshot=db){
  void idbMirror(snapshot);
  const withPending=idbPendingHydration.size?{...snapshot,classes:[...(snapshot.classes||[]),...[...idbPendingHydration].filter(id=>!(snapshot.classes||[]).some(c=>c.id===id)).map(id=>({id,archivedToDevice:true}))]}:snapshot;
  try{localStorage.setItem(DB_KEY,JSON.stringify(withPending));window.rapsDeviceStorage={...(window.rapsDeviceStorage||{}),compacted:false};return;}
  catch(error){
    try{localStorage.setItem(DB_KEY,JSON.stringify(compactCacheSnapshot(snapshot)));window.rapsDeviceStorage={...(window.rapsDeviceStorage||{}),compacted:true};return;}
    catch{throw error;}
  }
}
async function hydrateFromIndexedDb(){
  const d=await idbOpen();if(!d)return 0;
  const tx=d.transaction([IDB_CLASSES,IDB_META],'readonly');
  const get=(store,key)=>new Promise((resolve,reject)=>{const r=key===undefined?tx.objectStore(store).getAll():tx.objectStore(store).get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  const [stored,meta]=await Promise.all([get(IDB_CLASSES),get(IDB_META,'db')]);
  let restored=0;
  // Cache cleared (or evicted) but durable copy present: adopt it, including the device identity.
  if(!(db.classes||[]).length&&!idbPendingHydration.size&&Array.isArray(stored)&&stored.length){
    const recovered=normalizeDb({...(meta||{}),classes:stored});
    if(recovered){db=recovered;restored=stored.length;}
  }else{
    for(const c of stored||[]){
      if(!idbPendingHydration.has(c.id))continue;
      if(!db.classes.some(x=>x.id===c.id)){const n=normalizeDb({schemaVersion:5,deviceId:db.deviceId,classes:[c]})?.classes?.[0];if(n){db.classes.push(n);restored++;}}
      idbPendingHydration.delete(c.id);
    }
  }
  if(restored){try{writeDbSnapshot(db);}catch{}renderHome();if(currentClassId&&!$('classView')?.classList.contains('hidden'))renderClass();}
  return restored;
}
function loadDb(){
  for(const key of [DB_KEY,...LEGACY_DB_KEYS]){
    try{
      const raw=JSON.parse(localStorage.getItem(key));
      if(raw&&Array.isArray(raw.classes)){
        for(const c of raw.classes)if(c?.archivedToDevice)idbPendingHydration.add(c.id);
        raw.classes=raw.classes.filter(c=>c&&!c.archivedToDevice);
      }
      const x=normalizeDb(raw);
      if(x){ if(key!==DB_KEY)writeDbSnapshot(x); return x; }
    }catch{}
  }
  const ts=now();return {schemaVersion:5,appVersion:APP_VERSION,deviceId:`device-${uuid()}`,createdAt:ts,modifiedAt:ts,syncStatus:SYNC_LOCAL,classes:[]};
}
db = loadDb();
window.rapsDeviceStorageReady=idbHydrationGate=hydrateFromIndexedDb().catch(error=>{console.warn('IndexedDB restore failed',error);return 0;});

function sameTrashAction(a,b){return !!a&&!!b&&a.kind===b.kind&&Number(a.requestedAt)===Number(b.requestedAt);}
function readTrashOutbox(classId){
  try{
    const entry=JSON.parse(localStorage.getItem(TRASH_OUTBOX_PREFIX+classId));
    const a=entry?.action;
    if(entry?.classId!==classId||!['delete','restore'].includes(a?.kind)||!Number.isFinite(Number(a.requestedAt))||Number(a.requestedAt)<=0)return null;
    return entry;
  }catch{return null;}
}
function ownsTrashAction(classId){
  const entry=readTrashOutbox(classId),userId=currentCloudUserId();
  return !entry||!!userId&&entry.userId===userId;
}
function rememberTrashAction(classId,action,options={}){
  const userId=currentCloudUserId();
  if(!userId||!hasEnterpriseAccess())throw new Error('Sign in as an Enterprise Administrator before queuing a class deletion or restoration.');
  const c=db.classes.find(x=>x.id===classId);
  if(!canAccessClass(action?.kind==='restore'?'restoreClass':'deleteClass',c))throw new Error('Your account does not have permission to change this class lifecycle.');
  const token={kind:action?.kind,requestedAt:Number(action?.requestedAt),expectedDeletedAt:Number(action?.expectedDeletedAt||0),expectedRestoredAt:Number(action?.expectedRestoredAt||0)};
  if(!classId||!['delete','restore'].includes(token.kind)||!Number.isFinite(token.requestedAt)||token.requestedAt<=0||![token.expectedDeletedAt,token.expectedRestoredAt].every(n=>Number.isFinite(n)&&n>=0))throw new Error('The class change does not have a valid lifecycle token.');
  const previous=readTrashOutbox(classId);
  if(previous&&previous.userId!==userId&&options.explicit!==true)throw new Error('This queued class change belongs to another account. Sign in with that account to synchronize it.');
  if(previous?.userId===userId&&Number(previous.action.requestedAt)>token.requestedAt)throw new Error('A newer class change is already queued on this device.');
  // A separate key survives whole-database writes from another open tab.
  // Store identifiers and the lifecycle token only; no roster or grades.
  localStorage.setItem(TRASH_OUTBOX_PREFIX+classId,JSON.stringify({classId,userId,action:token}));
  return token;
}
function applyTrashAction(c,action){
  c.deletedAt=action.kind==='delete'?Number(action.requestedAt):null;
  c.restoredAt=action.kind==='restore'?Number(action.requestedAt):(Number(action.expectedRestoredAt)||null);
  c.modifiedAt=Math.max(Number(c.modifiedAt||0),Number(action.requestedAt));
  c.cloudSync={...(c.cloudSync||{}),enabled:true,status:navigator.onLine?'pending':'offline',error:'',trashAction:{...action}};
}
function queueTrashAction(c,kind){
  const userId=currentCloudUserId();
  if(!userId){alert('Sign in as an Enterprise Administrator before deleting or restoring a class.');return false;}
  if(!requireClassAccess(kind==='restore'?'restoreClass':'deleteClass',c))return false;
  const previous=readTrashOutbox(c.id);
  const action={kind,requestedAt:Math.max(now(),Number(previous?.action?.requestedAt||0)+1),expectedDeletedAt:Number(c.deletedAt||0),expectedRestoredAt:Number(c.restoredAt||0)};
  try{
    rememberTrashAction(c.id,action,{explicit:true});
  }catch{
    window.rapsLocalSaveState={at:0,error:'Device storage could not save this class change.'};
    alert('Class change was not saved. Device storage could not queue it. Free storage and try again.');
    return false;
  }
  applyTrashAction(c,action);
  try{saveDb(c.id);}
  catch{
    c.cloudSync.status='error';
    c.cloudSync.error='The class change is queued on this device, but its class database could not be saved. Free storage and use Sync Classes before switching devices.';
    alert(c.cloudSync.error);
  }
  return true;
}
function recoverTrashActions(){
  const userId=currentCloudUserId();
  if(!userId||!hasEnterpriseAccess())return 0;
  let queued=0,changed=false;
  for(const c of db.classes){
    const entry=readTrashOutbox(c.id);
    if(!entry||entry.userId!==userId||isClassClosed(c))continue;
    const a=entry.action;queued++;
    const expectedDeleted=a.kind==='delete'?Number(a.requestedAt):0;
    const expectedRestored=a.kind==='restore'?Number(a.requestedAt):Number(a.expectedRestoredAt||0);
    if(sameTrashAction(c.cloudSync?.trashAction,a)&&Number(c.deletedAt||0)===expectedDeleted&&Number(c.restoredAt||0)===expectedRestored&&['pending','offline','error','syncing'].includes(c.cloudSync?.status))continue;
    applyTrashAction(c,a);changed=true;
  }
  if(changed){
    try{writeDbSnapshot(db);}
    catch{window.rapsLocalSaveState={at:0,error:'Queued class changes were recovered, but device storage could not save the class database.'};}
    if(cls()?.deletedAt)showHome();
    else renderHome();
  }
  return queued;
}
function acknowledgeTrashAction(classId,action){
  const entry=readTrashOutbox(classId);
  if(entry&&(!entry.userId||entry.userId!==currentCloudUserId()))return false;
  if(entry&&!sameTrashAction(entry.action,action))return false;
  if(entry){
    try{localStorage.removeItem(TRASH_OUTBOX_PREFIX+classId);}
    catch{return false;}
  }
  const c=db.classes.find(x=>x.id===classId);
  if(sameTrashAction(c?.cloudSync?.trashAction,action))c.cloudSync.trashAction=null;
  return true;
}

function saveDb(targetClassId=currentClassId){
  const ts=now();db.schemaVersion=5;db.appVersion=APP_VERSION;db.modifiedAt=ts;db.syncStatus=SYNC_LOCAL;
  if(!db.deviceId)db.deviceId=`device-${uuid()}`;
  const c=db.classes.find(x=>x.id===targetClassId);if(c){ensureSyncMeta(c,c.createdAt||ts,db.deviceId);c.modifiedAt=ts;c.lastModifiedDeviceId=db.deviceId;c.syncStatus=SYNC_LOCAL;
    const st=c.id===currentClassId?student():null;if(st){ensureSyncMeta(st,st.createdAt||ts,db.deviceId);st.modifiedAt=ts;st.lastModifiedDeviceId=db.deviceId;st.syncStatus=SYNC_LOCAL;
      const a=evalState();if(a){ensureSyncMeta(a,a.startedAt||ts,db.deviceId);a.modifiedAt=ts;a.lastModifiedDeviceId=db.deviceId;a.syncStatus=SYNC_LOCAL;}
    }
  }
  if(c){
    // A different tab may have removed a clean cached copy. Preserve any new
    // work explicitly made in this tab instead of hiding unsynchronized data.
    if(isLocalCopyHidden(c.id))clearLocalCopyHidden(c.id);
    const state=c.cloudSync||{};
    if(state.enabled===true && state.status!=='syncing' && state.status!=='conflict'){
      state.status=navigator.onLine?'pending':'offline';
      state.error='';
      state.localModifiedAt=ts;
      c.cloudSync=state;
    }
    const a=c.id===currentClassId?evalState():null;
    if(a&&!a.finalizedAt&&!a.voidedAt){
      const grading=a.cloudGrading||{status:'local',error:'',lastSyncedAt:0,remoteModifiedAt:0};
      if(grading.status!=='conflict'&&grading.status!=='syncing'){
        grading.status=navigator.onLine?'pending':'offline';
        grading.error=navigator.onLine?'':'Changes saved locally; grading will sync when the connection returns.';
        a.cloudGrading=grading;
      }
    }
  }
  try{
    discardExcludedCleanCopies();
    writeDbSnapshot(db);
    window.rapsLocalSaveState={at:ts,error:''};
  }catch(error){
    window.rapsLocalSaveState={at:0,error:'Device storage could not save this change. Free storage or export a backup before continuing.'};
    throw error;
  }
  if(c?.cloudSync?.enabled===true && c.cloudSync.status!=='syncing'){
    window.dispatchEvent(new CustomEvent('raps-local-class-change',{detail:{classId:c.id,at:ts}}));
  }
}
function cls(){ return db.classes.find(c=>c.id===currentClassId); }
function tier(){ const c=cls(); return c ? (c.tierSnapshot||TIERS[c.tierId]) : null; }
function student(){ const c=cls(); return c?.students.find(s=>s.id===currentStudentId); }
function evalState(){ return student()?.attempts?.[String(currentAttemptNo)] || null; }
function currentCloudUserId(){return String(window.RAPS_CLOUD?.user?.id||'');}
// Roster withdrawals. Removing a student from a cloud class is queued in its
// own key (identifiers and timestamps only, no names or grades) so the request
// survives whole-database writes from another tab, browser restarts, and
// offline periods. Roster sync uploads each entry as a recorded withdrawal on
// the participant row and then acknowledges it here.
function readRosterWithdrawals(classId){
  try{
    const entry=JSON.parse(localStorage.getItem(ROSTER_WITHDRAWAL_PREFIX+classId));
    if(entry?.classId!==classId||!Array.isArray(entry.items))return [];
    return entry.items.filter(x=>x&&typeof x.studentId==='string'&&x.studentId&&Number(x.requestedAt)>0);
  }catch{return [];}
}
function writeRosterWithdrawals(classId,items){
  if(items.length)localStorage.setItem(ROSTER_WITHDRAWAL_PREFIX+classId,JSON.stringify({classId,items}));
  else localStorage.removeItem(ROSTER_WITHDRAWAL_PREFIX+classId);
}
function resolveRosterWithdrawal(classId,studentId,outcome={}){
  const items=readRosterWithdrawals(classId);
  const remaining=items.filter(x=>x.studentId!==String(studentId));
  if(remaining.length===items.length)return false;
  writeRosterWithdrawals(classId,remaining);
  if(outcome.status==='rejected'){
    const c=db.classes.find(x=>x.id===classId);
    if(c){
      c.rosterNotice={message:String(outcome.message||'A removed student was restored because assessment records exist.'),at:now()};
      writeDbSnapshot(db);
    }
  }
  return true;
}
// A student may be removed only while no assessment has been started for
// them. Assessments elsewhere on the device are irrelevant to this student.
function studentRemovalBlockReason(c,st){
  if(!c||!st)return 'Student not found.';
  if(isClassClosed(c))return 'Closed classes are retained records and cannot be changed.';
  if(Object.values(st.attempts||{}).some(a=>a?.startedAt))return 'This student has a started assessment. Assessment records must be retained, so the student cannot be removed.';
  return '';
}
function removeStudentFromRoster(c,st){
  if(c.cloudSync?.enabled){
    const items=readRosterWithdrawals(c.id).filter(x=>x.studentId!==st.id);
    items.push({studentId:st.id,userId:currentCloudUserId(),deviceId:db.deviceId||'',requestedAt:now()});
    writeRosterWithdrawals(c.id,items);
  }
  c.students=c.students.filter(x=>x.id!==st.id);
}
function localRosterSignature(c){
  return JSON.stringify((c?.students||[]).map(s=>({id:String(s?.id||''),name:String(s?.name||''),rank:String(s?.rank||''),trainingId:String(s?.trainingId||'')})).sort((a,b)=>a.id.localeCompare(b.id)));
}
function readLocalCopyExclusion(id){
  try{
    const entry=JSON.parse(localStorage.getItem(LOCAL_COPY_EXCLUSION_PREFIX+id));
    return entry?.classId===id&&Number(entry.removedAt)>0?entry:null;
  }catch{return null;}
}
function isLocalCopyHidden(id){return !!readLocalCopyExclusion(id);}
function clearLocalCopyHidden(id){localStorage.removeItem(LOCAL_COPY_EXCLUSION_PREFIX+id);}
function getExcludedLocalClassIds(){
  const ids=[];
  try{for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i);if(key?.startsWith(LOCAL_COPY_EXCLUSION_PREFIX)){const id=key.slice(LOCAL_COPY_EXCLUSION_PREFIX.length);if(readLocalCopyExclusion(id))ids.push(id);}}}catch{}
  return ids.sort();
}
function discardExcludedCleanCopies(){db.classes=db.classes.filter(c=>!isLocalCopyHidden(c.id)||localCopyRemovalIssue(c));}
function canAccessClass(action,c,options){return window.RAPS_PERMISSIONS?.canClass(action,c,options)===true;}
function classPermissionContext(c,action,{online=true,view=true}={}){
  const permissions=window.RAPS_PERMISSIONS,token=permissions?.snapshot?.();
  const check=()=>{
    const current=db.classes.find(x=>x.id===c?.id);
    if(!token||!permissions.isCurrent(token,{online})||!current||!canAccessClass(action,current,{online})||view&&currentClassId!==c.id)throw new Error('Your session or class permissions changed. Sign in and sync again before continuing.');
    return current;
  };
  check();return {token,check};
}
function requireClassAccess(action,c,options){
  if(canAccessClass(action,c,options))return true;
  alert('Your active account does not have permission for this action at this class installation. Sign in again or contact an Enterprise Administrator.');
  return false;
}
function canEditCurrentEvaluation(){
  const a=evalState();
  return !!a&&!a.finalizedAt&&!a.voidedAt&&!isClassClosed(cls())&&canAccessClass('evaluate',cls(),{online:false})&&attemptBelongsToCurrentEvaluator(a);
}
// ---------- Offline field evaluation ----------
// An evaluator who prepared the class online can start, grade, and finalize
// with no connection. Field records stay on the device, sealed when finalized,
// until Sync Classes completes the server claim, upload, verification, and
// audit confirmation. Field times are kept separately from server times.
// Installed Android app (Capacitor): files are bundled in the APK and its
// storage is app data that the browser never evicts.
function isNativeApp(){const cap=window.Capacitor;return !!(cap&&(cap.isNativePlatform?.()||cap.getPlatform?.()==='android'));}
// Line icons (paths from Lucide, ISC license). One size and stroke everywhere.
const ICONS={
  plus:'<path d="M5 12h14"/><path d="M12 5v14"/>',
  x:'<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check:'<path d="M20 6 9 17l-5-5"/>',
  alert:'<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>'
};
function icon(name){return `<svg class="icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name]||''}</svg>`;}
function hydrateIcons(root=document){root.querySelectorAll('span.icon[data-icon]').forEach(el=>{el.outerHTML=icon(el.dataset.icon);});}
// Status words are stored in capitals; people read them in sentence case.
// Grading vocabulary and acronyms keep their capitals.
const STATUS_KEEP=new Set(['A1','A2','PASS','FAIL','NT','TCCC','MAJCOM','CSV','PDF','ID','TTA','CUF','TFC']);
function statusText(value){
  let first=true;
  return String(value||'').split(/(\s+|·|\/)/).map(w=>{
    if(!/[A-Za-z]/.test(w))return w;
    const out=STATUS_KEEP.has(w)?w:first?w.charAt(0).toUpperCase()+w.slice(1).toLowerCase():w.toLowerCase();
    first=false;return out;
  }).join('');
}
const COURSE_TYPES=[['initial','Initial qualification'],['sustainment','Sustainment / refresher'],['remediation','Remediation'],['calibration','Instructor / evaluator calibration'],['other','Other']];
const SCENARIO_DIFFICULTIES=[['foundational','Foundational'],['standard','Standard'],['advanced','Advanced / high workload']];
const optionLabel=(list,value)=>(list.find(([v])=>v===value)||[])[1]||String(value||'').replace(/-/g,' ');
// Phase titles arrive in capitals from the curriculum. Show them in sentence
// case, keep acronyms, and drop a leading copy of the phase code.
const TITLE_KEEP=new Set(['ASM','CUF','TFC','DAF','IED','IED-HEADS','MARCH','MACE','CPR','TCCC','CLS','CMC','CPP','H','H2','TQ','IV','IO','TXA','DD','MIST','PAWS']);
function readableTitle(code,title){
  let t=String(title||'').replace(new RegExp(`^${String(code||'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\s+—\\s+`),'');
  if(t!==t.toUpperCase())return t;
  let first=true;
  return t.replace(/\(([^)]*)\)|[A-Za-z][A-Za-z0-9-]*/g,(w,paren)=>{
    if(paren!==undefined)return w;
    const out=TITLE_KEEP.has(w)||/\d/.test(w)?w:first?w.charAt(0)+w.slice(1).toLowerCase():w.toLowerCase();
    first=false;return out;
  });
}
// Calendar date on this device (a class dated in the evening must not roll to
// the next UTC day).
function localDateKey(d=new Date()){return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
function cloudReachable(){
  const cloud=window.RAPS_CLOUD;
  return navigator.onLine===true&&cloud?.connected===true&&cloud?.offlineCached!==true;
}
function isConnectivityFailure(error){
  const message=String(error?.message||error||'').toLowerCase();
  return !cloudReachable()||/failed to fetch|networkerror|network request failed|load failed|fetch failed|connection (refused|reset)|timed? ?out|offline|err_internet/.test(message);
}
function attemptEvaluatorId(a){return String(a?.cloudEvaluatorUserId||a?.startedByUserId||'');}
function attemptAwaitingSync(a){return !!a&&!a.cloudShellOnly&&!a.voidedAt&&(a.pendingServerClaim||a.pendingServerFinalization);}
function classAwaitingSyncCount(c){
  let n=0;
  for(const s of c?.students||[])for(const a of Object.values(s.attempts||{}))if(attemptAwaitingSync(a)||String(a?.cloudGrading?.status||'')==='conflict')n++;
  return n;
}
// After a phone checks in clean for class closure it must not create new
// evaluations for that class; anything new would be invisible to the gate.
function closureCheckInBlock(c){
  const gate=c?.closureGate||{};
  if(gate.requestedAt&&gate.checkedInAt&&Number(gate.checkedInAt)>=Number(gate.requestedAt))return 'This phone has checked in for class closure. New evaluations for this class are locked on this phone.';
  return '';
}
// Attempt 2 is a retest after an Attempt 1 FAIL and must be evaluated by a
// different evaluator. The server enforces both rules when the retest syncs.
function attempt2BlockReason(s,options={}){
  const a1=s?.attempts?.['1'],uid=currentCloudUserId();
  if(!a1)return options.retestWithoutLocalA1?'':'Attempt 2 is reserved for a retest after a finalized Attempt 1 FAIL.';
  if(!a1.finalizedAt||String(a1.finalResult||'').toUpperCase()!=='FAIL')return 'Attempt 2 is reserved for a retest after a finalized Attempt 1 FAIL.';
  if(uid&&attemptEvaluatorId(a1)===uid)return 'A different evaluator must conduct the Attempt 2 retest. You evaluated Attempt 1 for this student.';
  return '';
}
function activateLocalOfflineAttempt(c,s,candidate,attemptNo){
  const uid=currentCloudUserId();
  if(!uid)throw new Error('Offline assessment start requires a RaPS sign-in verified on this device before going offline.');
  candidate.startedAt=candidate.startedAt||now();
  candidate.fieldStartedAt=candidate.fieldStartedAt||candidate.startedAt;
  candidate.startedByUserId=uid;candidate.cloudEvaluatorUserId=uid;candidate.startedByDeviceId=db.deviceId;
  candidate.pendingServerClaim=true;candidate.pendingServerFinalization=false;candidate.offlineStarted=true;
  candidate.serverClaimMode='offline_pending';candidate.serverVerificationStatus='pending';
  candidate.cloudGrading={status:'offline',error:'Started offline. Server sync pending.',lastSyncedAt:0,remoteModifiedAt:0};
  candidate.events=candidate.events||[];
  candidate.events.push({at:candidate.startedAt,elapsed:0,label:'Assessment started offline',detail:'Field record created on this device; server claim pending until Sync Classes.'});
  s.attempts=s.attempts||{};
  currentStudentId=s.id;currentAttemptNo=attemptNo;
  c.status='active';
  s.attempts[String(attemptNo)]=candidate;
  saveDb();
  closeModal('formModal');
  renderEval();showView('evalView');requestEvalWakeLock();
}
function finalizeLocallyPendingServer(st,p,reason){
  const completed=now();
  st.fieldFinalizedAt=st.fieldFinalizedAt||completed;
  st.fieldFinalResult=String(p.result||'').toUpperCase();
  st.fieldStartedAt=st.fieldStartedAt||st.startedAt;
  st.finalizedAt=st.fieldFinalizedAt;
  st.finalResult=st.fieldFinalResult;
  st.pendingServerFinalization=true;
  st.serverVerificationStatus='pending';
  st.cloudGrading={...(st.cloudGrading||{}),status:navigator.onLine?'pending':'offline',error:'Finalized on this device. Server verification pending.'};
  st.events=st.events||[];
  st.events.push({at:st.fieldFinalizedAt,elapsed:Math.max(0,st.fieldFinalizedAt-(st.fieldStartedAt||st.startedAt)),
    label:'Evaluation finalized on device',detail:`${st.fieldFinalResult} · ${p.score.pass}/${p.score.denom} · server verification pending (${reason})`});
  saveDb();
}
function guardEvaluationEdit(action,mode=false){
  return (...args)=>{
    // 'auto' requires live access when connected and accepts the cached,
    // previously verified identity in the field.
    const online=mode==='auto'?cloudReachable():mode===true;
    if(!canEditCurrentEvaluation()||online&&!canAccessClass('evaluate',cls())){alert('This assessment is read-only for your account. Only its assigned evaluator with active access to this installation can change it.');return;}
    const token=window.RAPS_PERMISSIONS?.snapshot?.();
    const result=action(...args);
    if(result&&typeof result.then==='function')return Promise.resolve(result).finally(()=>{
      if(!window.RAPS_PERMISSIONS?.isCurrent(token,{online}))scrubPrivateViews();
    });
    return result;
  };
}
function guardClassExport(action){
  return (...args)=>{
    const c=cls();if(!requireClassAccess('exportClass',c,{online:false}))return;
    const context=classPermissionContext(c,'exportClass',{online:false});
    context.check();return action(...args);
  };
}
function attemptBelongsToCurrentEvaluator(a){
  if(!a||a.finalizedAt||a.voidedAt||a.cloudShellOnly)return false;
  const uid=currentCloudUserId();
  if(uid){
    if(a.cloudEvaluatorUserId)return String(a.cloudEvaluatorUserId)===uid;
    if(a.startedByUserId)return String(a.startedByUserId)===uid;
    return false;
  }
  if(a.startedByDeviceId)return String(a.startedByDeviceId)===String(db.deviceId||'');
  return !!a.deviceId&&String(a.deviceId)===String(db.deviceId||'');
}
function findActiveEvaluationLock(){
  const locks=[];
  (db.classes||[]).filter(c=>!c.deletedAt&&!isClassClosed(c)&&canAccessClass('evaluate',c,{online:false})).forEach(c=>{
    (c.students||[]).forEach(s=>{
      Object.values(s.attempts||{}).filter(Boolean).forEach(a=>{
        if(!a.startedAt||a.finalizedAt||a.voidedAt||a.cloudShellOnly||!attemptBelongsToCurrentEvaluator(a))return;
        locks.push({
          classId:c.id,className:c.name||'Untitled Class',
          studentId:s.id,studentName:s.name||'Student',studentRank:s.rank||'',
          attemptNo:Number(a.attemptNo||1),attemptId:a.id||'',
          startedAt:Number(a.startedAt||0)
        });
      });
    });
  });
  locks.sort((x,y)=>(y.startedAt||0)-(x.startedAt||0));
  return locks[0]||null;
}
function evaluationTargetMatchesLock(lock,classId,studentId,attemptNo){
  return !!lock&&String(lock.classId)===String(classId)&&String(lock.studentId)===String(studentId)&&Number(lock.attemptNo)===Number(attemptNo);
}
function activeEvaluationLockText(lock){
  if(!lock)return '';
  const who=`${lock.studentRank?`${lock.studentRank} `:''}${lock.studentName}`;
  return `${who} · Attempt ${lock.attemptNo} · ${lock.className}`;
}
function resumeActiveEvaluation(lock=findActiveEvaluationLock()){
  if(!lock)return false;
  const c=db.classes.find(x=>x.id===lock.classId),s=c?.students?.find(x=>x.id===lock.studentId),a=s?.attempts?.[String(lock.attemptNo)];
  if(!c||!s||!a||a.finalizedAt||!canAccessClass('evaluate',c,{online:false})||!attemptBelongsToCurrentEvaluator(a))return false;
  currentClassId=c.id;currentStudentId=s.id;currentAttemptNo=lock.attemptNo;
  renderEval();showView('evalView');requestEvalWakeLock();return true;
}
function renderActiveEvaluationLockBanner(){
  const el=$('activeEvaluationLockBanner');if(!el)return;
  const lock=findActiveEvaluationLock();
  if(!lock){el.classList.add('hidden');el.innerHTML='';return;}
  el.classList.remove('hidden');
  el.innerHTML=`<div><b>Evaluation lock active</b><span>${esc(activeEvaluationLockText(lock))}. Finalize or Void this attempt before opening any other evaluation.</span></div><button id="resumeActiveEvaluationBtn" class="action compact primary" type="button">Resume current evaluation</button>`;
  const b=$('resumeActiveEvaluationBtn');if(b)b.onclick=()=>resumeActiveEvaluation(lock);
}
function renderRosterNotice(c){
  const el=$('rosterNoticeBanner');if(!el)return;
  const notice=c?.rosterNotice;
  if(!notice?.message){el.classList.add('hidden');el.innerHTML='';return;}
  el.classList.remove('hidden');
  el.innerHTML=`<div><b>Roster update</b><span>${esc(notice.message)}</span></div><button id="dismissRosterNoticeBtn" class="action compact" type="button">Dismiss</button>`;
  const b=$('dismissRosterNoticeBtn');
  if(b)b.onclick=()=>{const current=db.classes.find(x=>x.id===c.id);if(current){delete current.rosterNotice;writeDbSnapshot(db);}renderRosterNotice(current);};
}
function allItems(t=tier()){ return t ? t.sections.flatMap(s=>s.items.map(i=>({...i,section:s.code,sectionTitle:s.title}))) : []; }
function itemById(id){ return allItems().find(i=>i.id===id); }
function timerDef(id){ return (tier()?.timers||[]).find(d=>d.id===id); }
function timersForItem(id){ return (tier()?.timers||[]).filter(d=>d.linkedItemId===id); }
function hasStartedClass(c){ return (c.students||[]).some(s=>Object.values(s.attempts||{}).some(a=>a?.startedAt)); }
function isClassClosed(c=cls()){ return !!c && (c.status==='closed'||!!c.closedAt); }
function lifecycleStatus(c){ return isClassClosed(c)?'CLOSED':hasStartedClass(c)?'ACTIVE':'DRAFT'; }
function installationById(id){return [...(LOCATION_DATA.installations||[]),...(LOCATION_DATA.legacyInstallations||[])].find(x=>x.id===id)||null;}
function commandById(id){return (LOCATION_DATA.commands||[]).find(x=>x.id===id)||null;}
function commandName(id){return commandById(id)?.name||id||'—';}
function installationDisplay(i){if(!i)return '';const suffix=i.state?`, ${i.state}`:(i.country&&i.country!=='USA'?`, ${i.country}`:'');return `${i.name}${suffix}`;}
function isTestInstallation(i){return !!i&&i.hostCommand==='TEST'&&i.id===`TEST-${i.sourceInstallationId}`;}
function classInstallationChoices(command,{showAll=false,training=false}={}){
  return (LOCATION_DATA.installations||[]).filter(i=>i.active!==false&&i.component==='ACTIVE_DUTY'&&!isTestInstallation(i))
    .filter(i=>showAll||training||!command||command==='OTHER'||command==='TEST'||(i.commands||[]).includes(command))
    .sort((a,b)=>installationDisplay(a).localeCompare(installationDisplay(b)));
}
function classLocationIssue(data,existing=null){
  for(const field of ['homeInstallationId','trainingInstallationId']){
    if(field==='trainingInstallationId'&&String(data.sameTrainingLocation||'')==='on')continue;
    const id=String(data[field]||'');
    if(isTestInstallation(installationById(id))&&id!==String(existing?.[field]||''))return 'Legacy TEST installations are retained for existing records. Select an ordinary installation for a new location.';
  }
  return '';
}
function inferInstallationId(text){const n=String(text||'').trim().toLowerCase();if(!n)return '';const hit=[...(LOCATION_DATA.installations||[]),...(LOCATION_DATA.legacyInstallations||[])].find(i=>[i.name,i.shortName,...(i.aliases||[])].some(v=>String(v||'').trim().toLowerCase()===n));return hit?.id||'';}
function ensureLocationFields(c){
  c.component=c.component||'ACTIVE_DUTY';c.majcom=c.majcom||'';c.unit=c.unit||'';c.exercise=c.exercise||'';
  const legacy=String(c.location||'').trim();
  if(!c.homeInstallationId&&legacy)c.homeInstallationId=inferInstallationId(legacy);
  const home=installationById(c.homeInstallationId);
  c.homeInstallationName=c.homeInstallationName||home?.name||legacy||'';
  c.homeInstallationState=c.homeInstallationState||home?.state||'';c.homeInstallationCountry=c.homeInstallationCountry||home?.country||'';
  if(!c.majcom&&home)c.majcom=(home.commands||[])[0]||home.hostCommand||'';
  c.trainingLocationType=c.trainingLocationType||'SAME_AS_HOME';
  if(c.trainingLocationType==='SAME_AS_HOME'){
    c.trainingInstallationId=c.homeInstallationId||'';c.trainingLocationName=c.homeInstallationName||legacy||'';c.trainingLocationState=c.homeInstallationState||'';c.trainingLocationCountry=c.homeInstallationCountry||'';
  }else{
    const tr=installationById(c.trainingInstallationId);
    c.trainingLocationName=c.trainingLocationName||tr?.name||legacy||c.homeInstallationName||'';
    c.trainingLocationState=c.trainingLocationState||tr?.state||'';c.trainingLocationCountry=c.trainingLocationCountry||tr?.country||'';
  }
  c.location=c.trainingLocationName||c.homeInstallationName||legacy||'';
  return c;
}
function applyClassLocationFields(c,data){
  c.component='ACTIVE_DUTY';c.majcom=String(data.majcom||'').trim();c.unit=String(data.unit||'').trim();c.exercise=String(data.exercise||'').trim();
  const homeId=String(data.homeInstallationId||'');const home=homeId&&homeId!=='__OTHER__'?installationById(homeId):null;
  c.homeInstallationId=home?.id||'';c.homeInstallationName=home?.name||String(data.customHomeLocation||'').trim();c.homeInstallationState=home?.state||String(data.customHomeRegion||'').trim();c.homeInstallationCountry=home?.country||String(data.customHomeCountry||'').trim();
  const same=String(data.sameTrainingLocation||'')==='on';const trainId=String(data.trainingInstallationId||'');
  if(same){c.trainingLocationType='SAME_AS_HOME';c.trainingInstallationId=c.homeInstallationId;c.trainingLocationName=c.homeInstallationName;c.trainingLocationState=c.homeInstallationState;c.trainingLocationCountry=c.homeInstallationCountry;}
  else if(trainId==='__OTHER__'||!trainId){c.trainingLocationType='CUSTOM';c.trainingInstallationId='';c.trainingLocationName=String(data.customTrainingLocation||'').trim();c.trainingLocationState=String(data.customTrainingRegion||'').trim();c.trainingLocationCountry=String(data.customTrainingCountry||'').trim();}
  else{const tr=installationById(trainId);c.trainingLocationType='INSTALLATION';c.trainingInstallationId=tr?.id||'';c.trainingLocationName=tr?.name||'';c.trainingLocationState=tr?.state||'';c.trainingLocationCountry=tr?.country||'';}
  c.location=c.trainingLocationName||c.homeInstallationName||'';return c;
}
const CLASS_LOCATION_HEADERS=['component','operational_majcom','home_installation_id','home_installation_name','home_installation_host_command','unit','site_code','training_location_type','training_installation_id','training_location_name','training_location_region','training_location_country','exercise'];
function classLocationExportValues(c){ensureLocationFields(c);const home=installationById(c.homeInstallationId);return [c.component||'ACTIVE_DUTY',c.majcom||'',c.homeInstallationId||'',c.homeInstallationName||'',home?.hostCommand||'',c.unit||'',c.siteCode||'',c.trainingLocationType||'',c.trainingInstallationId||'',c.trainingLocationName||'',c.trainingLocationState||'',c.trainingLocationCountry||'',c.exercise||''];}

function makeTimerStore(t){
  const out={};
  (t.timers||[]).forEach(d=>out[d.id]={instances:[],currentIndex:-1});
  return out;
}
function makeAttempt(c,s,attemptNo){
  const t=c.tierSnapshot||TIERS[c.tierId];
  const ratings={}, methods={}, stamps={};
  const ntReasons={};
  (c.scenarioNT||[]).forEach(id=>{ const i=t.sections.flatMap(x=>x.items).find(x=>x.id===id); if(i&&!i.critical){ratings[id]='nt';methods[id]='scenario-default';stamps[id]=now();ntReasons[id]={code:'scenario-profile',label:'Class scenario profile — criterion not triggered',detail:'',at:stamps[id]};} });
  return {
    id:uuid(),attemptNo,startedAt:now(),fieldStartedAt:null,finalizedAt:null,finalResult:null,section:t.sections[0].code,
    fieldFinalizedAt:null,fieldFinalResult:null,pendingServerClaim:false,pendingServerFinalization:false,offlineStarted:false,
    ratings,methods,stamps,ntReasons,failureDetails:{},observations:{},notes:{},noteOpen:{},observeMode:true,fieldMode:true,timerForced:{},timers:makeTimerStore(t),events:[],instants:{},
    trainerSign:c.leadEvaluator||'',evaluatorId:c.evaluatorId||'',studentSign:'',overallNotes:'',showNt:false,appVersion:APP_VERSION,createdAt:now(),modifiedAt:now(),deviceId:db.deviceId,lastModifiedDeviceId:db.deviceId,syncStatus:SYNC_LOCAL,classId:c.id,participantId:s.id,
    startedByUserId:currentCloudUserId(),startedByDeviceId:db.deviceId,cloudEvaluatorUserId:currentCloudUserId(),
    curriculumId:c.curriculumId||`TCCC-TIER${c.tierId}`,contentVersion:c.contentVersion,scenarioVersion:c.scenarioVersion||'1',remediation:null
  };
}
function ensureAttempt(){
  const s=student(), c=cls(); if(!s||!c) return null;
  s.attempts=s.attempts||{};
  const k=String(currentAttemptNo);
  if(!s.attempts[k]){
    if(isClassClosed(c))return null;
    const lock=findActiveEvaluationLock();
    if(lock&&!evaluationTargetMatchesLock(lock,c.id,s.id,currentAttemptNo))return null;
    if(currentAttemptNo===2 && s.attempts?.['1']?.finalResult!=='FAIL')return null;
    c.status='active';s.attempts[k]=makeAttempt(c,s,currentAttemptNo);saveDb();
  }
  return s.attempts[k];
}
function sessionElapsed(st=evalState()){
  if(!st?.startedAt)return 0;
  const end=st.finalizedAt||st.voidedAt||now();
  return Math.max(0,end-st.startedAt);
}
function event(label,detail=''){
  const st=evalState(); if(!st) return;
  st.events.push({at:now(),elapsed:sessionElapsed(st),label,detail}); saveDb(); renderTimeline();
}

// ---------- Classes / roster ----------
function createClass(data){
  if(!requireClassAccess('manageClass',data))return null;
  const locationIssue=classLocationIssue(data);if(locationIssue){alert(locationIssue);return null;}
  const source=TIERS[data.tierId];
  const ts=now();const c={id:uuid(),name:String(data.name||'').trim(),tierId:data.tierId,roster:String(data.roster||'').trim(),scenario:String(data.scenario||'').trim(),scenarioVersion:String(data.scenarioVersion||'1').trim()||'1',date:data.date,siteCode:String(data.siteCode||'').trim(),courseType:String(data.courseType||'initial'),scenarioDifficulty:String(data.scenarioDifficulty||'standard'),scenarioProfile:String(data.scenarioProfile||'').trim(),leadEvaluator:String(data.leadEvaluator||'').trim(),evaluatorId:String(data.evaluatorId||'').trim(),curriculumId:`TCCC-TIER${data.tierId}`,appVersion:APP_VERSION,createdAt:ts,modifiedAt:ts,deviceId:db.deviceId,lastModifiedDeviceId:db.deviceId,syncStatus:SYNC_LOCAL,status:'draft',closedAt:null,closedBy:'',deletedAt:null,scenarioNT:[],students:[],cloudSync:{enabled:true,status:navigator.onLine?'pending':'offline',error:'',createdBy:'',lastSyncedAt:0,localModifiedAt:ts,remoteModifiedAt:0},contentVersion:`${source.source} | app ${APP_VERSION}`,tierSnapshot:deep(source)};
  c.localCreatedByUserId=currentCloudUserId();
  applyClassLocationFields(c,data);db.classes.unshift(c);saveDb();
  writeDbSnapshot(db);
  window.dispatchEvent(new CustomEvent('raps-local-class-change',{detail:{classId:c.id,at:ts}}));
  return c;
}
function classStats(c){
  let started=0,completed=0,qualified=0,failed=0;
  c.students.forEach(s=>{
    const attempts=Object.values(s.attempts||{}).filter(Boolean); if(attempts.length) started++;
    const finals=attempts.filter(a=>a.finalizedAt);
    if(finals.length){ completed++; const last=finals.sort((a,b)=>a.attemptNo-b.attemptNo).at(-1); if(last.finalResult==='PASS')qualified++; else failed++; }
  });
  return {started,completed,qualified,failed,total:c.students.length};
}
function showView(id){ ['homeView','classView','evalView'].forEach(v=>$(v).classList.toggle('hidden',v!==id)); window.scrollTo(0,0); }
function showHome(){ releaseEvalWakeLock();currentClassId=currentStudentId=null; renderHome(); showView('homeView'); }
function scrubPrivateViews(){
  releaseEvalWakeLock();currentClassId=currentStudentId=null;currentAttemptNo=1;
  observationUndo=observationMessage=null;rosterSearchTerm='';rosterFilter='all';
  managementFilters={majcom:'',installationId:'',tierId:'',courseType:''};
  for(const id of ['formModal','reportModal'])closeModal(id);
  modalFocusState.clear();deferredModalFocus=null;
  for(const id of ['classTitle','classSub','classState','classMeta','closedBannerText','closedArchiveStatus',
    'scenarioCoverage','classAnalyticsKpis','classGapTable','classRootCauses','studentComparison','classHeatmap',
    'evaluatorSignals','rosterCount','rosterList','activeEvaluationLockBanner','rosterNoticeBanner','studentLabel','attemptBadge',
    'attemptLabel','tierTitle','tierSource','instructions','elapsedTop','criticalTop','gradedTop','unresolvedTop',
    'globalTimer','quickCufTimer','activeTimers','activeTimerCount','items','tabs','checklistBottomTabs','bottomTabs','evalPhaseCourse','sectionTitle','sectionProgress',
    'sectionTools','timeline','eventCount','learnerPracticeHistory','observeFocus','diagnosticReviewQueue',
    'observationFeedbackText','aarText','finalizationIssues','formModalTitle','formModalBody']){const element=$(id);if(element)element.textContent='';}
  for(const id of ['trainerSign','attemptEvaluatorId','studentSign','overallNotes','rosterSearch','rosterFile','backupImportFile']){const element=$(id);if(element)element.value='';}
  if($('activeEvaluationLockBanner'))$('activeEvaluationLockBanner').classList.add('hidden');
  if($('rosterNoticeBanner'))$('rosterNoticeBanner').classList.add('hidden');
  setReadOnly(true);setHomeArea('evaluate');showView('homeView');
}
function refreshPrivateViewAccess(){
  if(currentClassId&&!canAccessClass('readClass',cls(),{online:false}))scrubPrivateViews();
  renderHome();
  if(currentClassId&&!$('classView')?.classList.contains('hidden'))renderClass();
  if(currentClassId&&!$('evalView')?.classList.contains('hidden'))renderEval();
}
function setHomeArea(area){
  homeArea=['evaluate','manage','readiness','program'].includes(area)?area:'evaluate';
  document.querySelectorAll('[data-app-area]').forEach(el=>el.classList.toggle('hidden',el.dataset.appArea!==homeArea));
  document.querySelectorAll('[data-home-area]').forEach(b=>{const active=b.dataset.homeArea===homeArea;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});
}
function cloudSyncBadge(c){
  const s=c?.cloudSync||{};
  if(!s.enabled)return '<span class="syncBadge local">Local only</span>';
  const status=String(s.status||'pending').toLowerCase();
  const label=status==='synced'?'Synced':status==='syncing'?'Syncing':status==='offline'?'Offline':status==='conflict'?'Conflict':status==='error'?'Sync error':'Pending';
  return `<span class="syncBadge ${esc(status)}" title="${esc(s.error||'')}">${label}</span>`;
}
function hasEnterpriseAccess(){return window.RAPS_PERMISSIONS?.hasRole('enterprise_admin')===true;}
function hasClassCloseAccess(c=cls()){return canAccessClass('closeClass',c);}
function currentCloudClient(){
  const client=window.RAPS_CLOUD?.client||window.RAPS_SUPABASE,c=cls();
  if(!client||!c||!canAccessClass('readClass',c))return null;
  const context=classPermissionContext(c,'readClass');
  const check=action=>{
    const current=context.check();
    if(!canAccessClass(action,current))throw new Error('Your account no longer has permission for this class action.');
  };
  let sessionPromise=null;
  const boundToken=()=>sessionPromise||(sessionPromise=(async()=>{
    check('readClass');
    if(!client.auth?.getSession)throw new Error('A verified signed-in session is required for this action.');
    const {data,error}=await client.auth.getSession();
    check('readClass');
    const session=data?.session;
    if(error||!session?.access_token||session.user?.id!==context.token.userId)throw new Error('Your sign-in session changed or expired. Sign in again.');
    return session.access_token;
  })());
  const bindHeaders=(query,token)=>{
    if(typeof query?.setHeader==='function')return query.setHeader('Authorization',`Bearer ${token}`);
    if(query?.headers&&typeof query.headers.set==='function'){query.headers.set('Authorization',`Bearer ${token}`);return query;}
    if(query?.headers&&typeof query.headers==='object'){query.headers={...query.headers,Authorization:`Bearer ${token}`};return query;}
    throw new Error('RaPS could not bind this request to your signed-in account. Reload and try again.');
  };
  const wrap=(query,action)=>new Proxy(query,{
    get(target,key){
      if(key==='then')return (resolve,reject)=>(async()=>{
        const token=await boundToken();check(action);
        const result=await bindHeaders(target,token);check(action);return result;
      })().then(resolve,reject);
      const value=target[key];
      return typeof value==='function'?(...args)=>{check(action);return wrap(value.apply(target,args),action);}:value;
    }
  });
  const actions={claim_evaluation_authoritatively:'evaluate',finalize_evaluation_authoritatively:'evaluate',void_evaluation_authoritatively:'evaluate',close_class_authoritatively:'closeClass',request_closed_class_archive_deletion:'deleteClass'};
  return {
    from(table){check('readClass');return wrap(client.from(table),'readClass');},
    rpc(name,args,options){
      const action=actions[name];
      if(!action)throw new Error('This class action is not available through the RaPS evaluator client.');
      check(action);
      return {then(resolve,reject){return (async()=>{
        const token=await boundToken();check(action);
        const result=await bindHeaders(client.rpc(name,args,options),token);check(action);return result;
      })().then(resolve,reject);}};
    }
  };
}
function authoritativeEvaluationClient(action='Evaluation action'){
  const cloud=window.RAPS_CLOUD,client=currentCloudClient();
  if(!navigator.onLine)throw new Error(`${action} requires an online connection so RaPS can preserve the server-authoritative evaluator lock.`);
  if(!cloud?.user?.id||!client)throw new Error(`${action} requires an authenticated RaPS cloud session.`);
  return client;
}
function serverTimeMs(value,fallback=now()){
  const n=value?Date.parse(value):NaN;
  return Number.isFinite(n)?n:fallback;
}
function serverActiveEvaluationText(data){
  const eventId=data?.existingEventId||data?.eventId||'';
  const participantId=data?.existingParticipantId||data?.participantId||'';
  const attemptNo=Number(data?.existingAttemptNumber||data?.attemptNumber||1);
  const c=(db.classes||[]).find(x=>String(x.id)===String(eventId)&&canAccessClass('readClass',x,{online:false}));
  const s=c?.students?.find(x=>String(x.id)===String(participantId));
  if(c&&s)return `${s.rank?`${s.rank} `:''}${s.name||'Student'} · Attempt ${attemptNo} · ${c.name||'Class'}`;
  return `Server evaluation ${data?.existingEvaluationId||data?.evaluationId||'already active'} · Attempt ${attemptNo}`;
}
async function claimEvaluationOnServer(c,s,a){
  const client=authoritativeEvaluationClient('Starting a new assessment');
  if(!window.RAPS_ROSTER_SYNC?.pushClassRosterAndShells)throw new Error('Cloud roster synchronization is not ready. Reload RaPS and try again.');
  const managesRoster=canAccessClass('manageRoster',c);
  const rosterSynced=await window.RAPS_ROSTER_SYNC.pushClassRosterAndShells(c);
  if((managesRoster&&rosterSynced!==true)||String(c?.cloudSync?.status||'')==='conflict')throw new Error('The server has not confirmed this class and roster. Use Sync Classes and resolve any errors or conflicts before starting an assessment.');
  const {data:eventRow,error:eventError}=await client.from('evaluation_events')
    .select('id,curriculum_version_id,status')
    .eq('id',c.id)
    .maybeSingle();
  if(eventError)throw eventError;
  if(!eventRow?.curriculum_version_id)throw new Error('The authoritative evaluation event is not ready on the server.');
  const {data,error}=await client.rpc('claim_evaluation_authoritatively',{
    p_evaluation_id:a.id,
    p_event_id:c.id,
    p_participant_id:s.id,
    p_curriculum_version_id:eventRow.curriculum_version_id,
    p_attempt_number:Number(a.attemptNo||1),
    p_source_device_id:db.deviceId||null
  });
  if(error)throw error;
  return {client,data};
}
function archiveDate(value){if(!value)return '—';const d=new Date(value);return Number.isFinite(d.getTime())?d.toLocaleString():'—';}
function archiveIntegrityShort(value){return value?String(value).slice(0,12)+'…':'—';}
function homeClassRow(c,manage=false){
  const st=classStats(c),t=c.tierSnapshot||TIERS[c.tierId],life=lifecycleStatus(c).toLowerCase(),loc=c.homeInstallationName||c.location||'Location not set',cmd=c.majcom?commandName(c.majcom):'MAJCOM not set';
  const remove=manage&&hasEnterpriseAccess()?`<button class="ghost small" data-remove-local-class="${esc(c.id)}" title="Remove this browser copy after all class, roster, and grading changes have synchronized. Shared records stay on the server.">Remove local copy</button>`:'';
  return `<div class="classRow"><div><div class="rowTitle">${esc(c.name||'Untitled Class')} <span class="statusPill ${life}">${statusText(life)}</span> ${cloudSyncBadge(c)}</div><div class="rowSub">${esc(cmd)} · ${esc(loc)} · Tier ${c.tierId} ${esc(t.shortName)}<br>${esc(c.roster||'No roster #')} · ${esc(c.scenario||'Scenario not named')} · ${st.completed}/${st.total} finalized · ${st.qualified} qualified${c.closedAt?` · Closed ${new Date(c.closedAt).toLocaleDateString()}`:''}</div></div><div class="rowActions"><button class="action compact" data-open-class="${esc(c.id)}">${isClassClosed(c)?'View':'Open'}</button>${remove}</div></div>`;
}
function unverifiedLocalClasses(){return db.classes.filter(c=>!c.cloudSync?.createdBy&&!c.created_by&&!c.localCreatedByUserId);}
function renderLocalRecoveryNotice(){
  const count=unverifiedLocalClasses().length,active=(window.RAPS_PERMISSIONS?.activeMemberships()||[]).length>0;
  for(const [target,id] of [['classList','localOwnershipRecoveryNotice'],['manageClassList','localOwnershipRecoveryManageNotice']]){
    const list=$(target);if(!list)continue;
    let notice=$(id);if(!notice){notice=document.createElement('div');notice.id=id;notice.className='helper localRecoveryNotice';notice.setAttribute('role','status');list.before(notice);}
    notice.classList.toggle('hidden',!active||!count);
    notice.innerHTML=active&&count?`<b>${count} local class${count===1?' needs':'es need'} ownership verification.</b> Reconnect and use Sync Classes to verify server ownership. Unsynced records remain on this device. An Enterprise Administrator can review or export a recovery backup.${hasEnterpriseAccess()?' <button class="ghost small" data-export-local-recovery>Export recovery backup</button>':''}`:'';
  }
  document.querySelectorAll('[data-export-local-recovery]').forEach(button=>button.onclick=async()=>{
    if(!hasEnterpriseAccess())return;
    const token=window.RAPS_PERMISSIONS.snapshot();
    const records=unverifiedLocalClasses();if(!records.length)return;
    if(!window.RAPS_PERMISSIONS.isCurrent(token)||!hasEnterpriseAccess())return;
    await saveFile('TCCC_Unverified_Local_Recovery.json',bytes(JSON.stringify({type:'TCCC_LOCAL_RECOVERY_BACKUP',appVersion:APP_VERSION,classes:records},null,2)),'application/json');
  });
}
function renderExcludedLocalCopies(){
  const list=$('manageClassList');if(!list)return;
  let panel=$('excludedLocalCopies');if(!panel){panel=document.createElement('div');panel.id='excludedLocalCopies';list.after(panel);}
  const active=(window.RAPS_PERMISSIONS?.activeMemberships()||[]).length>0,ids=active?getExcludedLocalClassIds():[];
  panel.classList.toggle('hidden',!ids.length);
  panel.innerHTML=ids.length?`<p class="helper">${ids.length} shared class cop${ids.length===1?'y is':'ies are'} removed from this browser. Automatic sync keeps them removed. Loading a copy checks your current server permissions.</p>${ids.map(id=>`<div class="classRow"><div class="rowSub">Class ${esc(id)}</div><div class="rowActions"><button class="action compact" data-reload-local-class="${esc(id)}">Load local copy</button></div></div>`).join('')}`:'';
  panel.querySelectorAll('[data-reload-local-class]').forEach(button=>button.onclick=async()=>{
    const permissions=window.RAPS_PERMISSIONS,token=permissions?.snapshot?.(),id=button.dataset.reloadLocalClass;
    if(!permissions?.isCurrent(token)){alert('Reconnect and sign in with an active training role to load this class.');return;}
    if(!window.RAPS_CLASS_SYNC?.loadClass){alert('Class loading is not ready. Reload RaPS and try again.');return;}
    button.disabled=true;
    try{
      const loaded=await window.RAPS_CLASS_SYNC.loadClass(id);
      if(!permissions.isCurrent(token))return;
      if(!loaded)throw new Error('The server did not grant access to this class.');
      await window.RAPS_ROSTER_SYNC?.pullRosterAndShells?.();
      if(!permissions.isCurrent(token))return;
      await window.RAPS_GRADING_SYNC?.pullAll?.();
      if(permissions.isCurrent(token))renderHome();
    }catch(error){if(permissions.isCurrent(token))alert(`Class could not be loaded: ${error.message||error}`);}
    finally{if(button.isConnected)button.disabled=false;}
  });
}
function renderHome(){
  discardExcludedCleanCopies();
  const visible=db.classes.filter(c=>canAccessClass('readClass',c,{online:false}));
  const active=visible.filter(c=>!c.deletedAt),trash=visible.filter(c=>c.deletedAt),enterprise=hasEnterpriseAccess();
  active.forEach(ensureLocationFields);
  $('classCount').textContent=`${active.length} class${active.length===1?'':'es'}`;
  $('classList').innerHTML=active.length?active.map(c=>homeClassRow(c)).join(''):'<div class="empty">No local classes are available for your active account. Create a class or load an authorized shared class to begin.</div>';
  if($('manageClassList'))$('manageClassList').innerHTML=active.length?active.map(c=>homeClassRow(c,true)).join(''):$('classList').innerHTML;
  const canCreate=(window.RAPS_PERMISSIONS?.activeMemberships()||[]).length>0;
  if($('newClassBtn'))$('newClassBtn').disabled=!canCreate;
  if($('importBackupBtn'))$('importBackupBtn').disabled=!canCreate;
  $('trashCard').classList.toggle('hidden',!enterprise||trash.length===0);
  $('trashCount').textContent=enterprise?`${trash.length}`:'0';
  $('trashList').innerHTML=enterprise?trash.map(c=>`<div class="classRow"><div><div class="rowTitle">${esc(c.name)} <span class="statusPill trash">Trash</span> ${cloudSyncBadge(c)}</div><div class="rowSub">Removed ${new Date(c.deletedAt).toLocaleString()}${c.cloudSync?.error?`<br>${esc(c.cloudSync.error)}`:''}</div></div><div class="rowActions"><button class="action compact" data-restore-class="${c.id}">Restore across devices</button><button class="ghost small danger" data-purge-class="${c.id}">Remove local copy</button></div></div>`).join(''):'';
  document.querySelectorAll('[data-open-class]').forEach(b=>b.onclick=()=>openClass(b.dataset.openClass));
  if(enterprise){
    document.querySelectorAll('[data-restore-class]').forEach(b=>b.onclick=()=>restoreDeletedClass(b.dataset.restoreClass));
    document.querySelectorAll('[data-purge-class]').forEach(b=>b.onclick=()=>purgeDeletedClass(b.dataset.purgeClass,b));
    document.querySelectorAll('[data-remove-local-class]').forEach(b=>b.onclick=()=>removeLocalClassCopy(b.dataset.removeLocalClass,b));
  }
  renderLocalRecoveryNotice();renderExcludedLocalCopies();
  renderManagementDashboard();
  setHomeArea(homeArea);
}
function restoreDeletedClass(id){
  if(!hasEnterpriseAccess()){alert('Enterprise Administrator access is required to restore deleted classes.');return;}
  const c=db.classes.find(x=>x.id===id);if(!c)return;
  if(!requireClassAccess('restoreClass',c))return;
  if(isClassClosed(c)){alert('Closed classes are retention records and are not restored through Local Trash. Open the closed class and use the audited archive controls instead.');return;}
  if(queueTrashAction(c,'restore'))renderHome();
}
function purgeDeletedClass(id,button){
  return removeLocalClassCopy(id,button);
}
function localGradingCopyConfirmed(a,proof){
  const grading=proof||a.cloudGrading||{},signature=window.RAPS_GRADING_SYNC?.localGradingSignature;
  return grading.status==='synced'&&grading.syncedByUserId===currentCloudUserId()
    &&!!grading.baseGradingSignature&&!!signature&&signature(a)===grading.baseGradingSignature;
}
function localCopyRemovalIssue(c,{checkGrading=true,gradingProofs}={}){
  const state=c?.cloudSync||{};
  if(!c?.id||state.enabled!==true)return 'This class has not been saved to the server. Sync the class before removing its local copy.';
  if(readTrashOutbox(c.id)||state.trashAction)return 'Sync the pending shared deletion or restoration before removing this local copy.';
  if(state.status!=='synced'||!state.baseMetadataSignature||!window.RAPS_CLASS_SYNC?.classMetadataSignature||window.RAPS_CLASS_SYNC.classMetadataSignature(c)!==state.baseMetadataSignature)return 'Class changes are not fully synchronized. Use Sync Classes and resolve any errors or conflicts first.';
  if(c.cloudRosterSync?.status!=='synced'||c.cloudRosterSync.syncedByUserId!==currentCloudUserId()||!c.cloudRosterSync?.syncedRosterSignature||localRosterSignature(c)!==c.cloudRosterSync.syncedRosterSignature)return 'The server has not confirmed this exact roster for your account. Use Sync Classes before removing the local copy.';
  for(const s of c.students||[]){
    for(const a of Object.values(s.attempts||{}).filter(Boolean)){
      if(a.startedAt&&!a.finalizedAt&&!a.voidedAt)return 'An assessment is still in progress. Finalize or void it before removing this local copy.';
      if(a.cloudShellOnly)continue;
      if(checkGrading&&!localGradingCopyConfirmed(a,gradingProofs?.get(a)))return 'Grading records have not been fully confirmed on the server for your account. Use Sync Classes and resolve any grading errors or conflicts first.';
    }
  }
  return '';
}
async function removeLocalClassCopy(id,button){
  if(!hasEnterpriseAccess()){alert('Enterprise Administrator access is required to remove local class copies.');return;}
  const c=db.classes.find(x=>x.id===id);if(!c)return;
  if(!requireClassAccess('readClass',c))return;
  const gradingProofs=new Map();
  let issue=localCopyRemovalIssue(c);
  const verify=window.RAPS_GRADING_SYNC?.verifyEvaluationForLocalRemoval;
  if(issue&&!localCopyRemovalIssue(c,{checkGrading:false})&&verify){
    const label=button?.textContent;
    if(button){button.disabled=true;button.textContent='Checking server…';}
    try{
      const context=classPermissionContext(c,'readClass',{view:false});
      for(const s of c.students||[]){
        for(const a of Object.values(s.attempts||{}).filter(Boolean)){
          if(a.cloudShellOnly||localGradingCopyConfirmed(a))continue;
          const proof=await verify(c,s,a);
          if(!proof){
            const recovery=c.deletedAt?'To review it, use Restore across devices; this also makes the shared class visible again on other devices.':'Open the class to review grading conflicts or export a backup before retrying.';
            alert('This local assessment could not be matched to the finalized server record. The local copy was kept. '+recovery);return;
          }
          gradingProofs.set(a,proof);
          context.check();
        }
      }
      issue=localCopyRemovalIssue(c,{gradingProofs});
    }catch(error){
      alert('The server could not verify this local copy, so it was kept. '+(error?.message||error));return;
    }finally{
      if(button?.isConnected){button.disabled=false;button.textContent=label;}
    }
  }
  if(issue){alert(issue);return;}
  const token=prompt(`Remove the local copy of "${c.name}" from this browser/device?\n\nShared classes, assessment records, and server archives will remain on the NUC and other devices. Automatic sync will leave this copy removed. Use Load Local Copy under Manage Training to load it again.\n\nType REMOVE LOCAL to continue.`);
  if(token!=='REMOVE LOCAL')return;
  if(!hasEnterpriseAccess()||!requireClassAccess('readClass',c))return;
  const latestIssue=localCopyRemovalIssue(c,{gradingProofs});if(latestIssue){alert(latestIssue);return;}
  let previous=null;
  try{
    const saved=JSON.parse(localStorage.getItem(DB_KEY));
    const cachedClass=saved?.classes?.find(x=>x.id===id);
    // A class archived to durable storage is not in the cache; compare in memory.
    const savedClass=cachedClass?.archivedToDevice?c:cachedClass;
    if(!savedClass||JSON.stringify(savedClass)!==JSON.stringify(c)){alert('This class changed in another tab. Reload RaPS and sync before removing its local copy.');return;}
    previous=localStorage.getItem(LOCAL_COPY_EXCLUSION_PREFIX+id);
    localStorage.setItem(LOCAL_COPY_EXCLUSION_PREFIX+id,JSON.stringify({classId:id,userId:currentCloudUserId(),removedAt:now()}));
    const nextDb={...saved,classes:saved.classes.filter(x=>x.id!==id&&!x.archivedToDevice).concat(db.classes.filter(x=>x.id!==id&&saved.classes.some(y=>y.id===x.id&&y.archivedToDevice)))};
    try{writeDbSnapshot(nextDb);}
    catch(error){if(previous===null)clearLocalCopyHidden(id);else localStorage.setItem(LOCAL_COPY_EXCLUSION_PREFIX+id,previous);throw error;}
    db=normalizeDb(nextDb)||nextDb;
  }catch{alert('The local copy was kept because browser storage could not save its removal. Free storage and try again.');return;}
  if(currentClassId===id)showHome();else renderHome();
  window.dispatchEvent(new CustomEvent('raps-local-copy-removed',{detail:{classId:id}}));
}
function openClass(id){releaseEvalWakeLock();const c=db.classes.find(x=>x.id===id);if(!c||c.deletedAt){renderHome();return;}if(!requireClassAccess('readClass',c,{online:false}))return;currentClassId=id;currentStudentId=null;renderClass();showView('classView');if(c.cloudSync?.enabled&&!isClassClosed(c)&&cloudReachable()&&now()-Number(c.closureGateStatus?.fetchedAt||0)>15000)void refreshClosureGate(id,{quiet:true});}
function finalStatusForStudent(s){
  const a1=s.attempts?.['1'],a2=s.attempts?.['2'];
  if(a2&&!a2.finalizedAt)return 'A2 IN PROGRESS';
  if(a1&&!a1.finalizedAt)return 'A1 IN PROGRESS';
  const best=a2?.finalizedAt?a2:a1?.finalizedAt?a1:null;
  return best?best.finalResult:'NOT STARTED';
}
// ---------- Student assignment ----------
// A Program Manager splits the roster among instructors (group labels, usually
// instructor names). Assignments sync with the class. Each device chooses
// which group is "mine": those students list first, and starting a student
// assigned to someone else asks for confirmation. Nothing is blocked.
const MY_GROUP_PREFIX='RAPS_MY_STUDENT_GROUP:';
function studentGroupOf(c,s){return String(c?.studentGroups?.[s?.id]||'');}
function studentGroupLabels(c){return [...new Set(Object.values(c?.studentGroups||{}).map(String).filter(Boolean))].sort((a,b)=>a.localeCompare(b));}
function myStudentGroup(c){
  try{const v=localStorage.getItem(MY_GROUP_PREFIX+c.id)||'';if(v&&studentGroupLabels(c).includes(v))return v;}catch{}
  // Default: a group named like the signed-in instructor.
  const name=String(window.RAPS_CLOUD?.profile?.display_name||'').trim().toLowerCase();
  return name?studentGroupLabels(c).find(l=>l.toLowerCase()===name||l.toLowerCase().includes(name)||name.includes(l.toLowerCase()))||'':'';
}
function setMyStudentGroup(c,label){try{if(label)localStorage.setItem(MY_GROUP_PREFIX+c.id,label);else localStorage.removeItem(MY_GROUP_PREFIX+c.id);}catch{}}
function assignmentWarning(c,s){
  const group=studentGroupOf(c,s),mine=myStudentGroup(c);
  return group&&mine&&group!==mine?`${s.rank?`${s.rank} `:''}${s.name} is assigned to ${group}, not ${mine}.\n\nGrading the same student on two phones creates a conflict. Start anyway?`:'';
}
function splitEvenly(students,labels){
  const out={};students.forEach((s,i)=>{out[s.id]=labels[i%labels.length];});return out;
}
function assignStudentsForm(){
  const c=cls();if(!c||isClassClosed(c)||!requireClassAccess('manageClass',c))return;
  const labels=studentGroupLabels(c);
  $('formModalTitle').textContent='Assign Students';
  const options=current=>['<option value="">Unassigned</option>',...labels.map(l=>`<option${l===current?' selected':''}>${esc(l)}</option>`)].join('');
  const rows=(c.students||[]).map(s=>`<label class="assignRow"><span>${esc(s.rank?`${s.rank} `:'')}${esc(s.name)}</span><select data-assign-student="${esc(s.id)}">${options(studentGroupOf(c,s))}</select></label>`).join('');
  $('formModalBody').innerHTML=`<p class="helper">Enter instructor names (or lanes), separated by commas, then split the roster evenly or adjust each student. Assignments sync to every phone with this class. Instructors can still grade anyone; RaPS only warns.</p>
    <div class="formGrid"><label class="full"><span>Instructors / groups</span><input id="assignLabels" value="${esc(labels.join(', '))}" placeholder="SSgt Alpha, TSgt Bravo, MSgt Charlie"></label></div>
    <div class="formActions"><button id="assignSplitBtn" class="action" type="button">Split evenly</button><button id="assignApplyLabelsBtn" class="ghost small" type="button">Update choices</button></div>
    <div id="assignRows" class="assignRows">${rows||'<p class="helper">Add students first.</p>'}</div>
    <div class="formActions"><button id="assignSaveBtn" class="action primary" type="button">Save assignments</button><button id="assignClearBtn" class="ghost small danger" type="button">Clear all</button></div>`;
  const parsed=()=>[...new Set($('assignLabels').value.split(',').map(x=>x.trim().slice(0,60)).filter(Boolean))];
  const refreshChoices=map=>{
    const next=parsed();
    document.querySelectorAll('[data-assign-student]').forEach(sel=>{
      const value=map?map[sel.dataset.assignStudent]||'':sel.value;
      sel.innerHTML=['<option value="">Unassigned</option>',...next.map(l=>`<option${l===value?' selected':''}>${esc(l)}</option>`)].join('');
    });
  };
  $('assignApplyLabelsBtn').onclick=()=>refreshChoices();
  $('assignSplitBtn').onclick=()=>{const l=parsed();if(!l.length){alert('Enter at least one instructor or group name.');return;}refreshChoices(splitEvenly(c.students||[],l));};
  $('assignClearBtn').onclick=()=>document.querySelectorAll('[data-assign-student]').forEach(sel=>{sel.value='';});
  $('assignSaveBtn').onclick=()=>{
    const live=cls();if(live?.id!==c.id||isClassClosed(live)||!requireClassAccess('manageClass',live))return;
    const map={};document.querySelectorAll('[data-assign-student]').forEach(sel=>{if(sel.value&&live.students.some(x=>x.id===sel.dataset.assignStudent))map[sel.dataset.assignStudent]=sel.value;});
    live.studentGroups=map;saveDb(live.id);closeModal('formModal');renderClass();
  };
  openModal('formModal');
}
function renderMyGroupPicker(c){
  const picker=$('myGroupPicker'),select=$('myGroupSelect'),chip=$('mineFilterChip');if(!picker||!select)return;
  const labels=studentGroupLabels(c),mine=myStudentGroup(c);
  picker.classList.toggle('hidden',!labels.length);chip?.classList.toggle('hidden',!labels.length||!mine);
  if(!labels.length&&rosterFilter==='mine')rosterFilter='all';
  select.innerHTML=['<option value="">All students</option>',...labels.map(l=>`<option${l===mine?' selected':''}>${esc(l)}</option>`)].join('');
  select.onchange=()=>{setMyStudentGroup(c,select.value);if(!select.value&&rosterFilter==='mine')rosterFilter='all';renderClass();};
}
function rosterMatches(s){
  const q=rosterSearchTerm.trim().toLowerCase();
  if(q&&!`${s.name||''} ${s.rank||''} ${s.trainingId||''}`.toLowerCase().includes(q))return false;
  if(rosterFilter==='mine'){const c=cls(),mine=myStudentGroup(c);return !!mine&&studentGroupOf(c,s)===mine;}
  const a1=s.attempts?.['1'],a2=s.attempts?.['2'],status=finalStatusForStudent(s);
  if(rosterFilter==='not-started')return !a1;
  if(rosterFilter==='in-progress')return !!((a1&&!a1.finalizedAt)||(a2&&!a2.finalizedAt));
  if(rosterFilter==='failed')return status==='FAIL';
  if(rosterFilter==='remediation')return !!(a1?.finalizedAt&&a1.finalResult==='FAIL'&&(!a2?.finalizedAt||a2.finalResult!=='PASS'));
  if(rosterFilter==='qualified')return status==='PASS';
  return true;
}
function median(nums){const a=nums.filter(Number.isFinite).sort((x,y)=>x-y);if(!a.length)return null;const m=Math.floor(a.length/2);return a.length%2?a[m]:(a[m-1]+a[m])/2;}
function criticalFailCount(t,a){return allItems(t).filter(i=>i.critical&&a?.ratings?.[i.id]==='fail').length;}
function matchedReassessmentStats(t,a1,a2){
  const out={failed:0,retested:0,pass:0,independent:0,assisted:0,unknown:0,repeatFail:0,nt:0,ungraded:0,pending:0};
  if(!a1?.finalizedAt)return out;
  allItems(t).filter(i=>a1.ratings?.[i.id]==='fail').forEach(i=>{
    out.failed++;
    if(!a2?.finalizedAt){out.pending++;return;}
    const result=a2.ratings?.[i.id],tags=a2.observations?.[i.id]?.tags||[];
    if(result==='pass'){
      out.retested++;out.pass++;
      if(tags.includes('prompted'))out.assisted++;
      else if(tags.includes('independent')&&!tags.includes('not-observed'))out.independent++;
      else out.unknown++;
    }else if(result==='fail'){out.retested++;out.repeatFail++;}
    else if(result==='nt')out.nt++;
    else out.ungraded++;
  });
  return out;
}
function classAnalytics(c,t){
  const a1Rows=(c.students||[]).map(s=>({s,a:s.attempts?.['1']})).filter(x=>x.a?.finalizedAt);
  const a1Pass=a1Rows.filter(x=>x.a.finalResult==='PASS').length,a1Fail=a1Rows.filter(x=>x.a.finalResult==='FAIL').length;
  const finals=(c.students||[]).map(s=>({s,a:finalAttemptForStudent(s)})).filter(x=>x.a);
  const finalPass=finals.filter(x=>x.a.finalResult==='PASS').length;
  const remediationEligible=(c.students||[]).filter(s=>s.attempts?.['1']?.finalizedAt&&s.attempts['1'].finalResult==='FAIL');
  const remediationStarted=remediationEligible.filter(s=>!!s.attempts?.['2']).length;
  const remediationFinal=remediationEligible.filter(s=>s.attempts?.['2']?.finalizedAt).length;
  const remediationPass=remediationEligible.filter(s=>s.attempts?.['2']?.finalizedAt&&s.attempts['2'].finalResult==='PASS').length;
  const criticalStudents=a1Rows.filter(x=>criticalFailCount(t,x.a)>0).length;
  let tested=0,nt=0; a1Rows.forEach(({a})=>allItems(t).forEach(i=>{const r=a.ratings[i.id];if(r==='pass'||r==='fail')tested++;else if(r==='nt')nt++;}));
  const attemptsToPass=finals.filter(x=>x.a.finalResult==='PASS').map(x=>x.a.attemptNo||1);
  const matched=matchedReassessmentStats(t,null,null);
  (c.students||[]).forEach(s=>{const row=matchedReassessmentStats(t,s.attempts?.['1'],s.attempts?.['2']);Object.keys(matched).forEach(k=>matched[k]+=row[k]);});
  return {a1Final:a1Rows.length,a1Pass,a1Fail,a1Rate:a1Rows.length?a1Pass/a1Rows.length:null,finalized:finals.length,finalPass,finalRate:finals.length?finalPass/finals.length:null,remediationEligible:remediationEligible.length,remediationStarted,remediationFinal,remediationPass,remediationRate:a1Rows.length?a1Fail/a1Rows.length:null,remediationSuccess:remediationFinal?remediationPass/remediationFinal:null,repeatFailureRate:remediationFinal?(remediationFinal-remediationPass)/remediationFinal:null,criticalStudents,criticalRate:a1Rows.length?criticalStudents/a1Rows.length:null,coverage:(tested+nt)?tested/(tested+nt):null,medianAttempts:median(attemptsToPass),matched};
}
function criterionGapStats(c,t){
  const arr=classAttempt1s(c),items=allItems(t);
  return items.map(i=>{let pass=0,fail=0,nt=0;arr.forEach(a=>{const r=a.ratings[i.id];if(r==='pass')pass++;else if(r==='fail')fail++;else if(r==='nt')nt++;});const tested=pass+fail,total=tested+nt;return {item:i,pass,fail,nt,tested,failRate:tested?fail/tested:null,ntRate:total?nt/total:null,coverage:total?tested/total:null};}).filter(x=>x.tested||x.nt).sort((a,b)=>(b.failRate??-1)-(a.failRate??-1)||b.tested-a.tested);
}
function rootCauseStats(c,t){
  const counts={},modes={},learners=new Set(),episodes=new Set();let total=0,classified=0,linkedObservations=0;
  const add=(map,label,learner,episode)=>{const row=map[label]||(map[label]={label,count:0,learners:new Set(),episodes:new Set()});row.count++;row.learners.add(learner);if(episode)row.episodes.add(episode);};
  (c.students||[]).forEach((s,index)=>{const a=s.attempts?.['1'];if(!a?.finalizedAt)return;const learner=s.id||`student-${index}`;
    allItems(t).forEach(i=>{if(a.ratings?.[i.id]!=='fail')return;const d=a.failureDetails?.[i.id]||{},episode=d.episodeId?`${learner}:${a.id||a.attemptNo||1}:${d.episodeId}`:'';
      const label=d.contributorLabel||d.contributor||'Not yet determined',mode=d.modeLabel||d.mode||'Unclassified';
      add(counts,label,learner,episode);add(modes,mode,learner,episode);learners.add(learner);if(episode){episodes.add(episode);linkedObservations++;}if(d.contributor)classified++;total++;
    });
  });
  const rowsFor=map=>Object.values(map).map(r=>({label:r.label,count:r.count,pct:total?r.count/total:0,learners:r.learners.size,episodes:r.episodes.size})).sort((a,b)=>b.count-a.count);
  return {total,classified,learners:learners.size,episodes:episodes.size,linkedObservations,unlinkedObservations:total-linkedObservations,rows:rowsFor(counts),modeRows:rowsFor(modes)};
}
function evaluatorSignalStats(c,t){
  const groups={};
  (c.students||[]).forEach(st=>{const a=st.attempts?.['1'];if(!a?.finalizedAt)return;const key=(a.evaluatorId||a.trainerSign||c.evaluatorId||c.leadEvaluator||'Unspecified').trim()||'Unspecified';const g=groups[key]||(groups[key]={evaluator:key,students:0,passObs:0,failObs:0,ntObs:0,criticalFailStudents:0});g.students++;let hasCrit=false;allItems(t).forEach(i=>{const r=a.ratings[i.id];if(r==='pass')g.passObs++;else if(r==='fail'){g.failObs++;if(i.critical)hasCrit=true;}else if(r==='nt')g.ntObs++;});if(hasCrit)g.criticalFailStudents++;});
  return Object.values(groups).map(g=>({...g,failRate:(g.passObs+g.failObs)?g.failObs/(g.passObs+g.failObs):null,ntRate:(g.passObs+g.failObs+g.ntObs)?g.ntObs/(g.passObs+g.failObs+g.ntObs):null,criticalRate:g.students?g.criticalFailStudents/g.students:null})).sort((a,b)=>b.students-a.students);
}
function sectionHeatStatus(sec,a){
  if(!a?.finalizedAt)return {cls:'heat-none',label:'—',title:'No finalized Attempt 1'};
  let pass=0,fail=0,nt=0;sec.items.forEach(i=>{const r=a.ratings[i.id];if(r==='pass')pass++;else if(r==='fail')fail++;else if(r==='nt')nt++;});
  if(fail)return {cls:'heat-fail',label:'FAIL',title:`${pass} pass · ${fail} fail · ${nt} NT`};
  if(pass)return {cls:'heat-pass',label:'PASS',title:`${pass} pass · ${nt} NT`};
  if(nt)return {cls:'heat-nt',label:'NT',title:`${nt} NT · no tested criteria`};
  return {cls:'heat-none',label:'—',title:'No data'};
}
function renderClassAnalytics(c,t){
  const a=classAnalytics(c,t),fmtPct=x=>x==null?'—':`${Math.round(x*100)}%`;
  $('classAnalyticsKpis').innerHTML=[
    ['Students',c.students.length,'Roster size'],['First-pass',fmtPct(a.a1Rate),`${a.a1Pass}/${a.a1Final||0} A1 PASS`],['Final pass',fmtPct(a.finalRate),`${a.finalPass}/${a.finalized||0} qualified`],['Remediation',fmtPct(a.remediationRate),`${a.remediationEligible} required A2`],['Remediation success',fmtPct(a.remediationSuccess),`${a.remediationPass}/${a.remediationFinal||0} finalized A2`],['Repeat failure',fmtPct(a.repeatFailureRate),`${Math.max(0,a.remediationFinal-a.remediationPass)}/${a.remediationFinal||0} persistent A2`],['Critical failure',fmtPct(a.criticalRate),`${a.criticalStudents} A1 students`],['Scenario coverage',fmtPct(a.coverage),'PASS/FAIL vs NT'],['Median attempts',a.medianAttempts==null?'—':String(a.medianAttempts),'to final PASS']
  ].map(([k,v,h])=>`<div class="analyticsKpi"><small>${esc(k)}</small><strong>${esc(v)}</strong><span>${esc(h)}</span></div>`).join('');
  const gaps=criterionGapStats(c,t).filter(x=>x.fail>0).slice(0,8);
  const coverageGaps=criterionGapStats(c,t).filter(x=>x.nt>0).sort((a,b)=>(b.ntRate??0)-(a.ntRate??0)||b.nt-a.nt).slice(0,5);
  $('classGapTable').innerHTML=(gaps.length?`<div class="analyticsTableWrap"><table class="analyticsTable"><thead><tr><th>Criterion</th><th>Tested</th><th>Pass when tested</th><th>Fail when tested</th><th>NT</th></tr></thead><tbody>${gaps.map(g=>`<tr><td><b>${esc(g.item.id)}</b>${g.item.critical?' <span class="crit tiny">CRITICAL</span>':''}<div>${esc(g.item.text)}</div></td><td>${fmtPct(g.coverage)} <small>(${g.tested}/${g.tested+g.nt})</small></td><td>${fmtPct(g.tested?g.pass/g.tested:null)}</td><td class="${g.failRate>=.25?'bad':g.failRate>=.1?'warnText':''}">${fmtPct(g.failRate)}</td><td>${fmtPct(g.ntRate)}</td></tr>`).join('')}</tbody></table></div>`:'<div class="analyticsEmpty">No failed criteria in finalized Attempt 1 evaluations.</div>')+(coverageGaps.length?`<h4 class="analyticsSubhead">Scenario coverage gaps — highest NT rate</h4><div class="analyticsTableWrap"><table class="analyticsTable coverageTable"><thead><tr><th>Criterion</th><th>Tested</th><th>Pass when tested</th><th>NT</th></tr></thead><tbody>${coverageGaps.map(g=>`<tr><td><b>${esc(g.item.id)}</b><div>${esc(g.item.text)}</div></td><td>${fmtPct(g.coverage)} <small>(${g.tested}/${g.tested+g.nt})</small></td><td>${fmtPct(g.tested?g.pass/g.tested:null)}</td><td>${fmtPct(g.ntRate)}</td></tr>`).join('')}</tbody></table></div>`:'');
  const roots=rootCauseStats(c,t);
  $('classRootCauses').innerHTML=roots.rows.length?`<div class="classificationRate">${roots.total} failed observations · ${roots.learners} learners affected<br>Contributor recorded: <b>${roots.total?Math.round(roots.classified/roots.total*100):0}%</b> (${roots.classified}/${roots.total})<br>${roots.episodes} explicitly linked episodes (${roots.linkedObservations} observations); ${roots.unlinkedObservations} observations unlinked. Contributor selections are hypotheses, not established causes.</div>${roots.rows.slice(0,8).map(r=>`<div class="rootCauseRow"><div><span>${esc(r.label)}</span><b>${Math.round(r.pct*100)}%</b></div><div class="rootCauseBar"><i style="width:${Math.max(3,Math.round(r.pct*100))}%"></i></div><small>${r.count} observations · ${r.learners} learners · ${r.episodes} linked episodes</small></div>`).join('')}<h4 class="analyticsSubhead">Observed failure modes</h4>${roots.modeRows.slice(0,6).map(r=>`<div class="rootCauseRow mode"><div><span>${esc(r.label)}</span><b>${Math.round(r.pct*100)}%</b></div><div class="rootCauseBar"><i style="width:${Math.max(3,Math.round(r.pct*100))}%"></i></div><small>${r.count} observations · ${r.learners} learners</small></div>`).join('')}`:'<div class="analyticsEmpty">No failed observations in finalized Attempt 1 evaluations.</div>';
  const compare=(c.students||[]).map(st=>{const a1=st.attempts?.['1'],fin=finalAttemptForStudent(st),s1=a1?scoreStats(t,a1):null,sf=fin?scoreStats(t,fin):null,matched=matchedReassessmentStats(t,a1,st.attempts?.['2']);return {st,a1,fin,s1,sf,matched,cf:a1?criticalFailCount(t,a1):0};});
  $('studentComparison').innerHTML=compare.length?`<p class="helper">Matched reassessment follows the same A1 failed criteria into finalized A2. Assistance must be explicitly documented. These observations do not establish retention or explain causation.</p><div class="analyticsTableWrap"><table class="analyticsTable studentCompare"><thead><tr><th>Student</th><th>A1</th><th>Final</th><th>Critical</th><th>Matched reassessment</th></tr></thead><tbody>${compare.map(x=>`<tr><td><b>${esc(x.st.rank?`${x.st.rank} `:'')}${esc(x.st.name)}</b></td><td>${x.a1?.finalizedAt?`${esc(x.a1.finalResult)} · ${x.s1.percentText}`:'—'}</td><td>${x.fin?`${esc(x.fin.finalResult)} · ${x.sf.percentText}`:'—'}</td><td>${x.cf}</td><td>${x.matched.failed?`${x.matched.pass}/${x.matched.failed} failed criteria now PASS<br><small>Independent ${x.matched.independent} · assisted ${x.matched.assisted} · assistance unknown ${x.matched.unknown}<br>Retested ${x.matched.retested}/${x.matched.failed} · repeat FAIL ${x.matched.repeatFail} · NT ${x.matched.nt} · ungraded ${x.matched.ungraded} · pending A2 ${x.matched.pending}</small>`:'No finalized A1 failures'}</td></tr>`).join('')}</tbody></table></div>`:'<div class="analyticsEmpty">No students loaded.</div>';
  $('classHeatmap').innerHTML=compare.length?`<div class="heatLegend"><span class="heat-pass">Pass</span><span class="heat-fail">Fail present</span><span class="heat-nt">NT only</span><span class="heat-none">No finalized A1</span></div><div class="heatScroll"><table class="heatTable"><thead><tr><th>Student</th>${t.sections.map(sec=>`<th title="${esc(sec.title)}">${esc(sec.code)}</th>`).join('')}</tr></thead><tbody>${compare.map(x=>`<tr><th>${esc(x.st.rank?`${x.st.rank} `:'')}${esc(x.st.name)}</th>${t.sections.map(sec=>{const h=sectionHeatStatus(sec,x.a1);return `<td class="${h.cls}" title="${esc(sec.code)} — ${esc(h.title)}">${h.label==='FAIL'?'●':h.label==='PASS'?'●':h.label==='NT'?'NT':'—'}</td>`;}).join('')}</tr>`).join('')}</tbody></table></div>`:'';
  const evalSignals=evaluatorSignalStats(c,t);$('evaluatorSignals').innerHTML=evalSignals.length?`<h3>Evaluator pattern signals <small>Descriptive only — not inter-rater agreement</small></h3><div class="analyticsTableWrap"><table class="analyticsTable evaluatorTable"><thead><tr><th>Evaluator</th><th>Students</th><th>Observation fail rate</th><th>NT rate</th><th>Critical-fail students</th></tr></thead><tbody>${evalSignals.map(g=>`<tr><td><b>${esc(g.evaluator)}</b></td><td>${g.students}</td><td>${fmtPct(g.failRate)}</td><td>${fmtPct(g.ntRate)}</td><td>${fmtPct(g.criticalRate)}</td></tr>`).join('')}</tbody></table></div>`:'';
}
function fmtRate(x){return x==null?'—':`${Math.round(x*100)}%`;}
function managementScopeClasses(){
  return db.classes.filter(c=>!c.deletedAt&&canAccessClass('readClass',c,{online:false})).filter(c=>{ensureLocationFields(c);return (!managementFilters.majcom||c.majcom===managementFilters.majcom)&&(!managementFilters.installationId||(managementFilters.installationId.startsWith('CUSTOM:')?(!c.homeInstallationId&&c.homeInstallationName===managementFilters.installationId.slice(7)):c.homeInstallationId===managementFilters.installationId))&&(!managementFilters.tierId||String(c.tierId)===managementFilters.tierId)&&(!managementFilters.courseType||c.courseType===managementFilters.courseType);});
}
function aggregateManagement(classes){
  const out={classes:classes.length,students:0,a1Final:0,a1Pass:0,finalized:0,finalPass:0,remediationEligible:0,remediationFinal:0,remediationPass:0,criticalStudents:0,failObs:0,classifiedFailObs:0,rootCounts:{},modeCounts:{},gaps:{}};
  classes.forEach(c=>{const t=c.tierSnapshot||TIERS[c.tierId];out.students+=(c.students||[]).length;(c.students||[]).forEach(st=>{
    const a1=st.attempts?.['1'];if(a1?.finalizedAt){out.a1Final++;if(a1.finalResult==='PASS')out.a1Pass++;if(criticalFailCount(t,a1)>0)out.criticalStudents++;if(a1.finalResult==='FAIL')out.remediationEligible++;
      t.sections.forEach(sec=>sec.items.forEach(i=>{const r=a1.ratings?.[i.id],key=`${c.tierId}:${i.id}`,g=out.gaps[key]||(out.gaps[key]={tierId:String(c.tierId),itemId:i.id,section:sec.code,text:i.text||'',critical:!!i.critical,pass:0,fail:0,nt:0});if(r==='pass')g.pass++;else if(r==='fail'){g.fail++;out.failObs++;const d=a1.failureDetails?.[i.id];if(d?.contributor){out.classifiedFailObs++;const lab=d.contributorLabel||d.contributor;out.rootCounts[lab]=(out.rootCounts[lab]||0)+1;}if(d?.mode){const lab=d.modeLabel||d.mode;out.modeCounts[lab]=(out.modeCounts[lab]||0)+1;}}else if(r==='nt')g.nt++;}));
    }
    const fin=finalAttemptForStudent(st);if(fin){out.finalized++;if(fin.finalResult==='PASS')out.finalPass++;}
    const a2=st.attempts?.['2'];if(a2?.finalizedAt){out.remediationFinal++;if(a2.finalResult==='PASS')out.remediationPass++;}
  });});
  out.a1Rate=out.a1Final?out.a1Pass/out.a1Final:null;out.finalRate=out.finalized?out.finalPass/out.finalized:null;out.remediationRate=out.a1Final?out.remediationEligible/out.a1Final:null;out.remediationSuccess=out.remediationFinal?out.remediationPass/out.remediationFinal:null;out.criticalRate=out.a1Final?out.criticalStudents/out.a1Final:null;out.rcaRate=out.failObs?out.classifiedFailObs/out.failObs:null;
  out.rootRows=Object.entries(out.rootCounts).map(([label,count])=>({label,count,pct:out.failObs?count/out.failObs:0})).sort((a,b)=>b.count-a.count);
  out.gapRows=Object.values(out.gaps).map(g=>{const tested=g.pass+g.fail,total=tested+g.nt;return {...g,tested,total,passRate:tested?g.pass/tested:null,failRate:tested?g.fail/tested:null,coverage:total?tested/total:null,ntRate:total?g.nt/total:null};}).filter(g=>g.fail>0).sort((a,b)=>(b.failRate??-1)-(a.failRate??-1)||b.tested-a.tested);
  return out;
}
function managementGroupRows(classes,kind){
  const groups={};classes.forEach(c=>{ensureLocationFields(c);let key,label,sub='';if(kind==='majcom'){key=c.majcom||'UNSPECIFIED';label=c.majcom?commandName(c.majcom):'Unspecified MAJCOM';}else{key=`${c.majcom||''}|${c.homeInstallationId||c.homeInstallationName||'UNSPECIFIED'}`;label=c.homeInstallationName||'Unspecified installation';sub=c.majcom?commandName(c.majcom):'MAJCOM not set';}const g=groups[key]||(groups[key]={key,label,sub,classes:[],bases:new Set()});g.classes.push(c);if(c.homeInstallationId||c.homeInstallationName)g.bases.add(c.homeInstallationId||c.homeInstallationName);});return Object.values(groups).map(g=>({...g,a:aggregateManagement(g.classes)})).sort((a,b)=>b.a.students-a.a.students||a.label.localeCompare(b.label));
}
function renderManagementFilters(classes){
  const cmdSel=$('managementMajcom'),instSel=$('managementInstallation');if(!cmdSel||!instSel)return;
  cmdSel.innerHTML=`<option value="">All MAJCOMs / commands</option>${(LOCATION_DATA.commands||[]).map(x=>`<option value="${esc(x.id)}" ${managementFilters.majcom===x.id?'selected':''}>${esc(x.name)}</option>`).join('')}`;
  const ids=new Set(classes.filter(c=>!managementFilters.majcom||c.majcom===managementFilters.majcom).map(c=>c.homeInstallationId).filter(Boolean));
  const listed=[...(LOCATION_DATA.installations||[]),...(LOCATION_DATA.legacyInstallations||[])].filter(i=>ids.has(i.id)).sort((a,b)=>installationDisplay(a).localeCompare(installationDisplay(b)));
  const customs=classes.filter(c=>(!managementFilters.majcom||c.majcom===managementFilters.majcom)&&!c.homeInstallationId&&c.homeInstallationName).map(c=>c.homeInstallationName).filter((v,i,a)=>a.indexOf(v)===i).sort();
  instSel.innerHTML=`<option value="">All home installations</option>${listed.map(i=>`<option value="${esc(i.id)}" ${managementFilters.installationId===i.id?'selected':''}>${esc(installationDisplay(i))}</option>`).join('')}${customs.map(n=>`<option value="CUSTOM:${esc(n)}">${esc(n)} (custom)</option>`).join('')}`;
  if(managementFilters.installationId&&!instSel.querySelector(`option[value="${CSS.escape(managementFilters.installationId)}"]`))managementFilters.installationId='';
  if($('managementTier'))$('managementTier').value=managementFilters.tierId;if($('managementCourseType'))$('managementCourseType').value=managementFilters.courseType;
}
function renderManagementDashboard(){
  if(!$('managementKpis'))return;const all=db.classes.filter(c=>!c.deletedAt&&canAccessClass('readClass',c,{online:false}));all.forEach(ensureLocationFields);renderManagementFilters(all);let scope=managementScopeClasses();
  const selectedInst=$('managementInstallation')?.value||managementFilters.installationId;
  const a=aggregateManagement(scope),maj=managementGroupRows(scope,'majcom'),inst=managementGroupRows(scope,'installation');
  const labels=[];if(managementFilters.majcom)labels.push(commandName(managementFilters.majcom));if(selectedInst)labels.push(selectedInst.startsWith('CUSTOM:')?selectedInst.slice(7):(installationById(selectedInst)?.name||selectedInst));if(managementFilters.tierId)labels.push(`Tier ${managementFilters.tierId}`);if(managementFilters.courseType)labels.push(managementFilters.courseType.replace(/-/g,' '));$('managementScopeLabel').textContent=labels.length?labels.join(' · '):'All local classes';
  $('managementKpis').innerHTML=[['Classes',a.classes,'In current scope'],['Students',a.students,'Rostered locally'],['First-pass',fmtRate(a.a1Rate),`${a.a1Pass}/${a.a1Final||0} finalized A1`],['Final pass',fmtRate(a.finalRate),`${a.finalPass}/${a.finalized||0} final`],['Remediation',fmtRate(a.remediationRate),`${a.remediationEligible} required A2`],['Remediation success',fmtRate(a.remediationSuccess),`${a.remediationPass}/${a.remediationFinal||0}`],['Critical failure',fmtRate(a.criticalRate),`${a.criticalStudents} A1 students`],['Contributor classified',fmtRate(a.rcaRate),`${a.classifiedFailObs}/${a.failObs||0} failed observations`]].map(([k,v,h])=>`<div class="analyticsKpi"><small>${esc(k)}</small><strong>${esc(v)}</strong><span>${esc(h)}</span></div>`).join('');
  $('managementMajcomTable').innerHTML=maj.length?`<h3>MAJCOM / command</h3><div class="analyticsTableWrap"><table class="analyticsTable"><thead><tr><th>MAJCOM</th><th>Bases</th><th>Classes</th><th>Students</th><th>First pass</th><th>Final pass</th><th>Critical</th><th>Contributor</th></tr></thead><tbody>${maj.map(g=>`<tr><td><b>${esc(g.label)}</b></td><td>${g.bases.size}</td><td>${g.a.classes}</td><td>${g.a.students}</td><td>${fmtRate(g.a.a1Rate)}</td><td>${fmtRate(g.a.finalRate)}</td><td>${fmtRate(g.a.criticalRate)}</td><td>${fmtRate(g.a.rcaRate)}</td></tr>`).join('')}</tbody></table></div>`:'<div class="analyticsEmpty">No classes in this scope.</div>';
  $('managementInstallationTable').innerHTML=inst.length?`<h3>Home installation</h3><div class="analyticsTableWrap"><table class="analyticsTable"><thead><tr><th>Installation</th><th>Supported command</th><th>Classes</th><th>Students</th><th>First pass</th><th>Final pass</th><th>Remed success</th><th>Critical</th><th>Top contributor</th></tr></thead><tbody>${inst.map(g=>`<tr><td><b>${esc(g.label)}</b></td><td>${esc(g.sub)}</td><td>${g.a.classes}</td><td>${g.a.students}</td><td>${fmtRate(g.a.a1Rate)}</td><td>${fmtRate(g.a.finalRate)}</td><td>${fmtRate(g.a.remediationSuccess)}</td><td>${fmtRate(g.a.criticalRate)}</td><td>${esc(g.a.rootRows[0]?.label||'—')}</td></tr>`).join('')}</tbody></table></div>`:'';
  $('managementRootCauses').innerHTML=a.rootRows.length?`<div class="classificationRate">Contributor classified: <b>${fmtRate(a.rcaRate)}</b> (${a.classifiedFailObs}/${a.failObs})</div>${a.rootRows.slice(0,8).map(r=>`<div class="rootCauseRow"><div><span>${esc(r.label)}</span><b>${r.count}</b></div><div class="rootCauseBar"><i style="width:${Math.max(3,Math.round(r.pct*100))}%"></i></div></div>`).join('')}`:'<div class="analyticsEmpty">No observed performance-contributor classifications in this scope.</div>';
  $('managementGapTable').innerHTML=a.gapRows.length?`<div class="analyticsTableWrap"><table class="analyticsTable"><thead><tr><th>Tier / criterion</th><th>Tested</th><th>Pass when tested</th><th>Fail when tested</th><th>NT</th></tr></thead><tbody>${a.gapRows.slice(0,10).map(g=>`<tr><td><b>T${esc(g.tierId)} · ${esc(g.itemId)}</b>${g.critical?' <span class="crit tiny">CRITICAL</span>':''}<div>${esc(g.text)}</div></td><td>${fmtRate(g.coverage)} <small>(${g.tested}/${g.total})</small></td><td>${fmtRate(g.passRate)}</td><td class="${g.failRate>=.25?'bad':g.failRate>=.1?'warnText':''}">${fmtRate(g.failRate)}</td><td>${fmtRate(g.ntRate)}</td></tr>`).join('')}</tbody></table></div>`:'<div class="analyticsEmpty">No failed finalized Attempt 1 criteria in this scope.</div>';
  const missingMaj=scope.filter(c=>!c.majcom).length,missingBase=scope.filter(c=>!c.homeInstallationId&&!c.homeInstallationName).length,custom=scope.filter(c=>!c.homeInstallationId&&c.homeInstallationName).length,missingRca=Math.max(0,a.failObs-a.classifiedFailObs);
  $('managementDataQuality').innerHTML=`<h3>Data quality</h3><div class="dataQualityGrid"><div class="dataQualityItem ${missingMaj?'bad':'good'}"><b>${missingMaj}</b><span>classes missing MAJCOM</span></div><div class="dataQualityItem ${missingBase?'bad':'good'}"><b>${missingBase}</b><span>classes missing home installation</span></div><div class="dataQualityItem ${custom?'warn':'good'}"><b>${custom}</b><span>custom / not-listed installations</span></div><div class="dataQualityItem ${missingRca?'warn':'good'}"><b>${missingRca}</b><span>failed observations missing contributor</span></div></div><small>Location and performance-contributor completeness directly affect installation/MAJCOM comparisons. Local analytics are descriptive and are not an authoritative DAF system of record.</small>`;
}
async function renderClosedArchiveStatus(c){
  const panel=$('closedArchiveStatus'),deleteBtn=$('deleteClassBtn');
  if(!panel)return;
  if(!c||!isClassClosed(c)){
    panel.classList.add('hidden');panel.removeAttribute('data-state');panel.innerHTML='';
    return;
  }
  panel.classList.remove('hidden');
  if(!hasEnterpriseAccess()||!canAccessClass('readClass',c)){
    panel.dataset.state='retained';
    panel.innerHTML='<b>Server retention enabled</b><span>Closed classes are automatically archived as CSV on the RaPS NUC in monthly folders. Archive deletion is restricted to Enterprise Administrator access.</span>';
    return;
  }
  if(deleteBtn){deleteBtn.classList.remove('hidden');deleteBtn.textContent='Request Archive Deletion';deleteBtn.disabled=true;}
  const cloud=window.RAPS_CLOUD,client=currentCloudClient();
  if(!cloud?.connected||!client){
    panel.dataset.state='offline';
    panel.innerHTML='<b>ARCHIVE Status unavailable offline</b><span>The closed class remains locked. Reconnect to verify the NUC archive or request deletion.</span>';
    return;
  }
  panel.dataset.state='checking';
  panel.innerHTML='<b>Checking server archive</b><span>Verifying closed-class retention on the RaPS NUC…</span>';
  const context=classPermissionContext(c,'deleteClass');
  let result;
  try{result=await client.from('closed_class_archives')
    .select('original_class_id,archive_status,closed_at,archived_at,sha256,size_bytes,deletion_requested_at,deletion_reason,deleted_at,worker_error')
    .eq('original_class_id',c.id)
    .maybeSingle();
    context.check();
  }catch(error){
    if(!window.RAPS_PERMISSIONS?.isCurrent(context.token)||currentClassId!==c.id)return;
    panel.dataset.state='error';panel.innerHTML=`<b>Archive status error</b><span>${esc(error.message||error)}</span>`;return;
  }
  const {data,error}=result;
  if(error){
    panel.dataset.state='error';
    panel.innerHTML=`<b>Archive status error</b><span>${esc(error.message||String(error))}</span>`;
    return;
  }
  if(!data){
    panel.dataset.state='pending';
    panel.innerHTML='<b>Archive pending</b><span>The class is closed. The server archive record will appear after cloud grading sync completes and the archive worker validates the class.</span>';
    return;
  }
  const status=String(data.archive_status||'pending');
  panel.dataset.state=status;
  if(deleteBtn){
    deleteBtn.disabled=status!=='archived';
    deleteBtn.classList.toggle('hidden',status==='deleted');
    deleteBtn.textContent=status==='deletion_requested'?'Archive Deletion Requested':status==='deleted'?'Archive Deleted':'Request Archive Deletion';
  }
  if(status==='archived'){
    panel.innerHTML=`<b>SERVER ARCHIVE: ARCHIVED</b><span>Archived ${esc(archiveDate(data.archived_at))} · ${Number(data.size_bytes||0).toLocaleString()} bytes · SHA-256 ${esc(archiveIntegrityShort(data.sha256))}</span>`;
  }else if(status==='deletion_requested'){
    panel.innerHTML=`<b>SERVER ARCHIVE: Deletion requested</b><span>Requested ${esc(archiveDate(data.deletion_requested_at))}${data.deletion_reason?` · Reason: ${esc(data.deletion_reason)}`:''}. The archive worker will perform and audit the filesystem deletion.</span>`;
  }else if(status==='deleted'){
    panel.innerHTML=`<b>SERVER ARCHIVE: DELETED</b><span>Deleted ${esc(archiveDate(data.deleted_at))}. The deletion request and worker action remain in the audit log.</span>`;
  }else if(status==='error'){
    panel.innerHTML=`<b>SERVER ARCHIVE: ERROR</b><span>${esc(data.worker_error||'The archive worker reported an error. Enterprise review is required.')}</span>`;
  }else{
    panel.innerHTML='<b>SERVER ARCHIVE: PENDING</b><span>The NUC archive worker is waiting for the class/event/evaluation data to finish syncing.</span>';
  }
}
async function requestClosedClassArchiveDeletion(c){
  if(!c||!isClassClosed(c))return;
  if(!hasEnterpriseAccess()){alert('Only an Enterprise Administrator may request deletion of a closed-class archive.');return;}
  if(!requireClassAccess('deleteClass',c))return;
  const context=classPermissionContext(c,'deleteClass');
  const cloud=window.RAPS_CLOUD,client=currentCloudClient();
  if(!cloud?.connected||!client){alert('Archive deletion requires an online Enterprise session. Reconnect and try again.');return;}
  const reason=prompt(`ENTERPRISE ARCHIVE DELETION REQUEST\n\nClass: ${c.name||'Untitled Class'}\n\nEnter the required deletion reason:`);
  if(!reason||!reason.trim())return;
  const token=prompt('This permanently removes the retained CSV from the NUC after the server worker processes the request.\n\nType DELETE ARCHIVE to continue.');
  if(token!=='DELETE ARCHIVE')return;
  try{
    context.check();
    const {error}=await client.rpc('request_closed_class_archive_deletion',{p_class_id:c.id,p_reason:reason.trim()});
    context.check();
    if(error)throw error;
    alert('Archive deletion request accepted. The NUC archive worker will perform and audit the deletion.');
    await renderClosedArchiveStatus(c);
  }catch(error){
    if(!window.RAPS_PERMISSIONS?.isCurrent(context.token)||currentClassId!==c.id)return;
    alert(`Archive deletion request failed:\n${error.message||error}`);await renderClosedArchiveStatus(c);
  }
}

function renderClass(){
  const c=cls();if(!c||c.deletedAt)return showHome();
  if(!canAccessClass('readClass',c,{online:false}))return showHome();
  const t=tier(),stats=classStats(c);
  const closed=isClassClosed(c),life=lifecycleStatus(c);
  $('classTitle').textContent=c.name||'TCCC Class';
  $('classSub').textContent=`Tier ${c.tierId} — ${t.name} · ${t.source}`;
  $('classState').textContent=statusText(life);$('classState').className=`statusPill ${life.toLowerCase()}`;
  ensureLocationFields(c);const home=installationById(c.homeInstallationId);
  const rosterCloud=c.cloudRosterSync||{};const rosterCloudLabel=!c.cloudSync?.enabled?'Local only':rosterCloud.status==='synced'?'Synced':rosterCloud.status==='error'?'Sync error':rosterCloud.status==='offline'?'Offline':rosterCloud.status==='pending'?'Pending':rosterCloud.status==='conflict'?'Blocked by class conflict':'Not synced';
  const classCloud=c.cloudSync||{};const classCloudLabel=!classCloud.enabled?'Local only':classCloud.status==='synced'?'Synced':classCloud.status==='syncing'?'Syncing':classCloud.status==='conflict'?'CONFLICT':classCloud.status==='error'?'Sync error':classCloud.status==='offline'?'Offline':classCloud.status==='pending'?'Pending':'Not synced';
  $('classMeta').innerHTML=[['Roster',c.roster||'—'],['Class cloud',classCloudLabel],['Roster cloud',rosterCloudLabel],['Course type',optionLabel(COURSE_TYPES,c.courseType||'initial')],['Supported MAJCOM',c.majcom?commandName(c.majcom):'—'],['Home installation',c.homeInstallationName||'—'],['Host command',home?.hostCommand?commandName(home.hostCommand):'—'],['Unit / organization',c.unit||'—'],['Training location',c.trainingLocationName||'—'],['Site code',c.siteCode||'—'],['Exercise / event',c.exercise||'—'],['Scenario',`${c.scenario||'—'} · v${c.scenarioVersion||'1'}`],['Scenario difficulty',optionLabel(SCENARIO_DIFFICULTIES,c.scenarioDifficulty||'standard')],['Scenario profile',c.scenarioProfile||'—'],['Date',c.date||'—'],['Lead evaluator',c.leadEvaluator||'—'],['Evaluator ID',c.evaluatorId||'—'],['Curriculum ID',c.curriculumId||`TCCC-TIER${c.tierId}`],['Content',c.contentVersion||t.source],['Status',statusText(life)],['Closed',c.closedAt?`${new Date(c.closedAt).toLocaleString()}${c.closedBy?` · ${c.closedBy}`:''}`:'—']].map(([a,b])=>{const empty=b==='—'||b==='';return `<div class="metaCell${empty?' isEmpty':''}"><small>${esc(a)}</small><b>${empty?'Not set':esc(b)}</b></div>`;}).join('');
  const items=allItems(t),critical=items.filter(i=>i.critical).length,noncrit=items.filter(i=>!i.critical).length;
  $('scenarioCoverage').textContent=`${critical} critical required · ${noncrit-(c.scenarioNT||[]).length}/${noncrit} noncritical active`;
  $('scenarioBtn').textContent=closed?'Scenario NT (closed)':hasStartedClass(c)?'View scenario NT (locked)':'Configure scenario NT';
  renderMyGroupPicker(c);
  const mine=myStudentGroup(c);
  const visibleStudents=c.students.filter(rosterMatches).map((s,i)=>({s,i})).sort((x,y)=>(mine?(studentGroupOf(c,y.s)===mine)-(studentGroupOf(c,x.s)===mine):0)||x.i-y.i).map(x=>x.s);
  $('rosterCount').textContent=`${visibleStudents.length}/${stats.total} shown · ${stats.completed} finalized`;
  renderActiveEvaluationLockBanner();
  renderRosterNotice(c);
  $('rosterList').innerHTML=visibleStudents.length?visibleStudents.map(s=>rosterRow(c,s)).join(''):c.students.length?'<div class="empty">No students match the current roster filter.</div>':'<div class="empty">No students loaded. Add a student or import a CSV roster.</div>';
  if($('rosterSearch'))$('rosterSearch').value=rosterSearchTerm;
  document.querySelectorAll('[data-roster-filter]').forEach(b=>b.classList.toggle('active',b.dataset.rosterFilter===rosterFilter));
  renderClassAnalytics(c,t);
  if($('analyticsScope'))$('analyticsScope').textContent=`${classAttempt1s(c).length} finalized A1 · normalized rates`;
  $('editClassBtn').disabled=closed||!canAccessClass('manageClass',c);$('scenarioBtn').disabled=closed||!canAccessClass('manageClass',c);$('addStudentBtn').disabled=closed||!canAccessClass('manageRoster',c);$('importRosterBtn').disabled=closed||!canAccessClass('manageRoster',c);if($('assignStudentsBtn')){$('assignStudentsBtn').disabled=closed||!canAccessClass('manageClass',c);$('assignStudentsBtn').classList.toggle('hidden',!canAccessClass('manageClass',c,{online:false}));}
  const classConflictBtn=$('resolveClassConflictBtn');
  if(classConflictBtn){
    const conflicted=!closed&&canAccessClass('manageClass',c)&&String(c.cloudSync?.status||'')==='conflict';
    classConflictBtn.classList.toggle('hidden',!conflicted);
    classConflictBtn.disabled=!conflicted;
    classConflictBtn.title=c.cloudSync?.error||'Resolve class metadata conflict';
  }
  renderClosureGate(c);
  renderOfflineReady(c);
  const closeBtn=$('closeClassBtn'),canClose=hasClassCloseAccess();if(closeBtn){closeBtn.classList.toggle('hidden',closed||!canClose);closeBtn.disabled=!canClose;closeBtn.textContent='Verify & Close Class';}$('closedBanner').classList.toggle('hidden',!closed);
  const deleteBtn=$('deleteClassBtn');
  if(deleteBtn){
    deleteBtn.classList.toggle('hidden',!hasEnterpriseAccess());
    deleteBtn.textContent=closed?'Request Archive Deletion':'Delete Class';
    deleteBtn.disabled=closed;
  }
  if(closed)$('closedBannerText').textContent=`Closed ${new Date(c.closedAt).toLocaleString()}. This class is locked for retention, remains available for viewing/export, and is archived automatically on the RaPS NUC after cloud sync completes.`;
  else if($('closedArchiveStatus')){$('closedArchiveStatus').classList.add('hidden');$('closedArchiveStatus').innerHTML='';}
  bindRosterRows();
  void renderClosedArchiveStatus(c);
}
function gradingSyncBadge(a){
  if(!a)return '';
  if(a.cloudShellOnly)return '<span class="gradeSyncBadge shell">Cloud shell</span>';
  const sync=String(a.cloudGrading?.status||'').toLowerCase(),why=esc(a.cloudGrading?.error||'');
  if(sync==='conflict'&&a.syncConflict)return `<span class="gradeSyncBadge conflict" title="${why}">Sync conflict · review</span>`;
  if(a.waitingForAttempt1)return `<span class="gradeSyncBadge offline" title="${why}">Retest · waiting for A1 sync</span>`;
  if(a.pendingServerFinalization)return `<span class="gradeSyncBadge offline" title="${why||'Finalized on this device. Use Sync classes with a connection.'}">Finalized · awaiting sync</span>`;
  if(a.pendingServerClaim)return `<span class="gradeSyncBadge offline" title="${why||'Started offline. Use Sync classes with a connection.'}">Offline · not yet synced</span>`;
  if(a.serverResultDiffers)return `<span class="gradeSyncBadge conflict" title="${why}">Server result differs · review</span>`;
  const st=String(a.cloudGrading?.status||'local').toLowerCase();
  const label=st==='synced'?'Grades synced':st==='syncing'?'Grades syncing':st==='conflict'?'Grade conflict':st==='error'?'Grade sync error':st==='offline'?'Grades offline':'Grades on device';
  return `<span class="gradeSyncBadge ${esc(st)}" title="${esc(a.cloudGrading?.error||'')}">${label}</span>`;
}
function rosterRow(c,s){
  const a1=s.attempts?.['1'],a2=s.attempts?.['2'],closed=isClassClosed(c),lock=findActiveEvaluationLock();
  const canEvaluate=canAccessClass('evaluate',c,{online:false});
  const best=a2?.finalizedAt?a2:a1?.finalizedAt?a1:null;
  const status=a2&&!a2.finalizedAt?'A2 IN PROGRESS':a1&&!a1.finalizedAt?'A1 IN PROGRESS':best?`${best.finalResult}${best.pendingServerFinalization?' · ON DEVICE':''}`:'NOT STARTED';
  const clsx=best?.finalResult==='PASS'&&status.startsWith('PASS')?'pass':best?.finalResult==='FAIL'&&status.startsWith('FAIL')?'fail':status.includes('IN PROGRESS')?'progress':'';
  const closing=closureCheckInBlock(c);
  const attrs=attemptNo=>{
    if(!lock)return '';
    if(evaluationTargetMatchesLock(lock,c.id,s.id,attemptNo))return '';
    return ' disabled aria-disabled="true" title="Finalize or Void the active evaluation before opening another assessment."';
  };
  const label=(attemptNo,normal)=>evaluationTargetMatchesLock(lock,c.id,s.id,attemptNo)?'Resume current evaluation':normal;
  let buttons='';
  if(closed){
    if(a1)buttons+=`<button class="action compact" data-start="${s.id}" data-attempt="1"${attrs(1)}>${label(1,'View A1')}</button>`;
    if(a2)buttons+=` <button class="action compact" data-start="${s.id}" data-attempt="2"${attrs(2)}>${label(2,'View A2')}</button>`;
    if(!a1&&!a2)buttons='<span class="rowSub">No evaluation</span>';
  }else{
    const lockedTitle=closing?` disabled aria-disabled="true" title="${esc(closing)}"`:'';
    if(!a1&&a2)buttons='<span class="rowSub">A1 on another phone</span>';
    else if(!a1)buttons=canEvaluate?`<button class="action compact primary" data-start="${s.id}" data-attempt="1"${attrs(1)||lockedTitle}>${label(1,'Start A1')}</button>`+(!a2&&c.cloudSync?.enabled?` <button class="ghost small" data-start-retest="${s.id}"${attrs(2)||lockedTitle} title="Use only when this student failed Attempt 1 with another evaluator on a different phone.">Retest (A1 on other phone)</button>`:''):'<span class="rowSub">Not started · Read-only access</span>';
    else if(a1.cloudShellOnly)buttons=`<button class="action compact" data-start="${s.id}" data-attempt="1"${attrs(1)}>Cloud A1 shell</button>`;
    else buttons=`<button class="action compact${!a1.finalizedAt&&canEvaluate&&attemptBelongsToCurrentEvaluator(a1)?' primary':''}" data-start="${s.id}" data-attempt="1"${attrs(1)}>${label(1,!a1.finalizedAt&&canEvaluate&&attemptBelongsToCurrentEvaluator(a1)?'Continue A1':'View A1')}</button>`;
    if(a2)buttons+=a2.cloudShellOnly?` <button class="action compact" data-start="${s.id}" data-attempt="2"${attrs(2)}>Cloud A2 shell</button>`:` <button class="action compact${!a2.finalizedAt&&canEvaluate&&attemptBelongsToCurrentEvaluator(a2)?' primary':''}" data-start="${s.id}" data-attempt="2"${attrs(2)}>${label(2,!a2.finalizedAt&&canEvaluate&&attemptBelongsToCurrentEvaluator(a2)?'Continue A2':'View A2')}</button>`;
    else if(canEvaluate&&a1?.finalizedAt&&a1.finalResult==='FAIL'){
      const retestBlock=attempt2BlockReason(s);
      buttons+=` <button class="action compact primary" data-start="${s.id}" data-attempt="2"${attrs(2)||lockedTitle||(retestBlock?` disabled aria-disabled="true" title="${esc(retestBlock)}"`:'')}>${label(2,retestBlock?'A2: Different Evaluator Required':'Start A2 retest')}</button>`;
    }
    else if(a1?.finalizedAt&&a1.finalResult==='PASS')buttons+=` <span class="rowSub">A2 not indicated after A1 PASS</span>`;
    if(canEvaluate&&attemptBelongsToCurrentEvaluator(a1)&&a1?.cloudGrading?.status==='conflict')buttons+=` <button class="ghost small" data-resolve-grade-conflict="${s.id}" data-attempt="1">Resolve grade conflict</button>`;
    if(canEvaluate&&attemptBelongsToCurrentEvaluator(a2)&&a2?.cloudGrading?.status==='conflict')buttons+=` <button class="ghost small" data-resolve-grade-conflict="${s.id}" data-attempt="2">Resolve grade conflict</button>`;
    for(const [n,a] of [[1,a1],[2,a2]])if(a?.syncConflict)buttons+=` <button class="ghost small" data-review-sync-conflict="${s.id}" data-attempt="${n}">Review A${n} Sync Conflict</button>`;
    if(canAccessClass('manageRoster',c)){
      const blocked=studentRemovalBlockReason(c,s);
      buttons+=` <button class="ghost small danger" data-delete-student="${s.id}"${blocked?` disabled aria-disabled="true" title="${esc(blocked)}"`:''}>Remove student</button>`;
    }
  }
  return `<div class="rosterRow"><div><div class="rowTitle">${esc(s.rank?`${s.rank} `:'')}${esc(s.name)}</div><div class="rowSub">${esc(s.trainingId||'No training ID')}${studentGroupOf(c,s)?` · <span class="assignTag${studentGroupOf(c,s)===myStudentGroup(c)?' mine':''}">${esc(studentGroupOf(c,s))}</span>`:''} · <span class="statusPill ${clsx}">${statusText(status)}</span>${best?` · ${scoreStats(c.tierSnapshot,best).percentText} ${gradingSyncBadge(best)}`:a1?` ${gradingSyncBadge(a1)}`:''}</div></div><div class="rowActions">${buttons}</div></div>`;
}
function classConflictSummary(x){
  if(!x)return 'Unavailable';
  return [
    ['Name',x.name],
    ['Roster',x.roster],
    ['Date',x.date],
    ['Scenario',x.scenario],
    ['Site',x.siteCode],
    ['Unit',x.unit],
    ['Exercise',x.exercise],
    ['Lead evaluator',x.leadEvaluator]
  ].filter(([,v])=>String(v||'').trim()).map(([k,v])=>`${k}: ${v}`).join('\n')||'No descriptive metadata';
}
async function resolveClassMetadataConflict(){
  const c=cls(),sync=window.RAPS_CLASS_SYNC;
  if(!requireClassAccess('manageClass',c))return;
  const context=classPermissionContext(c,'manageClass');
  if(!c||!sync?.inspectClassConflict||!sync?.resolveClassConflict){
    alert('Class conflict recovery is not available. Reload RaPS and try again.');
    return;
  }
  try{
    const inspection=await sync.inspectClassConflict(c);
    context.check();
    const choice=String(prompt(
      'CLASS METADATA SYNC CONFLICT\n\n'+
      'Another device changed this class after this browser last synchronized. RaPS will not choose a winner automatically.\n\n'+
      'THIS DEVICE:\n'+classConflictSummary(inspection.localSummary)+'\n\n'+
      'SERVER:\n'+classConflictSummary(inspection.remoteSummary)+'\n\n'+
      'Type SERVER to replace this browser metadata with the authoritative server version.\n'+
      'Type LOCAL to replace the server metadata with this browser version.\n\n'+
      'Before either choice, RaPS stores both metadata branches in local recovery history.'
    )||'').trim().toUpperCase();
    if(!['SERVER','LOCAL'].includes(choice))return;

    const warning=choice==='SERVER'
      ? 'Use SERVER class metadata?\n\nThis browser metadata will be replaced. Roster and grading records are preserved.'
      : 'Use LOCAL class metadata?\n\nThis will replace the newer server class metadata. Roster and grading records are preserved.';
    if(!confirm(warning))return;

    context.check();
    const ok=await sync.resolveClassConflict(c,choice.toLowerCase());
    context.check();
    if(!ok)throw new Error('Class conflict resolution did not complete.');
    renderClass();
    alert(`CLASS CONFLICT RESOLVED\n\n${choice} is now the active class metadata version. Both pre-resolution branches were preserved locally.`);
  }catch(error){
    if(!window.RAPS_PERMISSIONS?.isCurrent(context.token)||currentClassId!==c.id)return;
    alert('CLASS CONFLICT NOT RESOLVED\n\n'+String(error?.message||error));
    renderClass();
  }
}
function conflictRatingsText(ratings){
  const rows=Object.entries(ratings||{}).sort(([a],[b])=>a.localeCompare(b));
  return rows.length?rows.map(([code,result])=>`${code}=${String(result).toUpperCase()}`).join(', '):'No graded criteria';
}
async function resolveGradeConflict(studentId,attemptNo){
  const c=cls();
  const s=c?.students?.find(x=>x.id===studentId);
  const a=s?.attempts?.[String(attemptNo)];
  const sync=window.RAPS_GRADING_SYNC;
  if(!c||!s||!a||!sync?.inspectConflict||!sync?.resolveConflict){
    alert('Conflict recovery is not available. Reload RaPS and try again.');
    return;
  }
  if(!requireClassAccess('resolveConflict',c)||!attemptBelongsToCurrentEvaluator(a)){alert('Only the assigned evaluator can resolve this assessment conflict.');return;}
  const context=classPermissionContext(c,'resolveConflict');
  try{
    const inspection=await sync.inspectConflict(c,s,a);
    context.check();
    const choice=String(prompt(
      'GRADING SYNC CONFLICT\n\n'+
      'Another device changed this evaluation after this browser last synchronized. RaPS will not choose a winner automatically.\n\n'+
      'THIS DEVICE:\n'+conflictRatingsText(inspection.localRatings)+'\n\n'+
      'SERVER:\n'+conflictRatingsText(inspection.remoteRatings)+'\n\n'+
      'Type SERVER to replace this browser with the authoritative server version.\n'+
      'Type LOCAL to replace the server grading with this browser version.\n\n'+
      'Before either choice, RaPS stores both branches in a local recovery snapshot.'
    )||'').trim().toUpperCase();
    if(!['SERVER','LOCAL'].includes(choice))return;

    const warning=choice==='SERVER'
      ? 'Use SERVER version?\n\nThe current browser grading will be replaced on screen. A recovery snapshot of both branches will be retained locally.'
      : 'Use LOCAL version?\n\nThis will replace the newer server grading, including criteria entered from another device. A recovery snapshot of both branches will be retained locally.';
    if(!confirm(warning))return;

    if(!requireClassAccess('resolveConflict',c)||!attemptBelongsToCurrentEvaluator(a))return;
    context.check();
    const ok=await sync.resolveConflict(c,s,a,choice.toLowerCase());
    context.check();
    if(!ok)throw new Error('Conflict resolution did not complete.');
    renderClass();
    alert(`GRADING CONFLICT RESOLVED\n\n${choice} is now the active grading version. Both pre-resolution branches were preserved in the local recovery history.`);
  }catch(error){
    if(!window.RAPS_PERMISSIONS?.isCurrent(context.token)||currentClassId!==c.id)return;
    alert('GRADING CONFLICT NOT RESOLVED\n\n'+String(error?.message||error));
    renderClass();
  }
}
function bindRosterRows(){
  document.querySelectorAll('[data-start]').forEach(b=>b.onclick=()=>openAuthorizedEvaluation(b.dataset.start,Number(b.dataset.attempt)));
  document.querySelectorAll('[data-start-retest]').forEach(b=>b.onclick=()=>{
    if(!confirm('RETEST WITH ATTEMPT 1 ON ANOTHER PHONE\n\nUse this only when this student already FAILED Attempt 1 with a different evaluator whose phone has not synced yet.\n\nThe server will verify the Attempt 1 FAIL and the different evaluator when the phones sync. Continue?'))return;
    openAuthorizedEvaluation(b.dataset.startRetest,2,{retestWithoutLocalA1:true});
  });
  document.querySelectorAll('[data-review-sync-conflict]').forEach(b=>b.onclick=()=>reviewSyncConflict(b.dataset.reviewSyncConflict,Number(b.dataset.attempt)));
  document.querySelectorAll('[data-resolve-grade-conflict]').forEach(b=>b.onclick=()=>resolveGradeConflict(b.dataset.resolveGradeConflict,Number(b.dataset.attempt)));
  document.querySelectorAll('[data-delete-student]').forEach(b=>b.onclick=()=>{
    const c=cls();if(!c||isClassClosed(c)||!requireClassAccess('manageRoster',c))return;
    const st=c.students.find(x=>x.id===b.dataset.deleteStudent);if(!st)return;
    const blocked=studentRemovalBlockReason(c,st);
    if(blocked){alert(blocked);return;}
    const synced=c.cloudSync?.enabled;
    if(confirm(`Remove ${st.name||'student'} from this roster?${synced?'\n\nThe removal is recorded and synchronized to every device using this class.':''}`)){
      const current=cls(),target=current?.students?.find(x=>x.id===st.id);
      if(!current||!target||!requireClassAccess('manageRoster',current))return;
      const recheck=studentRemovalBlockReason(current,target);
      if(recheck){alert(recheck);renderClass();return;}
      try{removeStudentFromRoster(current,target);}
      catch{alert('The student was not removed. Device storage could not record the removal. Free storage and try again.');return;}
      saveDb();renderClass();
    }
  });
}
function openAuthorizedEvaluation(studentId,attemptNo,options={}){
  const c=cls(),a=c?.students?.find(s=>s.id===studentId)?.attempts?.[String(attemptNo)];
  if(!requireClassAccess('readClass',c,{online:false}))return;
  const needsStart=!a||a.cloudShellOnly&&!a.startedAt&&String(a.cloudStatus||'draft')==='draft';
  // A verified identity cached on this device authorizes field evaluation
  // without a connection; the server re-checks access when the record syncs.
  const online=cloudReachable();
  if(needsStart&&!requireClassAccess('evaluate',c,{online}))return;
  const assigned=needsStart?assignmentWarning(c,c.students.find(s=>s.id===studentId)):'';
  if(assigned&&!confirm(assigned))return;
  openEvaluation(studentId,attemptNo,options);
  const begin=$('beginAttemptBtn');
  if(needsStart&&begin){
    const start=begin.onclick;
    begin.onclick=(...args)=>{
      const live=cloudReachable();
      if(cls()?.id!==c.id||!requireClassAccess('evaluate',c,{online:live}))return;
      const context=classPermissionContext(c,'evaluate',{online:live});
      return Promise.resolve(start?.(...args)).finally(()=>{
        if(!window.RAPS_PERMISSIONS?.isCurrent(context.token,{online:live}))scrubPrivateViews();
      });
    };
  }
}
// Sync conflicts from offline field records are never resolved by deleting
// evidence. Adopting the server record first archives the complete local copy
// on this device (included in backups) and offers an export.
function reviewSyncConflict(studentId,attemptNo){
  const c=cls(),s=c?.students?.find(x=>x.id===studentId),a=s?.attempts?.[String(attemptNo)];
  if(!c||!s||!a?.syncConflict)return;
  const k=a.syncConflict,who=`${s.rank?`${s.rank} `:''}${s.name}`;
  const summary=`SYNC CONFLICT · ${who} · Attempt ${attemptNo}\n\n${k.message||a.cloudGrading?.error||'The server did not accept this field record.'}\n\nThis phone's record: ${a.finalResult||'in progress'}${a.fieldFinalizedAt?' · finalized '+new Date(a.fieldFinalizedAt).toLocaleString():''}`;
  if(k.kind==='duplicate_attempt'){
    if(!confirm(summary+'\n\nThe official record is the one already on the server. Choose OK to keep the server record. This phone\'s copy is archived on this device and exported for the Program Manager. Choose Cancel to leave it for review.'))return;
    void exportConflictRecord(c,s,a).finally(()=>{
      s.syncConflictArchive=Array.isArray(s.syncConflictArchive)?s.syncConflictArchive:[];
      s.syncConflictArchive.push({archivedAt:now(),archivedBy:currentCloudUserId(),deviceId:db.deviceId,reason:k.kind,canonicalEvaluationId:k.canonicalEvaluationId||'',record:JSON.parse(JSON.stringify(a))});
      delete s.attempts[String(attemptNo)];
      saveDb(c.id);renderClass();
      window.RAPS_ROSTER_SYNC?.pullRosterAndShells?.().then(()=>window.RAPS_GRADING_SYNC?.pullAll?.()).catch(()=>{});
      alert('Server record kept. This phone\'s copy is archived on this device and was exported.');
    });
    return;
  }
  if(confirm(summary+'\n\nThe record stays on this phone, read-only, until it is resolved. Choose OK to export it for the Program Manager.'))void exportConflictRecord(c,s,a);
}
async function exportConflictRecord(c,s,a){
  const payload={type:'RAPS_SYNC_CONFLICT_RECORD',appVersion:APP_VERSION,exportedAt:new Date().toISOString(),deviceId:db.deviceId,
    exportedBy:currentCloudUserId(),class:{id:c.id,name:c.name,tierId:c.tierId},student:{id:s.id,name:s.name,rank:s.rank||'',trainingId:s.trainingId||''},attempt:a};
  try{await saveFile(`RaPS_Conflict_${(s.name||'student').replace(/[^A-Za-z0-9]+/g,'_')}_A${a.attemptNo}.json`,bytes(JSON.stringify(payload,null,2)),'application/json');}
  catch(error){console.warn('Conflict export failed',error);}
}
function closureIssues(c){
  const issues=[];
  if(!(c.students||[]).length)issues.push('Roster has no students.');
  (c.students||[]).forEach(s=>{
    const a1=s.attempts?.['1'],a2=s.attempts?.['2'];
    if(!a1)issues.push(`${s.name}: no evaluation started/finalized.`);
    else if(!a1.finalizedAt)issues.push(`${s.name}: Attempt 1 is still in progress.`);
    if(a2&&!a2.finalizedAt)issues.push(`${s.name}: Attempt 2 is still in progress.`);
    for(const a of [a1,a2])if(attemptAwaitingSync(a))issues.push(`${s.name}: Attempt ${a.attemptNo} is on this device and has not synced yet. Use Sync Classes.`);
    for(const a of [a1,a2])if(a?.syncConflict)issues.push(`${s.name}: Attempt ${a.attemptNo} has a sync conflict to review.`);
  });
  return issues;
}
async function syncClassForAuthoritativeClose(c){
  const context=classPermissionContext(c,'closeClass');
  if(!navigator.onLine)throw new Error('Class closure requires an online connection to the RaPS server.');
  const cloud=window.RAPS_CLOUD,client=currentCloudClient();
  if(!cloud?.user?.id||!cloud?.connected||!client)throw new Error('Class closure requires an online authenticated RaPS session.');
  const classSync=window.RAPS_CLASS_SYNC,rosterSync=window.RAPS_ROSTER_SYNC,gradingSync=window.RAPS_GRADING_SYNC;
  if(!classSync?.pushClass||!rosterSync?.pushClassRosterAndShells||!gradingSync?.pushEvaluation)throw new Error('RaPS cloud synchronization is not fully initialized. Refresh the app and try again.');

  const classPushed=await classSync.pushClass(c);
  context.check();
  if(!classPushed)throw new Error(c.cloudSync?.error||'Class metadata did not finish syncing.');
  if(await rosterSync.pushClassRosterAndShells(c)===false)throw new Error('The class roster could not be confirmed on the server.');
  context.check();

  for(const s of (c.students||[])){
    for(const a of Object.values(s.attempts||{})){
      if(!a?.id||a.cloudShellOnly)continue;
      const state=a.cloudGrading||{},localMs=Number(a.modifiedAt||0),remoteMs=Number(state.remoteModifiedAt||0);
      const alreadySynced=state.status==='synced'&&remoteMs&&localMs<=remoteMs+10;
      if(alreadySynced)continue;
      const pushed=await gradingSync.pushEvaluation(c,s,a);
      context.check();
      if(!pushed){
        const detail=a.cloudGrading?.error?' — '+a.cloudGrading.error:'';
        throw new Error((s.name||'Student')+' Attempt '+(a.attemptNo||1)+' did not finish grading sync'+detail+'.');
      }
    }
  }
  return client;
}
// ---------- Offline Ready ----------
// One answer per class to "can this device run today's evaluations with no
// connection?" Each check names its fix.
function offlineReadiness(c){
  const cloud=window.RAPS_CLOUD||{},cfg=window.RAPS_CLOUD_CONFIG||{},checks=[];
  const add=(ok,label,fix,warn=false)=>checks.push({ok:!!ok,label,fix,warn});
  let identityCached=false;try{identityCached=!!localStorage.getItem(cfg.identityCacheKey||'RAPS_CLOUD_IDENTITY_V1');}catch{}
  add(cloud.user?.id&&identityCached,'Sign-in saved for offline use','Sign in while connected.');
  add(canAccessClass('evaluate',c,{online:false}),'You can evaluate in this class','Ask a Program Manager to assign you to this class.');
  add(isNativeApp()||!('serviceWorker' in navigator)||!!navigator.serviceWorker.controller,'App saved for offline use','Reload RaPS once while connected.');
  add(!!c?.tierSnapshot?.sections?.length,'Curriculum on this device','Open the class while connected.');
  const synced=!c?.cloudSync?.enabled||(c.cloudSync.status==='synced'&&(c.students||[]).length>0);
  add(synced,'Class and roster downloaded','Tap Sync Classes while connected.');
  add(!idbUnavailable&&!window.rapsDeviceStorage?.error,'Records protected by durable storage','Use a normal (not private) browser window, or the installed app.');
  if(window.rapsStoragePersisted===false&&!isNativeApp())add(false,'Browser will keep this app\'s data','Install RaPS to the Home Screen.',true);
  const last=Math.max(Number(c?.cloudSync?.lastSyncedAt||0),Number(c?.cloudRosterSync?.lastSyncedAt||0));
  if(c?.cloudSync?.enabled)add(last&&now()-last<18*3600000,'Synced within the last 18 hours','Tap Sync Classes before leaving the connection.',true);
  const conflicts=(c?.students||[]).reduce((n,s)=>n+Object.values(s.attempts||{}).filter(a=>a?.syncConflict).length,0);
  if(conflicts)add(false,`${conflicts} sync conflict${conflicts===1?'':'s'} to review`,'Review conflicts on the roster.',true);
  const blocking=checks.filter(x=>!x.ok&&!x.warn),warnings=checks.filter(x=>!x.ok&&x.warn);
  return {ready:!blocking.length,blocking,warnings,checks};
}
function renderOfflineReady(c){
  const el=$('offlineReadyPanel');if(!el)return;
  if(!c||isClassClosed(c)||!canAccessClass('evaluate',c,{online:false})){el.classList.add('hidden');el.innerHTML='';return;}
  const r=offlineReadiness(c);el.classList.remove('hidden');
  el.dataset.state=r.ready?(r.warnings.length?'warn':'ready'):'blocked';
  const head=r.ready?(r.warnings.length?'Offline ready · check warnings':'Offline ready'):'Not offline ready';
  const lines=[...r.blocking,...r.warnings].map(x=>`<li data-kind="${x.warn?'warn':'block'}">${icon(x.warn?'alert':'x')}<span>${esc(x.label)} — ${esc(x.fix)}</span></li>`).join('');
  el.innerHTML=`<b>${r.ready?icon('check'):''}${head}</b>${lines?`<ul>${lines}</ul>`:'<span>Evaluations can be started, graded, and finalized on this device without a connection.</span>'}`;
}

// ---------- Multi-device closure gate ----------
function closureTime(value){if(!value)return '—';const d=new Date(value);return Number.isFinite(d.getTime())?d.toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—';}
function renderClosureGate(c){
  const el=$('closureGatePanel');if(!el)return;
  if(!c?.cloudSync?.enabled||isClassClosed(c)){el.classList.add('hidden');el.innerHTML='';return;}
  el.classList.remove('hidden');
  const gate=c.closureGate||{},server=c.closureGateStatus||null,manager=hasClassCloseAccess(c);
  const pendingHere=window.RAPS_CLOSURE_GATE?.pendingCountFor?.(c)??classAwaitingSyncCount(c);
  const requested=server?.closureRequestedAt||gate.requestedAt;
  const thisPhone=!requested?`This phone: ${pendingHere?`${pendingHere} item${pendingHere===1?'':'s'} not yet synced`:'nothing waiting to sync'}.`
    :gate.checkedInAt?`This phone checked in for closure ${closureTime(gate.checkedInAt)}. New evaluations are locked on this phone.`
    :`Closure was requested. ${pendingHere?`This phone still has ${pendingHere} item${pendingHere===1?'':'s'} to sync.`:'Use Sync Classes so this phone checks in.'}`;
  const devices=Array.isArray(server?.devices)?server.devices:[];
  const rows=devices.map(d=>{
    const state=d.releasedAt?`Released: ${esc(d.releaseReason||'')}`:d.checkedIn?`${icon('check')} Synced ${closureTime(d.lastCleanAt)}`:Number(d.pendingCount)>0?`⏳ ${Number(d.pendingCount)} item${Number(d.pendingCount)===1?'':'s'} on device`:requested?'⏳ Waiting for Sync Classes':`Last sync ${closureTime(d.lastReportedAt)}`;
    const release=manager&&requested&&!d.releasedAt&&!d.checkedIn?` <button class="ghost small" data-release-device="${esc(d.deviceId)}">Release lost phone</button>`:'';
    return `<div class="closureDevice${d.checkedIn||d.releasedAt?' ready':''}"><div><b>${esc(d.label||d.deviceId)}</b><span>${state}</span></div>${release}</div>`;
  }).join('');
  const summary=!requested?'Before closing, select Prepare to Close. Every phone that has this class must then use Sync Classes with a connection.'
    :server?.ready?'All phones have synced. The class can be closed.':`Waiting for ${Number(server?.waiting??0)} phone${Number(server?.waiting)===1?'':'s'} to sync.`;
  el.innerHTML=`<div class="closureGateHead"><b>CLASS CLOSURE · PHONES</b><span>${esc(summary)}</span></div><p class="helper">${esc(thisPhone)}</p>${rows||(server?'<p class="helper">No phones have synced this class yet.</p>':'')}<div class="formActions">${manager&&!requested?'<button id="prepareCloseBtn" class="action">Prepare to close</button>':''}<button id="refreshClosureBtn" class="ghost small">Refresh phone status</button></div>`;
  const prepare=$('prepareCloseBtn');if(prepare)prepare.onclick=()=>void prepareClassClosure(c.id);
  const refresh=$('refreshClosureBtn');if(refresh)refresh.onclick=()=>void refreshClosureGate(c.id,{report:true});
  el.querySelectorAll('[data-release-device]').forEach(b=>b.onclick=()=>void releaseClosureDevice(c.id,b.dataset.releaseDevice,devices.find(d=>d.deviceId===b.dataset.releaseDevice)));
}
async function refreshClosureGate(classId,{report=false,quiet=false}={}){
  const c=db.classes.find(x=>x.id===classId);if(!c||!window.RAPS_CLOSURE_GATE)return null;
  try{
    if(report&&cloudReachable()){await window.RAPS_GRADING_SYNC?.syncAll?.();await window.RAPS_CLOSURE_GATE.reportAll();}
    const status=await window.RAPS_CLOSURE_GATE.status(classId);
    const live=db.classes.find(x=>x.id===classId);if(!live)return null;
    live.closureGateStatus={...status,fetchedAt:now()};
    writeDbSnapshot(db);
    if(currentClassId===classId&&!$('classView')?.classList.contains('hidden'))renderClass();
    return status;
  }catch(error){if(!quiet)alert('Phone status is unavailable: '+(error?.message||error));return null;}
}
async function prepareClassClosure(classId){
  const c=db.classes.find(x=>x.id===classId);if(!c||!hasClassCloseAccess(c))return;
  if(!cloudReachable()){alert('Prepare to Close needs a connection.');return;}
  const issues=closureIssues(c).filter(x=>!/has not synced yet|sync conflict/.test(x));
  if(!confirm('PREPARE TO CLOSE\n\nEvery phone that has this class must now use Sync Classes with a connection. Each phone that checks in clean can no longer start evaluations for this class.'+(issues.length?`\n\nThis phone still shows ${issues.length} open item${issues.length===1?'':'s'}; other phones may hold those records.`:'')+'\n\nContinue?'))return;
  try{
    await window.RAPS_CLOSURE_GATE.requestClosure(classId);
    await refreshClosureGate(classId,{report:true,quiet:true});
  }catch(error){alert('Closure request failed: '+(error?.message||error));}
}
async function releaseClosureDevice(classId,deviceId,device){
  const c=db.classes.find(x=>x.id===classId);if(!c||!hasClassCloseAccess(c))return;
  const reason=prompt(`RELEASE PHONE\n\n${device?.label||deviceId}\n\nAny records still on that phone will NOT be included in this class. Use this only when the phone is lost, broken, or wiped.\n\nRecord the reason:`);
  if(reason===null)return;
  if(reason.trim().length<5){alert('Record a reason of at least 5 characters.');return;}
  try{await window.RAPS_CLOSURE_GATE.releaseDevice(classId,deviceId,reason.trim());await refreshClosureGate(classId,{quiet:true});}
  catch(error){alert('Release failed: '+(error?.message||error));}
}
async function closeClass(){
  let c=cls();
  if(!c||isClassClosed(c))return;
  if(!hasClassCloseAccess()){
    alert('Class closure requires an active Program Manager for this installation or an Enterprise Administrator.');
    return;
  }
  // Bring in every record other phones have already synced before judging completeness.
  if(cloudReachable()){
    try{await window.RAPS_ROSTER_SYNC?.pullRosterAndShells?.();await window.RAPS_GRADING_SYNC?.syncAll?.();}catch(error){console.warn('Pre-close sync failed',error);}
    c=cls();if(!c||isClassClosed(c))return;
  }
  const issues=closureIssues(c);
  if(issues.length){
    alert('Class cannot be closed yet:\n\n'+issues.slice(0,12).join('\n')+(issues.length>12?'\n+ '+(issues.length-12)+' more':'')+'\n\nFinalize or remove unresolved roster entries first.');
    return;
  }
  if(!navigator.onLine){
    alert('Class closure requires an online connection so the server can verify and lock the authoritative record. The class remains open locally.');
    return;
  }
  const context=classPermissionContext(c,'closeClass');
  const token=prompt('VERIFY & CLOSE CLASS\n\nRaPS will first synchronize the roster and finalized grading records, then the server will verify completeness and permanently close the class. Viewing, PDF/CSV export, backup, and server retention remain available after closure. There is no reopen function.\n\nType CLOSE to continue.');
  if(token!=='CLOSE')return;

  const btn=$('closeClassBtn');
  if(btn){btn.disabled=true;btn.textContent='VERIFYING & CLOSING…';}

  try{
    context.check();
    const client=await syncClassForAuthoritativeClose(c);
    c=context.check();
    void client;
    if(!window.RAPS_CLOSURE_GATE?.closeClass)throw new Error('The class closure gate is not ready. Reload RaPS and try again.');
    await window.RAPS_CLOSURE_GATE.reportAll();
    const data=await window.RAPS_CLOSURE_GATE.closeClass(c.id);
    c=context.check();
    if(!data?.closed){
      const serverIssues=Array.isArray(data?.issues)?data.issues:[];
      const detail=serverIssues.length?serverIssues.slice(0,12).join('\n'):'The server did not confirm closure.';
      alert('SERVER VERIFICATION DID NOT CLOSE THIS CLASS\n\n'+detail+(serverIssues.length>12?'\n+ '+(serverIssues.length-12)+' more':'')+'\n\nThe local class remains open.');
      void refreshClosureGate(c.id,{quiet:true});
      return;
    }

    c.status='closed';
    c.closedAt=Number(data.closedAt)||now();
    c.closedBy=String(data.closedBy||c.leadEvaluator||'');
    c.closureMode='server_authoritative';
    c.closureVersion=1;
    saveDb(c.id);
    renderClass();
    alert('Class closed successfully. The server verified and locked the authoritative record; NUC CSV retention will proceed automatically.');
  }catch(error){
    if(!window.RAPS_PERMISSIONS?.isCurrent(context.token)||currentClassId!==c.id)return;
    console.error('Authoritative class closure failed',error);
    alert('CLASS NOT CLOSED\n\n'+(error?.message||error)+'\n\nRaPS left the local class open. Resolve the sync or server issue and try again.');
  }finally{
    if(btn&&!isClassClosed(c)&&window.RAPS_PERMISSIONS?.isCurrent(context.token)&&currentClassId===c.id){const canClose=hasClassCloseAccess();btn.disabled=!canClose;btn.classList.toggle('hidden',!canClose);btn.textContent='Verify & Close Class';}
  }
}
async function deleteClass(){
  const c=cls();if(!c)return;
  if(!hasEnterpriseAccess()){alert('Only an Enterprise Administrator may delete or archive classes.');return;}
  if(!requireClassAccess('deleteClass',c))return;
  if(isClassClosed(c)){await requestClosedClassArchiveDeletion(c);return;}
  if((c.students||[]).some(s=>Object.values(s.attempts||{}).some(a=>a.startedAt&&!a.finalizedAt&&!a.voidedAt))){alert('Finalize or void every assessment in progress before deleting this class.');return;}
  const token=prompt(`Move this class to shared Enterprise Trash?\n\nOnce synced, it will be hidden on your other devices. Enterprise Administrators can restore it. Assessment records are retained. Closed classes use the audited NUC archive workflow.\n\nType DELETE to continue.`);
  if(token!=='DELETE')return;
  if(queueTrashAction(c,'delete'))showHome();
}

// ---------- Forms ----------// ---------- Forms ----------
const modalFocusState=new Map(),modalInertState=new Map();
let activeModal=null,deferredModalFocus=null;
function cloudGateIsOpen(){return !!document.querySelector('.cloudAuthGate.open');}
function captureFocusTarget(element=document.activeElement){
  if(!element||element===document.body)return null;
  const names=['data-item','data-rating','data-section','data-failure','data-note','data-note-toggle','data-timer','data-act','data-mark-observation','data-observation-tag','data-observation-item','data-review-observation','data-open-class','data-restore-class','data-purge-class','data-remove-local-class','data-start','data-attempt','data-delete-student','data-instant','data-open-branding'];
  const attributes=names.filter(name=>element.hasAttribute(name)).map(name=>[name,element.getAttribute(name)]);
  return {element,id:element.id,scopeId:element.parentElement?.closest('[id]')?.id||'',tag:element.tagName.toLowerCase(),attributes};
}
function canFocus(element){return !!element&&!element.disabled&&!element.closest('[inert]')&&element.getClientRects().length>0;}
function restoreFocusTarget(target,useFallback=true){
  let element=target?.element;
  if(!element?.isConnected){
    element=target?.id?$(target.id):null;
    if(!element&&target?.attributes?.length){
      const selector=target.tag+target.attributes.map(([name,value])=>`[${name}="${CSS.escape(value)}"]`).join('');
      element=(target.scopeId?$(target.scopeId):document)?.querySelector(selector);
    }
  }
  const timerId=target?.attributes?.find(([name])=>name==='data-timer')?.[1];
  if(!canFocus(element)&&timerId)element=(target.scopeId?$(target.scopeId):document)?.querySelector(`[data-timer="${CSS.escape(timerId)}"][data-act="stop"]`);
  if(!canFocus(element)&&useFallback)element=['reviewModeBtn','backHome','newClassBtn'].map($).find(canFocus);
  if(canFocus(element)){element.focus({preventScroll:true});return true;}
  return false;
}
function modalFocusable(modal){
  return [...modal.querySelectorAll('button,input:not([type="hidden"]),select,textarea,a[href],[tabindex]')].filter(element=>element.tabIndex>=0&&canFocus(element));
}
function focusModal(modal){
  const focusable=modalFocusable(modal),field=focusable.find(element=>element.matches('[autofocus],input,select,textarea'));
  if(field||focusable.length)(field||focusable[0]).focus({preventScroll:true});
  else{modal.tabIndex=-1;modal.focus({preventScroll:true});}
}
function syncModalAccessibility(){
  const open=[...document.querySelectorAll('.modal.open')];
  for(const modal of open)if(!modalFocusState.has(modal))modalFocusState.set(modal,captureFocusTarget());
  const previous=activeModal,returnFocus=modalFocusState.get(previous);
  for(const modal of modalFocusState.keys())if(!open.includes(modal))modalFocusState.delete(modal);
  activeModal=open.at(-1)||null;
  if(previous!==activeModal&&!activeModal)deferredModalFocus=returnFocus;
  document.body.classList.toggle('modalOpen',!!activeModal);
  // Authentication gates own the foreground until they close. Their state
  // change event resumes this modal's own inert and focus restoration.
  if(cloudGateIsOpen())return;
  if(activeModal){
    for(const child of document.body.children){
      if(child.matches('.cloudAuthGate'))continue;
      if(!modalInertState.has(child))modalInertState.set(child,child.inert);
      child.inert=child!==activeModal;
    }
    deferredModalFocus=null;
  }else{
    for(const [child,inert] of modalInertState)child.inert=inert;
    modalInertState.clear();
  }
  if(previous!==activeModal||activeModal&&!activeModal.contains(document.activeElement)||deferredModalFocus)setTimeout(()=>{
    if(cloudGateIsOpen())return;
    if(activeModal){if(!activeModal.contains(document.activeElement))focusModal(activeModal);}
    else if(deferredModalFocus){const target=deferredModalFocus;deferredModalFocus=null;restoreFocusTarget(target);}
  },0);
}
function openModal(id){
  const m=$(id);if(!m)return;m.classList.add('open');m.setAttribute('aria-hidden','false');syncModalAccessibility();
}
function closeModal(id){
  const m=$(id);if(!m)return;m.classList.remove('open');m.setAttribute('aria-hidden','true');
  syncModalAccessibility();
}
function newClassForm(existing=null){
  if(existing&&!requireClassAccess('manageClass',existing))return;
  if(!existing&&!(window.RAPS_PERMISSIONS?.activeMemberships()||[]).length){alert('An active training role is required to create a class. Sign in again or contact an Enterprise Administrator.');return;}
  if(existing&&isClassClosed(existing)){alert('Closed classes are permanently locked.');return;}
  const published=!!existing&&(!!existing.cloudScope?.baseId||!!existing.cloudSync?.createdBy);
  if(existing)ensureLocationFields(existing);
  const tOpts=Object.values(TIERS).map(t=>`<option value="${t.id}" ${(existing?.tierId||'1')===t.id?'selected':''}>Tier ${t.id} — ${esc(t.name)}</option>`).join('');
  const courseOpts=COURSE_TYPES.map(([v,l])=>`<option value="${v}" ${(existing?.courseType||'initial')===v?'selected':''}>${l}</option>`).join('');
  const diffOpts=SCENARIO_DIFFICULTIES.map(([v,l])=>`<option value="${v}" ${(existing?.scenarioDifficulty||'standard')===v?'selected':''}>${l}</option>`).join('');
  const existingHome=installationById(existing?.homeInstallationId),existingHomeCustom=!!existing&&!existingHome&&!!existing?.homeInstallationName,existingTrain=installationById(existing?.trainingInstallationId),sameTraining=existing?existing.trainingLocationType==='SAME_AS_HOME':true;
  const cmdValue=existing?.majcom||'';const cmdOpts=['<option value="">Select command…</option>',...(LOCATION_DATA.commands||[]).map(x=>`<option value="${esc(x.id)}" ${cmdValue===x.id?'selected':''}>${esc(x.name)}</option>`)].join('');
  $('formModalTitle').textContent=existing?'Edit Class':'New TCCC Class';
  $('formModalBody').innerHTML=`<form id="classForm"><div class="formGrid">
    <label><span>Class name *</span><input name="name" required value="${esc(existing?.name||'')}"></label><label><span>Tier *</span><select name="tierId" ${existing?'disabled':''}>${tOpts}</select></label>
    <label><span>Roster / course #</span><input name="roster" value="${esc(existing?.roster||'')}"></label><label><span>Course type</span><select name="courseType">${courseOpts}</select></label>
    <label><span>Date</span><input name="date" type="date" value="${esc(existing?.date||localDateKey())}"></label><label><span>Site code / local standardized ID</span><input name="siteCode" value="${esc(existing?.siteCode||'')}" placeholder="e.g., HIK-01"></label>
    <label class="full"><span>Supported MAJCOM / Command *</span><select name="majcom" required>${cmdOpts}</select><small class="fieldHelp">Select the command this training supports. TEST uses the same installations and training workflow. Use Show all for tenant/joint relationships.</small></label>
    <label class="full inlineCheck"><input name="showAllInstallations" type="checkbox"><span>Show all installations</span></label>
    <label class="full"><span>Home installation *</span><select name="homeInstallationId" required></select><small class="fieldHelp">${published?'The home installation is locked after the class is published to preserve its permissions and assessment records. Use the training location for off-site training.':'The stable installation ID is saved for analytics even if the displayed installation name changes.'}</small></label>
    <div id="customHomeFields" class="full conditionalFields hidden"><label><span>Home installation / location *</span><input name="customHomeLocation" value="${esc(existingHomeCustom?existing.homeInstallationName:'')}"></label><label><span>State / region</span><input name="customHomeRegion" value="${esc(existingHomeCustom?existing.homeInstallationState||'':'')}"></label><label><span>Country / territory</span><input name="customHomeCountry" value="${esc(existingHomeCustom?existing.homeInstallationCountry||'':'')}"></label></div>
    <label class="full"><span>Unit / organization</span><input name="unit" value="${esc(existing?.unit||'')}" placeholder="e.g., 15 MDG"></label>
    <label class="full inlineCheck"><input name="sameTrainingLocation" type="checkbox" ${sameTraining?'checked':''}><span>Training location is the same as home installation</span></label>
    <div id="trainingLocationFields" class="full conditionalFields ${sameTraining?'hidden':''}"><label class="full"><span>Training location *</span><select name="trainingInstallationId"></select></label><div id="customTrainingFields" class="full conditionalFields hidden"><label><span>Expeditionary / other location *</span><input name="customTrainingLocation" value="${esc(existing?.trainingLocationType==='CUSTOM'?existing.trainingLocationName||'':'')}" placeholder="e.g., Tinian North Field"></label><label><span>State / region</span><input name="customTrainingRegion" value="${esc(existing?.trainingLocationType==='CUSTOM'?existing.trainingLocationState||'':'')}"></label><label><span>Country / territory</span><input name="customTrainingCountry" value="${esc(existing?.trainingLocationType==='CUSTOM'?existing.trainingLocationCountry||'':'')}"></label></div></div>
    <label class="full"><span>Exercise / event</span><input name="exercise" value="${esc(existing?.exercise||'')}" placeholder="e.g., Mobility Guardian 26"></label>
    <label><span>Lead evaluator</span><input name="leadEvaluator" value="${esc(existing?.leadEvaluator||'')}"></label><label><span>Evaluator ID / cadre identifier</span><input name="evaluatorId" value="${esc(existing?.evaluatorId||'')}"></label>
    <label><span>Scenario</span><input name="scenario" value="${esc(existing?.scenario||'')}"></label><label><span>Scenario version</span><input name="scenarioVersion" value="${esc(existing?.scenarioVersion||'1')}"></label>
    <label><span>Scenario difficulty</span><select name="scenarioDifficulty">${diffOpts}</select></label><label class="full"><span>Scenario profile / key conditions</span><textarea name="scenarioProfile" rows="2" placeholder="Optional standardized scenario descriptors">${esc(existing?.scenarioProfile||'')}</textarea></label>
  </div><div class="formActions"><button class="action primary" type="submit">${existing?'Save':'Create Class'}</button></div></form>`;
  const form=$('classForm'),maj=form.elements.majcom,showAll=form.elements.showAllInstallations,home=form.elements.homeInstallationId,same=form.elements.sameTrainingLocation,train=form.elements.trainingInstallationId;
  const wantedHome=existingHome?.id||(existingHomeCustom?'__OTHER__':'');if(existingHome&&cmdValue&&!(existingHome.commands||[]).includes(cmdValue))showAll.checked=true;
  function opt(i,sel=''){return `<option value="${esc(i.id)}" ${sel===i.id?'selected':''}>${esc(installationDisplay(i))}</option>`;}
  function refreshHome(preserve=true){const current=preserve?(home.value||wantedHome):'';showAll.disabled=published;let list=classInstallationChoices(maj.value,{showAll:showAll.checked});if(current&&!list.some(i=>i.id===current)&&classInstallationChoices(maj.value,{showAll:true}).some(i=>i.id===current)){showAll.checked=true;list=classInstallationChoices(maj.value,{showAll:true});}if(current===existingHome?.id&&isTestInstallation(existingHome))list=[...list,existingHome];home.innerHTML=`<option value="">Select installation…</option>${list.map(i=>opt(i,current)).join('')}<option value="__OTHER__" ${current==='__OTHER__'?'selected':''}>Other / not listed</option>`;toggleHomeCustom();}
  function refreshTraining(preserve=true){const current=preserve?(train.value||(existing?.trainingLocationType==='CUSTOM'?'__OTHER__':existingTrain?.id||'')):'';let list=classInstallationChoices(maj.value,{training:true});if(current===existingTrain?.id&&isTestInstallation(existingTrain))list=[...list,existingTrain];train.innerHTML=`<option value="">Select training location…</option>${list.map(i=>opt(i,current)).join('')}<option value="__OTHER__" ${current==='__OTHER__'?'selected':''}>Expeditionary / other location</option>`;toggleTrainingCustom();}
  function toggleHomeCustom(){const on=home.value==='__OTHER__';$('customHomeFields').classList.toggle('hidden',!on);form.elements.customHomeLocation.required=on;}
  function toggleTraining(){const on=!same.checked;$('trainingLocationFields').classList.toggle('hidden',!on);train.required=on;if(!on)form.elements.customTrainingLocation.required=false;toggleTrainingCustom();}
  function toggleTrainingCustom(){const on=!same.checked&&train.value==='__OTHER__';$('customTrainingFields').classList.toggle('hidden',!on);form.elements.customTrainingLocation.required=on;}
  maj.onchange=()=>{refreshHome();refreshTraining();};showAll.onchange=()=>refreshHome(true);home.onchange=toggleHomeCustom;same.onchange=toggleTraining;train.onchange=toggleTrainingCustom;refreshHome();refreshTraining();toggleTraining();
  if(published){
    home.disabled=true;showAll.disabled=true;
    for(const name of ['customHomeLocation','customHomeRegion','customHomeCountry'])form.elements[name].readOnly=true;
  }
  form.onsubmit=e=>{
    e.preventDefault();const f=new FormData(e.currentTarget);
    if(published){
      f.set('homeInstallationId',existing.homeInstallationId||'__OTHER__');
      f.set('customHomeLocation',existing.homeInstallationName||'');
      f.set('customHomeRegion',existing.homeInstallationState||'');
      f.set('customHomeCountry',existing.homeInstallationCountry||'');
    }
    const data=Object.fromEntries(f.entries());
    const locationIssue=classLocationIssue(data,existing);if(locationIssue){alert(locationIssue);return;}
    if(existing&&(cls()?.id!==existing.id||!requireClassAccess('manageClass',existing)||isClassClosed(existing)))return;
    if(!requireClassAccess('manageClass',data))return;
    if(existing){
      ['name','roster','date','scenario','scenarioVersion','siteCode','courseType','scenarioDifficulty','scenarioProfile','leadEvaluator','evaluatorId'].forEach(k=>existing[k]=String(f.get(k)||'').trim());
      applyClassLocationFields(existing,data);existing.cloudSync=existing.cloudSync||{};existing.cloudSync.enabled=true;
      saveDb();closeModal('formModal');renderClass();renderHome();
    }else{const c=createClass(data);if(!c)return;closeModal('formModal');openClass(c.id);}
  };
  openModal('formModal');
}
function addStudentForm(){
  if(!requireClassAccess('manageRoster',cls()))return;
  if(isClassClosed()){alert('Closed classes are permanently locked.');return;}
  $('formModalTitle').textContent='Add Student';
  $('formModalBody').innerHTML=`<form id="studentForm"><div class="formGrid"><label><span>Name *</span><input name="name" required></label><label><span>Rank</span><input name="rank"></label><label class="full"><span>Training ID / privacy-safe identifier</span><input name="trainingId"></label></div><div class="formActions"><button class="action primary" type="submit">Add student</button></div></form>`;
  const targetClassId=cls()?.id;
  $('studentForm').onsubmit=e=>{e.preventDefault();const f=new FormData(e.currentTarget),c=cls();if(c?.id!==targetClassId||isClassClosed(c)||!requireClassAccess('manageRoster',c))return;const ts=now();c.students.push({id:uuid(),classId:c.id,name:String(f.get('name')).trim(),rank:String(f.get('rank')||'').trim(),trainingId:String(f.get('trainingId')||'').trim(),appVersion:APP_VERSION,contentVersion:c.contentVersion||'',createdAt:ts,modifiedAt:ts,deviceId:db.deviceId,lastModifiedDeviceId:db.deviceId,syncStatus:SYNC_LOCAL,attempts:{}});saveDb();closeModal('formModal');renderClass();};openModal('formModal');
}
// Scenario profiles saved on this device, per tier: a named list of noncritical
// criteria to mark NT. They only fill in the checklist; Apply to Class saves.
const SCENARIO_PRESETS_KEY='RAPS_SCENARIO_PROFILES_V1';
const SCENARIO_HELP=['Select the noncritical items that don’t apply to your local TTA scenarios. The TTA marks those items as NT (Not Tested) for the class. All critical items must be tested and are excluded from this list.','The grading profile locks when the first scenario attempt begins, so all students start with the same grading settings.','If a student performs an item marked NT, the evaluator may grade it for that attempt.'];
function readScenarioPresets(){try{const v=JSON.parse(localStorage.getItem(SCENARIO_PRESETS_KEY)||'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch{return {};}}
function writeScenarioPresets(all){try{localStorage.setItem(SCENARIO_PRESETS_KEY,JSON.stringify(all));return true;}catch{return false;}}
function scenarioPresetsFor(all,tierId){return (Array.isArray(all?.[tierId])?all[tierId]:[]).filter(p=>p&&typeof p.name==='string'&&Array.isArray(p.ids)).sort((a,b)=>a.name.localeCompare(b.name));}
function upsertScenarioPreset(all,tierId,name,ids,at){
  const clean=String(name||'').trim().replace(/\s+/g,' ').slice(0,60);if(!clean)return null;
  const list=scenarioPresetsFor(all,tierId).filter(p=>p.name.toLowerCase()!==clean.toLowerCase());
  list.push({name:clean,ids:[...new Set(ids)].sort(),savedAt:at});
  return {...all,[tierId]:list.sort((a,b)=>a.name.localeCompare(b.name))};
}
function removeScenarioPreset(all,tierId,name){return {...all,[tierId]:scenarioPresetsFor(all,tierId).filter(p=>p.name!==name)};}
// Only noncritical criteria in the current curriculum can be applied.
function applicablePresetIds(preset,allowedIds){const allowed=new Set(allowedIds),ids=preset?.ids||[];return {ids:ids.filter(id=>allowed.has(id)),skipped:ids.filter(id=>!allowed.has(id)).length};}
function scenarioForm(){
  const c=cls();if(isClassClosed(c)){alert('Closed classes are permanently locked.');return;}
  if(!requireClassAccess('manageClass',c))return;
  const locked=hasStartedClass(c), t=tier(), selected=new Set(c.scenarioNT||[]);
  const eligible=t.sections.flatMap(s=>s.items).filter(i=>!i.critical).map(i=>i.id);
  $('formModalTitle').textContent=`Scenario Applicability${locked?' — LOCKED':''}`;
  const rows=t.sections.map(s=>{
    const its=s.items.filter(i=>!i.critical); if(!its.length)return '';
    return `<h3>${esc(s.code)} — ${esc(s.title)}</h3>${its.map(i=>`<label class="scenarioRow"><input type="checkbox" data-scenario-nt="${i.id}" ${selected.has(i.id)?'checked':''} ${locked?'disabled':''}><div><b>${esc(i.id)}</b> ${esc(i.text)} ${i.provenance==='daf'?'<span class="localBadge">DAF SUPPLEMENTAL</span>':''}</div></label>`).join('')}`;
  }).join('');
  const dis=locked?'disabled':'';
  $('formModalBody').innerHTML=`<div class="scenarioHelp">${SCENARIO_HELP.map(x=>`<p class="helper noPad">${esc(x)}</p>`).join('')}</div>
    <div class="scenarioPresets">
      <label><span>Saved profiles on this device</span><select id="scenarioPresetSelect" ${dis}></select></label>
      <button type="button" id="loadScenarioPresetBtn" class="action" ${dis}>Load</button>
      <button type="button" id="deleteScenarioPresetBtn" class="ghost">Delete</button>
    </div>
    <div class="scenarioPresets saveRow">
      <label><span>Save this selection as a profile</span><input id="scenarioPresetName" maxlength="60" placeholder="e.g., Urban night lane"></label>
      <button type="button" id="saveScenarioPresetBtn" class="action">Save profile</button>
    </div>
    <p id="scenarioPresetStatus" class="helper noPad" role="status" aria-live="polite"></p>
    <div class="scenarioBulk"><button type="button" id="scenarioSelectAllBtn" class="ghost" ${dis}>Select all</button><button type="button" id="scenarioClearAllBtn" class="ghost" ${dis}>Clear all</button><span id="scenarioCount"></span></div>
    <div class="scenarioList">${rows}</div>${locked?'':`<div class="formActions"><button id="saveScenarioBtn" class="action primary">Apply to class</button></div>`}`;
  const boxes=()=>[...document.querySelectorAll('[data-scenario-nt]')];
  const status=text=>{$('scenarioPresetStatus').textContent=text;};
  const count=()=>{$('scenarioCount').textContent=`${boxes().filter(b=>b.checked).length} of ${eligible.length} noncritical items marked NT`;};
  const fillPresets=(pick='')=>{const list=scenarioPresetsFor(readScenarioPresets(),t.id);$('scenarioPresetSelect').innerHTML=`<option value="">${list.length?'Choose a saved profile…':'No saved profiles yet'}</option>${list.map(p=>`<option value="${esc(p.name)}" ${p.name===pick?'selected':''}>${esc(p.name)} (${p.ids.length} NT)</option>`).join('')}`;$('deleteScenarioPresetBtn').disabled=!list.length;};
  const chosen=()=>scenarioPresetsFor(readScenarioPresets(),t.id).find(p=>p.name===$('scenarioPresetSelect').value);
  fillPresets();count();
  document.querySelectorAll('[data-scenario-nt]').forEach(b=>b.onchange=count);
  $('scenarioSelectAllBtn').onclick=()=>{boxes().forEach(b=>{if(!b.disabled)b.checked=true;});count();};
  $('scenarioClearAllBtn').onclick=()=>{boxes().forEach(b=>{if(!b.disabled)b.checked=false;});count();};
  $('loadScenarioPresetBtn').onclick=()=>{const p=chosen();if(!p){status('Choose a saved profile to load.');return;}const {ids,skipped}=applicablePresetIds(p,eligible),on=new Set(ids);boxes().forEach(b=>{b.checked=on.has(b.dataset.scenarioNt);});count();$('scenarioPresetName').value=p.name;status(`Loaded “${p.name}”.${skipped?` ${skipped} item${skipped===1?' is':'s are'} no longer in this curriculum and ${skipped===1?'was':'were'} skipped.`:''} Tap Apply to Class to use it.`);};
  $('deleteScenarioPresetBtn').onclick=()=>{const p=chosen();if(!p){status('Choose a saved profile to delete.');return;}if(!confirm(`Delete the saved profile “${p.name}” from this device?`))return;if(!writeScenarioPresets(removeScenarioPreset(readScenarioPresets(),t.id,p.name))){status('Could not update profiles on this device.');return;}fillPresets();status(`Deleted “${p.name}”.`);};
  $('saveScenarioPresetBtn').onclick=()=>{const name=$('scenarioPresetName').value.trim();if(!name){status('Enter a name for the profile.');$('scenarioPresetName').focus();return;}const all=readScenarioPresets(),exists=scenarioPresetsFor(all,t.id).find(p=>p.name.toLowerCase()===name.toLowerCase());if(exists&&!confirm(`Replace the saved profile “${exists.name}”?`))return;const next=upsertScenarioPreset(all,t.id,name,boxes().filter(b=>b.checked).map(b=>b.dataset.scenarioNt),now());if(!next||!writeScenarioPresets(next)){status('Could not save the profile on this device. Check storage space and private browsing.');return;}fillPresets(scenarioPresetsFor(next,t.id).find(p=>p.name.toLowerCase()===name.toLowerCase())?.name);status(`Saved “${name}” on this device.`);};
  if(!locked)$('saveScenarioBtn').onclick=()=>{if(cls()?.id!==c.id||isClassClosed(c)||hasStartedClass(c)||!requireClassAccess('manageClass',c))return;c.scenarioNT=boxes().filter(b=>b.checked).map(x=>x.dataset.scenarioNt);saveDb();closeModal('formModal');renderClass();};openModal('formModal');
}

// ---------- Evaluation ----------
function openEvaluation(studentId,attemptNo,options={}){
  const c=cls(),s=c?.students.find(x=>x.id===studentId);if(!c||!s)return;
  const lock=findActiveEvaluationLock();
  if(lock&&!evaluationTargetMatchesLock(lock,c.id,studentId,attemptNo)){
    alert(`Another evaluation is still IN PROGRESS:\n\n${activeEvaluationLockText(lock)}\n\nFinalize or Void that attempt before opening another evaluation.`);
    renderActiveEvaluationLockBanner();
    return;
  }
  const existing=s.attempts?.[String(attemptNo)];
  const unstartedCloudShell=!!(existing?.cloudShellOnly && !existing.startedAt && String(existing.cloudStatus||'draft')==='draft');
  if(existing&&!unstartedCloudShell){
    if(existing.cloudShellOnly){
      alert('This assessment exists in the cloud but has not finished hydrating on this device. Use Sync Classes, then reopen it. RaPS will not create a duplicate local assessment.');
      return;
    }
    currentStudentId=studentId;currentAttemptNo=attemptNo;renderEval();showView('evalView');requestEvalWakeLock();return;
  }
  if(isClassClosed(c)){alert('Closed classes are read-only.');return;}
  const closing=closureCheckInBlock(c);if(closing){alert(closing);return;}
  const retestWithoutLocalA1=attemptNo===2&&!s.attempts?.['1']&&options.retestWithoutLocalA1===true;
  if(attemptNo===2){const blocked=attempt2BlockReason(s,{retestWithoutLocalA1});if(blocked){alert(blocked);return;}}
  $('formModalTitle').textContent=`Begin Attempt ${attemptNo}`;
  const remediationFields=attemptNo===2?`<div class="remediationStart"><label><span>Remediation reason *</span><select id="remediationReason" required><option value="">Select</option><option>Critical task failure</option><option>Knowledge gap</option><option>Skill execution gap</option><option>Sequencing / prioritization gap</option><option>Timing standard</option><option>Other</option></select></label><label><span>Corrective action completed / planned *</span><textarea id="remediationAction" rows="2" placeholder="e.g., coached repetition, deliberate practice, knowledge review"></textarea></label></div>`:'';
  $('formModalBody').innerHTML=`<div class="startGate"><p><b>${esc(s.rank?`${s.rank} `:'')}${esc(s.name)}</b></p><p>Tier ${esc(c.tierId)} · ${esc(c.name)}</p>${retestWithoutLocalA1?'<div class="startWarning"><b>Retest from another phone</b><br>Attempt 1 for this student was evaluated on a different phone. Start this retest only if that Attempt 1 was a FAIL by another evaluator. The server verifies both when the phones sync; until then this retest waits for Attempt 1.</div>':''}${remediationFields}<div class="startWarning"><b>Evaluator ready check</b><br>Confirm the correct student, tier, scenario, and attempt before starting. The evaluation clock begins only after you press <b>Begin Assessment</b>.</div><label class="safetyAckRow"><input id="beginAttemptAck" type="checkbox"><span>I am ready to begin direct observation of this assessment.</span></label><div class="formActions"><button id="beginAttemptBtn" class="action primary" disabled>Begin assessment</button></div></div>`;
  $('beginAttemptAck').onchange=e=>$('beginAttemptBtn').disabled=!e.target.checked;
  $('beginAttemptBtn').onclick=async()=>{
    const activeLock=findActiveEvaluationLock();
    if(activeLock&&!evaluationTargetMatchesLock(activeLock,c.id,studentId,attemptNo)){
      alert(`Another evaluation became active:\n\n${activeEvaluationLockText(activeLock)}\n\nFinalize or Void it first.`);
      closeModal('formModal');renderClass();return;
    }
    const reason=attemptNo===2?$('remediationReason').value.trim():'',action=attemptNo===2?$('remediationAction').value.trim():'';
    if(attemptNo===2&&(!reason||!action)){alert('Record the remediation reason and corrective action before starting Attempt 2.');return;}
    const btn=$('beginAttemptBtn');
    const offline=!cloudReachable();
    if(btn){btn.disabled=true;btn.textContent=offline?'STARTING OFFLINE…':'CLAIMING ASSESSMENT…';}
    let claimClient=null,claimedId='',candidate=null;
    try{
      candidate=makeAttempt(c,s,attemptNo);
      if(unstartedCloudShell&&existing?.id)candidate.id=existing.id;
      if(attemptNo===2)candidate.remediation={reason,action,at:now(),...(retestWithoutLocalA1?{attempt1OnAnotherDevice:true}:{})};
      if(offline){activateLocalOfflineAttempt(c,s,candidate,attemptNo);return;}
      const claim=await claimEvaluationOnServer(c,s,candidate);
      claimClient=claim.client;
      const data=claim.data||{};
      if(!data.claimed){
        const detail=serverActiveEvaluationText(data);
        if(data.reason==='active_evaluation_exists'){
          alert(`ASSESSMENT NOT STARTED\n\nYou already have an active server evaluation:\n\n${detail}\n\nFinalize or Void that evaluation before starting another. No local attempt was created.`);
        }else if(data.reason==='evaluation_owned_by_other_evaluator'){
          alert('ASSESSMENT NOT STARTED\n\nThis participant attempt is already owned by another evaluator. Refresh/sync the class or contact the program manager if the assignment is incorrect.');
        }else{
          alert(`ASSESSMENT NOT STARTED\n\nThe server did not grant the evaluator claim (${data.reason||'unknown reason'}). No local attempt was created.`);
        }
        return;
      }
      claimedId=String(data.evaluationId||candidate.id);
      if(data.alreadyClaimed){
        alert(`ASSESSMENT ALREADY ACTIVE\n\n${serverActiveEvaluationText(data)}\n\nRaPS found the authoritative assessment already in progress. Use Sync Classes to pull/resume that record instead of creating a second local attempt.`);
        return;
      }
      candidate.id=claimedId;
      candidate.fieldStartedAt=candidate.startedAt;
      candidate.startedAt=serverTimeMs(data.startedAt,candidate.startedAt||now());
      candidate.serverClaimedAt=candidate.startedAt;
      candidate.serverClaimedBy=currentCloudUserId();
      candidate.serverClaimMode='authoritative-v1';
      s.attempts=s.attempts||{};
      currentStudentId=studentId;currentAttemptNo=attemptNo;
      c.status='active';
      s.attempts[String(attemptNo)]=candidate;
      saveDb();
      closeModal('formModal');
      renderEval();showView('evalView');requestEvalWakeLock();
    }catch(error){
      console.error('Authoritative evaluation claim failed',error);
      // The connection dropped before any server claim: continue in the field.
      if(candidate&&!claimedId&&!s.attempts?.[String(attemptNo)]&&isConnectivityFailure(error)){
        try{activateLocalOfflineAttempt(c,s,candidate,attemptNo);alert('NETWORK UNAVAILABLE\n\nRaPS started this assessment on this device. Grade and finalize normally; it will sync to the server when you use Sync Classes with a connection.');return;}
        catch(localError){alert('ASSESSMENT NOT STARTED\n\n'+(localError?.message||localError));return;}
      }
      if(claimedId&&claimClient&&!s.attempts?.[String(attemptNo)]){
        try{
          await claimClient.rpc('void_evaluation_authoritatively',{
            p_evaluation_id:claimedId,
            p_reason:'Automatic release after local start failure',
            p_source_device_id:db.deviceId||null
          });
        }catch{}
      }
      alert('ASSESSMENT NOT STARTED\n\n'+(error?.message||error)+'\n\nRaPS did not create a local evaluation.');
    }finally{
      if(btn&&document.body.contains(btn)){btn.textContent='Begin Assessment';btn.disabled=!$('beginAttemptAck')?.checked;}
    }
  };
  openModal('formModal');
}
function isObserveMode(st=evalState()){return st?.observeMode!==false;}
function renderEval(){
  const focused=captureFocusTarget();
  if(cls()?.deletedAt)return showHome();
  const c=cls(),t=tier(),s=student(),st=evalState(); if(!c||!s||!st)return openClass(currentClassId);
  if(!canAccessClass('readClass',c,{online:false}))return showHome();
  $('tierTitle').textContent=`Tier ${t.id} — ${t.shortName}`; $('tierSource').textContent=t.source;
  $('studentLabel').textContent=`${s.rank?`${s.rank} `:''}${s.name} · ${c.name}`;
  $('attemptBadge').textContent=`Attempt ${st.attemptNo}${st.pendingServerFinalization?' · Finalized · awaiting sync':st.finalizedAt?' · Finalized':st.pendingServerClaim?' · Offline':''}`; $('attemptLabel').textContent=`Attempt ${st.attemptNo}`; $('instructions').textContent=t.instructions;
  $('trainerSign').value=st.trainerSign||''; $('attemptEvaluatorId').value=st.evaluatorId||c.evaluatorId||''; $('studentSign').value=st.studentSign||''; $('overallNotes').value=st.overallNotes||''; $('showNtToggle').checked=!!st.showNt;
  const observe=isObserveMode(st);$('evalView').classList.toggle('reviewMode',!observe);$('evalView').classList.toggle('observeMode',observe);
  if($('observeModeBtn')){$('observeModeBtn').classList.toggle('active',observe);$('observeModeBtn').setAttribute('aria-pressed',String(observe));}
  if($('reviewModeBtn')){$('reviewModeBtn').classList.toggle('active',!observe);$('reviewModeBtn').setAttribute('aria-pressed',String(!observe));}
  const tq=(t.timers||[]).find(d=>String(d.label||'').toLowerCase().includes('cuf tourniquet'));
  if(tq){$('quickCufTimerCard').classList.remove('hidden');$('quickCufTimerStandard').textContent=tq.standard;$('quickCufTimer').innerHTML=timerMarkup(tq);}else $('quickCufTimerCard').classList.add('hidden');
  const gd=(t.timers||[]).find(d=>d.section==='GLOBAL');
  if(gd){$('globalTimerCard').classList.remove('hidden');$('globalTimerStandard').textContent=gd.standard;$('globalTimer').innerHTML=timerMarkup(gd);}else $('globalTimerCard').classList.add('hidden');
  $('laneTimers')?.classList.toggle('hidden',!tq&&!gd);
  renderTabs(); renderSection(); renderTimeline(); renderKpis(); renderActiveTimers(); bindEvalDynamic(); renderObservationFeedback(); setReadOnly(!canEditCurrentEvaluation()); renderFinalizationHighlights();
  if(focused&&!focused.element.isConnected)restoreFocusTarget(focused,false);
}
function setReadOnly(readonly){
  document.querySelectorAll('#evalView button[data-item],#evalView button[data-timer],#evalView button[data-failure],#evalView button[data-note-toggle],#evalView button[data-mark-observation],#evalView button[data-observation-tag],#evalView button[data-instant],#evalView button[data-active-timer-stop],#evalView textarea,#evalView input').forEach(x=>{ if(!x.matches('#showNtToggle')) x.disabled=readonly||x.dataset.intrinsicDisabled==='true'; });
  $('nextUnresolvedBottomBtn').disabled=readonly;$('nextUnresolvedBtn').disabled=readonly;$('finalizeBtn').disabled=readonly;$('finalizeBtn').textContent=evalState()?.finalizedAt?'Evaluation Finalized':isClassClosed(cls())?'Class Closed':'Review / Finalize';
  $('voidAttemptBtn').classList.toggle('hidden',readonly);$('voidAttemptBtn').disabled=readonly;
}
function sectionStatus(s){
  const st=evalState(); let unresolved=0,warn=0;
  s.items.forEach(i=>{const r=st.ratings[i.id];if(!r||(i.critical&&r==='nt'))unresolved++;if(r==='fail')warn++;});
  return warn?'warn':unresolved?'':'done';
}
function sectionTabLabel(code){
  return code==='COMMS'?'COM':code;
}
function renderTabs(){
  const t=tier(),st=evalState();
  const markup=t.sections.map(s=>`<button type="button" class="tab ${s.code===st.section?'active':''} ${sectionStatus(s)}" data-section="${esc(s.code)}" aria-pressed="${s.code===st.section}" aria-label="${esc(s.code)} — ${esc(s.title)}">${esc(sectionTabLabel(s.code))}</button>`).join('');
  for(const id of ['tabs','checklistBottomTabs','bottomTabs']){
    const bar=$(id);if(!bar)continue;
    const offset=bar.scrollLeft;
    bar.innerHTML=markup;bar.scrollLeft=offset;
    keepActivePhaseVisible(bar);
  }
  if($('evalPhaseCourse')){$('evalPhaseCourse').textContent=t.shortName;$('evalPhaseCourse').title=`Tier ${t.id} — ${t.name}`;}
}
function keepActivePhaseVisible(bar){
  const active=bar?.querySelector('.active');if(!active)return;
  const bounds=bar.getBoundingClientRect(),button=active.getBoundingClientRect();
  if(button.left<bounds.left)bar.scrollLeft+=button.left-bounds.left-8;
  else if(button.right>bounds.right)bar.scrollLeft+=button.right-bounds.right+8;
}
function navigateEvaluationSection(code,{jump=false}={}){
  const st=evalState();if(!st||!tier()?.sections.some(s=>s.code===code))return;
  st.section=code;if(canEditCurrentEvaluation())saveDb();renderEval();
  if(jump)requestAnimationFrame(()=>{
    const target=document.querySelector('#items .item:not(.hiddenNt)')||$('sectionTitle');
    if(!target||!evalVisible())return;
    updateEvalHeaderCollapse();
    // The jump can pin a timer dock that is still in normal flow now. Reserve
    // its full sticky height so the new phase cannot land underneath it.
    const sticky=evaluationStickyMetrics();
    const top=window.scrollY+target.getBoundingClientRect().top-Math.max(sticky.height,sticky.unobstructedTop)-12;
    window.scrollTo({top:Math.max(0,top),behavior:'instant'});
    updateEvalHeaderCollapse();
  });
}
function renderSection(){
  const t=tier(),st=evalState(),sec=t.sections.find(s=>s.code===st.section)||t.sections[0]; st.section=sec.code;
  const applicable=sec.items.filter(i=>st.ratings[i.id]!=='nt').length;
  const resolved=sec.items.filter(i=>['pass','fail','nt'].includes(st.ratings[i.id]) && !(i.critical&&st.ratings[i.id]==='nt') && !(i.critical&&st.ratings[i.id]==='fail'&&criticalFailureCauseMissing(i,st))).length;
  $('sectionTitle').innerHTML=`<span class="phaseCode">${esc(sec.code)}</span> ${esc(readableTitle(sec.code,sec.title))}`;$('sectionTitle').title=`${sec.code} — ${readableTitle(sec.code,sec.title)}`; $('sectionProgress').textContent=`${resolved}/${sec.items.length} resolved · ${applicable} active`;
  const tools=(t.timers||[]).filter(d=>d.section===sec.code&&!d.linkedItemId).map(timerMarkup).join('');
  const inst=(t.instantEvents||[]).filter(i=>i.section===sec.code);
  $('sectionTools').innerHTML=tools+(inst.length?`<div class="instantGrid">${inst.map(i=>`<button class="instantBtn" data-instant="${i.id}">${esc(i.label)}${st.instants[i.id]?`<br><small>${wall(st.instants[i.id])}</small>`:''}</button>`).join('')}</div>`:'');
  $('items').innerHTML=sec.items.length?sec.items.map(item=>itemMarkup(item)).join(''):'<div class="emptySection">No grading criteria in this section.</div>';
  const idx=t.sections.findIndex(s=>s.code===sec.code); $('prevPhaseBtn').disabled=idx===0; $('nextPhaseBtn').disabled=idx===t.sections.length-1;
  const remaining=reviewRemainingItems(sec.items);
  if(remaining[0]&&isObserveMode(st))document.querySelector(`#items [data-article="${CSS.escape(remaining[0].id)}"]`)?.classList.add('currentFocus');
  if($('observeFocus')){const focus=remaining[0];$('observeFocus').innerHTML=focus?`<span>Current focus</span><b>${esc(sec.code)} · ${esc(focus.id)}${focus.critical?' · CRITICAL':''}</b><em>${esc(focus.text)}</em>`:`<span>Current phase</span><b>${esc(sec.code)} · COMPLETE</b><em>No unresolved criteria remain in this phase.</em>`;}
  $('blockCloseoutHint').textContent=remaining.length?`${remaining.length} unresolved ${remaining.length===1?'criterion remains':'criteria remain'} in this phase. Use Next Unresolved to continue forward without scrolling back through the checklist.`:(isObserveMode(st)?'All required criteria in this phase are resolved. Switch to REVIEW when the lane is complete to document, review, and finalize.':'All required criteria in this phase are resolved.');
  if(finalizationReviewActive()){
    const issues=evaluationCompletionIssues(),phaseIssues=issues.filter(issue=>issue.section===sec.code);
    $('blockCloseoutHint').textContent=phaseIssues.length?`Resolve the ${phaseIssues.length} highlighted location${phaseIssues.length===1?'':'s'} in this phase before finalization. Use Next Unresolved to open a required criterion or timer.`:issues.length?'This phase is resolved. Use Next Unresolved to find the remaining criteria or timers, including overall timing.':'All finalization requirements are resolved. Use Review / Finalize to continue.';
  }
  const allRemaining=reviewRemainingItems(allItems(t));
  $('nextUnresolvedBottomBtn').disabled=!!st.finalizedAt||allRemaining.length===0;
  $('nextUnresolvedBtn').disabled=!!st.finalizedAt||allRemaining.length===0;
}
const OBSERVATION_TAGS=[['independent','Independent'],['prompted','Prompted / assisted'],['self-corrected','Self-corrected'],['equipment','Equipment issue'],['not-observed','Unable to observe']];
function observationSnapshot(st,itemId){
  const snapshot={};
  for(const key of ['ratings','methods','stamps','ntReasons','failureDetails','observations'])snapshot[key]=st[key]?.[itemId]===undefined?null:deep(st[key][itemId]);
  return snapshot;
}
function restoreObservation(st,itemId,snapshot){
  for(const [key,value] of Object.entries(snapshot)){st[key]=st[key]||{};if(value===null)delete st[key][itemId];else st[key][itemId]=deep(value);}
}
function commitObservation(itemId,mutate,label,detail='',undoable=true){
  const st=evalState();if(!st||st.finalizedAt||st.voidedAt||cls()?.deletedAt||isClassClosed(cls()))return false;
  if(!canEditCurrentEvaluation())return false;
  const before=observationSnapshot(st,itemId),eventCount=st.events.length;
  mutate(st);
  st.events.push({at:now(),elapsed:sessionElapsed(st),label,detail});
  try{saveDb();}catch(error){
    restoreObservation(st,itemId,before);st.events.length=eventCount;observationUndo=null;
    observationMessage={attemptId:st.id,text:'Change was not saved. Device storage needs attention.'};renderEval();return false;
  }
  observationUndo=undoable?{attemptId:st.id,itemId,before,after:JSON.stringify(observationSnapshot(st,itemId))}:null;
  observationMessage={attemptId:st.id,text:`${label} · saved on device`};renderEval();return true;
}
function undoLastObservation(){
  const st=evalState(),undo=observationUndo;
  if(!st||!undo||undo.attemptId!==st.id||st.finalizedAt||st.voidedAt||isClassClosed(cls()))return;
  const ntNowBlocked=undo.before.ratings==='nt'&&timersForItem(undo.itemId).some(d=>timerHasStarted(d.id));
  if(st.timerForced?.[undo.itemId]||ntNowBlocked||JSON.stringify(observationSnapshot(st,undo.itemId))!==undo.after){observationUndo=null;observationMessage={attemptId:st.id,text:'This observation or its timing changed again. Review the current record before correcting it.'};renderObservationFeedback();return;}
  commitObservation(undo.itemId,attempt=>restoreObservation(attempt,undo.itemId,undo.before),'Observation corrected',`${undo.itemId} · Undo of latest observation; original event retained`,false);
}
function markObservation(itemId,tag=''){
  const i=itemById(itemId);if(!i)return;
  commitObservation(itemId,st=>{
    st.observations=st.observations||{};const prior=st.observations[itemId]||{},tags=new Set(prior.tags||[]);
    if(tag){if(tags.has(tag))tags.delete(tag);else tags.add(tag);if(tag==='independent'&&tags.has(tag)){tags.delete('prompted');tags.delete('not-observed');}if(['prompted','not-observed'].includes(tag)&&tags.has(tag))tags.delete('independent');}
    st.observations[itemId]={...prior,tags:[...tags],reviewNeeded:true,observedAt:tag?(prior.observedAt||now()):now(),recordedAt:now()};
  },`${itemId} · ${tag?OBSERVATION_TAGS.find(x=>x[0]===tag)?.[1]||tag:'Review moment marked'}`,'Diagnostic observation only; official grade unchanged');
}
function pendingDiagnosticItems(st=evalState(),t=tier()){
  if(!st||!t)return [];
  return allItems(t).filter(i=>st.observations?.[i.id]?.reviewNeeded||(st.ratings[i.id]==='fail'&&(!st.failureDetails?.[i.id]?.classifiedAt&&(!st.failureDetails?.[i.id]?.mode||st.failureDetails[i.id].mode==='unclassified')))||criticalFailureCauseMissing(i,st));
}
function reviewObservationQueue(){
  const st=evalState();if(!st)return;const target=pendingDiagnosticItems()[0];
  st.observeMode=false;st.fieldMode=false;if(target)st.section=target.section;renderEval();
  if(target)requestFailureClassification(target.id,!!target.critical&&st.ratings[target.id]==='fail');
}
function renderObservationFeedback(){
  const st=evalState();if(!st)return;const pending=pendingDiagnosticItems(),locked=!canEditCurrentEvaluation();
  const hasMessage=observationMessage?.attemptId===st.id;
  if($('observationFeedbackText'))$('observationFeedbackText').textContent=hasMessage?observationMessage.text:'Marks save on this device. Review explanations after the lane.';
  if($('observationFeedback'))$('observationFeedback').dataset.message=hasMessage?'yes':'no';
  if($('undoObservationBtn')){$('undoObservationBtn').hidden=locked||observationUndo?.attemptId!==st.id;$('undoObservationBtn').onclick=undoLastObservation;}
  if($('reviewObservationsBtn')){$('reviewObservationsBtn').innerHTML=`Review<span class="wideOnly"> observations</span> (${pending.length})`;$('reviewObservationsBtn').setAttribute('aria-label',`Review observations (${pending.length})`);$('reviewObservationsBtn').disabled=locked||pending.length===0;$('reviewObservationsBtn').onclick=reviewObservationQueue;}
  if($('diagnosticReviewQueue')){
    $('diagnosticReviewQueue').innerHTML=`<div class="cardHead"><span>Observation review</span><span>${pending.length} pending</span></div><p class="helper">Diagnostic notes support coaching. Official criterion decisions and finalization rules remain unchanged.</p>${pending.map(i=>`<button type="button" class="ghost reviewFlag" data-review-observation="${esc(i.id)}">${esc(i.id)} · ${esc(i.text)}${criticalFailureCauseMissing(i,st)?' · Critical failure details required':''}</button>`).join('')||'<p class="helper">No marked observations waiting for review.</p>'}`;
    $('diagnosticReviewQueue').querySelectorAll('[data-review-observation]').forEach(button=>{button.disabled=locked;button.onclick=()=>requestFailureClassification(button.dataset.reviewObservation,!!itemById(button.dataset.reviewObservation)?.critical&&st.ratings[button.dataset.reviewObservation]==='fail');});
  }
  if(!isObserveMode(st))renderLearnerPracticeHistory();
}
function renderLearnerPracticeHistory(){
  const host=$('learnerPracticeHistory'),learner=student();if(!host||!learner)return;
  if(!canAccessClass('readClass',cls(),{online:false})){host.innerHTML='';host.classList.add('hidden');return;}
  const trainingId=String(learner.trainingId||'').trim(),rows=[];
  for(const c of db.classes.filter(c=>!c.deletedAt&&canAccessClass('readClass',c,{online:false})))for(const s of c.students||[]){
    if(trainingId?String(s.trainingId||'').trim()!==trainingId:s.id!==learner.id)continue;
    for(const a of Object.values(s.attempts||{}))for(const [id,d] of Object.entries(a?.failureDetails||{})){
      if(!d.practicePlan&&!d.reassessmentPlan&&!d.retentionDueAt)continue;
      rows.push({c,a,id,d});
    }
  }
  rows.sort((a,b)=>(b.a.startedAt||0)-(a.a.startedAt||0));host.classList.remove('hidden');
  host.innerHTML=`<div class="cardHead"><span>Practice &amp; follow-up history</span><span>${rows.length} plans</span></div><p class="helper">${trainingId?'Matching training ID in classes available to your account on this device. Confirm learner identity and curriculum before comparing.':'Current roster entry only. A training ID is needed to find plans across local classes.'} These coaching records do not establish qualification.</p>${rows.map(({c,a,id,d})=>`<div class="diagnosticSummary"><b>${esc(id)} · ${esc(c.name)} · Attempt ${a.attemptNo}</b><div>${esc(c.tierSnapshot?.source||c.contentVersion||'')}</div><p>${esc(d.practicePlan||d.reassessmentPlan||'Follow-up planned')}</p><div>Reassessment: ${esc(d.reassessmentOutcome||'not-assessed')}${d.reassessedAt?` · ${esc(new Date(d.reassessedAt).toLocaleString())}`:''}${d.retentionDueAt?` · Follow-up due ${esc(new Date(d.retentionDueAt).toLocaleString())}`:''}</div></div>`).join('')||'<p class="helper">Add a practice or reassessment plan during observation review.</p>'}`;
}
function itemMarkup(item){
  const st=evalState(),r=st.ratings[item.id]||'', forced=!!st.timerForced[item.id], linked=timersForItem(item.id), hide=r==='nt'&&!st.showNt&&!item.critical,reviewMode=!isObserveMode(st);
  const lead=item.critical?'<span class="crit">CRITICAL</span> ':'';
  const badges=`${reviewMode?(item.provenance==='daf'?'<span class="localBadge">DAF SUPPLEMENTAL</span>':'<span class="sourceBadge">JTS/DHA</span>'):''}${reviewMode&&item.sourceDiscrepancy?'<span class="noteBadge">SOURCE NOTE</span>':''}${forced?'<span class="forcedBadge">TIMER FAIL</span>':''}`;
  const sourceNote=reviewMode&&item.sourceNote?`<div class="sourceNote">${esc(item.sourceNote)}</div>`:'';
  const linkedTimers=linked.map(timerMarkup).join('');
  const buttons=tier().ratings.map(x=>{let disabled=false;if(forced&&x.key!=='fail')disabled=true;if(x.key==='nt'&&linked.some(d=>timerHasStarted(d.id)))disabled=true;return `<button type="button" class="choice ${x.key} ${r===x.key?'sel':''}" aria-pressed="${r===x.key}" aria-label="${esc(item.id)} ${esc(x.label)}" data-item="${item.id}" data-rating="${x.key}" data-intrinsic-disabled="${disabled}" ${disabled?'disabled':''}>${esc(x.label)}</button>`;}).join('');
  let status='Not yet graded'; if(r){status=`${r.toUpperCase()} · ${st.methods[item.id]||'explicit'} · ${wall(st.stamps[item.id])}`;const nr=st.ntReasons?.[item.id];if(r==='nt'&&nr)status+=` · ${nr.label}${nr.detail?`: ${nr.detail}`:''}`;}
  const fd=st.failureDetails?.[item.id];
  const failSummary=r==='fail'?`<div class="failureSummary ${fd?.mode==='unclassified'?'unclassified':''}"><span>${esc(fd?.modeLabel||fd?.mode||'Unclassified failure')}</span>${fd?.contributorLabel?`<b>${esc(fd.contributorLabel)}</b>`:''}<button class="ghost small" data-failure="${item.id}">${fd?.mode==='unclassified'?'Review failure':'Edit observation & coaching'}</button></div>`:'';
  const observation=st.observations?.[item.id]||{},tools=`<div class="observationTools"><button type="button" class="ghost small" data-mark-observation="${item.id}" aria-label="Mark ${esc(item.id)} for review">${observation.reviewNeeded?'Marked for review ✓':'Mark moment'}</button><button type="button" class="ghost small diagnosticReviewButton" data-failure="${item.id}">Observation &amp; coaching</button><div class="observationTags" role="group" aria-label="${esc(item.id)} diagnostic observations">${OBSERVATION_TAGS.map(([key,label])=>`<button type="button" class="ghost small" data-observation-tag="${key}" data-observation-item="${item.id}" aria-pressed="${(observation.tags||[]).includes(key)}">${esc(label)}</button>`).join('')}</div></div>`;
  const noteOpen=reviewMode||!!st.noteOpen?.[item.id],hasNote=!!String(st.notes[item.id]||'').trim();
  const noteArea=noteOpen?`<textarea class="note" data-note="${item.id}" aria-label="${esc(item.id)} evaluator note" placeholder="Evaluator note">${esc(st.notes[item.id]||'')}</textarea>`:`<button class="noteToggle ghost small" data-note-toggle="${item.id}">Note${hasNote?' ✓':''}</button>`;
  return `<article class="item ${hide?'hiddenNt':''}" data-article="${item.id}"><div class="itemText"><span class="id">${esc(item.id)}</span> ${lead}${esc(item.text)} ${badges}</div>${sourceNote}${linkedTimers}<div class="choices" role="group" aria-label="${esc(item.id)} official grade">${buttons}</div>${tools}${failSummary}<div class="stamp">${esc(status)}</div>${noteArea}</article>`;
}
const NT_REASONS=[
  ['scenario','Scenario did not trigger criterion'],
  ['contraindicated','Clinically contraindicated / not indicated'],
  ['equipment','Required equipment or resource unavailable'],
  ['prior-action','Action completed before learner opportunity'],
  ['program','Evaluator / program-directed exclusion'],
  ['other','Other']
];
function applyRating(itemId,rating,method='explicit',ntReason=null,failureDetail=null){
  const st=evalState(),i=itemById(itemId);if(!st||!i||st.finalizedAt)return;
  return commitObservation(itemId,attempt=>{
    const recordedAt=now(),previousStamp=attempt.stamps[itemId]||0;attempt.ratings[itemId]=rating;attempt.methods[itemId]=method;attempt.stamps[itemId]=recordedAt;
    attempt.ntReasons=attempt.ntReasons||{};attempt.failureDetails=attempt.failureDetails||{};attempt.observations=attempt.observations||{};
    const observation=attempt.observations[itemId]||{};
    attempt.observations[itemId]={...observation,observedAt:observation.reviewNeeded&&observation.observedAt>previousStamp?observation.observedAt:recordedAt,recordedAt,reviewNeeded:rating==='fail'||!!observation.reviewNeeded};
    if(rating==='nt'&&ntReason)attempt.ntReasons[itemId]={...ntReason,at:recordedAt};else if(rating!=='nt')delete attempt.ntReasons[itemId];
    if(rating==='fail'){
      if(failureDetail)attempt.failureDetails[itemId]=failureDetail;
      else if(!attempt.failureDetails[itemId])attempt.failureDetails[itemId]={mode:'unclassified',modeLabel:'Unclassified / review later',contributor:'',contributorLabel:'',contributingFactor:'',comment:'',confidence:'uncertain',at:recordedAt};
    }
  },`${i.id} → ${rating.toUpperCase()}`,`${i.critical?'Critical':'Noncritical'} · ${method}${ntReason?` · ${ntReason.label}${ntReason.detail?`: ${ntReason.detail}`:''}`:''}`);
}
function requestNtReason(itemId){
  const i=itemById(itemId);if(!i||i.critical){alert('Critical criteria cannot be excluded as NT.');return;}
  $('formModalTitle').textContent=`NT Justification — ${i.id}`;
  $('formModalBody').innerHTML=`<p class="helper noPad">NT removes a noncritical criterion from the scoring denominator. Select the reason it was not tested in this attempt.</p><form id="ntReasonForm"><div class="formGrid"><label class="full"><span>Reason *</span><select id="ntReasonCode" required><option value="">Select a reason</option>${NT_REASONS.map(([v,l])=>`<option value="${v}">${esc(l)}</option>`).join('')}</select></label><label class="full"><span>Optional detail</span><textarea id="ntReasonDetail" rows="3" placeholder="Add scenario-specific context when useful"></textarea></label></div><div class="formActions"><button class="action primary" type="submit">Apply NT</button></div></form>`;
  $('ntReasonForm').onsubmit=e=>{e.preventDefault();const code=$('ntReasonCode').value,label=NT_REASONS.find(x=>x[0]===code)?.[1];if(!label)return;const detail=$('ntReasonDetail').value.trim();if(code==='other'&&!detail){alert('Enter a brief detail for Other.');return;}closeModal('formModal');applyRating(itemId,'nt','explicit-nt',{code,label,detail});};
  openModal('formModal');
}
const FAILURE_MODES=[
  ['omitted','Omitted'],
  ['incorrect','Incorrect'],
  ['delayed-sequence','Delayed / Wrong Sequence'],
  ['incomplete','Incomplete'],
  ['unsafe-other','Unsafe / Other'],
  ['unclassified','Unclassified / review later']
];
const FAILURE_CONTRIBUTORS=[
  ['knowledge','Knowledge'],
  ['recognition-judgment','Recognition / Judgment'],
  ['skill-execution','Skill / Execution'],
  ['prioritization-teamwork','Prioritization / Teamwork'],
  ['environment-system','Environment / System']
];
function requestFailureClassification(itemId,required=false){
  const i=itemById(itemId),st=evalState();if(!i||!st||st.finalizedAt||st.voidedAt||isClassClosed(cls()))return;
  const attemptId=st.id,isFailure=st.ratings[itemId]==='fail';
  const prior=migrateFailureDetail(st.failureDetails?.[itemId]||{})||{};
  const textField=(id,label,value,placeholder='')=>`<label class="full"><span>${label}</span><textarea id="${id}" rows="2" maxlength="4000" placeholder="${placeholder}">${esc(value||'')}</textarea></label>`;
  $('formModalTitle').textContent=`Observation & Coaching — ${i.id}`;
  $('formModalBody').innerHTML=`<p class="helper noPad"><b>Official grade: ${esc((st.ratings[itemId]||'ungraded').toUpperCase())}.</b> These notes do not change the grade. Contributor selections are hypotheses supported by observations, not proven causes.${required?' Critical failure mode and a primary contributor remain required before finalization. You can save partial notes now.':''}</p><p class="helper noPad">Expected behavior: ${esc(i.text)}</p><form id="failureReasonForm"><div class="formGrid compactFailureGrid">${isFailure?`<label><span>Observed failure mode</span><select id="failureMode"><option value="">Not classified yet</option>${FAILURE_MODES.filter(x=>x[0]!=='unclassified').map(([v,l])=>`<option value="${v}" ${prior.mode===v?'selected':''}>${esc(l)}</option>`).join('')}</select></label><label><span>Primary contributor hypothesis</span><select id="failureContributor"><option value="">Not determined yet</option>${FAILURE_CONTRIBUTORS.map(([v,l])=>`<option value="${v}" ${prior.contributor===v?'selected':''}>${esc(l)}</option>`).join('')}</select></label><fieldset class="full diagnosticContributors"><legend>Additional contributor hypotheses</legend>${FAILURE_CONTRIBUTORS.map(([v,l])=>`<label class="diagnosticCheck"><input type="checkbox" name="additionalContributor" value="${v}" ${(prior.additionalContributors||[]).includes(v)?'checked':''}> ${esc(l)}</label>`).join('')}</fieldset>`:''}${textField('failureComment','Observed behavior / evidence',prior.comment,'Describe what you saw, including the cue, result, and any assistance.')}${textField('failureLearnerExplanation','Learner explanation',prior.learnerExplanation,'What did you notice? What were you trying to accomplish?')}<label><span>Confidence in contributor hypothesis</span><select id="failureConfidence">${[['uncertain','Uncertain / needs investigation'],['possible','Possible contributor'],['supported','Supported by recorded evidence']].map(([v,l])=>`<option value="${v}" ${(prior.confidence||'uncertain')===v?'selected':''}>${l}</option>`).join('')}</select></label><label><span>Related episode label (optional)</span><input id="failureEpisodeId" maxlength="100" value="${esc(prior.episodeId||'')}" placeholder="Same label links related misses in this attempt"></label>${textField('failurePracticePlan','Targeted practice',prior.practicePlan,'Specify a skill, cue-recognition, decision, communication, or equipment practice task.')}${textField('failureReassessmentPlan','Independent reassessment plan',prior.reassessmentPlan,'Define the approved standard, conditions, and how assistance will be removed.')}<label><span>Coaching follow-up outcome</span><select id="failureReassessmentOutcome">${[['not-assessed','Not reassessed'],['needs-practice','Further practice needed'],['independent-pass','Demonstrated independently'],['assisted-pass','Demonstrated with assistance']].map(([v,l])=>`<option value="${v}" ${(prior.reassessmentOutcome||'not-assessed')===v?'selected':''}>${l}</option>`).join('')}</select></label></div><p class="helper noPad">A coaching follow-up is separate from the official attempt result. Verify later performance under comparable conditions.</p><div class="formActions"><button class="action primary" type="submit">Save observation & coaching</button></div></form>`;
  $('failureReasonForm').onsubmit=e=>{
    e.preventDefault();if(evalState()?.id!==attemptId||evalState()?.finalizedAt)return;
    const mode=isFailure?$('failureMode').value||'unclassified':prior.mode||'unclassified',contributor=isFailure?$('failureContributor').value:prior.contributor||'';
    const outcome=$('failureReassessmentOutcome').value;
    if($('failureConfidence').value==='supported'&&!$('failureComment').value.trim()){alert('Record the observed evidence supporting this hypothesis.');return;}
    const classified=!isFailure||(mode!=='unclassified'&&(!required||!!contributor));
    const additionalContributors=isFailure?[...$('failureReasonForm').querySelectorAll('[name="additionalContributor"]:checked')].map(x=>x.value).filter(x=>x!==contributor):(prior.additionalContributors||[]);
    const detail={...prior,mode,modeLabel:FAILURE_MODE_LABELS[mode]||mode,contributor,contributorLabel:CONTRIBUTOR_LABELS[contributor]||'',comment:$('failureComment').value.trim(),learnerExplanation:$('failureLearnerExplanation').value.trim(),confidence:$('failureConfidence').value,additionalContributors,episodeId:$('failureEpisodeId').value.trim(),practicePlan:$('failurePracticePlan').value.trim(),reassessmentPlan:$('failureReassessmentPlan').value.trim(),reassessmentOutcome:outcome,at:prior.at||st.stamps[itemId]||now(),classifiedAt:classified?now():null};
    if(commitObservation(itemId,attempt=>{
      attempt.failureDetails=attempt.failureDetails||{};attempt.failureDetails[itemId]=detail;
      attempt.observations=attempt.observations||{};const observation=attempt.observations[itemId]||{};
      attempt.observations[itemId]={...observation,reviewNeeded:!classified,observedAt:observation.observedAt||attempt.stamps[itemId]||now(),recordedAt:observation.recordedAt||now()};
    },`${itemId} · Observation review saved`,'Evidence and coaching updated; official grade and observation timestamp unchanged',false))closeModal('formModal');
  };
  openModal('formModal');
}
// Tapping the selected grade again clears it, so a mis-tap can be undone in
// place. The event log keeps the clear, and Undo restores the prior grade.
function clearRating(itemId){
  const st=evalState(),i=itemById(itemId);if(!st||!i||st.finalizedAt||!st.ratings[itemId])return false;
  if(st.timerForced[itemId]){alert('A triggered timing standard was not met, so this criterion stays FAIL unless the timer instance is voided with an audit reason.');return false;}
  const prior=st.ratings[itemId],fd=st.failureDetails?.[itemId];
  const documented=prior==='fail'&&fd&&((fd.mode&&fd.mode!=='unclassified')||fd.contributor||String(fd.comment||'').trim());
  if(documented&&!confirm(`Clear the FAIL on ${i.id}? Its failure notes will be removed. You can Undo right after.`))return false;
  return commitObservation(itemId,attempt=>{
    for(const key of ['ratings','methods','stamps','ntReasons','failureDetails'])if(attempt[key])delete attempt[key][itemId];
    const o=attempt.observations?.[itemId];if(o&&!(o.tags||[]).length)delete attempt.observations[itemId];
  },`${i.id} → CLEARED`,`Grade ${prior.toUpperCase()} removed by evaluator`);
}
function setRating(itemId,rating,method='explicit'){
  const st=evalState(),i=itemById(itemId); if(!st||!i||st.finalizedAt)return;
  if(method==='explicit'&&st.ratings[itemId]===rating)return clearRating(itemId);
  if(st.timerForced[itemId]&&rating!=='fail'){alert('A triggered timing standard was not met. This criterion must be graded FAIL unless the erroneous timer instance is voided with an audit reason.');return;}
  if(rating==='nt'&&timersForItem(itemId).some(d=>timerHasStarted(d.id))){alert('NT is unavailable because a linked timed intervention was initiated.');return;}
  if(rating==='nt')return requestNtReason(itemId);
  if(rating==='fail'){
    const saved=applyRating(itemId,rating,method);
    if(saved&&!isObserveMode(st))requestFailureClassification(itemId,!!i.critical);
    return;
  }
  applyRating(itemId,rating,method);
}
function criticalFailureCauseMissing(i,st=evalState()){if(!i?.critical||st?.ratings?.[i.id]!=='fail')return false;const d=st.failureDetails?.[i.id];return !d||!d.mode||d.mode==='unclassified'||!d.contributor;}
function reviewRemainingItems(items){
  const st=evalState();
  return items.filter(i=>!st.ratings[i.id]||(i.critical&&st.ratings[i.id]==='nt')||(!isObserveMode(st)&&criticalFailureCauseMissing(i,st))||(st.timerForced[i.id]&&st.ratings[i.id]!=='fail'));
}
function unresolvedItem(i,st){
  return !st.ratings[i.id]||(i.critical&&st.ratings[i.id]==='nt')||(!isObserveMode(st)&&criticalFailureCauseMissing(i,st))||(st.timerForced[i.id]&&st.ratings[i.id]!=='fail');
}
// Quick Find: jump to any criterion in the current tier by keyword or ID.
const QUICK_FIND_TOPICS=[
  ['Tourniquet',/tourniquet|\bTQs?\b|windlass/i],['Bleeding',/bleed|hemorrha|hemostatic|wound pack|pressure (?:dressing|bandage)|junctional/i],
  ['Airway',/airway|\bNPA\b|cric|recovery position|suction/i],['Breathing',/chest|breath|respirat|needle|decompress|vented|pneumothorax|seal/i],
  ['Circulation',/pulse|\bIV\b|\bIO\b|fluid|blood|\bTXA\b|shock|pelvic/i],['Hypothermia',/hypotherm|warm|blanket/i],['Head injury',/head|\bTBI\b|neuro|spinal|cervical/i],
  ['Pain',/pain|analges|ketamine|fentanyl|meloxicam|acetaminophen/i],['Antibiotics',/antibiot|moxifloxacin|ertapenem|cefazolin/i],
  ['Burns',/burn/i],['Fractures',/splint|fractur/i],['Eyes',/\beye|ocular|shield/i],['CPR',/\bCPR\b|cardiopulmonary|compress/i],
  ['Triage',/triage/i],['Movement',/drag|carry|litter|move(?:ment)?\b|extract/i],['TCCC card',/1380|TCCC card|document/i],
  ['Evacuation',/evac|9-line|\bMIST\b|handoff|hand-off/i],['Communication',/communic|report|radio/i]
];
function quickFindMatches(t,query,topic=''){
  const words=String(query||'').toLowerCase().split(/\s+/).filter(Boolean),pattern=QUICK_FIND_TOPICS.find(x=>x[0]===topic)?.[1];
  return t.sections.flatMap(sec=>sec.items.map(i=>({item:i,sec,hay:`${i.id} ${i.text} ${sec.code} ${sec.title}`.toLowerCase()})))
    .filter(x=>(!pattern||pattern.test(x.item.text))&&words.every(w=>x.hay.includes(w)));
}
function quickFindTopics(t){return QUICK_FIND_TOPICS.filter(([,re])=>allItems(t).some(i=>re.test(i.text))).map(([name])=>name);}
function jumpToCriterion(itemId){
  const st=evalState(),i=itemById(itemId);if(!st||!i)return;
  deferredModalFocus=null; // land on the criterion, not back on the Find button
  st.section=i.section;if(st.ratings[itemId]==='nt'&&!i.critical)st.showNt=true;
  if(canEditCurrentEvaluation())saveDb();renderEval();
  requestAnimationFrame(()=>{
    const el=document.querySelector(`#items [data-article="${CSS.escape(itemId)}"]`);if(!el||!evalVisible())return;
    updateEvalHeaderCollapse();const sticky=evaluationStickyMetrics();
    window.scrollTo({top:Math.max(0,window.scrollY+el.getBoundingClientRect().top-Math.max(sticky.height,sticky.unobstructedTop)-12),behavior:'instant'});
    el.classList.add('findFlash');setTimeout(()=>el.classList.remove('findFlash'),1800);
    el.querySelector('.choice:not(:disabled)')?.focus({preventScroll:true});updateEvalHeaderCollapse();
  });
}
function openQuickFind(){
  const t=tier(),st=evalState();if(!t||!st||!evalVisible())return;
  let topic='';
  $('formModalTitle').textContent='Find a criterion';
  $('formModalBody').innerHTML=`<label class="quickFindField"><span>Keyword or ID</span><input id="quickFindInput" type="search" autocomplete="off" enterkeyhint="go" placeholder="e.g., tourniquet, airway, CMC-012"></label>
    <div class="quickFindTopics" role="group" aria-label="Topics">${quickFindTopics(t).map(name=>`<button type="button" class="ghost small" data-find-topic="${esc(name)}" aria-pressed="false">${esc(name)}</button>`).join('')}</div>
    <p id="quickFindCount" class="helper noPad" role="status" aria-live="polite"></p><div id="quickFindResults" class="quickFindResults"></div>`;
  const draw=()=>{
    const q=$('quickFindInput').value.trim(),results=q||topic?quickFindMatches(t,q,topic):[];
    $('quickFindCount').textContent=q||topic?`${results.length} match${results.length===1?'':'es'}`:'Type a keyword or tap a topic.';
    $('quickFindResults').innerHTML=results.slice(0,40).map(({item,sec})=>{const r=st.ratings[item.id];return `<button type="button" class="quickFindResult" data-find-item="${esc(item.id)}"><span class="qfMeta"><b>${esc(item.id)}</b> · ${esc(sec.code)}${item.critical?' · CRITICAL':''}${r?` · ${esc(r.toUpperCase())}`:''}</span><span>${esc(item.text)}</span></button>`;}).join('');
    $('quickFindResults').querySelectorAll('[data-find-item]').forEach(b=>b.onclick=()=>{closeModal('formModal');jumpToCriterion(b.dataset.findItem);});
  };
  $('quickFindInput').oninput=draw;
  $('quickFindInput').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();$('quickFindResults').querySelector('[data-find-item]')?.click();}};
  $('formModalBody').querySelectorAll('[data-find-topic]').forEach(b=>b.onclick=()=>{topic=topic===b.dataset.findTopic?'':b.dataset.findTopic;$('formModalBody').querySelectorAll('[data-find-topic]').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.findTopic===topic)));draw();});
  draw();openModal('formModal');setTimeout(()=>$('quickFindInput')?.focus(),50);
}
function nextUnresolved(){
  if(finalizationReviewActive()){
    const issue=evaluationCompletionIssues()[0];
    if(issue){goToCompletionIssue(issue);return;}
  }
  const st=evalState(),t=tier(),items=allItems(t),remaining=items.filter(i=>unresolvedItem(i,st));
  if(!remaining.length){alert('No unresolved criteria remain.');return;}

  const sec=t.sections.find(s=>s.code===st.section)||t.sections[0];
  const sectionRemaining=sec.items.filter(i=>unresolvedItem(i,st));
  let target=null;

  // Prefer the next unresolved item at or below the evaluator's current viewing position.
  // If the evaluator reached the bottom but missed an item above, wrap within the current
  // phase before moving to a later phase. This makes the bottom button useful without
  // requiring manual scrolling back through the checklist.
  if(sectionRemaining.length){
    const headerBottom=evaluationStickyMetrics().unobstructedTop;
    const candidateEls=[...document.querySelectorAll('#items [data-article]')]
      .filter(el=>!el.classList.contains('hiddenNt')&&el.getBoundingClientRect().bottom>headerBottom+6);
    for(const el of candidateEls){
      const item=sectionRemaining.find(i=>i.id===el.dataset.article);
      if(item){target=item;break;}
    }
    if(!target)target=sectionRemaining[0];
  }

  // Current phase is resolved: continue forward through later phases, then wrap once.
  if(!target){
    const sectionIndex=t.sections.findIndex(s=>s.code===sec.code);
    for(let offset=1;offset<=t.sections.length;offset++){
      const nextSec=t.sections[(sectionIndex+offset)%t.sections.length];
      target=nextSec.items.find(i=>unresolvedItem(i,st));
      if(target)break;
    }
  }

  if(!target)target=remaining[0];
  st.section=target.section;saveDb();renderEval();
  setTimeout(()=>{
    const el=document.querySelector(`[data-article="${CSS.escape(target.id)}"]`);
    if(!el)return;
    updateEvalHeaderCollapse();
    el.scrollIntoView({behavior:'smooth',block:'start'});
    const focus=criticalFailureCauseMissing(target,st)&&!isObserveMode(st)?el.querySelector('[data-failure]'):el.querySelector('[data-item]:not(:disabled)');
    focus?.focus({preventScroll:true});
    el.classList.add('unresolvedFocus');
    setTimeout(()=>el.classList.remove('unresolvedFocus'),1100);
  },50);
}


// ---------- Timers ----------
function timerStore(id){ const st=evalState(); if(!st.timers[id])st.timers[id]={instances:[],currentIndex:-1}; return st.timers[id]; }
function currentInstance(id){ const s=timerStore(id); return s.currentIndex>=0?s.instances[s.currentIndex]:null; }
function blankInstance(id,index){ return {id:`${id}-${index+1}`,index:index+1,wallStart:null,wallStartMono:null,wallStop:null,runtimeId:null,running:false,paused:false,pauseKind:null,pauseStartedAt:null,pauseStartedMono:null,activeStartedAt:null,activeStartedMono:null,activeMs:0,continuousMs:0,maxContinuousMs:0,tacticalPauseMs:0,adminPauseMs:0,finalDurationMs:null,result:null,voided:false,voidReason:'',segments:[]}; }
function ensureInstance(id){ const s=timerStore(id); let x=currentInstance(id); if(!x||x.wallStop||x.voided){x=blankInstance(id,s.instances.length);s.instances.push(x);s.currentIndex=s.instances.length-1;} return x; }
function timerHasStarted(id){ return timerStore(id).instances.some(x=>x.wallStart&&!x.voided); }
function timerNeedsRecovery(x){return !!(x?.wallStart&&!x.wallStop&&!x.voided&&(!x.runtimeId||x.runtimeId!==RUNTIME_ID));}
function elapsedSafe(wallStart,monoStart,runtimeId,at=now(),monoAt=monoNow()){
  if(runtimeId===RUNTIME_ID&&Number.isFinite(monoStart)&&Number.isFinite(monoAt))return Math.max(0,monoAt-monoStart);
  return Math.max(0,at-(wallStart||at));
}
function closeActive(x,at,monoAt=monoNow()){ if(x.activeStartedAt){const d=elapsedSafe(x.activeStartedAt,x.activeStartedMono,x.runtimeId,at,monoAt);x.activeMs+=d;x.continuousMs+=d;x.segments.push({start:x.activeStartedAt,end:at,duration:d});x.activeStartedAt=null;x.activeStartedMono=null;} }
function gradingDuration(d,x,at=now(),monoAt=monoNow()){
  if(!x||!x.wallStart)return 0;if(x.wallStop&&Number.isFinite(x.finalDurationMs))return x.finalDurationMs;
  let active=x.activeMs,cont=x.continuousMs,maxCont=x.maxContinuousMs,admin=x.adminPauseMs;
  if(x.running&&x.activeStartedAt&&!timerNeedsRecovery(x)){const dlt=elapsedSafe(x.activeStartedAt,x.activeStartedMono,x.runtimeId,at,monoAt);active+=dlt;cont+=dlt;}
  if(x.paused&&x.pauseKind==='admin'&&x.pauseStartedAt&&!timerNeedsRecovery(x))admin+=elapsedSafe(x.pauseStartedAt,x.pauseStartedMono,x.runtimeId,at,monoAt);
  maxCont=Math.max(maxCont,cont);
  if(d.gradingClock==='wall') return Math.max(0,elapsedSafe(x.wallStart,x.wallStartMono,x.runtimeId,at,monoAt)-admin);
  if(d.gradingClock==='continuous') return maxCont;
  return active;
}
function rawTimerResult(d,x,at=now()){
  if(!x||!x.wallStart||x.voided)return 'incomplete'; const dur=gradingDuration(d,x,at);
  let met=false;if(d.mode==='max')met=dur<=d.seconds*1000;else if(d.mode==='min')met=dur>=d.seconds*1000;else if(d.mode==='range')met=dur>=(d.minSeconds||0)*1000&&dur<=(d.maxSeconds||Infinity)*1000;
  if(!x.wallStop){
    if(d.mode==='max'&&dur>d.seconds*1000)return 'notmet';
    return met?'live-met':'incomplete';
  }
  return met?'met':'notmet';
}
function timerAggregateStatus(d){
  const s=timerStore(d.id),valid=s.instances.filter(x=>x.wallStart&&!x.voided); if(!valid.length)return 'incomplete';
  const statuses=valid.map(x=>rawTimerResult(d,x)); if(statuses.includes('notmet'))return 'notmet'; if(valid.some(x=>!x.wallStop))return statuses.includes('live-met')?'live-met':'incomplete'; return statuses.every(x=>x==='met')?'met':'incomplete';
}
function recalcTimerForced(itemId){
  if(!itemId)return;const st=evalState(),i=itemById(itemId); const fail=timersForItem(itemId).some(d=>timerAggregateStatus(d)==='notmet');
  if(fail){st.timerForced[itemId]=true;if(!i.critical){st.ratings[itemId]='fail';st.methods[itemId]='timer';st.stamps[itemId]=now();st.failureDetails=st.failureDetails||{};st.failureDetails[itemId]={mode:'delayed-sequence',modeLabel:'Delayed / Wrong Sequence',contributor:'',contributorLabel:'',contributingFactor:'',comment:'Timer standard not met',at:st.stamps[itemId]};}else if(st.ratings[itemId]!=='fail'){delete st.ratings[itemId];delete st.methods[itemId];delete st.stamps[itemId];delete st.failureDetails?.[itemId];}}
  else delete st.timerForced[itemId];
}
function timerAction(id,act){
  const d=timerDef(id),st=evalState();if(!d||!st||st.finalizedAt)return;let x=currentInstance(id),at=now(),monoAt=monoNow();
  if(x&&timerNeedsRecovery(x)&&act!=='void'){
    alert('This timer was active when the app process ended or reloaded. For timing integrity it cannot be resumed or stopped from the recovered state. VOID this instance with a reason, then start a new timer instance.');return;
  }
  if(act==='start'){
    x=ensureInstance(id);
    if(x.paused){
      const pd=elapsedSafe(x.pauseStartedAt,x.pauseStartedMono,x.runtimeId,at,monoAt);if(x.pauseKind==='admin')x.adminPauseMs+=pd;else x.tacticalPauseMs+=pd;x.pauseStartedAt=null;x.pauseStartedMono=null;x.pauseKind=null;x.paused=false;x.running=true;x.activeStartedAt=at;x.activeStartedMono=monoAt;event(`${d.label} resumed`,`Instance ${x.index}`);
    }else if(!x.running&&!x.wallStart){x.wallStart=at;x.wallStartMono=monoAt;x.runtimeId=RUNTIME_ID;x.running=true;x.activeStartedAt=at;x.activeStartedMono=monoAt;if(d.linkedItemId&&st.ratings[d.linkedItemId]==='nt'){delete st.ratings[d.linkedItemId];delete st.methods[d.linkedItemId];delete st.stamps[d.linkedItemId];delete st.ntReasons?.[d.linkedItemId];}event(`${d.label} started`,`Instance ${x.index}`);}
  }
  if(act==='pause'){
    if(!x?.running)return;
    closeActive(x,at,monoAt);x.running=false;x.paused=true;x.pauseKind='tactical';x.pauseStartedAt=at;x.pauseStartedMono=monoAt;if(d.continuousRequired){x.maxContinuousMs=Math.max(x.maxContinuousMs,x.continuousMs);x.continuousMs=0;}event(`${d.label} tactical pause`,`Instance ${x.index}`);
  }
  if(act==='admin'){
    if(!x?.running)return;
    closeActive(x,at,monoAt);x.running=false;x.paused=true;x.pauseKind='admin';x.pauseStartedAt=at;x.pauseStartedMono=monoAt;event(`${d.label} administrative hold`,`Instance ${x.index}`);
  }
  if(act==='stop'){
    if(!x?.wallStart)return;if(x.running)closeActive(x,at,monoAt);if(x.paused&&x.pauseStartedAt){const pd=elapsedSafe(x.pauseStartedAt,x.pauseStartedMono,x.runtimeId,at,monoAt);if(x.pauseKind==='admin')x.adminPauseMs+=pd;else x.tacticalPauseMs+=pd;x.pauseStartedAt=null;x.pauseStartedMono=null;}x.running=false;x.paused=false;x.maxContinuousMs=Math.max(x.maxContinuousMs,x.continuousMs);x.finalDurationMs=gradingDuration(d,x,at,monoAt);x.wallStop=at;x.result=rawTimerResult(d,x,at);event(`${d.label} stopped`,`Instance ${x.index} · ${fmt(x.finalDurationMs)} · ${x.result.toUpperCase()}`);recalcTimerForced(d.linkedItemId);
  }
  if(act==='reset'){
    if(x&&x.wallStart&&!x.wallStop&&!x.voided&&!confirm('Current timer instance is incomplete. Preserve it as an incomplete instance and create the next instance?'))return;
    const s=timerStore(id),n=blankInstance(id,s.instances.length);s.instances.push(n);s.currentIndex=s.instances.length-1;event(`${d.label} next/reset`,`Created instance ${n.index}`);
  }
  if(act==='void'){
    if(!x?.wallStart)return;const reason=prompt('Reason for voiding this timer instance (required):');if(!reason?.trim())return;if(x.running&&!timerNeedsRecovery(x))closeActive(x,at,monoAt);x.running=false;x.paused=false;x.wallStop=x.wallStop||at;x.voided=true;x.voidReason=reason.trim();event(`${d.label} instance voided`,`Instance ${x.index} · ${x.voidReason}`);recalcTimerForced(d.linkedItemId);
  }
  saveDb();renderEval();updateLiveClocks(true);
}
function timerMarkup(d){
  const s=timerStore(d.id),x=currentInstance(d.id),recovery=timerNeedsRecovery(x),status=recovery?'recovery':timerAggregateStatus(d); const dur=x&&!recovery?gradingDuration(d,x):0;
  const liveStatus=recovery?'Recovery required — void and restart':status==='met'?'Standard met':status==='notmet'?'Standard not met':status==='live-met'?'Standard currently met':'Ready / incomplete';
  const clsx=status==='notmet'||recovery?'bad':status==='met'||status==='live-met'?'good':'';
  const prov=d.provenance==='daf'?'<span class="localBadge">DAF supplemental timer</span>':'<span class="sourceBadge">Source timer</span>';
  const startLabel=x?.paused?'Resume':x?.running?'Running':'Start';
  const pauseBtn=d.pausePolicy==='admin-only'?`<button type="button" class="timerBtn admin" data-timer="${d.id}" data-act="admin" aria-label="Administrative hold ${esc(d.label)}">Admin hold</button>`:`<button type="button" class="timerBtn pause" data-timer="${d.id}" data-act="pause" aria-label="Pause ${esc(d.label)}">Pause</button>`;
  const history=s.instances.filter(z=>z.wallStart).map(z=>`<div class="timerInstance"><span>#${z.index}${z.voided?' void':''}</span><span>${z.voided?esc(z.voidReason):`${fmt(gradingDuration(d,z,z.wallStop||now()))} · ${statusText(rawTimerResult(d,z,z.wallStop||now()))}`}</span></div>`).join('');
  return `<div class="toolCard"><div class="toolTitle">${esc(d.label)} · ${esc(d.standard)} ${prov}</div><div class="timerDisplay ${status==='notmet'||recovery?'bad':status==='incomplete'?'':'good'}" data-display="${d.id}">${recovery?'--:--':fmt(dur)}</div><div class="timerBtns"><button type="button" class="timerBtn start" data-timer="${d.id}" data-act="start" data-intrinsic-disabled="${!!x?.running}" aria-label="${esc(startLabel)} ${esc(d.label)}" ${x?.running?'disabled':''}>${startLabel}</button>${pauseBtn}<button type="button" class="timerBtn stop" data-timer="${d.id}" data-act="stop" aria-label="${d.section==='GLOBAL'?'End':'Stop'} ${esc(d.label)}">${d.section==='GLOBAL'?'End':'Stop'}</button>${d.repeatable?`<button type="button" class="timerBtn reset" data-timer="${d.id}" data-act="reset" aria-label="Next instance of ${esc(d.label)}">Next / reset</button>`:''}<button type="button" class="timerBtn reset" data-timer="${d.id}" data-act="void" aria-label="Void instance of ${esc(d.label)}">Void</button></div><div class="timerMeta"><span class="${clsx}">${liveStatus}</span> · Grading clock: ${esc(d.gradingClock||'active')}${d.continuousRequired?' · continuous segment required':''}${x?.paused?` · ${x.pauseKind==='admin'?'Admin hold':'Tactical pause'}`:''}</div>${history?`<div class="timerHistory">${history}</div>`:''}</div>`;
}
function renderActiveTimers(){
  const t=tier(),st=evalState(),list=$('activeTimers');if(!t||!st||!list)return;
  const running=(t.timers||[]).filter(d=>{const x=currentInstance(d.id);return x&&(x.running||x.paused);});
  $('activeTimersCard').classList.toggle('hidden',running.length===0);setFieldText($('activeTimerCount'),String(running.length));
  // Keep each control alive between clock paints. Replacing a STOP button while
  // a pointer is down loses its click and replacing a focused button loses focus.
  const context=String(st.id||`${currentClassId}/${currentStudentId}/${currentAttemptNo}`);
  const rows=new Map([...list.children].map(row=>[row.dataset.activeTimerKey,row])),keep=new Set();
  running.forEach((d,index)=>{
    const x=currentInstance(d.id),key=JSON.stringify([context,d.id,x.index]),recovery=timerNeedsRecovery(x),locked=!canEditCurrentEvaluation();
    let row=rows.get(key);
    if(!row){
      row=document.createElement('div');row.className='activeTimerRow';row.dataset.activeTimerKey=key;
      const name=document.createElement('span');name.className='activeTimerName';
      const elapsed=document.createElement('b');elapsed.className='activeTimerElapsed';
      const stop=document.createElement('button');stop.type='button';stop.className='timerBtn stop activeTimerStop';stop.dataset.activeTimerStop=d.id;stop.textContent='Stop';
      row.append(name,elapsed,stop);
    }
    keep.add(key);
    setFieldText(row.querySelector('.activeTimerName'),`${d.label} #${x.index}${recovery?' (recovery required)':x.paused?' (paused)':''}`);
    setFieldText(row.querySelector('.activeTimerElapsed'),recovery?'Void / restart':fmt(gradingDuration(d,x)));
    const stop=row.querySelector('[data-active-timer-stop]');stop.disabled=recovery||locked;stop.setAttribute('aria-label',`Stop ${d.label}, instance ${x.index}`);
    if(list.children[index]!==row)list.insertBefore(row,list.children[index]||null);
  });
  rows.forEach((row,key)=>{if(!keep.has(key))row.remove();});
}

function setFieldText(el,value){if(el&&el.textContent!==String(value))el.textContent=String(value);}

function renderAssessmentStatus(){
  const st=evalState();if(!st)return;
  const local=window.rapsLocalSaveState;
  const localLabel=local?.error?'LOCAL SAVE FAILED':local?.at?'Saved on this device':'Local working copy';
  setFieldText($('localSaveStatus'),localLabel);
  if($('localSaveStatus')){
    $('localSaveStatus').dataset.state=local?.error?'error':'local';
    $('localSaveStatus').title=local?.error?'This browser could not save the latest change. Keep this window open and back up the attempt.':local?.at?`Last saved ${wall(local.at)}. Clearing browser data removes local records.`:'Loaded working copy; cloud status is shown separately.';
  }
  const grading=st.cloudGrading||{},state=String(grading.status||'local').toLowerCase();
  const cloudLabel=state==='synced'?'Cloud synced':state==='syncing'?'Cloud syncing':state==='conflict'?'Cloud conflict':state==='error'?'Cloud sync error':!navigator.onLine?'Cloud offline':state==='pending'?'Cloud sync pending':'Cloud not verified';
  setFieldText($('cloudGradeStatus'),cloudLabel);
  if($('cloudGradeStatus')){$('cloudGradeStatus').dataset.state=state;$('cloudGradeStatus').title=String(grading.error||(grading.lastSyncedAt?`Last cloud sync ${wall(grading.lastSyncedAt)}`:'A local save does not confirm a cloud save.'));}
  // Offline grading and finalization are supported (3.4.13); only voiding a
  // synced attempt needs the server, and that action says so when used.
  const availability=navigator.onLine?'Online · finalized records sync to the server':'Offline · grades and finalization save on this device until sync';
  setFieldText($('assessmentConnectivity'),availability);
  if($('assessmentConnectivity'))$('assessmentConnectivity').dataset.state=navigator.onLine?'online':'offline';
  const btn=$('daylightModeBtn');
  if(btn&&!btn.dataset.bound){
    let daylight=false;try{daylight=localStorage.getItem('TCCC_FIELD_DAYLIGHT')==='1';}catch{}
    const apply=enabled=>{
      document.documentElement.dataset.fieldDisplay=enabled?'daylight':'dark';btn.setAttribute('aria-pressed',String(enabled));btn.innerHTML=enabled?'Dark<span class="wideOnly"> display</span>':'Daylight<span class="wideOnly"> display</span>';btn.setAttribute('aria-label',enabled?'Dark display':'Daylight display');
    };
    apply(daylight);btn.dataset.bound='true';
    btn.onclick=()=>{const enabled=btn.getAttribute('aria-pressed')!=='true';apply(enabled);try{localStorage.setItem('TCCC_FIELD_DAYLIGHT',enabled?'1':'0');}catch{}};
  }
  // Glove mode: larger grade controls with wider gaps, remembered on this device.
  const glove=$('gloveModeBtn');
  if(glove&&!glove.dataset.bound){
    let on=false;try{on=localStorage.getItem('RAPS_GLOVE_MODE')==='1';}catch{}
    const apply=enabled=>{document.documentElement.dataset.gloveMode=enabled?'on':'off';glove.setAttribute('aria-pressed',String(enabled));};
    apply(on);glove.dataset.bound='true';
    glove.onclick=()=>{const enabled=glove.getAttribute('aria-pressed')!=='true';apply(enabled);try{localStorage.setItem('RAPS_GLOVE_MODE',enabled?'1':'0');}catch{}updateEvalHeaderCollapse();};
  }
}

// ---------- Scoring / finalization ----------
function activeTimerDefs(t=tier()){
  if(!t||!evalState())return [];
  return (t.timers||[]).filter(d=>{
    const x=currentInstance(d.id);
    return !!(x?.wallStart&&!x.voided&&!x.wallStop&&(x.running||x.paused));
  });
}
function scoreStats(t,st){
  const items=t.sections.flatMap(s=>s.items);const pass=items.filter(i=>st.ratings[i.id]==='pass').length,fail=items.filter(i=>st.ratings[i.id]==='fail').length,nt=items.filter(i=>st.ratings[i.id]==='nt').length,ungraded=items.filter(i=>!st.ratings[i.id]).length;const denom=pass+fail;const percent=denom?pass/denom:0;return {pass,fail,nt,ungraded,denom,percent,percentText:denom?`${(percent*100).toFixed(1)}%`:'—'};
}
function proficiency(t=tier(),st=evalState()){
  const items=t.sections.flatMap(s=>s.items),score=scoreStats(t,st);
  const criticalFail=items.filter(i=>i.critical&&st.ratings[i.id]==='fail');
  const criticalCauseMissing=criticalFail.filter(i=>{const d=st.failureDetails?.[i.id];return !d||!d.mode||d.mode==='unclassified'||!d.contributor;});
  const criticalUnresolved=items.filter(i=>i.critical&&(!st.ratings[i.id]||st.ratings[i.id]==='nt'));
  const otherUnresolved=items.filter(i=>!i.critical&&!st.ratings[i.id]);
  const timerPassMissing=[];
  (t.timers||[]).filter(d=>d.linkedItemId).forEach(d=>{
    const r=st.ratings[d.linkedItemId],ts=timerAggregateStatus(d);
    if(r==='pass'&&ts!=='met')timerPassMissing.push(d);
  });
  const activeTimers=activeTimerDefs(t);
  const gd=(t.timers||[]).find(d=>d.section==='GLOBAL');
  const globalStatus=gd?timerAggregateStatus(gd):'met';
  // A running or paused timer is never a final result. This explicitly blocks
  // the prior edge case where an expired max-duration timer became NOT MET
  // while it was still running and the evaluation could be finalized as FAIL.
  const incomplete=criticalUnresolved.length||criticalCauseMissing.length||otherUnresolved.length||timerPassMissing.length||activeTimers.length||(gd&&globalStatus==='incomplete')||(gd&&globalStatus==='live-met');
  let result='INCOMPLETE';
  if(!incomplete){
    if(criticalFail.length||globalStatus==='notmet'||score.percent<0.75)result='FAIL';
    else result='PASS';
  }
  return {result,score,criticalFail,criticalCauseMissing,criticalUnresolved,otherUnresolved,timerPassMissing,activeTimers,globalStatus};
}
function renderKpis(){
  const st=evalState();if(!st)return;const p=proficiency();$('elapsedTop').textContent=fmt(sessionElapsed(st));$('criticalTop').textContent=p.criticalFail.length;$('gradedTop').textContent=p.score.percentText;
  renderAssessmentStatus();
  const issues=evaluationCompletionIssues(p);
  $('unresolvedTop').textContent=issues.length;
  $('unresolvedTop').title='Unresolved criterion and timer locations';
}
function renderTimeline(){ const st=evalState();if(!st)return;$('eventCount').textContent=`${st.events.length} events`;$('timeline').innerHTML=st.events.length?st.events.slice().reverse().map(e=>`<div class="event"><div class="eventTime">${fmt(e.elapsed)}</div><div><b>${esc(e.label)}</b>${e.detail?`<div>${esc(e.detail)}</div>`:''}<div class="stamp">${wall(e.at)}</div></div></div>`).join(''):'<div class="stamp">No events yet.</div>'; }
function diagnosticTagLabel(tag){return ({independent:'Independent',prompted:'Prompted','self-corrected':'Self-corrected',equipment:'Equipment issue','not-observed':'Unable to observe'})[tag]||tag;}
function diagnosticLines(i,st){
  const d=st.failureDetails?.[i.id]||{},o=st.observations?.[i.id]||{},lines=[];
  const add=(label,value)=>{if(value)lines.push(`${label}: ${value}`);};
  add('Observed failure evidence',d.comment);
  add('Criterion note',st.notes?.[i.id]);
  if(o.tags?.length)add('Observation markers',o.tags.map(diagnosticTagLabel).join(', '));
  if(o.observedAt)add('Observed at',iso(o.observedAt));
  if(o.recordedAt)add('Recorded at',iso(o.recordedAt));
  if(o.reviewNeeded)add('Review needed','Yes');
  add('Observed failure mode',d.modeLabel||d.mode);
  add('Possible primary contributor',d.contributorLabel||d.contributor);
  if(d.additionalContributors?.length)add('Additional possible contributors',d.additionalContributors.map(x=>CONTRIBUTOR_LABELS[x]||x).join(', '));
  if(d.mode||d.contributor||d.additionalContributors?.length)add('Contributor confidence',d.confidence||'uncertain');
  add('Context / contributing factor',d.contributingFactor);
  add('Learner explanation',d.learnerExplanation);
  add('Linked failure episode',d.episodeId);
  add('Targeted practice',d.practicePlan||((st.ratings?.[i.id]==='fail')?'Not recorded':''));
  add('Reassessment plan',d.reassessmentPlan||((st.ratings?.[i.id]==='fail')?'Not recorded':''));
  if(d.reassessmentOutcome&&d.reassessmentOutcome!=='not-assessed')add('Coaching follow-up outcome',({'needs-practice':'Needs practice','independent-pass':'Independent performance documented','assisted-pass':'Assisted performance documented'})[d.reassessmentOutcome]||d.reassessmentOutcome);
  if(d.reassessedAt)add('Coaching follow-up at',iso(d.reassessedAt));
  if(d.retentionDueAt)add('Retention check planned for',iso(d.retentionDueAt));
  if(d.classifiedAt)add('Classification recorded at',iso(d.classifiedAt));
  return lines;
}
const DIAGNOSTIC_EXPORT_HEADERS=['diagnostic_schema_version','observation_tags','observation_review_needed','observed_at','observation_recorded_at','learner_explanation','contributor_confidence','additional_contributors','linked_failure_episode_id','practice_plan','reassessment_plan','coaching_reassessment_outcome','coaching_reassessed_at','retention_check_due_at','classification_recorded_at'];
function diagnosticExportRecord(st,itemId){
  const d=st.failureDetails?.[itemId]||{},o=st.observations?.[itemId]||{};
  return {diagnostic_schema_version:'TCCC_DIAGNOSTICS_1.0',observation_tags:JSON.stringify(o.tags||[]),observation_review_needed:o.reviewNeeded?'YES':'NO',observed_at:iso(o.observedAt),observation_recorded_at:iso(o.recordedAt),learner_explanation:d.learnerExplanation||'',contributor_confidence:d.confidence||'',additional_contributors:JSON.stringify(d.additionalContributors||[]),linked_failure_episode_id:d.episodeId||'',practice_plan:d.practicePlan||'',reassessment_plan:d.reassessmentPlan||'',coaching_reassessment_outcome:d.reassessmentOutcome||'not-assessed',coaching_reassessed_at:iso(d.reassessedAt),retention_check_due_at:iso(d.retentionDueAt),classification_recorded_at:iso(d.classifiedAt)};
}
function diagnosticExportValues(st,itemId){const record=diagnosticExportRecord(st,itemId);return DIAGNOSTIC_EXPORT_HEADERS.map(k=>record[k]);}
function buildReviewText(){
  const c=cls(),s=student(),st=evalState(),t=tier(),p=proficiency(),items=allItems(t);const fails=items.filter(i=>st.ratings[i.id]==='fail'),critNt=items.filter(i=>i.critical&&st.ratings[i.id]==='nt');
  const timerLines=(t.timers||[]).map(d=>`${d.label}: ${timerAggregateStatus(d).toUpperCase()}${timerStore(d.id).instances.filter(x=>x.wallStart&&!x.voided).map(x=>` | #${x.index} ${fmt(gradingDuration(d,x,x.wallStop||now()))} ${rawTimerResult(d,x,x.wallStop||now()).toUpperCase()}`).join('')}`);
  const failLine=i=>`${i.id} — ${i.text}\n${diagnosticLines(i,st).map(line=>`  ${line}`).join('\n')||'  No supporting observation recorded.'}`;
  const reviewItems=items.filter(i=>st.ratings?.[i.id]!=='fail'&&(st.observations?.[i.id]?.tags?.length||st.observations?.[i.id]?.reviewNeeded||st.notes?.[i.id]||st.failureDetails?.[i.id]));
  return `TCCC EVALUATION REVIEW
${c.name} | Tier ${t.id} ${t.shortName} | ${t.source}
Student: ${s.rank?s.rank+' ':''}${s.name} | Attempt ${st.attemptNo}
Scenario: ${c.scenario||'—'} v${c.scenarioVersion||'1'} | Roster: ${c.roster||'—'}${st.remediation?`\nRemediation: ${st.remediation.reason} | ${st.remediation.action}`:''}

${st.finalizedAt?'FINALIZED RESULT':'PROVISIONAL STATUS'}: ${st.finalizedAt?proficiencyFor(t,st).result:p.result}
${st.finalizedAt?'Recorded finalization is authoritative.':'Evaluation is not finalized. The current status is provisional.'}
Score: ${p.score.pass}/${p.score.denom} (${p.score.percentText}) [NT excluded]
PASS ${p.score.pass} | FAIL ${p.score.fail} | NT ${p.score.nt} | Unresolved ${p.score.ungraded}
Critical failures: ${p.criticalFail.length}
Critical failure classifications missing: ${p.criticalCauseMissing.length}
Critical unresolved (blank/NT): ${p.criticalUnresolved.length}
Other unresolved: ${p.otherUnresolved.length}
Active / paused timers: ${p.activeTimers.length}${p.activeTimers.length?` (${p.activeTimers.map(d=>d.label).join(', ')})`:''}

FAILED CRITICAL
${p.criticalFail.length?p.criticalFail.map(failLine).join('\n'):'None'}

OTHER FAILURES
${fails.filter(i=>!i.critical).length?fails.filter(i=>!i.critical).map(failLine).join('\n'):'None'}

OTHER OBSERVATIONS / FOLLOW-UP
${reviewItems.length?reviewItems.map(i=>`${i.id} — Current grade: ${(st.ratings?.[i.id]||'ungraded').toUpperCase()}\n${diagnosticLines(i,st).map(line=>`  ${line}`).join('\n')}`).join('\n'):'None'}

Contributor selections are hypotheses. Coaching follow-up records do not change the official grade or establish retention.

CRITICAL NT
${critNt.length?critNt.map(i=>`${i.id} — ${i.text}`).join('\n'):'None'}

TIMERS
${timerLines.length?timerLines.join('\n'):'None'}

EVALUATOR NOTES
${st.overallNotes||'None'}

Generated ${new Date().toLocaleString()} | TCCC Evaluation Suite v${APP_VERSION}`;
}
let finalizationReviewKey='';
function completionAttemptKey(){return `${currentCloudUserId()}|${currentClassId}|${evalState()?.id||''}`;}
function finalizationReviewActive(){return finalizationReviewKey===completionAttemptKey()&&!evalState()?.finalizedAt;}
function evaluationCompletionIssues(p=proficiency()){
  // Presentation of the existing finalization checks, never a second scoring rule.
  const st=evalState(),items=allItems(),issues=new Map();
  const add=(kind,id,section,label,reason)=>{
    const key=`${kind}:${id}`,issue=issues.get(key)||{key,kind,id,section,label,reasons:[]};
    if(!issue.reasons.includes(reason))issue.reasons.push(reason);
    issues.set(key,issue);
  };
  [...p.criticalUnresolved,...p.otherUnresolved].forEach(i=>add('item',i.id,items.find(x=>x.id===i.id)?.section,i.id,
    st.ratings[i.id]==='nt'?'Critical criterion cannot be NT':'Needs a grade'));
  p.criticalCauseMissing.forEach(i=>add('item',i.id,items.find(x=>x.id===i.id)?.section,i.id,'Add critical failure mode and contributor'));
  p.timerPassMissing.forEach(d=>{
    const i=items.find(x=>x.id===d.linkedItemId);
    add('item',d.linkedItemId,i?.section,d.linkedItemId,'PASS requires the linked timing standard to be met');
    add('timer',d.id,d.section,d.label,'Resolve required timing evidence');
  });
  p.activeTimers.forEach(d=>add('timer',d.id,d.section,d.label,'Resolve active or paused timer'));
  const global=(tier().timers||[]).find(d=>d.section==='GLOBAL');
  if(global&&['incomplete','live-met'].includes(p.globalStatus))add('timer',global.id,global.section,global.label,'Complete overall timing evidence');
  return [...issues.values()];
}
function renderFinalizationHighlights(){
  document.querySelectorAll('#evalView .needsResolution').forEach(el=>el.classList.remove('needsResolution'));
  document.querySelectorAll('#evalView .resolutionFlag').forEach(el=>el.remove());
  if(!finalizationReviewActive())return;
  const issues=evaluationCompletionIssues(),counts=new Map();
  const mark=(target,issue)=>{
    if(!target)return;target.classList.add('needsResolution');
    const flag=document.createElement('div');flag.className='resolutionFlag';flag.textContent=`Unresolved: ${issue.reasons.join(' · ')}`;
    flag.setAttribute(issue.kind==='item'?'data-finalization-item':'data-finalization-timer',issue.id);target.prepend(flag);
  };
  issues.forEach(issue=>{
    if(issue.section&&issue.section!=='GLOBAL')counts.set(issue.section,(counts.get(issue.section)||0)+1);
    if(issue.kind==='item')mark(document.querySelector(`#items [data-article="${CSS.escape(issue.id)}"]`),issue);
    else{
      const tools=new Set([...document.querySelectorAll(`#evalView [data-timer="${CSS.escape(issue.id)}"]`)].map(el=>el.closest('.toolCard')).filter(Boolean));
      tools.forEach(tool=>mark(tool,issue));
      document.querySelectorAll(`#activeTimers [data-active-timer-stop="${CSS.escape(issue.id)}"]`).forEach(el=>el.closest('.activeTimerRow')?.classList.add('needsResolution'));
    }
  });
  document.querySelectorAll('#evalView [data-section]').forEach(button=>{
    const count=counts.get(button.dataset.section)||0;if(!count)return;
    button.classList.add('needsResolution');button.dataset.finalizationCount=String(count);
    const flag=document.createElement('span');flag.className='resolutionFlag resolutionCount';flag.textContent=`! ${count}`;button.append(flag);
    button.setAttribute('aria-label',`${button.getAttribute('aria-label')} — ${count} unresolved location${count===1?'':'s'}`);
  });
  ['tabs','checklistBottomTabs','bottomTabs'].forEach(id=>keepActivePhaseVisible($(id)));
  $('unresolvedTop')?.parentElement?.classList.toggle('needsResolution',issues.length>0);
}
function goToCompletionIssue(issue){
  const st=evalState();if(!st||!issue)return;
  // This is an explicit navigation destination, rather than a modal dismissal
  // that should return focus to Review / Finalize.
  deferredModalFocus=null;
  if(issue.section&&issue.section!=='GLOBAL')st.section=issue.section;
  if(issue.kind==='item'&&st.ratings[issue.id]==='nt')st.showNt=true;
  if(issue.kind==='timer'||criticalFailureCauseMissing(itemById(issue.id),st)){st.observeMode=false;st.fieldMode=false;}
  if(canEditCurrentEvaluation())saveDb();renderEval();
  requestAnimationFrame(()=>{
    if(!evalVisible())return;
    const control=issue.kind==='timer'?[...document.querySelectorAll(`#evalView [data-timer="${CSS.escape(issue.id)}"]`)].find(el=>el.getClientRects().length&&!el.disabled):null;
    const target=issue.kind==='item'?document.querySelector(`#items [data-article="${CSS.escape(issue.id)}"]`):control?.closest('.toolCard');
    if(!target)return;updateEvalHeaderCollapse();const sticky=evaluationStickyMetrics();
    window.scrollTo({top:Math.max(0,window.scrollY+target.getBoundingClientRect().top-Math.max(sticky.height,sticky.unobstructedTop)-12),behavior:'instant'});
    const item=itemById(issue.id),focus=control||(criticalFailureCauseMissing(item,st)?target.querySelector('[data-failure]'):target.querySelector('.choice:not(:disabled)'));
    focus?.focus({preventScroll:true});updateEvalHeaderCollapse();
  });
}
function reviewFinalize(){
  $('aarText').textContent=buildReviewText();
  const p=proficiency();
  finalizationReviewKey=p.result==='INCOMPLETE'?completionAttemptKey():'';
  renderEval();
  const issues=p.result==='INCOMPLETE'?evaluationCompletionIssues(p):[],panel=$('finalizationIssues');
  panel.classList.toggle('hidden',!issues.length);
  panel.innerHTML=issues.length?'<p><b>Finalization blocked — resolve the highlighted locations.</b></p><p>Select a location to open its criterion or timer.</p>':'';
  const key=completionAttemptKey();
  issues.forEach(issue=>{
    const button=document.createElement('button');button.type='button';button.className='ghost finalizationJump';
    button.dataset.finalizationJump=issue.key;button.textContent=`${issue.section==='GLOBAL'?'Overall timer':sectionTabLabel(issue.section||'')} · ${issue.label} — ${issue.reasons.join(' · ')}`;
    button.onclick=()=>{if(key!==completionAttemptKey())return;closeModal('reportModal');goToCompletionIssue(issue);};panel.append(button);
  });
  $('confirmFinalizeBtn').disabled=p.result==='INCOMPLETE';
  $('confirmFinalizeBtn').textContent=p.activeTimers.length?'Stop / resolve active timers':p.result==='INCOMPLETE'?'Resolve Items Before Finalizing':`Finalize ${p.result}`;
  openModal('reportModal');
}
async function finalizeEvaluation(){
  const c=cls(),s=student(),st=evalState(),p=proficiency();
  if(!c||!s||!st||st.finalizedAt)return;
  if(p.result==='INCOMPLETE'){
    alert(p.activeTimers.length?'Stop or administratively resolve all active/paused timers before finalization.':'Resolve all required criteria and timing standards before finalization.');
    return;
  }
  // Offline, or the server has not yet claimed this field record: seal it on
  // the device. Sync Classes completes server verification later.
  if(!cloudReachable()||st.pendingServerClaim){
    if(!confirm(`Finalize this evaluation on this device?\n\nResult: ${p.result}\nScore: ${p.score.percentText}\n\nIt becomes read-only now and is kept on this phone. When you use Sync Classes with a connection, the server verifies it and records the official result.`))return;
    finalizeLocallyPendingServer(st,p,cloudReachable()?'server claim pending':'offline');
    closeModal('reportModal');renderEval();
    window.dispatchEvent(new CustomEvent('raps-offline-evaluation-sealed',{detail:{classId:c.id,evaluationId:st.id}}));
    alert(`Evaluation finalized on this device as ${st.finalResult}.\n\nStatus: FINALIZED · AWAITING SYNC. Use Sync Classes when connected.`);
    return;
  }
  if(!confirm(`Submit this evaluation for server verification?\n\nLocal review result: ${p.result}\nScore: ${p.score.percentText}\n\nThe server will independently validate completeness and derive the authoritative PASS/FAIL result. Finalized attempts become read-only and release the evaluator lock.`))return;
  const btn=$('confirmFinalizeBtn');
  if(btn){btn.disabled=true;btn.textContent='VERIFYING & FINALIZING…';}
  try{
    const client=authoritativeEvaluationClient('Finalizing an evaluation');
    if(!window.RAPS_GRADING_SYNC?.pushEvaluation)throw new Error('Cloud grading synchronization is not ready. Reload RaPS and try again.');
    const pushed=await window.RAPS_GRADING_SYNC.pushEvaluation(c,s,st);
    if(!pushed)throw new Error(st.cloudGrading?.error||'The latest grading record did not synchronize to the server.');
    const {data,error}=await client.rpc('finalize_evaluation_authoritatively',{
      p_evaluation_id:st.id,
      p_source_device_id:db.deviceId||null
    });
    if(error)throw error;
    if(!data?.finalized){
      const issues=Array.isArray(data?.issues)?data.issues:[];
      const detail=issues.length?issues.slice(0,12).join('\n'):(data?.reason||'The server did not finalize this evaluation.');
      alert('EVALUATION NOT FINALIZED\n\n'+detail+(issues.length>12?'\n+ '+(issues.length-12)+' more':'')+'\n\nThe local attempt remains editable.');
      return;
    }
    st.finalizedAt=serverTimeMs(data.completedAt,now());
    st.finalResult=String(data.result||p.result||'').toUpperCase();
    st.serverFinalization={
      mode:'server_authoritative',
      finalizedAt:st.finalizedAt,
      result:st.finalResult,
      scoreNumerator:Number(data.scoreNumerator??p.score.pass??0),
      scoreDenominator:Number(data.scoreDenominator??p.score.denom??0),
      criticalFailureCount:Number(data.criticalFailureCount??0),
      globalTimerNotMet:!!data.globalTimerNotMet
    };
    st.events.push({at:st.finalizedAt,elapsed:Math.max(0,st.finalizedAt-st.startedAt),label:'Evaluation finalized',detail:`Server-authoritative ${st.finalResult} · ${data.scoreNumerator??p.score.pass}/${data.scoreDenominator??p.score.denom}`});
    saveDb();
    closeModal('reportModal');
    renderEval();
    alert(`Evaluation finalized by the server as ${st.finalResult}.`);
  }catch(error){
    console.error('Authoritative evaluation finalization failed',error);
    if(isConnectivityFailure(error)&&!st.finalizedAt){
      finalizeLocallyPendingServer(st,p,'connection lost during finalization');
      closeModal('reportModal');renderEval();
      alert(`CONNECTION LOST\n\nThe evaluation was finalized on this device as ${st.finalResult} and is read-only. Server verification completes on the next Sync Classes.`);
      return;
    }
    alert('EVALUATION NOT FINALIZED\n\n'+(error?.message||error)+'\n\nRaPS left the local attempt editable. Reconnect/sync and try again.');
  }finally{
    if(btn&&!st.finalizedAt){btn.disabled=false;btn.textContent=`Finalize ${p.result}`;}
  }
}

async function voidCurrentAttempt(){
  const c=cls(),s=student(),st=evalState();if(!c||!s||!st||st.finalizedAt||isClassClosed(c))return;
  const token=prompt(`VOID IN-PROGRESS ATTEMPT ${st.attemptNo}

Use this only for an accidental or invalid start. RaPS will retain the synchronized server record as VOIDED and remove the unfinished attempt from this local working copy.

Type VOID to continue.`);
  if(token!=='VOID')return;
  if(st.pendingServerClaim){
    // Never reached the server: remove the field record, keep a local audit line.
    c.localVoidLog=Array.isArray(c.localVoidLog)?c.localVoidLog:[];
    c.localVoidLog.push({evaluationId:st.id,studentId:s.id,attemptNo:st.attemptNo,fieldStartedAt:st.fieldStartedAt||st.startedAt,voidedAt:now(),voidedBy:currentCloudUserId(),deviceId:db.deviceId});
    delete s.attempts[String(st.attemptNo)];
    if(!hasStartedClass(c))c.status='draft';
    saveDb();releaseEvalWakeLock();openClass(c.id);
    alert('Attempt voided on this device. It was never sent to the server.');
    return;
  }
  const btn=$('voidAttemptBtn');
  if(btn){btn.disabled=true;btn.textContent='VOIDING…';}
  try{
    const client=authoritativeEvaluationClient('Voiding an evaluation');
    if(!window.RAPS_GRADING_SYNC?.pushEvaluation)throw new Error('Cloud grading synchronization is not ready. Reload RaPS and try again.');
    const pushed=await window.RAPS_GRADING_SYNC.pushEvaluation(c,s,st);
    if(!pushed)throw new Error(st.cloudGrading?.error||'The current evaluation could not be synchronized before voiding.');
    const {data,error}=await client.rpc('void_evaluation_authoritatively',{
      p_evaluation_id:st.id,
      p_reason:`Evaluator voided accidental or invalid in-progress attempt from RaPS ${APP_VERSION}`,
      p_source_device_id:db.deviceId||null
    });
    if(error)throw error;
    if(!data?.voided){
      alert(`ATTEMPT NOT VOIDED\n\n${data?.reason||'The server did not confirm the void.'}\n\nThe local attempt remains in progress.`);
      return;
    }
    delete s.attempts[String(st.attemptNo)];
    if(!hasStartedClass(c))c.status='draft';
    saveDb();
    releaseEvalWakeLock();
    openClass(c.id);
    alert('Attempt voided on the server. The local unfinished attempt was removed; synchronized server evidence remains retained as VOIDED.');
  }catch(error){
    console.error('Authoritative evaluation void failed',error);
    alert('ATTEMPT NOT VOIDED\n\n'+(error?.message||error)+'\n\nRaPS kept the local attempt in progress.');
  }finally{
    if(btn&&document.body.contains(btn)){btn.disabled=false;btn.textContent='Void In-Progress Attempt';}
  }
}

// ---------- Export ----------
function csvValue(v){let s=String(v??'');if(/^[\t\r\n ]*[=+\-@]/.test(s))s="'"+s;return s;}
function csvCell(v){return `"${csvValue(v).replace(/"/g,'""')}"`;}
function csv(rows){return rows.map(r=>r.map(csvCell).join(',')).join('\r\n');}
function bytes(s){return new TextEncoder().encode(s);}
function bytesToBase64(arr){let bin='';for(let i=0;i<arr.length;i+=0x8000)bin+=String.fromCharCode(...arr.subarray(i,Math.min(i+0x8000,arr.length)));return btoa(bin);}
function uniqueName(name){const d=new Date(),stamp=`${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}_${String(d.getHours()).padStart(2,'0')}${String(d.getMinutes()).padStart(2,'0')}${String(d.getSeconds()).padStart(2,'0')}`;const p=name.lastIndexOf('.');return p>0?`${name.slice(0,p)}_${stamp}${name.slice(p)}`:`${name}_${stamp}`;}
async function saveFile(name,data,mime){
  const final=uniqueName(name);
  try{
    const cap=window.Capacitor;
    if(cap && (cap.getPlatform?.()==='android'||cap.isNativePlatform?.())){
      const fs=cap.registerPlugin?cap.registerPlugin('Filesystem'):cap.Plugins?.Filesystem;
      if(!fs?.writeFile)throw new Error('Filesystem plugin unavailable');
      await fs.writeFile({path:final,data:bytesToBase64(data),directory:'DOCUMENTS',recursive:true});
      if(fs.stat)await fs.stat({path:final,directory:'DOCUMENTS'});
      alert(`Saved and verified in Documents:\n${final}`);
      return true;
    }
  }catch(e){console.error(e);alert(`Android save failed: ${e.message||e}`);return false;}
  const blob=new Blob([data],{type:mime});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=final;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);return true;
}
function wrap(text,max=94){const out=[];for(const para of String(text??'').split('\n')){if(!para){out.push('');continue;}let line='';for(const w of para.split(/\s+/)){const n=line?line+' '+w:w;if(n.length>max){if(line)out.push(line);line=w}else line=n;}if(line)out.push(line);}return out;}
function opRect(ops,x,y,w,h,fill,stroke=null,lw=1){ops.push({type:'rect',x,y,w,h,fill,stroke,lw});}
function opLine(ops,x1,y1,x2,y2,color='#CBD5E1',lw=1){ops.push({type:'line',x1,y1,x2,y2,color,lw});}
function opText(ops,x,y,text,size=9,bold=false,color='#0F172A'){ops.push({type:'text',x,y,text:String(text??''),size,bold,color});}
function opWrap(ops,x,y,text,maxChars=55,size=8,bold=false,color='#334155',lineH=11,maxLines=3){const lines=wrap(text,maxChars).slice(0,maxLines);lines.forEach((ln,i)=>opText(ops,x,y-i*lineH,ln,size,bold,color));return y-lines.length*lineH;}
function base64ToBytes(b64){const bin=atob(b64),out=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);return out;}
function concatBytes(parts,total){const out=new Uint8Array(total);let off=0;for(const p of parts){out.set(p,off);off+=p.length;}return out;}
function renderOpsJpeg(ops,pageNo,totalPages){
  const scale=2,w=612,h=792,canvas=document.createElement('canvas');canvas.width=w*scale;canvas.height=h*scale;const ctx=canvas.getContext('2d',{alpha:false});
  ctx.scale(scale,scale);ctx.fillStyle='#FFFFFF';ctx.fillRect(0,0,w,h);ctx.textBaseline='alphabetic';
  const drawOps=ops.slice();drawOps.push({type:'text',x:510,y:18,text:`Page ${pageNo}/${totalPages}`,size:7,bold:false,color:'#64748B'});
  for(const o of drawOps){
    if(o.type==='rect'){
      const yy=h-o.y-o.h;if(o.fill){ctx.fillStyle=o.fill;ctx.fillRect(o.x,yy,o.w,o.h);}if(o.stroke){ctx.strokeStyle=o.stroke;ctx.lineWidth=o.lw||1;ctx.strokeRect(o.x,yy,o.w,o.h);}
    }else if(o.type==='line'){
      ctx.beginPath();ctx.strokeStyle=o.color;ctx.lineWidth=o.lw||1;ctx.moveTo(o.x1,h-o.y1);ctx.lineTo(o.x2,h-o.y2);ctx.stroke();
    }else if(o.type==='text'){
      ctx.fillStyle=o.color;ctx.font=`${o.bold?'700':'400'} ${o.size}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif`;ctx.fillText(o.text,o.x,h-o.y);
    }
  }
  const data=canvas.toDataURL('image/jpeg',0.95);return {bytes:base64ToBytes(data.split(',')[1]),width:canvas.width,height:canvas.height};
}
function buildOpsPdf(pages){
  const images=pages.map((ops,i)=>renderOpsJpeg(ops,i+1,pages.length));
  const pageIds=[],contentIds=[],imageIds=[];let next=3;for(let i=0;i<images.length;i++){pageIds.push(next++);contentIds.push(next++);imageIds.push(next++);}const size=next;
  const enc=new TextEncoder(),parts=[],offsets=new Array(size).fill(0);let len=0;
  const add=b=>{parts.push(b);len+=b.length;};const addText=s=>add(enc.encode(s));const beginObj=id=>{offsets[id]=len;addText(`${id} 0 obj\n`);};
  addText('%PDF-1.4\n');
  beginObj(1);addText('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  beginObj(2);addText(`<< /Type /Pages /Kids [${pageIds.map(x=>x+' 0 R').join(' ')}] /Count ${pageIds.length} >>\nendobj\n`);
  images.forEach((img,i)=>{
    beginObj(pageIds[i]);addText(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im${i+1} ${imageIds[i]} 0 R >> >> /Contents ${contentIds[i]} 0 R >>\nendobj\n`);
    const stream=`q\n612 0 0 792 0 0 cm\n/Im${i+1} Do\nQ\n`;
    beginObj(contentIds[i]);addText(`<< /Length ${stream.length} >>\nstream\n${stream}endstream\nendobj\n`);
    beginObj(imageIds[i]);addText(`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`);add(img.bytes);addText('\nendstream\nendobj\n');
  });
  const xref=len;addText(`xref\n0 ${size}\n0000000000 65535 f \n`);for(let i=1;i<size;i++)addText(`${String(offsets[i]).padStart(10,'0')} 00000 n \n`);addText(`trailer << /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);return concatBytes(parts,len);
}
function sectionPerformance(t,st){return t.sections.map(sec=>{const p=sec.items.filter(i=>st.ratings[i.id]==='pass').length,f=sec.items.filter(i=>st.ratings[i.id]==='fail').length,nt=sec.items.filter(i=>st.ratings[i.id]==='nt').length,unresolved=sec.items.filter(i=>!st.ratings[i.id]).length,d=p+f;return {code:sec.code,title:sec.title,pass:p,fail:f,nt,unresolved,denom:d,pct:d?p/d:null,criticalFail:sec.items.filter(i=>i.critical&&st.ratings[i.id]==='fail').length};});}
function bestWorstSections(t,st){const a=sectionPerformance(t,st).filter(x=>x.denom>0);const best=a.slice().sort((x,y)=>(y.pct-x.pct)||(x.fail-y.fail)).slice(0,3);const weak=a.filter(x=>x.fail>0).sort((x,y)=>(x.pct-y.pct)||(y.fail-x.fail)).slice(0,3);return {best,weak};}
function triggeredTimerSummary(t,st){let total=0,met=0,notmet=0;for(const d of (t.timers||[])){const store=st.timers?.[d.id]||{instances:[]};for(const x of store.instances.filter(x=>x.wallStart&&!x.voided)){total++;const r=resultStatic(d,x);if(r==='MET')met++;else if(r==='NOTMET')notmet++;}}return {total,met,notmet};}
function reportColor(pct,fail=0){if(fail>0&&pct!==null&&pct<.8)return '#B42318';if(pct!==null&&pct>=.9)return '#157347';if(pct!==null)return '#B7791F';return '#64748B';}
function drawKpi(ops,x,y,w,label,value,fill='#F8FAFC',valueColor='#0F172A'){opRect(ops,x,y,w,52,fill,'#CBD5E1');opText(ops,x+9,y+34,label.toUpperCase(),7,true,'#64748B');opText(ops,x+9,y+12,value,17,true,valueColor);}
function buildCoachingDetailPages(t,st,studentName){
  const pages=[];let ops=null,y=0;
  const newPage=()=>{ops=[];pages.push(ops);opRect(ops,0,726,612,66,'#0B2A48');opText(ops,30,760,'OBSERVATIONS AND COACHING FOLLOW-UP',14,true,'#FFFFFF');opText(ops,30,742,`${studentName} | Attempt ${st.attemptNo} | ${st.finalizedAt?'Finalized assessment':'Provisional assessment'}`,9,false,'#CFFAFE');y=706;};
  const line=(text,bold=false,color='#334155')=>{for(const row of wrap(text,102)){if(!ops||y<48)newPage();opText(ops,30,y,row,8,bold,color);y-=12;}};
  const gap=()=>{if(ops)y-=8;};
  line('Contributor hypotheses and coaching follow-up are separate from the official grade. A planned retention check is not evidence of retained proficiency.');gap();
  const items=allItems(t).filter(i=>st.ratings?.[i.id]==='fail'||st.failureDetails?.[i.id]||st.observations?.[i.id]?.tags?.length||st.observations?.[i.id]?.reviewNeeded||st.notes?.[i.id]);
  if(!items.length)line('No criterion observations or coaching follow-up recorded.');
  items.sort((a,b)=>Number(b.critical)-Number(a.critical)).forEach(i=>{
    if(ops&&y<120)newPage();
    line(`${i.id}${i.critical?' [CRITICAL]':''} | Current grade: ${(st.ratings?.[i.id]||'ungraded').toUpperCase()}`,true,st.ratings?.[i.id]==='fail'?'#B42318':'#0F172A');
    line(`Approved criterion: ${i.text}`);
    if(i.sourceReference)line(`Source reference: ${i.sourceReference}`);
    if(st.ratings?.[i.id]!=='fail'&&st.failureDetails?.[i.id])line('Earlier failure details are retained as history; they do not replace the current criterion grade.');
    const detail=diagnosticLines(i,st);if(detail.length)detail.forEach(text=>line(text));else line('No supporting observation recorded.');gap();
  });
  line('Evaluator summary',true);line(st.overallNotes||'No overall evaluator comments entered.');
  if(st.remediation){gap();line('Attempt remediation',true);line(`Reason: ${st.remediation.reason||'Not recorded'}`);line(`Action: ${st.remediation.action||'Not recorded'}`);}
  return pages;
}
function buildIndividualSummaryPdf(){
  const c=cls(),s=student(),st=evalState(),t=tier(),p=proficiency(),ph=sectionPerformance(t,st),bw=bestWorstSections(t,st),tm=triggeredTimerSummary(t,st),ops=[];
  opRect(ops,0,710,612,82,'#0B2A48');opText(ops,30,758,'TCCC STUDENT PERFORMANCE SUMMARY',18,true,'#FFFFFF');opText(ops,30,738,`${s.rank?s.rank+' ':''}${s.name} | Tier ${t.id} ${t.shortName} | Attempt ${st.attemptNo}`,11,true,'#CFFAFE');ensureLocationFields(c);opText(ops,30,721,`${c.name} | ${c.majcom||'MAJCOM -'} | ${c.homeInstallationName||'Home -'} | ${c.scenario||'Scenario'} v${c.scenarioVersion||'1'}`,8,false,'#E2E8F0');
  const result=proficiencyFor(t,st).result,resColor=result==='PASS'?'#157347':result==='FAIL'?'#B42318':'#B7791F';
  drawKpi(ops,30,642,126,'Result',result,'#FFFFFF',resColor);drawKpi(ops,166,642,126,'Performance',p.score.percentText,'#FFFFFF');drawKpi(ops,302,642,126,'Critical',`${p.criticalFail.length} fail`,'#FFFFFF',p.criticalFail.length?'#B42318':'#157347');drawKpi(ops,438,642,144,'Timers',tm.total?`${tm.met}/${tm.total} met`:'None triggered','#FFFFFF',tm.notmet?'#B42318':'#157347');
  opText(ops,30,620,'PHASE PERFORMANCE',9,true,'#334155');
  const cols=8,bwBox=66,bh=34;ph.forEach((x,i)=>{const row=Math.floor(i/cols),col=i%cols,xx=30+col*bwBox,yy=576-row*42;const color=reportColor(x.pct,x.fail);opRect(ops,xx,yy,bwBox-5,bh,'#F8FAFC','#CBD5E1');opText(ops,xx+5,yy+21,x.code,8,true,color);opText(ops,xx+5,yy+8,x.pct===null?'NT/--':`${Math.round(x.pct*100)}%`,11,true,color);});
  const boxY=432;opRect(ops,30,boxY,266,105,'#F0FDF4','#BBF7D0');opText(ops,42,boxY+86,'STRENGTHS',10,true,'#157347');if(bw.best.length)bw.best.forEach((x,i)=>opText(ops,42,boxY+64-i*22,`${i+1}. ${x.code} - ${x.title} (${Math.round(x.pct*100)}%)`,8,i===0,'#166534'));else opText(ops,42,boxY+62,'No scored phases yet.',8,false,'#64748B');
  opRect(ops,316,boxY,266,105,'#FFF7ED','#FED7AA');opText(ops,328,boxY+86,'IMPROVEMENT PRIORITIES',10,true,'#B45309');if(bw.weak.length)bw.weak.forEach((x,i)=>opWrap(ops,328,boxY+64-i*27,`${i+1}. ${x.code} - ${x.title}: ${x.fail} miss${x.fail===1?'':'es'}`,43,8,i===0,'#9A3412',10,2));else opText(ops,328,boxY+62,'No failed applicable criteria.',8,false,'#64748B');
  opText(ops,30,407,'KEY MISSES / COACHING POINTS',10,true,'#334155');const failed=allItems(t).filter(i=>st.ratings[i.id]==='fail').sort((a,b)=>(Number(b.critical)-Number(a.critical))||(Number(!!st.timerForced[b.id])-Number(!!st.timerForced[a.id]))).slice(0,5);let yy=387;if(!failed.length){opText(ops,42,yy,'No failed criteria recorded.',8,false,'#157347');yy-=18;}else failed.forEach((i,n)=>{const prefix=`${n+1}. ${i.section} ${i.id}${i.critical?' [CRITICAL]':''}${st.timerForced[i.id]?' [TIMING]':''}`;opText(ops,42,yy,prefix,8,true,i.critical?'#B42318':'#334155');yy=opWrap(ops,54,yy-12,i.text,82,7,false,'#475569',9,2)-4;});
  opLine(ops,30,205,582,205,'#CBD5E1');opText(ops,30,189,'EVALUATOR SUMMARY',9,true,'#334155');const note=st.overallNotes||'No overall evaluator comments entered.';opWrap(ops,30,174,note,105,8,false,'#475569',10,4);
  opText(ops,30,120,`PASS ${p.score.pass} | FAIL ${p.score.fail} | NT ${p.score.nt} | Unresolved ${p.score.ungraded} | Applicable ${p.score.denom}`,8,true,'#334155');opText(ops,30,104,`Elapsed ${fmt(sessionElapsed(st))} | Evaluator ${st.trainerSign||c.leadEvaluator||'-'} | DAF Supplemental included in scoring when applicable`,7,false,'#64748B');
  opRect(ops,30,48,552,38,'#EFF6FF','#BFDBFE');opText(ops,42,70,st.finalizedAt?'Student coaching summary. Full observation and coaching details follow.':'PROVISIONAL: assessment is not finalized. Full coaching details follow.',8,true,'#1D4ED8');opText(ops,42,56,'The Full Individual CSV also retains criterion, timer, pause/reset, notes, and event details.',7,false,'#334155');opText(ops,30,30,`Generated ${new Date().toLocaleString()} | TCCC Evaluation Suite v${APP_VERSION} | ${t.source}`,6,false,'#64748B');
  return buildOpsPdf([ops,...buildCoachingDetailPages(t,st,`${s.rank?s.rank+' ':''}${s.name}`)]);
}
async function exportIndividualPdf(){const s=student();await saveFile(`TCCC_Tier${tier().id}_${safe(s.name)}_Attempt${currentAttemptNo}_Summary.pdf`,buildIndividualSummaryPdf(),'application/pdf');}
async function exportIndividualCsv(){
  const c=cls(),stu=student(),st=evalState(),t=tier(),p=proficiency();
  const h=['record_type','class_id','class_name','class_status','closed_at',...CLASS_LOCATION_HEADERS,'roster','course_type','scenario','scenario_version','scenario_difficulty','lead_evaluator','evaluator_id','student','rank','training_id','tier','curriculum_id','attempt','remediation_reason','remediation_action','result','score_percent','criterion_id','section','critical','provenance','daf_supplemental','grade','grading_method','graded_at','failure_mode','failure_mode_label','primary_contributor','primary_contributor_label','contributing_factor','failure_comment','criterion_note','source_reference','timer_id','timer_label','timer_instance','timer_standard','timer_grading_clock','timer_wall_start','timer_wall_stop','timer_duration_seconds','timer_result','tactical_pause_seconds','admin_pause_seconds','timer_voided','timer_void_reason','event_at','event_elapsed_seconds','event_label','event_detail','overall_notes','trainer_sign','evaluator_id','student_sign','app_version','result_status','attempt_finalized','attempt_finalized_at',...DIAGNOSTIC_EXPORT_HEADERS];
  const lv=classLocationExportValues(c),loc=Object.fromEntries(CLASS_LOCATION_HEADERS.map((k,i)=>[k,lv[i]]));const records=[];const base={class_id:c.id,class_name:c.name,class_status:lifecycleStatus(c),closed_at:iso(c.closedAt),...loc,roster:c.roster,course_type:c.courseType||'',scenario:c.scenario,scenario_version:c.scenarioVersion,scenario_difficulty:c.scenarioDifficulty||'',lead_evaluator:c.leadEvaluator||'',student:stu.name,rank:stu.rank,training_id:stu.trainingId,tier:t.id,curriculum_id:st.curriculumId||c.curriculumId||`TCCC-TIER${t.id}`,attempt:st.attemptNo,remediation_reason:st.remediation?.reason||'',remediation_action:st.remediation?.action||'',result:proficiencyFor(t,st).result,result_status:st.finalizedAt?'FINALIZED':'PROVISIONAL',attempt_finalized:st.finalizedAt?'YES':'NO',attempt_finalized_at:iso(st.finalizedAt),score_percent:p.score.denom?(p.score.percent*100).toFixed(1):'',overall_notes:st.overallNotes||'',trainer_sign:st.trainerSign||'',evaluator_id:st.evaluatorId||c.evaluatorId||'',student_sign:st.studentSign||'',app_version:APP_VERSION};
  records.push({...base,record_type:'SUMMARY'});
  t.sections.forEach(sec=>sec.items.forEach(i=>records.push({...base,record_type:'CRITERION',criterion_id:i.id,section:sec.code,critical:i.critical?'YES':'NO',provenance:i.provenance||'source',daf_supplemental:i.provenance==='daf'?'YES':'NO',grade:st.ratings[i.id]||'',grading_method:st.methods[i.id]||'',graded_at:iso(st.stamps[i.id]),failure_mode:st.failureDetails?.[i.id]?.mode||'',failure_mode_label:st.failureDetails?.[i.id]?.modeLabel||'',primary_contributor:st.failureDetails?.[i.id]?.contributor||'',primary_contributor_label:st.failureDetails?.[i.id]?.contributorLabel||'',contributing_factor:st.failureDetails?.[i.id]?.contributingFactor||'',failure_comment:st.failureDetails?.[i.id]?.comment||'',criterion_note:st.notes[i.id]||'',source_reference:i.sourceReference||'',curriculum_id:st.curriculumId||c.curriculumId||`TCCC-TIER${t.id}`,...diagnosticExportRecord(st,i.id)})));
  (t.timers||[]).forEach(d=>{const store=st.timers?.[d.id]||{instances:[]};store.instances.filter(x=>x.wallStart).forEach(x=>records.push({...base,record_type:'TIMER',timer_id:d.id,timer_label:d.label,timer_instance:x.index,timer_standard:d.standard,timer_grading_clock:d.gradingClock,timer_wall_start:iso(x.wallStart),timer_wall_stop:iso(x.wallStop),timer_duration_seconds:(durationStatic(d,x)/1000).toFixed(1),timer_result:x.voided?'VOID':resultStatic(d,x),tactical_pause_seconds:((x.tacticalPauseMs||0)/1000).toFixed(1),admin_pause_seconds:((x.adminPauseMs||0)/1000).toFixed(1),timer_voided:x.voided?'YES':'NO',timer_void_reason:x.voidReason||''}));});
  (st.events||[]).forEach(e=>records.push({...base,record_type:'EVENT',event_at:iso(e.at),event_elapsed_seconds:((e.elapsed||0)/1000).toFixed(1),event_label:e.label||'',event_detail:e.detail||''}));
  const rows=[h,...records.map(r=>h.map(k=>r[k]??''))];await saveFile(`TCCC_${safe(c.name)}_${safe(stu.name)}_A${st.attemptNo}_Full.csv`,bytes(csv(rows)),'text/csv');
}
function finalAttemptForStudent(s){const finals=Object.values(s.attempts||{}).filter(a=>a?.finalizedAt).sort((a,b)=>a.attemptNo-b.attemptNo);return finals.at(-1)||null;}
function classAttempt1s(c){return (c.students||[]).map(s=>s.attempts?.['1']).filter(a=>a?.finalizedAt);}
function classPhaseStats(c,t){const arr=classAttempt1s(c);return t.sections.map(sec=>{let pass=0,fail=0;arr.forEach(a=>sec.items.forEach(i=>{if(a.ratings[i.id]==='pass')pass++;if(a.ratings[i.id]==='fail')fail++;}));const d=pass+fail;return {code:sec.code,title:sec.title,pass,fail,denom:d,pct:d?pass/d:null};});}
function classMisses(c,t){return criterionGapStats(c,t).filter(x=>x.fail>0).slice(0,5).map(x=>({id:x.item.id,count:x.fail,tested:x.tested,rate:x.failRate,ntRate:x.ntRate,item:x.item}));}
function buildClassSummaryPdf(){
  const c=cls(),t=tier(),stats=classStats(c),a1=classAttempt1s(c),a1Pass=a1.filter(a=>a.finalResult==='PASS').length,finalized=stats.completed,finalRate=finalized?stats.qualified/finalized:0,a1Rate=a1.length?a1Pass/a1.length:0,ph=classPhaseStats(c,t),miss=classMisses(c,t),intel=classAnalytics(c,t),ops=[];
  opRect(ops,0,710,612,82,'#0B2A48');opText(ops,30,758,'TCCC CLASS PERFORMANCE SUMMARY',18,true,'#FFFFFF');opText(ops,30,738,`${c.name} | Tier ${t.id} ${t.shortName} | ${lifecycleStatus(c)}`,11,true,'#CFFAFE');ensureLocationFields(c);opText(ops,30,721,`Roster ${c.roster||'-'} | ${c.majcom||'MAJCOM -'} | ${c.homeInstallationName||'Home -'} | ${c.date||''}`,8,false,'#E2E8F0');
  drawKpi(ops,30,642,102,'Students',String(stats.total));drawKpi(ops,142,642,102,'First Pass',a1.length?`${Math.round(a1Rate*100)}%`:'-');drawKpi(ops,254,642,102,'Final Pass',finalized?`${Math.round(finalRate*100)}%`:'-','#FFFFFF',finalRate>=.9?'#157347':'#0F172A');drawKpi(ops,366,642,102,'Remed Success',intel.remediationSuccess==null?'-':`${Math.round(intel.remediationSuccess*100)}%`,'#FFFFFF','#0F172A');drawKpi(ops,478,642,104,'Critical Fail',intel.criticalRate==null?'-':`${Math.round(intel.criticalRate*100)}%`,'#FFFFFF',intel.criticalStudents?'#B42318':'#157347');
  opText(ops,30,620,'STUDENT OUTCOMES',9,true,'#334155');const totalBar=Math.max(1,stats.completed),passW=552*(stats.qualified/totalBar),failW=552*(stats.failed/totalBar);opRect(ops,30,590,552,22,'#E2E8F0');if(stats.qualified)opRect(ops,30,590,passW,22,'#22A35A');if(stats.failed)opRect(ops,30+passW,590,failW,22,'#D64545');opText(ops,36,596,`PASS ${stats.qualified} (${finalized?Math.round(finalRate*100):0}%)`,8,true,'#FFFFFF');if(stats.failed)opText(ops,Math.min(520,36+passW),596,`FAIL ${stats.failed}`,8,true,'#FFFFFF');opText(ops,30,574,`Finalized ${stats.completed}/${stats.total} | Incomplete / not finalized ${Math.max(0,stats.total-stats.completed)} | Attempt 1 finalized ${a1.length}`,7,false,'#64748B');
  opText(ops,30,548,'CUF - TFC - MARCH-PAWS / PHASE PERFORMANCE (ATTEMPT 1)',9,true,'#334155');
  ph.forEach((x,i)=>{const col=i%2,row=Math.floor(i/2),xx=30+col*276,yy=522-row*27;opText(ops,xx,yy,x.code,8,true,reportColor(x.pct,x.fail));opText(ops,xx+30,yy,x.pct===null?'-':`${Math.round(x.pct*100)}%`,8,true,'#334155');opRect(ops,xx+72,yy-2,178,9,'#E2E8F0');if(x.pct!==null)opRect(ops,xx+72,yy-2,178*x.pct,9,reportColor(x.pct,x.fail));});
  const missY=Math.max(214,522-Math.ceil(ph.length/2)*27-28);opText(ops,30,missY,'HIGHEST CRITERION FAILURE RATES - ATTEMPT 1',9,true,'#334155');let yy=missY-20;if(!miss.length)opText(ops,42,yy,'No failed criteria in finalized Attempt 1 evaluations.',8,false,'#157347');else miss.forEach((m,i)=>{opText(ops,42,yy,`${i+1}. ${Math.round((m.rate||0)*100)}% fail (${m.count}/${m.tested} tested) - ${m.id} ${m.item?.critical?'[CRITICAL]':''}`,8,true,m.item?.critical?'#B42318':'#334155');yy=opWrap(ops,54,yy-11,m.item?.text||'',88,7,false,'#475569',9,2)-4;});
  opRect(ops,30,48,552,50,'#EFF6FF','#BFDBFE');opText(ops,42,79,'HOW TO READ THIS REPORT',8,true,'#1D4ED8');opText(ops,42,64,'Phase bars and criterion failure rates use finalized Attempt 1 data; final PASS/FAIL shows course outcomes after remediation.',7,false,'#334155');opText(ops,30,30,`Generated ${new Date().toLocaleString()} | TCCC Evaluation Suite v${APP_VERSION} | Full detail retained in class CSV exports`,6,false,'#64748B');return buildOpsPdf([ops]);
}
async function exportClassPdf(){const c=cls();await saveFile(`TCCC_${safe(c.name)}_Class_Summary.pdf`,buildClassSummaryPdf(),'application/pdf');}
async function exportClassSummaryCsv(){const c=cls(),t=tier(),lv=classLocationExportValues(c);const rows=[['class_id','class_name','class_status','closed_at',...CLASS_LOCATION_HEADERS,'roster','course_type','scenario','scenario_version','scenario_difficulty','scenario_profile','lead_evaluator','evaluator_id','student','rank','training_id','tier','curriculum_id','attempt','remediation_reason','remediation_action','finalized','result','pass_count','fail_count','nt_count','unresolved_count','score_percent','started_at','finalized_at','result_status']];c.students.forEach(stu=>Object.values(stu.attempts||{}).filter(Boolean).sort((a,b)=>a.attemptNo-b.attemptNo).forEach(a=>{const ss=scoreStats(t,a);rows.push([c.id,c.name,lifecycleStatus(c),iso(c.closedAt),...lv,c.roster,c.courseType||'',c.scenario,c.scenarioVersion,c.scenarioDifficulty||'',c.scenarioProfile||'',c.leadEvaluator||'',a.evaluatorId||c.evaluatorId||'',stu.name,stu.rank,stu.trainingId,t.id,a.curriculumId||c.curriculumId||`TCCC-TIER${t.id}`,a.attemptNo,a.remediation?.reason||'',a.remediation?.action||'',a.finalizedAt?'YES':'NO',proficiencyFor(t,a).result,ss.pass,ss.fail,ss.nt,ss.ungraded,ss.denom?(ss.percent*100).toFixed(1):'',iso(a.startedAt),iso(a.finalizedAt),a.finalizedAt?'FINALIZED':'PROVISIONAL']);}));await saveFile(`TCCC_${safe(c.name)}_Summary.csv`,bytes(csv(rows)),'text/csv');}
async function exportClassAnalyticsCsv(){
  const c=cls(),t=tier(),a=classAnalytics(c,t),rows=[['record_type','metric','value','criterion_id','section','critical','tested','fail_count','fail_rate_percent','nt_count','nt_rate_percent','root_cause','root_cause_count','root_cause_percent','app_version','learners_affected','explicit_linked_episodes','linked_observations','unlinked_observations','interpretation']];
  const metric=(k,v)=>rows.push(['METRIC',k,v,'','','','','','','','','','','',APP_VERSION]);
  ensureLocationFields(c);metric('students',c.students.length);metric('operational_majcom',c.majcom||'');metric('home_installation_id',c.homeInstallationId||'');metric('home_installation_name',c.homeInstallationName||'');metric('training_location_type',c.trainingLocationType||'');metric('training_location_name',c.trainingLocationName||'');metric('unit',c.unit||'');metric('exercise',c.exercise||'');metric('course_type',c.courseType||'');metric('site_code',c.siteCode||'');metric('scenario',c.scenario||'');metric('scenario_version',c.scenarioVersion||'');metric('scenario_difficulty',c.scenarioDifficulty||'');metric('curriculum_id',c.curriculumId||`TCCC-TIER${t.id}`);metric('first_attempt_qualification_percent',a.a1Rate==null?'':(a.a1Rate*100).toFixed(1));metric('final_qualification_percent',a.finalRate==null?'':(a.finalRate*100).toFixed(1));metric('remediation_rate_percent',a.remediationRate==null?'':(a.remediationRate*100).toFixed(1));metric('remediation_success_percent',a.remediationSuccess==null?'':(a.remediationSuccess*100).toFixed(1));metric('repeat_failure_rate_percent',a.repeatFailureRate==null?'':(a.repeatFailureRate*100).toFixed(1));metric('critical_failure_rate_percent',a.criticalRate==null?'':(a.criticalRate*100).toFixed(1));metric('scenario_coverage_percent',a.coverage==null?'':(a.coverage*100).toFixed(1));metric('median_attempts_to_proficiency',a.medianAttempts??'');Object.entries(a.matched).forEach(([k,v])=>metric(`matched_a1_failed_criteria_${k}`,v));metric('matched_reassessment_interpretation','Same A1 failed criterion in finalized A2. Independence requires explicit observation markers; coaching follow-up is separate. No retention or causation inferred.');
  criterionGapStats(c,t).forEach(g=>rows.push(['CRITERION_GAP','', '',g.item.id,g.item.section,g.item.critical?'YES':'NO',g.tested,g.fail,g.failRate==null?'':(g.failRate*100).toFixed(1),g.nt,g.ntRate==null?'':(g.ntRate*100).toFixed(1),'','','',APP_VERSION]));
  const roots=rootCauseStats(c,t);metric('failed_observations',roots.total);metric('learners_with_failed_observations',roots.learners);metric('explicit_linked_failure_episodes',roots.episodes);metric('linked_failure_observations',roots.linkedObservations);metric('unlinked_failure_observations',roots.unlinkedObservations);roots.rows.forEach(r=>rows.push(['ROOT_CAUSE','','','','','','','','','','',r.label,r.count,(r.pct*100).toFixed(1),APP_VERSION,r.learners,r.episodes,'','','Contributor hypothesis; counts are observations, not proven causes']));roots.modeRows.forEach(r=>rows.push(['FAILURE_MODE','','','','','','','','','','',r.label,r.count,(r.pct*100).toFixed(1),APP_VERSION,r.learners,r.episodes,'','','Observed failure mode']));evaluatorSignalStats(c,t).forEach(g=>rows.push(['EVALUATOR_SIGNAL',g.evaluator,`${g.students} students; fail ${g.failRate==null?'':(g.failRate*100).toFixed(1)}%; NT ${g.ntRate==null?'':(g.ntRate*100).toFixed(1)}%; critical ${g.criticalRate==null?'':(g.criticalRate*100).toFixed(1)}%`,'','','','','','','','','','','',APP_VERSION]));
  await saveFile(`TCCC_${safe(c.name)}_Performance_Analytics.csv`,bytes(csv(rows.map(r=>r.concat(Array(Math.max(0,rows[0].length-r.length)).fill(''))))),'text/csv');
}
function proficiencyFor(t,st){
  // Exports use the recorded final result. A checklist alone cannot establish
  // an official outcome because timers and server finalization also apply.
  return {result:st.finalizedAt?(st.finalResult||'INCOMPLETE'):'PROVISIONAL'};
}
async function exportClassCriteriaCsv(){const c=cls(),t=tier(),lv=classLocationExportValues(c);const rows=[['class_id','class_name','class_status','closed_at',...CLASS_LOCATION_HEADERS,'roster','course_type','scenario','scenario_version','scenario_difficulty','lead_evaluator','evaluator_id','student','rank','training_id','tier','attempt','criterion_id','section','critical','provenance','daf_supplemental','grade','grading_method','graded_at','failure_mode','failure_mode_label','primary_contributor','primary_contributor_label','contributing_factor','failure_comment','note','source_reference','curriculum_id','app_version','result_status',...DIAGNOSTIC_EXPORT_HEADERS]];c.students.forEach(stu=>Object.values(stu.attempts||{}).filter(Boolean).forEach(a=>t.sections.forEach(sec=>sec.items.forEach(i=>rows.push([c.id,c.name,lifecycleStatus(c),iso(c.closedAt),...lv,c.roster,c.courseType||'',c.scenario,c.scenarioVersion,c.scenarioDifficulty||'',c.leadEvaluator||'',a.evaluatorId||c.evaluatorId||'',stu.name,stu.rank,stu.trainingId,t.id,a.attemptNo,i.id,sec.code,i.critical?'YES':'NO',i.provenance||'source',i.provenance==='daf'?'YES':'NO',a.ratings[i.id]||'',a.methods[i.id]||'',iso(a.stamps[i.id]),a.failureDetails?.[i.id]?.mode||'',a.failureDetails?.[i.id]?.modeLabel||'',a.failureDetails?.[i.id]?.contributor||'',a.failureDetails?.[i.id]?.contributorLabel||'',a.failureDetails?.[i.id]?.contributingFactor||'',a.failureDetails?.[i.id]?.comment||'',a.notes[i.id]||'',i.sourceReference||'',a.curriculumId||c.curriculumId||`TCCC-TIER${t.id}`,a.appVersion||APP_VERSION,a.finalizedAt?'FINALIZED':'PROVISIONAL',...diagnosticExportValues(a,i.id)])))));await saveFile(`TCCC_${safe(c.name)}_Criteria.csv`,bytes(csv(rows)),'text/csv');}
async function exportClassTimersCsv(){const c=cls(),t=tier(),lv=classLocationExportValues(c);const rows=[['class_id','class_name','class_status','closed_at',...CLASS_LOCATION_HEADERS,'course_type','scenario','scenario_version','scenario_difficulty','evaluator_id','student','training_id','tier','attempt','timer_id','timer_label','linked_criterion','instance','standard','grading_clock','wall_start','wall_stop','duration_seconds','result','tactical_pause_seconds','admin_pause_seconds','voided','void_reason']];c.students.forEach(stu=>Object.values(stu.attempts||{}).filter(Boolean).forEach(a=>(t.timers||[]).forEach(d=>{const store=a.timers?.[d.id]||{instances:[]};store.instances.filter(x=>x.wallStart).forEach(x=>{const dur=durationStatic(d,x);rows.push([c.id,c.name,lifecycleStatus(c),iso(c.closedAt),...lv,c.courseType||'',c.scenario,c.scenarioVersion,c.scenarioDifficulty||'',a.evaluatorId||c.evaluatorId||'',stu.name,stu.trainingId,t.id,a.attemptNo,d.id,d.label,d.linkedItemId||'',x.index,d.standard,d.gradingClock,iso(x.wallStart),iso(x.wallStop),(dur/1000).toFixed(1),x.voided?'VOID':resultStatic(d,x),((x.tacticalPauseMs||0)/1000).toFixed(1),((x.adminPauseMs||0)/1000).toFixed(1),x.voided?'YES':'NO',x.voidReason||'']);});})));await saveFile(`TCCC_${safe(c.name)}_Timers.csv`,bytes(csv(rows)),'text/csv');}
async function exportClassEventsCsv(){const c=cls(),t=tier(),lv=classLocationExportValues(c);const rows=[['class_id','class_name','class_status','closed_at',...CLASS_LOCATION_HEADERS,'course_type','scenario','scenario_version','scenario_difficulty','evaluator_id','student','rank','training_id','tier','attempt','event_at','event_elapsed_seconds','event_label','event_detail','app_version']];c.students.forEach(stu=>Object.values(stu.attempts||{}).filter(Boolean).forEach(a=>(a.events||[]).forEach(e=>rows.push([c.id,c.name,lifecycleStatus(c),iso(c.closedAt),...lv,c.courseType||'',c.scenario,c.scenarioVersion,c.scenarioDifficulty||'',a.evaluatorId||c.evaluatorId||'',stu.name,stu.rank,stu.trainingId,t.id,a.attemptNo,iso(e.at),((e.elapsed||0)/1000).toFixed(1),e.label||'',e.detail||'',a.appVersion||APP_VERSION]))));await saveFile(`TCCC_${safe(c.name)}_Events.csv`,bytes(csv(rows)),'text/csv');}
async function exportEnterpriseAnalyticsCsvForClasses(classes,fileBase='TCCC_Enterprise_Detail'){
  const exportedAt=new Date().toISOString(),h=['schema_version','installation_catalog_version','record_id','class_id','class_name','class_status','closed_at',...CLASS_LOCATION_HEADERS,'course_date','roster','course_type','scenario','scenario_version','scenario_difficulty','scenario_profile','tier','curriculum_id','student_local_id','training_id','attempt_id','attempt_number','attempt_finalized','attempt_result','attempt_started_at','attempt_finalized_at','remediation_reason','remediation_action','evaluator_id','criterion_id','criterion_section','criterion_text','critical','provenance','grade','grading_method','graded_at','nt_reason_code','nt_reason_label','failure_mode','failure_mode_label','primary_contributor','primary_contributor_label','contributing_factor','failure_comment','criterion_note','timer_forced_failure','content_version','app_version','export_timestamp','result_status',...DIAGNOSTIC_EXPORT_HEADERS],rows=[h];
  classes.forEach(c=>{ensureLocationFields(c);const t=c.tierSnapshot||TIERS[c.tierId],lv=classLocationExportValues(c);(c.students||[]).forEach(stu=>Object.values(stu.attempts||{}).filter(Boolean).sort((a,b)=>a.attemptNo-b.attemptNo).forEach(a=>{const result=proficiencyFor(t,a).result;t.sections.forEach(sec=>sec.items.forEach(i=>{const nt=a.ntReasons?.[i.id]||{},fd=a.failureDetails?.[i.id]||{},recordId=`${c.id}:${stu.id}:${a.id||a.attemptNo}:${i.id}`;rows.push([ANALYTICS_SCHEMA_VERSION,LOCATION_DATA.catalogVersion||'',recordId,c.id,c.name,lifecycleStatus(c),iso(c.closedAt),...lv,c.date||'',c.roster||'',c.courseType||'',c.scenario||'',c.scenarioVersion||'1',c.scenarioDifficulty||'',c.scenarioProfile||'',t.id,a.curriculumId||c.curriculumId||`TCCC-TIER${t.id}`,stu.id,stu.trainingId||'',a.id||'',a.attemptNo,a.finalizedAt?'YES':'NO',result,iso(a.startedAt),iso(a.finalizedAt),a.remediation?.reason||'',a.remediation?.action||'',a.evaluatorId||c.evaluatorId||'',i.id,sec.code,i.text||'',i.critical?'YES':'NO',i.provenance||'source',a.ratings[i.id]||'',a.methods[i.id]||'',iso(a.stamps[i.id]),nt.code||'',nt.label||'',fd.mode||'',fd.modeLabel||'',fd.contributor||'',fd.contributorLabel||'',fd.contributingFactor||'',fd.comment||'',a.notes[i.id]||'',a.timerForced?.[i.id]?'YES':'NO',a.contentVersion||c.contentVersion||'',a.appVersion||APP_VERSION,exportedAt,a.finalizedAt?'FINALIZED':'PROVISIONAL',...diagnosticExportValues(a,i.id)]);}));}));});
  await saveFile(`${safe(fileBase)}.csv`,bytes(csv(rows)),'text/csv');
}
async function exportClassEnterpriseAnalyticsCsv(){const c=cls();if(c)await exportEnterpriseAnalyticsCsvForClasses([c],`TCCC_${safe(c.name)}_Enterprise_Detail`);}
async function exportScopedEnterpriseAnalyticsCsv(){const scope=managementScopeClasses();if(!scope.length){alert('No classes match the current management scope.');return;}await exportEnterpriseAnalyticsCsvForClasses(scope,`TCCC_Management_Enterprise_Detail_${new Date().toISOString().slice(0,10)}`);}
async function exportManagementSummaryCsv(){
  const scope=managementScopeClasses();if(!scope.length){alert('No classes match the current management scope.');return;}const overall=aggregateManagement(scope),maj=managementGroupRows(scope,'majcom'),inst=managementGroupRows(scope,'installation');
  const rows=[['record_type','scope_key','scope_name','supported_majcom','classes','bases','students','a1_finalized','first_pass_rate','finalized_students','final_pass_rate','remediation_rate','remediation_success','critical_failure_rate','failed_observations','contributor_classified_rate','top_performance_contributor','app_version','installation_catalog_version']];
  const push=(type,key,name,cmd,g,bases='')=>rows.push([type,key,name,cmd,g.classes,bases,g.students,g.a1Final,g.a1Rate==null?'':(g.a1Rate*100).toFixed(1),g.finalized,g.finalRate==null?'':(g.finalRate*100).toFixed(1),g.remediationRate==null?'':(g.remediationRate*100).toFixed(1),g.remediationSuccess==null?'':(g.remediationSuccess*100).toFixed(1),g.criticalRate==null?'':(g.criticalRate*100).toFixed(1),g.failObs,g.rcaRate==null?'':(g.rcaRate*100).toFixed(1),g.rootRows[0]?.label||'',APP_VERSION,LOCATION_DATA.catalogVersion||'']);
  push('OVERALL','ALL','Current management scope','',overall,new Set(scope.map(c=>c.homeInstallationId||c.homeInstallationName).filter(Boolean)).size);maj.forEach(x=>push('MAJCOM',x.key,x.label,x.key,x.a,x.bases.size));inst.forEach(x=>push('INSTALLATION',x.key,x.label,x.sub,x.a,1));
  await saveFile(`TCCC_Management_Summary_${localDateKey()}.csv`,bytes(csv(rows)),'text/csv');
}
function durationStatic(d,x){if(Number.isFinite(x.finalDurationMs))return x.finalDurationMs;let active=x.activeMs||0,cont=x.continuousMs||0,max=x.maxContinuousMs||0;if(x.running&&x.activeStartedAt&&!timerNeedsRecovery(x)){const dd=elapsedSafe(x.activeStartedAt,x.activeStartedMono,x.runtimeId);active+=dd;cont+=dd;}max=Math.max(max,cont);if(d.gradingClock==='wall')return Math.max(0,elapsedSafe(x.wallStart,x.wallStartMono,x.runtimeId)-(x.adminPauseMs||0));if(d.gradingClock==='continuous')return max;return active;}
function resultStatic(d,x){if(x.voided)return 'VOID';if(!x.wallStop)return 'INCOMPLETE';const dur=durationStatic(d,x);let met=false;if(d.mode==='max')met=dur<=d.seconds*1000;else if(d.mode==='min')met=dur>=d.seconds*1000;else met=dur>=(d.minSeconds||0)*1000&&dur<=(d.maxSeconds||Infinity)*1000;return met?'MET':'NOTMET';}
async function backupClass(){const c=cls();await saveFile(`TCCC_${safe(c.name)}_Backup.json`,bytes(JSON.stringify({type:'TCCC_CLASS_BACKUP',appVersion:APP_VERSION,class:c},null,2)),'application/json');}
async function backupAttempt(){const c=cls(),s=student(),a=evalState();await saveFile(`TCCC_${safe(c.name)}_${safe(s.name)}_A${a.attemptNo}_Backup.json`,bytes(JSON.stringify({type:'TCCC_ATTEMPT_BACKUP',appVersion:APP_VERSION,classMeta:{id:c.id,name:c.name,tierId:c.tierId},studentMeta:{id:s.id,name:s.name},attempt:a},null,2)),'application/json');}
function prepareBackupClass(record){
  if(!record||typeof record!=='object'||Array.isArray(record)||typeof record.id!=='string'||!record.id.trim()||!Array.isArray(record.students))throw new Error('The backup must contain the original class identifier and roster.');
  if(db.classes.some(c=>c.id===record.id))throw new Error('This class already has a local copy. Sync it and resolve any conflicts before restoring a backup; existing work was kept.');
  const c=deep(record);
  const owner=String(c.cloudSync?.createdBy||c.created_by||'');
  delete c.cloudAccess;delete c.cloudScope;delete c.base_id;delete c.created_by;
  const canonical={id:c.id,homeInstallationId:c.homeInstallationId,cloudSync:{createdBy:owner},localCreatedByUserId:c.localCreatedByUserId||''};
  if(!canAccessClass('readClass',canonical,{online:false}))throw new Error('Your account cannot verify access to this backup. Load the class from the server or ask an Enterprise Administrator to review the retained backup.');
  c.cloudSync={...(c.cloudSync||{}),createdBy:owner,enabled:true,status:navigator.onLine?'pending':'offline',error:'Backup restored locally; server ownership and changes require verification.'};
  c.cloudRosterSync={...(c.cloudRosterSync||{}),status:'pending',syncedRosterSignature:'',syncedByUserId:''};
  for(const student of c.students)for(const attempt of Object.values(student.attempts||{}).filter(Boolean))attempt.cloudGrading={...(attempt.cloudGrading||{}),status:'pending',baseGradingSignature:'',syncedByUserId:''};
  return normalizeDb({schemaVersion:5,deviceId:db.deviceId,classes:[c]})?.classes?.[0]||c;
}
function restoreBackup(file){
  const permissions=window.RAPS_PERMISSIONS,token=permissions?.snapshot?.();
  if(!permissions?.isCurrent(token,{online:false})){alert('An active training role is required to restore a backup.');return;}
  const r=new FileReader();
  r.onload=()=>{try{
    if(!permissions.isCurrent(token,{online:false}))throw new Error('Your account changed while reading the backup. Select it again after signing in.');
    const x=JSON.parse(r.result);if(x.type!=='TCCC_CLASS_BACKUP'||!x.class)throw new Error('Not a class backup');
    const c=prepareBackupClass(x.class),previous=db.classes;
    db.classes=[c,...previous];
    try{saveDb(null);}catch(error){db.classes=previous;throw error;}
    clearLocalCopyHidden(c.id);renderHome();
    alert('Backup restored on this device with its original class and assessment identifiers. Sync Classes verifies server access and any conflicting changes.');
  }catch(e){if(permissions.isCurrent(token,{online:false}))alert(`Restore failed: ${e.message||e}`);}};
  r.readAsText(file);
}
function importRoster(file){
  if(!requireClassAccess('manageRoster',cls()))return;
  const targetClassId=cls()?.id;
  const permissions=window.RAPS_PERMISSIONS,token=permissions?.snapshot?.();
  if(isClassClosed()){alert('Closed classes are permanently locked.');return;}
  const r=new FileReader();
  r.onload=()=>{
    if(!permissions?.isCurrent(token)||cls()?.id!==targetClassId||isClassClosed()||!requireClassAccess('manageRoster',cls()))return;
    const lines=String(r.result).split(/\r?\n/).filter(x=>x.trim());
    if(!lines.length){alert('Roster CSV is empty.');return;}
    const parse=line=>{
      const out=[];let cur='',q=false;
      for(let i=0;i<line.length;i++){
        const ch=line[i];
        if(ch==='"'){if(q&&line[i+1]==='"'){cur+='"';i++;}else q=!q;}
        else if(ch===','&&!q){out.push(cur.trim());cur='';}
        else cur+=ch;
      }
      out.push(cur.trim());return out;
    };
    const h=parse(lines[0]).map(x=>x.trim().toLowerCase()),c=cls();
    const existingIds=new Set(c.students.map(s=>String(s.trainingId||'').trim().toLowerCase()).filter(Boolean));
    const existingNames=new Set(c.students.map(s=>`${String(s.name||'').trim().toLowerCase()}|${String(s.rank||'').trim().toLowerCase()}`));
    const seenIds=new Set(),seenNames=new Set(),valid=[],duplicates=[],invalid=[];
    lines.slice(1).forEach((line,rowIndex)=>{
      const v=parse(line),obj={};h.forEach((k,i)=>obj[k]=v[i]||'');
      const first=obj.first_name||obj.firstname||obj.first||'';
      const last=obj.last_name||obj.lastname||obj.last||'';
      const name=(obj.name||obj.student||obj.student_name||[first,last].filter(Boolean).join(' ')).trim();
      const rank=(obj.rank||obj.grade||'').trim();
      const trainingId=(obj.training_id||obj.id||obj.trainingid||obj.roster_id||'').trim();
      if(!name){invalid.push(`Row ${rowIndex+2}: missing student name`);return;}
      const idKey=trainingId.toLowerCase(),nameKey=`${name.toLowerCase()}|${rank.toLowerCase()}`;
      if((idKey&&(existingIds.has(idKey)||seenIds.has(idKey)))||existingNames.has(nameKey)||seenNames.has(nameKey)){
        duplicates.push(`${rank?rank+' ':''}${name}${trainingId?` (${trainingId})`:''}`);
        return;
      }
      if(idKey)seenIds.add(idKey);seenNames.add(nameKey);
      {const ts=now();valid.push({id:uuid(),classId:c.id,name,rank,trainingId,appVersion:APP_VERSION,contentVersion:c.contentVersion||'',createdAt:ts,modifiedAt:ts,deviceId:db.deviceId,lastModifiedDeviceId:db.deviceId,syncStatus:SYNC_LOCAL,attempts:{}});}
    });
    const preview=`ROSTER IMPORT PREVIEW\n\nValid new students: ${valid.length}\nDuplicates skipped: ${duplicates.length}\nInvalid rows skipped: ${invalid.length}\n\n${duplicates.length?`Duplicates:\n${duplicates.slice(0,8).join('\n')}${duplicates.length>8?`\n+ ${duplicates.length-8} more`:''}\n\n`:''}${invalid.length?`Invalid:\n${invalid.slice(0,8).join('\n')}${invalid.length>8?`\n+ ${invalid.length-8} more`:''}\n\n`:''}Import ${valid.length} valid student(s)?`;
    if(!valid.length){alert(preview.replace(/\n\nImport 0 valid student\(s\)\?$/,''));return;}
    if(!confirm(preview))return;
    if(!permissions?.isCurrent(token)||cls()?.id!==targetClassId||isClassClosed(c)||!requireClassAccess('manageRoster',c))return;
    c.students.push(...valid);saveDb();renderClass();alert(`Imported ${valid.length} student(s).`);
  };
  r.readAsText(file);
}


// ---------- Android field hardening ----------
let evalWakeLock=null,backgroundedAt=null;
function evalVisible(){return !$('evalView').classList.contains('hidden')&&!!evalState();}
function hasActiveTimers(){return evalVisible()&&activeTimerDefs().length>0;}
async function requestEvalWakeLock(){
  if(!evalVisible()||evalState()?.finalizedAt||!('wakeLock' in navigator))return;
  try{
    if(!evalWakeLock||evalWakeLock.released)evalWakeLock=await navigator.wakeLock.request('screen');
  }catch(e){console.warn('Screen wake lock unavailable',e);}
}
async function releaseEvalWakeLock(){
  try{if(evalWakeLock&&!evalWakeLock.released)await evalWakeLock.release();}catch{}
  evalWakeLock=null;
}
function navigateBackSafely(){
  if(!$('evalView').classList.contains('hidden')){
    if(activeTimerDefs().length){alert('An evaluation timer is running or paused. Stop, void, or otherwise resolve the timer before leaving this evaluation.');return;}
    openClass(currentClassId);return;
  }
  if(!$('classView').classList.contains('hidden')){showHome();return;}
  try{
    const cap=window.Capacitor,appPlugin=cap?.registerPlugin?cap.registerPlugin('App'):cap?.Plugins?.App;
    if(appPlugin?.exitApp)appPlugin.exitApp();
  }catch{}
}
function setupNativeBackButton(){
  try{
    const cap=window.Capacitor;
    if(!cap||!(cap.getPlatform?.()==='android'||cap.isNativePlatform?.()))return;
    const appPlugin=cap.registerPlugin?cap.registerPlugin('App'):cap.Plugins?.App;
    appPlugin?.addListener?.('backButton',()=>navigateBackSafely());
  }catch(e){console.warn('Android back-button handler unavailable',e);}
}

// ---------- Bindings ----------
function bindEvalDynamic(){
  document.querySelectorAll('[data-section]').forEach(b=>b.onclick=()=>navigateEvaluationSection(b.dataset.section,{jump:!!b.closest('#bottomTabs,#checklistBottomTabs')}));
  document.querySelectorAll('[data-item]').forEach(b=>b.onclick=guardEvaluationEdit(()=>setRating(b.dataset.item,b.dataset.rating,'explicit')));
  document.querySelectorAll('[data-note]').forEach(n=>n.oninput=guardEvaluationEdit(()=>{const st=evalState();st.notes[n.dataset.note]=n.value;saveDb();}));
  document.querySelectorAll('[data-note-toggle]').forEach(b=>b.onclick=guardEvaluationEdit(()=>{const st=evalState();st.noteOpen=st.noteOpen||{};st.noteOpen[b.dataset.noteToggle]=!st.noteOpen[b.dataset.noteToggle];saveDb();renderSection();bindEvalDynamic();setReadOnly(!canEditCurrentEvaluation());setTimeout(()=>[...document.querySelectorAll('[data-note]')].find(n=>n.dataset.note===b.dataset.noteToggle)?.focus(),0);}));
  document.querySelectorAll('[data-failure]').forEach(b=>b.onclick=guardEvaluationEdit(()=>requestFailureClassification(b.dataset.failure,!!itemById(b.dataset.failure)?.critical&&evalState()?.ratings?.[b.dataset.failure]==='fail')));
  document.querySelectorAll('[data-mark-observation]').forEach(b=>b.onclick=guardEvaluationEdit(()=>markObservation(b.dataset.markObservation)));
  document.querySelectorAll('[data-observation-tag]').forEach(b=>b.onclick=guardEvaluationEdit(()=>markObservation(b.dataset.observationItem,b.dataset.observationTag)));
  document.querySelectorAll('[data-timer]').forEach(b=>b.onclick=guardEvaluationEdit(()=>timerAction(b.dataset.timer,b.dataset.act)));
  document.querySelectorAll('[data-instant]').forEach(b=>b.onclick=guardEvaluationEdit(()=>{const st=evalState(),d=tier().instantEvents.find(x=>x.id===b.dataset.instant);st.instants[d.id]=now();event(d.label);saveDb();renderEval();}));
}
if($('activeTimers'))$('activeTimers').onclick=guardEvaluationEdit(e=>{const b=e.target.closest('[data-active-timer-stop]');if(!b||b.disabled)return;timerAction(b.dataset.activeTimerStop,'stop');});
document.querySelectorAll('[data-home-area]').forEach(b=>b.onclick=()=>setHomeArea(b.dataset.homeArea));
$('newClassBtn').onclick=()=>newClassForm();$('importBackupBtn').onclick=()=>$('backupImportFile').click();$('backupImportFile').onchange=e=>e.target.files[0]&&restoreBackup(e.target.files[0]);
$('backHome').onclick=()=>{releaseEvalWakeLock();showHome();};$('editClassBtn').onclick=()=>newClassForm(cls());if($('resolveClassConflictBtn'))$('resolveClassConflictBtn').onclick=resolveClassMetadataConflict;$('addStudentBtn').onclick=addStudentForm;$('importRosterBtn').onclick=()=>$('rosterFile').click();if($('assignStudentsBtn'))$('assignStudentsBtn').onclick=assignStudentsForm;$('rosterFile').onchange=e=>e.target.files[0]&&importRoster(e.target.files[0]);$('scenarioBtn').onclick=scenarioForm;
if($('rosterSearch'))$('rosterSearch').oninput=e=>{rosterSearchTerm=e.target.value;renderClass();};document.querySelectorAll('[data-roster-filter]').forEach(b=>b.onclick=()=>{rosterFilter=b.dataset.rosterFilter;renderClass();});
$('backRoster').onclick=()=>navigateBackSafely();$('nextUnresolvedBottomBtn').onclick=nextUnresolved;$('nextUnresolvedBtn').onclick=nextUnresolved;if($('observeModeBtn'))$('observeModeBtn').onclick=()=>{const st=evalState();st.observeMode=true;st.fieldMode=true;if(canEditCurrentEvaluation())saveDb();renderEval();};if($('reviewModeBtn'))$('reviewModeBtn').onclick=()=>{const st=evalState();st.observeMode=false;st.fieldMode=false;if(canEditCurrentEvaluation())saveDb();renderEval();};$('showNtToggle').onchange=e=>{const st=evalState();st.showNt=e.target.checked;if(canEditCurrentEvaluation())saveDb();renderSection();bindEvalDynamic();setReadOnly(!canEditCurrentEvaluation());};
if($('quickFindBtn'))$('quickFindBtn').onclick=openQuickFind;
// Press / to find a criterion (keyboards on laptops and tablets).
document.addEventListener('keydown',e=>{if(e.key!=='/'||e.metaKey||e.ctrlKey||e.altKey||activeModal||!evalVisible())return;if(e.target?.closest?.('input,textarea,select,[contenteditable="true"]'))return;e.preventDefault();openQuickFind();});
$('prevPhaseBtn').onclick=()=>{const t=tier(),st=evalState(),i=t.sections.findIndex(s=>s.code===st.section);if(i>0){st.section=t.sections[i-1].code;if(canEditCurrentEvaluation())saveDb();renderEval();}};$('nextPhaseBtn').onclick=()=>{const t=tier(),st=evalState(),i=t.sections.findIndex(s=>s.code===st.section);if(i<t.sections.length-1){st.section=t.sections[i+1].code;if(canEditCurrentEvaluation())saveDb();renderEval();}};
$('trainerSign').oninput=guardEvaluationEdit(e=>{evalState().trainerSign=e.target.value;saveDb();});$('attemptEvaluatorId').oninput=guardEvaluationEdit(e=>{evalState().evaluatorId=e.target.value;saveDb();});$('studentSign').oninput=guardEvaluationEdit(e=>{evalState().studentSign=e.target.value;saveDb();});$('overallNotes').oninput=guardEvaluationEdit(e=>{evalState().overallNotes=e.target.value;saveDb();});
$('finalizeBtn').onclick=guardEvaluationEdit(reviewFinalize);$('voidAttemptBtn').onclick=guardEvaluationEdit(voidCurrentAttempt,'auto');$('confirmFinalizeBtn').onclick=guardEvaluationEdit(finalizeEvaluation,'auto');$('copyAar').onclick=guardClassExport(async()=>{await navigator.clipboard.writeText($('aarText').textContent);alert('Review copied.');});$('individualPdfBtn').onclick=guardClassExport(exportIndividualPdf);$('individualCsvBtn').onclick=guardClassExport(exportIndividualCsv);$('attemptBackupBtn').onclick=guardClassExport(backupAttempt);
$('classPdfBtn').onclick=guardClassExport(exportClassPdf);$('classSummaryCsvBtn').onclick=guardClassExport(exportClassSummaryCsv);$('classCriteriaCsvBtn').onclick=guardClassExport(exportClassCriteriaCsv);$('classTimersCsvBtn').onclick=guardClassExport(exportClassTimersCsv);$('classEventsCsvBtn').onclick=guardClassExport(exportClassEventsCsv);$('classAnalyticsCsvBtn').onclick=guardClassExport(exportClassAnalyticsCsv);$('classEnterpriseCsvBtn').onclick=guardClassExport(exportClassEnterpriseAnalyticsCsv);$('backupClassBtn').onclick=guardClassExport(backupClass);$('closeClassBtn').onclick=closeClass;$('deleteClassBtn').onclick=()=>{void deleteClass();};
const moreExportsBtn=$('moreExportsBtn'),moreExportsMenu=$('moreExportsMenu');
if($('jumpRosterBtn'))$('jumpRosterBtn').onclick=()=>{
  const search=$('rosterSearch'),header=document.querySelector('#classView .compactHeader');
  if(!search)return;
  const inset=(header?.getBoundingClientRect().height||0)+12;
  window.scrollTo({top:window.scrollY+search.getBoundingClientRect().top-inset,behavior:'instant'});
  search.focus({preventScroll:true});
};
function setMoreExportsOpen(open){
  if(!moreExportsBtn||!moreExportsMenu)return;
  moreExportsMenu.classList.toggle('hidden',!open);
  moreExportsBtn.setAttribute('aria-expanded',String(open));
  moreExportsBtn.textContent=open?'More Exports ▴':'More Exports ▾';
}
if(moreExportsBtn)moreExportsBtn.onclick=()=>setMoreExportsOpen(moreExportsMenu.classList.contains('hidden'));
if(moreExportsMenu)moreExportsMenu.addEventListener('click',e=>{if(e.target.closest('button'))setMoreExportsOpen(false);});
if($('managementMajcom'))$('managementMajcom').onchange=e=>{managementFilters.majcom=e.target.value;managementFilters.installationId='';renderManagementDashboard();};if($('managementInstallation'))$('managementInstallation').onchange=e=>{managementFilters.installationId=e.target.value;renderManagementDashboard();};if($('managementTier'))$('managementTier').onchange=e=>{managementFilters.tierId=e.target.value;renderManagementDashboard();};if($('managementCourseType'))$('managementCourseType').onchange=e=>{managementFilters.courseType=e.target.value;renderManagementDashboard();};if($('managementResetBtn'))$('managementResetBtn').onclick=()=>{managementFilters={majcom:'',installationId:'',tierId:'',courseType:''};renderManagementDashboard();};if($('managementSummaryCsvBtn'))$('managementSummaryCsvBtn').onclick=exportManagementSummaryCsv;if($('enterpriseAnalyticsCsvBtn'))$('enterpriseAnalyticsCsvBtn').onclick=exportScopedEnterpriseAnalyticsCsv;
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>closeModal(b.dataset.close));document.querySelectorAll('.modal').forEach(m=>m.onclick=e=>{if(e.target===m)closeModal(m.id);});
// Branding opens its shared dialog independently; observe the same state so
// every application dialog contains keyboard focus and releases it on close.
const modalObserver=new MutationObserver(syncModalAccessibility);
document.querySelectorAll('.modal').forEach(modal=>modalObserver.observe(modal,{attributes:true,attributeFilter:['class']}));
window.addEventListener('raps-auth-gate-change',syncModalAccessibility);
document.addEventListener('keydown',event=>{
  if(!activeModal||cloudGateIsOpen())return;
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeModal(activeModal.id);return;}
  if(event.key!=='Tab')return;
  const focusable=modalFocusable(activeModal),first=focusable[0],last=focusable.at(-1),current=document.activeElement;
  if(!first){event.preventDefault();focusModal(activeModal);return;}
  if(!activeModal.contains(current)||(event.shiftKey&&current===first)||(!event.shiftKey&&current===last)){
    event.preventDefault();(event.shiftKey?last:first).focus({preventScroll:true});
  }
},true);
document.addEventListener('focusin',event=>{if(activeModal&&!cloudGateIsOpen()&&!activeModal.contains(event.target))focusModal(activeModal);});

let evalHeaderCollapsed=false;
function evaluationStickyMetrics(){
  const header=$('evalHeader')?.getBoundingClientRect(),dock=$('activeTimersCard');
  const top=header?.bottom||0,height=header?.height||0;
  if(!dock||dock.classList.contains('hidden'))return {height,unobstructedTop:top};
  const rect=dock.getBoundingClientRect(),style=getComputedStyle(dock);
  if(!rect.height||!['sticky','fixed'].includes(style.position))return {height,unobstructedTop:top};
  const inset=Number.parseFloat(style.top)||0,gap=Math.max(0,inset-height);
  const pinned=rect.top<=top+gap+1&&rect.bottom>top;
  return {height:height+gap+rect.height,unobstructedTop:pinned?Math.max(top,rect.bottom):top};
}
function updateEvalHeaderCollapse(){
  const h=$('evalHeader');if(!h)return;
  // Scroll anchoring moves the document when the sticky header changes height.
  // Leave room for the expanded header and use a separate near-top threshold,
  // so the resize cannot immediately trigger the opposite state.
  const nearTop=32,collapseAfter=Math.max(150,h.getBoundingClientRect().height+nearTop);
  const should=evalVisible()&&(evalHeaderCollapsed?window.scrollY>nearTop:window.scrollY>collapseAfter);
  if(should!==evalHeaderCollapsed){evalHeaderCollapsed=should;h.classList.toggle('collapsed',should);}
  if(evalVisible()){
    const height=`${Math.ceil(h.getBoundingClientRect().height)}px`;
    if(document.documentElement.style.getPropertyValue('--eval-header-height')!==height)document.documentElement.style.setProperty('--eval-header-height',height);
    const stickyHeight=`${Math.ceil(evaluationStickyMetrics().height)}px`;
    if(document.documentElement.style.getPropertyValue('--eval-sticky-height')!==stickyHeight)document.documentElement.style.setProperty('--eval-sticky-height',stickyHeight);
    const navHeight=`${Math.ceil($('evalPhaseNav')?.getBoundingClientRect().height||0)}px`;
    if(document.documentElement.style.getPropertyValue('--eval-nav-height')!==navHeight)document.documentElement.style.setProperty('--eval-nav-height',navHeight);
  }
}
window.addEventListener('scroll',updateEvalHeaderCollapse,{passive:true});
// Live clock renderer. Keep timer state and timer presentation separate so the
// stopwatch remains visibly active in Android WebView while a scenario is running.
let liveClockRaf=null,lastLivePaint=0;
function updateLiveClocks(force=false){
  const view=$('evalView');
  if(!view||view.classList.contains('hidden')||!evalState())return;
  if(!canAccessClass('readClass',cls(),{online:false})){scrubPrivateViews();renderHome();return;}
  try{renderKpis();}catch(e){console.warn('KPI live refresh failed',e);}
  try{renderActiveTimers();}catch(e){console.warn('Active timer live refresh failed',e);}
  document.querySelectorAll('[data-display]').forEach(el=>{
    try{
      const d=timerDef(el.dataset.display);
      if(!d)return;
      const x=currentInstance(d.id),recovery=timerNeedsRecovery(x),dur=x&&!recovery?gradingDuration(d,x):0,rs=recovery?'recovery':timerAggregateStatus(d);
      el.textContent=recovery?'--:--':fmt(dur);
      el.classList.toggle('running',!!x?.running&&!recovery);
      el.classList.toggle('paused',!!x?.paused&&!recovery);
      el.classList.toggle('bad',rs==='notmet'||recovery);
      el.classList.toggle('good',rs==='met'||rs==='live-met');
      el.setAttribute('aria-label',recovery?`${d.label}: recovery required; void and restart`:`${d.label}: ${fmt(dur)}${x?.running?' running':x?.paused?' paused':''}`);
    }catch(e){console.warn('Timer display refresh failed',e);}
  });
  updateEvalHeaderCollapse();
}
function liveClockFrame(ts){
  if(ts-lastLivePaint>=200){lastLivePaint=ts;updateLiveClocks();}
  liveClockRaf=requestAnimationFrame(liveClockFrame);
}
function startLiveClockLoop(){
  if(liveClockRaf==null&&typeof requestAnimationFrame==='function')liveClockRaf=requestAnimationFrame(liveClockFrame);
  // Fallback for WebViews that throttle/suspend animation frames unexpectedly.
  if(tick==null)tick=setInterval(()=>updateLiveClocks(),500);
}
if(document&&typeof document.addEventListener==='function')document.addEventListener('visibilitychange',()=>{
  if(document.hidden){
    if(evalVisible()&&activeTimerDefs().length)backgroundedAt=now();
    releaseEvalWakeLock();
  }else{
    updateLiveClocks(true);requestEvalWakeLock();
    if(backgroundedAt&&evalVisible()&&activeTimerDefs().length){
      const away=now()-backgroundedAt;
      if(away>=5000){
        event('App resumed during active timing',`Backgrounded ${fmt(away)}. Timer clocks continued according to their configured grading clock.`);
        alert(`The app was backgrounded for ${fmt(away)} while one or more timers were active.\n\nTimer clocks continued according to their configured grading clock. Review the active timer before finalization.`);
      }
    }
    backgroundedAt=null;
  }
});
if(window&&typeof window.addEventListener==='function')window.addEventListener('focus',()=>updateLiveClocks(true));
startLiveClockLoop();
setupNativeBackButton();
if($('appVersion'))$('appVersion').textContent=APP_VERSION;
hydrateIcons();

let lastViewIdentity=currentCloudUserId(),lastViewPermissions=window.RAPS_PERMISSIONS?.snapshot?.().signature||'';
window.addEventListener('raps-cloud-identity',()=>{
  const identity=currentCloudUserId(),signature=window.RAPS_PERMISSIONS?.snapshot?.().signature||'';
  if(identity!==lastViewIdentity||signature!==lastViewPermissions||currentClassId&&!canAccessClass('readClass',cls(),{online:false}))scrubPrivateViews();
  lastViewIdentity=identity;lastViewPermissions=signature;
  recoverTrashActions();
  refreshPrivateViewAccess();
});
window.addEventListener('raps-class-access-refresh',refreshPrivateViewAccess);
window.addEventListener('storage',event=>{
  if(!event.key?.startsWith(LOCAL_COPY_EXCLUSION_PREFIX))return;
  discardExcludedCleanCopies();
  if(currentClassId&&!db.classes.some(c=>c.id===currentClassId))showHome();else renderHome();
});

window.RAPS_CLASS_STORE = Object.freeze({
  getClasses:()=>db.classes,
  getClass:id=>db.classes.find(c=>c.id===id)||null,
  deviceId:()=>db.deviceId,
  isLocalCopyHidden,
  clearLocalCopyHidden,
  localRosterSignature,
  getExcludedLocalClassIds,
  recoverTrashActions,
  ownsTrashAction,
  rememberTrashAction,
  acknowledgeTrashAction,
  getRosterWithdrawals:classId=>readRosterWithdrawals(String(classId||'')),
  resolveRosterWithdrawal:(classId,studentId,outcome)=>resolveRosterWithdrawal(String(classId||''),studentId,outcome),
  patchCloudState:(id,patch)=>{
    const c=db.classes.find(x=>x.id===id);if(!c)return null;
    c.cloudSync={...(c.cloudSync||{}),...(patch||{})};
    writeDbSnapshot(db);
    renderHome();
    if(currentClassId===id&&!$('classView')?.classList.contains('hidden'))renderClass();
    return c;
  },
  patchRosterCloudState:(id,patch)=>{
    const c=db.classes.find(x=>x.id===id);if(!c)return null;
    c.cloudRosterSync={...(c.cloudRosterSync||{}),...(patch||{})};
    writeDbSnapshot(db);
    renderHome();
    if(currentClassId===id&&!$('classView')?.classList.contains('hidden'))renderClass();
    return c;
  },
  persistCloudMerge:()=>{
    discardExcludedCleanCopies();
    writeDbSnapshot(db);
    renderHome();
    if(currentClassId&&!$('classView')?.classList.contains('hidden'))renderClass();
  },
  upsertFromCloud:(remote,options={})=>{
    if(!remote?.id)return null;
    const excluded=isLocalCopyHidden(remote.id);
    if(excluded&&options.restoreLocalCopy!==true)return null;
    const idx=db.classes.findIndex(c=>c.id===remote.id);
    if(idx<0){db.classes.unshift(normalizeDb({schemaVersion:5,deviceId:db.deviceId,classes:[remote]})?.classes?.[0]||remote);}
    else{
      const current=db.classes[idx];
      const students=options.preserveStudents?(current.students||[]):(remote.students||[]);
      db.classes[idx]={...current,...remote,students};
      ensureLocationFields(db.classes[idx]);
    }
    writeDbSnapshot(db);
    if(excluded)clearLocalCopyHidden(remote.id);
    if(remote.deletedAt&&currentClassId===remote.id){releaseEvalWakeLock();showHome();}
    renderHome();
    return db.classes.find(c=>c.id===remote.id)||null;
  }
});

window.addEventListener('raps-evaluation-tombstoned',event=>{
  const d=event.detail||{};
  const viewingEvaluation=!$('evalView')?.classList.contains('hidden');
  if(!viewingEvaluation)return;
  if(String(currentClassId||'')!==String(d.classId||''))return;
  if(String(currentStudentId||'')!==String(d.participantId||''))return;
  if(Number(currentAttemptNo||0)!==Number(d.attemptNumber||0))return;

  releaseEvalWakeLock();
  openClass(d.classId);
  alert('ATTEMPT VOIDED ON SERVER\n\nThis assessment was voided from another RaPS session. The obsolete local working copy was removed. You may start the attempt again if needed.');
});

recoverTrashActions();
renderHome();
})();

// Web/PWA bootstrap only. Evaluator/data logic above is shared with APK v3.0.0.
(function initRapsPwaUpdateManager(){
  const UPDATE_BUILD = '3.4.13-web.11';
  const MIN_CHECK_INTERVAL_MS = 60 * 1000;
  const PERIODIC_CHECK_MS = 15 * 60 * 1000;

  let registration = null;
  let lastCheckAt = 0;
  let pendingVersion = '';
  let safeReloadWatcher = null;
  let reloadStarted = false;

  function loadedVersion(){
    return String(window.TCCC_BUILD?.versionName || '').trim();
  }

  function assessmentIsOpen(){
    const view = document.getElementById('evalView');
    return !!view && !view.classList.contains('hidden');
  }

  function reloadKey(version){
    return `raps-pwa-update-reload:${version}`;
  }

  function removeBanner(){
    document.getElementById('rapsUpdateBanner')?.remove();
    if (safeReloadWatcher) {
      clearInterval(safeReloadWatcher);
      safeReloadWatcher = null;
    }
  }

  function showUpdateBanner(version){
    pendingVersion = version;

    let banner = document.getElementById('rapsUpdateBanner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'rapsUpdateBanner';
      banner.className = 'rapsUpdateBanner';
      banner.setAttribute('role', 'status');
      banner.setAttribute('aria-live', 'polite');

      const copy = document.createElement('div');
      copy.className = 'rapsUpdateBannerCopy';

      const title = document.createElement('strong');
      title.textContent = 'RaPS update ready';

      const message = document.createElement('span');
      message.id = 'rapsUpdateBannerMessage';

      copy.append(title, message);

      const button = document.createElement('button');
      button.id = 'rapsUpdateReloadBtn';
      button.type = 'button';
      button.className = 'action primary compact';
      button.textContent = 'Reload & Update';
      button.addEventListener('click', () => {
        if (assessmentIsOpen()) return;
        try { sessionStorage.removeItem(reloadKey(pendingVersion)); } catch {}
        location.reload();
      });

      banner.append(copy, button);
      document.body.appendChild(banner);
    }

    const message = document.getElementById('rapsUpdateBannerMessage');
    const button = document.getElementById('rapsUpdateReloadBtn');
    const active = assessmentIsOpen();

    if (message) {
      message.textContent = active
        ? `v${version} is ready. Finish or void the current assessment; RaPS will update when it is safe.`
        : `v${version} is ready. Reload to use the latest release.`;
    }

    if (button) {
      button.disabled = active;
      button.title = active ? 'Finish or void the current assessment before updating.' : '';
    }

    if (!safeReloadWatcher) {
      safeReloadWatcher = setInterval(() => {
        if (!pendingVersion) return;
        if (!assessmentIsOpen()) {
          clearInterval(safeReloadWatcher);
          safeReloadWatcher = null;
          applyAvailableVersion(pendingVersion);
        } else {
          const b = document.getElementById('rapsUpdateReloadBtn');
          if (b) b.disabled = true;
        }
      }, 1000);
    }
  }

  function applyAvailableVersion(version){
    version = String(version || '').trim();
    if (!version) return;

    const loaded = loadedVersion();
    window.RAPS_PWA_UPDATE_STATE = Object.freeze({
      loadedVersion: loaded,
      availableVersion: version,
      updateReady: !!loaded && version !== loaded
    });

    if (!loaded || version === loaded) {
      pendingVersion = '';
      removeBanner();
      try { sessionStorage.removeItem(reloadKey(version)); } catch {}
      return;
    }

    pendingVersion = version;

    if (assessmentIsOpen()) {
      showUpdateBanner(version);
      return;
    }

    let alreadyReloaded = false;
    try {
      alreadyReloaded = sessionStorage.getItem(reloadKey(version)) === '1';
    } catch {}

    if (alreadyReloaded || reloadStarted) {
      showUpdateBanner(version);
      return;
    }

    reloadStarted = true;
    try { sessionStorage.setItem(reloadKey(version), '1'); } catch {}
    location.reload();
  }

  async function fetchLatestVersion(){
    const url = new URL('./version.js', location.href);
    url.searchParams.set('v', String(Date.now()));

    const response = await fetch(url.href, {
      cache: 'no-store',
      credentials: 'same-origin'
    });

    if (!response.ok) {
      throw new Error(`Version check failed with HTTP ${response.status}`);
    }

    const body = await response.text();
    const match = body.match(/versionName\s*:\s*['"]([^'"]+)['"]/);
    return match?.[1]?.trim() || '';
  }

  async function checkForUpdate({force=false}={}){
    if (!navigator.onLine) return null;

    const now = Date.now();
    if (!force && now - lastCheckAt < MIN_CHECK_INTERVAL_MS) return null;
    lastCheckAt = now;

    try {
      if (registration) {
        await registration.update();
      }

      const latest = await fetchLatestVersion();
      if (latest) applyAvailableVersion(latest);
      return latest || null;
    } catch (error) {
      console.warn('RaPS update check failed', error);
      return null;
    }
  }

  function bindRegistration(reg){
    registration = reg;

    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      if (!worker) return;

      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' || worker.state === 'activated') {
          window.setTimeout(() => checkForUpdate({force:true}), 100);
        }
      });
    });
  }

  // The installed app bundles its files; the web service worker is not used there.
  const nativeApp = !!(window.Capacitor && (window.Capacitor.isNativePlatform?.() || window.Capacitor.getPlatform?.() === 'android'));
  if ('serviceWorker' in navigator && window.isSecureContext && !nativeApp) {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      window.setTimeout(() => checkForUpdate({force:true}), 100);
    });

    navigator.serviceWorker.addEventListener('message', event => {
      if (event.data?.type === 'RAPS_SW_ACTIVATED' && event.data?.version) {
        applyAvailableVersion(event.data.version);
      }
    });

    window.addEventListener('load', async () => {
      try {
        const reg = await navigator.serviceWorker.register('./sw.js', {
          updateViaCache: 'none'
        });
        bindRegistration(reg);
        await checkForUpdate({force:true});
      } catch (error) {
        console.warn('Service worker registration failed', error);
      }
    });

    window.addEventListener('online', () => checkForUpdate({force:true}));

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    });

    window.addEventListener('focus', () => checkForUpdate());

    window.setInterval(() => {
      if (document.visibilityState === 'visible') checkForUpdate();
    }, PERIODIC_CHECK_MS);
  }

  window.RAPS_PWA_UPDATE_BUILD = UPDATE_BUILD;
  window.RAPS_PWA_UPDATE = Object.freeze({
    checkNow: () => checkForUpdate({force:true}),
    getState: () => window.RAPS_PWA_UPDATE_STATE || {
      loadedVersion: loadedVersion(),
      availableVersion: '',
      updateReady: false
    }
  });
})();

// Ask the browser to keep this site's storage, and remember the answer for the
// Offline Ready check (installed Home Screen apps are normally granted).
window.rapsStoragePersisted=null;
if (navigator.storage?.persisted) navigator.storage.persisted().then(granted => granted || (navigator.storage.persist ? navigator.storage.persist() : false))
  .then(granted => { window.rapsStoragePersisted = !!granted; }).catch(() => { window.rapsStoragePersisted = false; });
