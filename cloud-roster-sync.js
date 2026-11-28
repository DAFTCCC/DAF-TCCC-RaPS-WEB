(() => {
'use strict';

let busy = false;
let lastIdentityUserId = null;
const rosterPushInFlight = new Map();

const getClient = () => window.RAPS_SUPABASE;
const getCloud = () => window.RAPS_CLOUD;
const getStore = () => window.RAPS_CLASS_STORE;

function permissionContext(c, action) {
  const permissions = window.RAPS_PERMISSIONS;
  if (!permissions?.snapshot || !permissions?.isCurrent || !permissions?.canClass?.(action, c)) return null;
  const identity = permissions.snapshot();
  const check = () => {
    const current = getStore()?.getClass?.(c.id);
    if (!permissions.isCurrent(identity) || !permissions.canClass(action, current || c)
      || getStore()?.isLocalCopyHidden?.(c.id) || (getStore()?.getClass && !current)) {
      throw new Error('Session or class permissions changed. Sign in and sync again.');
    }
  };
  try { check(); } catch { return null; }
  return boundRequestContext(identity, check);
}
// Each operation owns its JWT. The shared SDK may adopt another tab's
// session before the cloud identity event reaches this tab.
let requestClientId = 0;
function boundRequestContext(identity, scopeCheck) {
  const source = getClient();
  if (!source?.auth?.getSession) return null;
  let bound = null, accessToken = '', preparation = null, abandoned = false;
  const abort = () => {
    abandoned = true;
    const error = new Error('Your sign-in session changed. Sign in and sync again.');
    error.code = 'RAPS_SESSION_CHANGED';
    throw error;
  };
  const check = () => {
    if (abandoned || source !== getClient()) abort();
    scopeCheck();
  };
  const session = async () => {
    check();
    let result;
    try {result = await source.auth.getSession();} catch {abort();}
    check();
    const value = result?.data?.session;
    if (result?.error || typeof value?.access_token !== 'string' || !value.access_token.trim()
      || value.user?.id !== identity.userId
      || (value.expires_at != null && (!Number.isFinite(Number(value.expires_at)) || Number(value.expires_at) * 1000 <= Date.now()))) abort();
    return value.access_token;
  };
  const verify = async () => {
    if (!accessToken || await session() !== accessToken) abort();
    check();
  };
  const ready = () => preparation ||= (async () => {
    accessToken = await session();
    const config = window.RAPS_CLOUD_CONFIG;
    if (!config?.projectUrl || !config?.publishableKey || !window.supabase?.createClient) abort();
    bound = window.supabase.createClient(config.projectUrl, config.publishableKey, {
      auth:{persistSession:false, autoRefreshToken:false, detectSessionInUrl:false, storageKey:`raps-roster-request-${++requestClientId}`},
      global:{headers:{Authorization:`Bearer ${accessToken}`}}
    });
    await verify();
  })();
  const wrap = query => new Proxy(query, {
    get(target, key) {
      if (key === 'then') return (resolve, reject) => Promise.resolve()
        .then(verify).then(() => target)
        .then(async result => {await verify(); return result;}).then(resolve, reject);
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? (...args) => {check(); return wrap(value.apply(target, args));} : value;
    }
  });
  return {identity, check, ready, verify, client:{from(table) {
    check();
    if (!bound) abort();
    return wrap(bound.from(table));
  }}};
}

function shortError(error) {
  return String(error?.message || error || 'Unknown sync error').slice(0, 240);
}
function isoFromMs(ms) {
  if (ms === null || ms === undefined || ms === '') return null;
  const n = Number(ms);
  return Number.isFinite(n) ? new Date(n).toISOString() : null;
}
function msFromIso(value) {
  const n = value ? Date.parse(value) : NaN;
  return Number.isFinite(n) ? n : 0;
}
function isVoidedEvaluation(row) {
  return String(row?.status || '').toLowerCase() === 'voided';
}
function isClosedClass(c) {
  return !!c && (!!c.closedAt || c.status === 'closed');
}

// ---- Roster withdrawal ----------------------------------------------------
// Removing a student is recorded on the server as a withdrawal in the
// participant's app_data (withdrawnAt/By/DeviceId/FromClassId). The row is
// never deleted, so the audit trigger keeps the full history. Assessment
// evidence always outranks a withdrawal: a participant with any started
// evaluation is never withdrawn, and a withdrawn participant that still has a
// started local attempt is reinstated when that device synchronizes.
function isWithdrawnParticipant(p) {
  return Number(p?.app_data?.withdrawnAt || 0) > 0;
}
function hasStartedAttempt(s) {
  return Object.values(s?.attempts || {}).some(a => a?.startedAt);
}
function pendingWithdrawalIds(c) {
  const items = getStore()?.getRosterWithdrawals?.(c?.id) || [];
  return new Set(items.map(x => String(x.studentId)));
}

async function pushWithdrawals(c, client, userId) {
  const store = getStore();
  const items = store?.getRosterWithdrawals?.(c.id) || [];
  let rejected = 0;
  for (const item of items) {
    const studentId = String(item.studentId);
    const { data: participant, error: readError } = await client
      .from('participants')
      .select('id, app_data')
      .eq('id', studentId)
      .maybeSingle();
    if (readError) throw readError;

    // Never uploaded, or already withdrawn by another device: nothing to write.
    if (!participant || isWithdrawnParticipant(participant)) {
      store?.resolveRosterWithdrawal?.(c.id, studentId, { status:'confirmed' });
      continue;
    }

    const { data: evaluations, error: evalError } = await client
      .from('evaluations')
      .select('id, status, started_at')
      .in('participant_id', [studentId]);
    if (evalError) throw evalError;
    if ((evaluations || []).some(row => row?.started_at)) {
      store?.resolveRosterWithdrawal?.(c.id, studentId, {
        status:'rejected',
        message:'A removed student was restored because an assessment had already been started for them on another device. Assessment records must be retained.'
      });
      rejected++;
      continue;
    }

    const app = participant.app_data && typeof participant.app_data === 'object' && !Array.isArray(participant.app_data)
      ? participant.app_data : {};
    const { error: writeError } = await client
      .from('participants')
      .update({
        app_data: {
          ...app,
          withdrawnAt: Number(item.requestedAt) || Date.now(),
          withdrawnBy: String(userId),
          withdrawalRequestedBy: String(item.userId || userId),
          withdrawnDeviceId: String(item.deviceId || getStore()?.deviceId?.() || ''),
          withdrawnFromClassId: c.id
        },
        client_modified_at: isoFromMs(Number(item.requestedAt) || Date.now()),
        source_device_id: getStore()?.deviceId?.() || null
      })
      .eq('id', studentId);
    if (writeError) throw writeError;

    // Confirm against the server before discarding the local request.
    const { data: verify, error: verifyError } = await client
      .from('participants')
      .select('id, app_data')
      .eq('id', studentId)
      .maybeSingle();
    if (verifyError) throw verifyError;
    if (!verify || !isWithdrawnParticipant(verify)) {
      throw new Error('The server did not record the student removal. Sync Classes to retry.');
    }
    store?.resolveRosterWithdrawal?.(c.id, studentId, { status:'confirmed' });
  }
  return { rejected };
}
async function remoteClassStatus(classId, client = getClient()) {
  if (!client || !classId) return '';
  const { data, error } = await client
    .from('classes')
    .select('status,created_by,base_id,bases(id,code,majcom_id)')
    .eq('id', classId)
    .maybeSingle();
  if (error) throw error;
  if (data) {
    const c = getStore()?.getClass?.(classId);
    const scoped = {...c, created_by:data.created_by || '', localCreatedByUserId:'',
      cloudSync:{...c?.cloudSync,createdBy:data.created_by || ''}, cloudScope:{baseId:data.base_id,baseCode:data.bases?.code || '',majcomId:data.bases?.majcom_id || ''}};
    if (!window.RAPS_PERMISSIONS?.canClass?.('manageRoster', scoped)) throw new Error('You do not have permission to manage this class roster.');
  }
  return String(data?.status || '');
}
function reconcileClassLifecycleFromEvaluations(classes, events, evaluations) {
  const classIdByEventId = new Map(
    (events || []).map(event => [String(event.id), String(event.class_id || '')])
  );
  const startedClassIds = new Set();

  for (const row of evaluations || []) {
    if (isVoidedEvaluation(row) || !row?.started_at) continue;
    const classId = classIdByEventId.get(String(row.event_id || ''));
    if (classId) startedClassIds.add(classId);
  }

  let changed = 0;
  for (const c of classes || []) {
    if (!c || c.deletedAt || c.closedAt || c.status === 'closed') continue;
    const nextStatus = startedClassIds.has(String(c.id)) ? 'active' : 'draft';
    if (c.status === nextStatus) continue;
    c.status = nextStatus;
    changed++;
  }

  return changed;
}
function removeLocalAttemptByEvaluationId(c, s, evaluationId) {
  if (!s?.attempts || !evaluationId) return false;

  let removed = false;
  let attemptNumber = null;

  for (const [key, a] of Object.entries(s.attempts)) {
    if (!a || String(a.id || '') !== String(evaluationId)) continue;
    if (attemptNumber === null) attemptNumber = Number(a.attemptNo || key || 1);
    delete s.attempts[key];
    removed = true;
  }

  if (removed) {
    window.dispatchEvent(new CustomEvent('raps-evaluation-tombstoned', {
      detail: {
        classId: c?.id || '',
        participantId: s.id || '',
        evaluationId: String(evaluationId),
        attemptNumber: Number(attemptNumber || 1)
      }
    }));
  }

  return removed;
}
function eventStatus(c) {
  if (c?.closedAt || c?.status === 'closed') return 'closed';
  const started = (c?.students || []).some(s => Object.values(s.attempts || {}).some(a => a?.startedAt));
  return started ? 'active' : 'draft';
}
function evaluationStatus(a) {
  if (a?.voidedAt) return 'voided';
  if (a?.finalizedAt) return 'finalized';
  return a?.startedAt ? 'in_progress' : 'draft';
}
async function lookupBaseAndCurriculum(c, client) {
  const tier = window.TCCC_TIERS?.[String(c?.tierId || '')];
  const courseMap = { '1':'ASM', '2':'CLS', '3':'CMC', '4':'CPP' };
  const course = courseMap[String(c?.tierId || '')];
  const version = tier?.source || c?.tierSnapshot?.source || '';

  const [baseResult, curriculumResult] = await Promise.all([
    client.from('bases').select('id, code').eq('code', c.homeInstallationId).maybeSingle(),
    client.from('curriculum_versions').select('id, course_type, version')
      .eq('course_type', course)
      .eq('version', version)
      .eq('published', true)
      .maybeSingle()
  ]);
  if (baseResult.error) throw baseResult.error;
  if (curriculumResult.error) throw curriculumResult.error;
  if (!baseResult.data) throw new Error('Cloud roster sync requires a catalog home installation.');
  if (!curriculumResult.data) throw new Error('Published curriculum version not found for this tier.');
  return { base: baseResult.data, curriculum: curriculumResult.data };
}

async function ensureEvent(c, refs, client, userId) {
  const payload = {
    id: c.id,
    class_id: c.id,
    base_id: refs.base.id,
    name: c.scenario ? `${c.name} · ${c.scenario}` : c.name,
    event_date: c.date || (d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`)(new Date()),
    curriculum_version_id: refs.curriculum.id,
    scenario_id: null,
    status: eventStatus(c),
    created_by: c.cloudSync?.createdBy || userId,
    app_data: {
      schemaVersion: 1,
      localClassId: c.id,
      scenario: c.scenario || '',
      scenarioVersion: c.scenarioVersion || '1',
      siteCode: c.siteCode || '',
      appVersion: c.appVersion || ''
    },
    client_modified_at: isoFromMs(c.modifiedAt || Date.now()),
    source_device_id: getStore()?.deviceId?.() || null
  };

  const { data: existing, error: existingError } = await client
    .from('evaluation_events')
    .select('id')
    .eq('id', c.id)
    .maybeSingle();

  if (existingError) throw existingError;

  let writeResult;

  if (existing) {
    writeResult = await client
      .from('evaluation_events')
      .update(payload)
      .eq('id', c.id);
  } else {
    writeResult = await client
      .from('evaluation_events')
      .insert(payload);
  }

  if (writeResult.error) throw writeResult.error;

  const { data, error } = await client
    .from('evaluation_events')
    .select('id, updated_at, client_modified_at')
    .eq('id', c.id)
    .single();

  if (error) throw error;
  return data;
}

async function pushParticipants(c, refs, client, userId) {
  const pending = pendingWithdrawalIds(c);
  const studentById = new Map((c.students || []).map(s => [String(s.id), s]));
  const rows = (c.students || []).filter(s => !pending.has(String(s.id))).map(s => ({
    id: s.id,
    participant_identifier: `RAPS-${s.id}`,
    display_name: s.name || null,
    home_base_id: refs.base.id,
    created_by: userId,
    app_data: {
      schemaVersion: 1,
      localStudentId: s.id,
      classId: c.id,
      rank: s.rank || '',
      trainingId: s.trainingId || '',
      appVersion: s.appVersion || c.appVersion || '',
      contentVersion: s.contentVersion || c.contentVersion || ''
    },
    client_modified_at: isoFromMs(
      s.modifiedAt || s.createdAt || c.modifiedAt || Date.now()
    ),
    source_device_id: getStore()?.deviceId?.() || null
  }));

  const withdrawnIds = new Set();
  if (!rows.length) return { rows: [], withdrawnIds };

  const ids = rows.map(r => r.id);

  const { data: existingRows, error: existingError } = await client
    .from('participants')
    .select('id, created_by, app_data')
    .in('id', ids);

  if (existingError) throw existingError;

  const existingById = new Map(
    (existingRows || []).map(r => [r.id, r])
  );

  for (const row of rows) {
    const existing = existingById.get(row.id);

    if (existing && isWithdrawnParticipant(existing)) {
      // A stale device must never resurrect a withdrawn student. The local
      // copy is removed on the next pull. The only exception is retained
      // assessment evidence: a started local attempt reinstates the student.
      if (!hasStartedAttempt(studentById.get(String(row.id)))) {
        withdrawnIds.add(String(row.id));
        continue;
      }
      row.app_data.reinstatedAt = Date.now();
      row.app_data.reinstatedBy = userId;
      row.app_data.previousWithdrawnAt = Number(existing.app_data.withdrawnAt) || null;
    }

    if (existing) {
      const updatePayload = {
        ...row,
        created_by: existing.created_by || row.created_by
      };

      const { error } = await client
        .from('participants')
        .update(updatePayload)
        .eq('id', row.id);

      if (error) throw error;
    } else {
      const { error } = await client
        .from('participants')
        .insert(row);

      // Another sync path may have inserted it after our lookup.
      if (error && error.code !== '23505') throw error;
    }
  }

  const { data, error } = await client
    .from('participants')
    .select('id')
    .in('id', ids);

  if (error) throw error;
  return { rows: data || [], withdrawnIds };
}

async function pushEvaluationShells(c, refs, client, userId, skipParticipantIds = new Set()) {
  const candidates = [];
  const pending = pendingWithdrawalIds(c);

  for (const s of c.students || []) {
    if (skipParticipantIds.has(String(s.id)) || pending.has(String(s.id))) continue;
    for (const [attemptKey, a] of Object.entries(s.attempts || {})) {
      if (
        !a?.id
        || a?.voidedAt
        || String(a?.cloudStatus || '').toLowerCase() === 'voided'
        || (a?.cloudEvaluatorUserId && String(a.cloudEvaluatorUserId) !== String(userId))
        || (a?.startedByUserId && String(a.startedByUserId) !== String(userId))
      ) continue;
      candidates.push({ s, attemptKey, a });
    }
  }
  if (!candidates.length) return [];

  const ids = candidates.map(x => x.a.id);
  const { data: existingRows, error: existingError } = await client
    .from('evaluations')
    .select('id')
    .in('id', ids);
  if (existingError) throw existingError;

  const existing = new Set((existingRows || []).map(x => x.id));
  const rows = candidates
    .filter(x => !existing.has(x.a.id))
    .map(({s,attemptKey,a}) => ({
      id: a.id,
      event_id: c.id,
      participant_id: s.id,
      evaluator_id: userId,
      curriculum_version_id: refs.curriculum.id,
      attempt_number: Number(a.attemptNo || attemptKey || 1),
      status: evaluationStatus(a),
      overall_result: null,
      score_numerator: null,
      score_denominator: null,
      started_at: isoFromMs(a.startedAt),
      completed_at: null,
      app_data: {
        schemaVersion: 1,
        shellOnly: true,
        localClassId: c.id,
        localParticipantId: s.id,
        localAttemptId: a.id,
        appVersion: a.appVersion || c.appVersion || '',
        contentVersion: a.contentVersion || c.contentVersion || ''
      },
      client_modified_at: isoFromMs(a.modifiedAt || a.startedAt || Date.now()),
      source_device_id: getStore()?.deviceId?.() || null
    }));

  if (!rows.length) return [];

  for (const row of rows) {
    const { error } = await client
      .from('evaluations')
      .insert(row);

    // Another sync path may have created the same shell after our
    // existence check. Treat that duplicate as success.
    if (error && error.code !== '23505') throw error;
  }

  const { data, error: readError } = await client
    .from('evaluations')
    .select('id, participant_id, attempt_number')
    .in('id', rows.map(r => r.id));

  if (readError) throw readError;
  return data || [];
}
async function pushClassRosterAndShells(c) {
  const cloud = getCloud();
  const context = c?.id && permissionContext(c, 'manageRoster');
  if (!getClient() || !cloud?.user?.id || !context) return false;
  await context.ready();
  const client = context.client;
  const userId = String(cloud.user.id);
  if (!navigator.onLine) return false;
  if (c.deletedAt || getStore()?.getClass?.(c.id)?.deletedAt) return false;
  if (String(c?.cloudSync?.status||'')==='conflict') {
    getStore()?.patchRosterCloudState?.(c.id,{
      status:'conflict',
      error:'Resolve the class metadata conflict before syncing roster/event data.'
    });
    return false;
  }

  // Closed classes are retention records. All normal browser synchronization
  // becomes pull-only after authoritative closure.
  const serverStatus = isClosedClass(c) ? 'completed' : await remoteClassStatus(c.id, client);
  if (serverStatus === 'archived') return false;
  if (isClosedClass(c) || serverStatus === 'completed') {
    // A terminal shortcut does not prove local roster edits were uploaded.
    return false;
  }

  const inFlight = rosterPushInFlight.get(c.id);
  if (inFlight && window.RAPS_PERMISSIONS.isCurrent(inFlight.identity)) return inFlight.task;
  if (inFlight) rosterPushInFlight.delete(c.id);

  const task = (async () => {
    if (window.RAPS_CLASS_SYNC?.pushClass) {
      if (await window.RAPS_CLASS_SYNC.pushClass(c) === false) return false;
      await context.verify();
    }

    // Class synchronization can replace the local object with a server
    // tombstone. Never continue through a stale reference after that await.
    const store = getStore(),current = store?.getClass?.(c.id);
    if (store?.getClass && !current) return false;
    c = current || c;
    if (c.deletedAt || isClosedClass(c)) return false;
    const latestStatus = await remoteClassStatus(c.id, client);
    if (latestStatus === 'archived' || latestStatus === 'completed') return false;

    const rosterSignature = getStore()?.localRosterSignature?.(c);
    const upload = JSON.parse(JSON.stringify(c));
    const refs = await lookupBaseAndCurriculum(upload, client);
    await ensureEvent(upload, refs, client, userId);
    const withdrawal = await pushWithdrawals(upload, client, userId);
    context.check();
    const participantResult = await pushParticipants(upload, refs, client, userId);
    await pushEvaluationShells(upload, refs, client, userId, participantResult.withdrawnIds);
    const {data:serverParticipants,error:verifyError} = await client.from('participants')
      .select('id,display_name,app_data').eq('app_data->>classId',c.id);
    if (verifyError) throw verifyError;
    context.check();
    const serverStudents = (serverParticipants || []).filter(p => !isWithdrawnParticipant(p))
      .map(p => ({id:p.id, name:p.display_name || p.app_data?.trainingId || 'Cloud participant', rank:p.app_data?.rank || '', trainingId:p.app_data?.trainingId || ''}));
    const unchanged = !withdrawal.rejected && !participantResult.withdrawnIds.size
      && rosterSignature && rosterSignature === getStore()?.localRosterSignature?.(c)
      && rosterSignature === getStore()?.localRosterSignature?.({...c, students:serverStudents});

    // A refused withdrawal is explained through the class roster notice.
    getStore()?.patchRosterCloudState?.(c.id, {
      status:unchanged?'synced':'pending',
      error:'',
      lastSyncedAt:Date.now(),
      ...(unchanged ? {syncedRosterSignature:rosterSignature, syncedByUserId:userId} : {})
    });

    // Bring the local roster in line with the server immediately: restore a
    // student whose removal was refused, or drop one withdrawn elsewhere.
    if (withdrawal.rejected || participantResult.withdrawnIds.size) {
      await pullRosterAndShells();
    }

    return true;
  })();

  rosterPushInFlight.set(c.id, {task,identity:context.identity});

  try {
    return await task;
  } finally {
    if (rosterPushInFlight.get(c.id)?.task === task) {
      rosterPushInFlight.delete(c.id);
    }
  }
}

function makeShellAttempt(row, c, s) {
  if (isVoidedEvaluation(row)) return null;
  const startedMs = msFromIso(row.started_at) || null;
  const modifiedMs = msFromIso(row.client_modified_at || row.updated_at) || Date.now();
  const app = row.app_data && typeof row.app_data === 'object' && !Array.isArray(row.app_data) ? row.app_data : {};
  return {
    id: row.id,
    attemptNo: Number(row.attempt_number || 1),
    startedAt: startedMs,
    finalizedAt: null,
    finalResult: null,
    section: c.tierSnapshot?.sections?.[0]?.code || window.TCCC_TIERS?.[c.tierId]?.sections?.[0]?.code || 'CUF',
    ratings:{},
    methods:{},
    stamps:{},
    ntReasons:{},
    failureDetails:{},
    observations:JSON.parse(JSON.stringify(app.observations || {})),
    cloudAppData:JSON.parse(JSON.stringify(app)),
    notes:{},
    noteOpen:{},
    observeMode:true,
    fieldMode:true,
    timerForced:{},
    timers:{},
    events:[],
    instants:{},
    trainerSign:'',
    evaluatorId:'',
    studentSign:'',
    overallNotes:'',
    showNt:false,
    appVersion: window.TCCC_BUILD?.versionName || '',
    createdAt: startedMs || modifiedMs,
    modifiedAt: modifiedMs,
    deviceId:'',
    lastModifiedDeviceId: row.source_device_id || '',
    syncStatus:'CLOUD_SHELL',
    classId:c.id,
    participantId:s.id,
    cloudStatus:String(row.status||'draft'),
    cloudEvaluatorUserId:row.evaluator_id||'',
    curriculumId:c.curriculumId || `TCCC-TIER${c.tierId}`,
    contentVersion:c.contentVersion || '',
    scenarioVersion:c.scenarioVersion || '1',
    remediation:null,
    cloudShellOnly:true
  };
}

async function pullRosterAndShells() {
  const store = getStore(), permissions = window.RAPS_PERMISSIONS;
  if (!getClient() || !store || !permissions?.snapshot || !permissions?.isCurrent) return {participants:0,evaluations:0};
  const identity = permissions.snapshot();
  const check = () => { if (!permissions.isCurrent(identity)) throw new Error('Session or permissions changed during roster sync.'); };
  try { check(); } catch { return {participants:0,evaluations:0}; }
  const context = boundRequestContext(identity, check);
  if (!context) return {participants:0,evaluations:0};
  await context.ready();
  const client = context.client;
  const classes = store.getClasses().filter(c => c?.cloudSync?.enabled && !store.isLocalCopyHidden?.(c.id) && permissions.canClass('readClass', c));
  if (!classes.length) return {participants:0,evaluations:0};

  const classIds = classes.map(c => c.id);
  const { data: events, error: eventError } = await client
    .from('evaluation_events')
    .select('id, class_id, base_id, curriculum_version_id, status, updated_at, client_modified_at, source_device_id, app_data')
    .in('class_id', classIds);
  if (eventError) throw eventError;

  const eventIds = (events || []).map(e => e.id);
  const { data: evals, error: evalError } = eventIds.length ? await client
    .from('evaluations')
    .select('id, event_id, participant_id, evaluator_id, attempt_number, status, started_at, updated_at, client_modified_at, source_device_id, app_data')
    .in('event_id', eventIds) : {data:[],error:null};
  if (evalError) throw evalError;

  // Pull the full class roster even when participants do not yet have
  // evaluation rows.  pushParticipants() persists app_data.classId for
  // this purpose; relying only on evaluations made fresh rosters invisible
  // on a second device until somebody started an assessment.
  const participants = [];
  for (const classId of classIds) {
    const { data, error } = await client
      .from('participants')
      .select('id, participant_identifier, display_name, home_base_id, created_at, updated_at, client_modified_at, source_device_id, app_data')
      .eq('app_data->>classId', classId);
    if (error) throw error;
    participants.push(...(data || []));
  }

  // Merge only after all requests have passed their identity checks.
  const lifecycleChanges = reconcileClassLifecycleFromEvaluations(
    classes.filter(c => store.getClass(c.id) === c && !store.isLocalCopyHidden?.(c.id) && permissions.canClass('readClass',c)),
    events || [],
    evals || []
  );

  const participantById = new Map(participants.map(p => [p.id, p]));
  const eventById = new Map((events || []).map(e => [e.id, e]));
  let participantImports = 0;
  let evaluationImports = 0;
  let evaluationTombstones = 0;
  let participantWithdrawals = 0;

  // A participant is excluded from a class roster when the server records a
  // withdrawal or this device still has an unsent removal for it. Retained
  // assessment evidence (a started attempt) always keeps the student visible.
  const pendingByClass = new Map();
  const isExcluded = (c, p) => {
    if (!pendingByClass.has(c.id)) pendingByClass.set(c.id, pendingWithdrawalIds(c));
    return isWithdrawnParticipant(p) || pendingByClass.get(c.id).has(String(p.id));
  };

  // Hydrate roster members before attaching evaluation shells.
  for (const p of participants) {
    const app = p.app_data && typeof p.app_data === 'object' ? p.app_data : {};
    const c = store.getClass(app.classId);
    if (!c || store.isLocalCopyHidden?.(c.id) || !permissions.canClass('readClass', c)) continue;

    if (isExcluded(c, p)) {
      const local = (c.students || []).find(x => x.id === p.id);
      if (local && !hasStartedAttempt(local)) {
        c.students = c.students.filter(x => x.id !== p.id);
        participantWithdrawals++;
      }
      continue;
    }

    let s = (c.students || []).find(x => x.id === p.id);
    if (!s) {
      s = {
        id:p.id,
        classId:c.id,
        name:p.display_name || app.trainingId || 'Cloud participant',
        rank:app.rank || '',
        trainingId:app.trainingId || '',
        appVersion:app.appVersion || window.TCCC_BUILD?.versionName || '',
        contentVersion:app.contentVersion || c.contentVersion || '',
        createdAt:msFromIso(p.created_at || p.client_modified_at || p.updated_at) || Date.now(),
        modifiedAt:msFromIso(p.client_modified_at || p.updated_at) || Date.now(),
        deviceId:'',
        lastModifiedDeviceId:p.source_device_id || '',
        syncStatus:'CLOUD',
        attempts:{}
      };
      c.students.push(s);
      participantImports++;
    }
  }

  // Apply server VOID rows first as tombstones. A tombstone removes only
  // the exact local evaluation UUID it represents; a newer replacement
  // attempt with the same attempt number but a different UUID is preserved.
  for (const row of evals || []) {
    if (!isVoidedEvaluation(row)) continue;

    const event = eventById.get(row.event_id);
    const c = store.getClass(event?.class_id);
    if (!c || store.isLocalCopyHidden?.(c.id) || !permissions.canClass('readClass', c)) continue;

    const s = (c.students || []).find(x => x.id === row.participant_id);
    if (!s) continue;

    if (removeLocalAttemptByEvaluationId(c, s, row.id)) {
      evaluationTombstones++;
    }
  }

  // Only non-voided evaluations are eligible to become local cloud shells.
  for (const row of evals || []) {
    if (isVoidedEvaluation(row)) continue;

    const event = eventById.get(row.event_id);
    const c = store.getClass(event?.class_id);
    if (!c || store.isLocalCopyHidden?.(c.id) || !permissions.canClass('readClass', c)) continue;

    const p = participantById.get(row.participant_id);
    if (!p) continue;
    // Unstarted shells never bring a withdrawn student back; started
    // evaluations are assessment evidence and are always shown.
    if (!row.started_at && isExcluded(c, p)) continue;

    let s = (c.students || []).find(x => x.id === p.id);
    if (!s) {
      const app = p.app_data && typeof p.app_data === 'object' ? p.app_data : {};
      s = {
        id:p.id,
        classId:c.id,
        name:p.display_name || app.trainingId || 'Cloud participant',
        rank:app.rank || '',
        trainingId:app.trainingId || '',
        appVersion:app.appVersion || window.TCCC_BUILD?.versionName || '',
        contentVersion:app.contentVersion || c.contentVersion || '',
        createdAt:msFromIso(p.created_at || p.client_modified_at || p.updated_at) || Date.now(),
        modifiedAt:msFromIso(p.client_modified_at || p.updated_at) || Date.now(),
        deviceId:'',
        lastModifiedDeviceId:p.source_device_id || '',
        syncStatus:'CLOUD',
        attempts:{}
      };
      c.students.push(s);
      participantImports++;
    }

    const key = String(row.attempt_number || 1);
    if (!s.attempts) s.attempts = {};
    if (!s.attempts[key]) {
      const shell = makeShellAttempt(row, c, s);
      if (shell) {
        s.attempts[key] = shell;
        evaluationImports++;
      }
    }
  }

  if (participantImports || evaluationImports || evaluationTombstones || participantWithdrawals || lifecycleChanges) {
    store.persistCloudMerge?.();
  }

  for (const c of classes) {
    check();
    if (store.getClass(c.id) !== c || store.isLocalCopyHidden?.(c.id) || !permissions.canClass('readClass', c)) continue;
    const localIds = new Set((c.students || []).map(s => String(s.id)));
    const serverStudents = participants.filter(p => String(p.app_data?.classId || '') === String(c.id)
      && (!isExcluded(c, p) || localIds.has(String(p.id)))).map(p => ({
      id:p.id, name:p.display_name || p.app_data?.trainingId || 'Cloud participant',
      rank:p.app_data?.rank || '', trainingId:p.app_data?.trainingId || ''
    }));
    const localSignature = store.localRosterSignature?.(c);
    const serverSignature = store.localRosterSignature?.({...c, students:serverStudents});
    // A pull can add missing server participants without publishing local edits.
    // Certify a cache for removal only when its complete roster matches server.
    if (localSignature && localSignature === serverSignature) {
      store.patchRosterCloudState?.(c.id, {
        status:'synced', error:'', lastSyncedAt:Date.now(),
        syncedRosterSignature:localSignature, syncedByUserId:String(getCloud()?.user?.id || '')
      });
    }
  }

  return {
    participants: participantImports,
    withdrawals: participantWithdrawals,
    evaluations: evaluationImports,
    tombstones: evaluationTombstones,
    lifecycleChanges
  };
}

async function syncAll({silent=false}={}) {
  if (busy) return;
  const cloud = getCloud();
  const store = getStore();
  if (!cloud?.user?.id || !store) return;
  if (!navigator.onLine) {
    for (const c of store.getClasses()) {
      if (c?.cloudSync?.enabled) store.patchRosterCloudState?.(c.id,{status:'offline'});
    }
    return;
  }

  busy = true;
  const identity = window.RAPS_PERMISSIONS?.snapshot?.();
  try {
    await pullRosterAndShells();
    if (!identity || !window.RAPS_PERMISSIONS?.isCurrent?.(identity)) return;
    for (const c of store.getClasses().filter(x => x?.cloudSync?.enabled && !x.deletedAt && !isClosedClass(x))) {
      try {
        await pushClassRosterAndShells(c);
      } catch (error) {
        if (error?.code === 'RAPS_SESSION_CHANGED' || !window.RAPS_PERMISSIONS?.isCurrent?.(identity)) return;
        console.warn('RaPS roster/event sync failed', c.id, error);
        store.patchRosterCloudState?.(c.id,{
          status:'error',
          error:shortError(error),
          lastAttemptAt:Date.now()
        });
      }
    }
  } catch (error) {
    if (identity && window.RAPS_PERMISSIONS?.isCurrent?.(identity)) console.warn('Roster sync failed', error);
  } finally {
    busy = false;
  }
}

window.addEventListener('raps-local-class-change', event => {
  const id = event.detail?.classId;
  const c = getStore()?.getClass(id);
  if (!c || !c.cloudSync?.enabled) return;
  if (c.deletedAt) return;
  if (isClosedClass(c)) return;
  getStore()?.patchRosterCloudState?.(id,{
    status:navigator.onLine?'pending':'offline',
    error:''
  });
  const context = permissionContext(c, 'manageRoster');
  if (navigator.onLine && context) {
    window.setTimeout(() => pushClassRosterAndShells(c).catch(error => {
      if (error?.code === 'RAPS_SESSION_CHANGED') return;
      try { context.check(); } catch { return; }
      getStore()?.patchRosterCloudState?.(id,{status:'error',error:shortError(error)});
    }), 150);
  }
});

window.addEventListener('raps-cloud-identity', event => {
  const userId = event.detail?.user?.id;
  if (userId !== lastIdentityUserId) { rosterPushInFlight.clear(); lastIdentityUserId = userId || null; }
  if (!userId) return;
  syncAll({silent:true});
});

window.addEventListener('online', () => syncAll({silent:true}));
window.addEventListener('raps-class-sync-complete', () => syncAll({silent:true}));

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => syncAll({silent:true}), {once:true});
} else {
  syncAll({silent:true});
}

window.RAPS_ROSTER_SYNC = Object.freeze({
  syncAll,
  pushClassRosterAndShells,
  pullRosterAndShells
});

window.RAPS_ROSTER_SYNC_BUILD = '3.4.12-web.14';

})();
