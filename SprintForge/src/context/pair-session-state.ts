import type { ApiResponse } from '../services/api';
import type { PairSession, PairSessionRecord } from '../types';

export function getPairParticipantName(
  status: PairSession['status'],
  savedName: string | null,
  teamName?: string
): string | undefined {
  return status === 'COMPLETED' && savedName?.trim() ? savedName : teamName;
}

function isPrismaDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647;
}

function isPairSessionRecord(value: unknown): value is PairSessionRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return (
    [r.id, r.projectId, r.driverId, r.navigatorId].every((id) => typeof id === 'string' && id.trim()) &&
    [r.driverName, r.navigatorName, r.taskTitle, r.branchName].every((text) => typeof text === 'string') &&
    (r.status === 'ACTIVE' || r.status === 'COMPLETED' || r.status === 'CANCELLED') &&
    isPrismaDate(r.startedAt) &&
    (r.completedAt === null || (!Object.hasOwn(r, 'completedAt') && r.status === 'COMPLETED') ||
      (r.status === 'COMPLETED' && isPrismaDate(r.completedAt))) &&
    isNonNegativeInt(r.durationMinutes) &&
    (r.durationMinutes === 0 || (r.durationMinutes >= 10 && r.durationMinutes <= 90 && r.durationMinutes % 5 === 0)) &&
    (r.sessionTimerStatus === 'RUNNING' || r.sessionTimerStatus === 'PAUSED') &&
    (r.sessionTimerStartedAt === null || isPrismaDate(r.sessionTimerStartedAt)) &&
    (r.timerStatus === 'IDLE' || r.timerStatus === 'RUNNING' || r.timerStatus === 'PAUSED') &&
    (r.timerEndsAt === null || isPrismaDate(r.timerEndsAt)) &&
    [r.sessionElapsedSeconds, r.sessionTimerVersion, r.timerRemainingSeconds, r.timerVersion, r.rotationCount]
      .every(isNonNegativeInt)
  );
}

export function mapPairSession(value: unknown, source: 'history' | 'mutation'): PairSession | null {
  if (!isPairSessionRecord(value)) return null;

  if (value.status === 'COMPLETED') {
    if (!value.completedAt) {
      // Older rows may retain clock states written before both clocks were finalized.
      if (source === 'mutation') return null;
    } else if (
      value.sessionTimerStatus !== 'PAUSED' || value.sessionTimerStartedAt !== null ||
      value.timerStatus === 'RUNNING' || value.timerEndsAt !== null ||
      value.sessionTimerVersion === 0 || value.timerVersion === 0
    ) {
      return null;
    }
  }

  return {
    id: value.id,
    projectId: value.projectId,
    driverId: value.driverId,
    navigatorId: value.navigatorId,
    driverName: value.driverName,
    navigatorName: value.navigatorName,
    branchName: value.branchName,
    featureName: value.taskTitle,
    status: value.status,
    startedAt: value.startedAt,
    completedAt: value.completedAt ?? null,
    durationMinutes: value.durationMinutes,
    sessionTimerStatus: value.sessionTimerStatus,
    sessionElapsedSeconds: value.sessionElapsedSeconds,
    sessionTimerStartedAt: value.sessionTimerStartedAt,
    sessionTimerVersion: value.sessionTimerVersion,
    timerStatus: value.timerStatus,
    timerRemainingSeconds: value.timerRemainingSeconds,
    timerEndsAt: value.timerEndsAt,
    timerVersion: value.timerVersion,
    rotationCount: value.rotationCount,
  };
}

export function mapProjectPairSessions(records: unknown[], projectId: string) {
  let valid = true;
  const sessions: PairSession[] = [];
  for (const record of records) {
    const session = mapPairSession(record, 'history');
    if (session?.projectId === projectId) {
      sessions.push(session);
    } else {
      valid = false;
    }
  }
  return { sessions, valid };
}

type CompletionReference = Pick<PairSession, 'id' | 'projectId' | 'sessionTimerVersion' | 'timerVersion'>;

function advancesBothTimers(incoming: CompletionReference, previous: CompletionReference): boolean {
  return incoming.id === previous.id && incoming.projectId === previous.projectId &&
    incoming.sessionTimerVersion > previous.sessionTimerVersion &&
    incoming.timerVersion > previous.timerVersion;
}

function keepsBothTimerVersions(incoming: CompletionReference, previous: CompletionReference): boolean {
  return incoming.sessionTimerVersion >= previous.sessionTimerVersion &&
    incoming.timerVersion >= previous.timerVersion;
}

export function mergePairSession(current: PairSession, incoming: PairSession): PairSession {
  if (current.id !== incoming.id || current.projectId !== incoming.projectId) return current;
  if (current.status === 'COMPLETED') {
    return !current.completedAt && incoming.status === 'COMPLETED' && incoming.completedAt &&
      keepsBothTimerVersions(incoming, current)
      ? incoming : current;
  }
  if (incoming.status === 'COMPLETED') {
    // Another clock response can be queued between validation and the state update.
    return !incoming.completedAt || advancesBothTimers(incoming, current) ? incoming : current;
  }

  // A response may be recent for one clock and stale for the other.
  const effective = incoming.sessionTimerVersion >= current.sessionTimerVersion
    ? incoming : current;
  const rotation = incoming.timerVersion >= current.timerVersion ? incoming : current;

  return {
    ...incoming,
    sessionTimerStatus: effective.sessionTimerStatus,
    sessionElapsedSeconds: effective.sessionElapsedSeconds,
    sessionTimerStartedAt: effective.sessionTimerStartedAt,
    sessionTimerVersion: effective.sessionTimerVersion,
    driverId: rotation.driverId,
    navigatorId: rotation.navigatorId,
    driverName: rotation.driverName,
    navigatorName: rotation.navigatorName,
    timerStatus: rotation.timerStatus,
    timerRemainingSeconds: rotation.timerRemainingSeconds,
    timerEndsAt: rotation.timerEndsAt,
    rotationCount: rotation.rotationCount,
    timerVersion: rotation.timerVersion,
  };
}

export type PairSessionIdentity = { userId: string | null };

export type PairSessionCache = {
  owner: PairSessionIdentity;
  sessions: PairSession[];
  revision: number;
};

export function readPairSessionCache(cache: PairSessionCache, owner: PairSessionIdentity): PairSessionCache {
  return cache.owner === owner ? cache : { owner, sessions: [], revision: 0 };
}

export function applyPairSessionToCache(
  cache: PairSessionCache, owner: PairSessionIdentity, session: PairSession
): PairSessionCache {
  if (cache.owner !== owner || !owner.userId) return cache;

  const index = cache.sessions.findIndex((current) =>
    current.id === session.id && current.projectId === session.projectId
  );
  if (index === -1) {
    return { ...cache, sessions: [session, ...cache.sessions], revision: cache.revision + 1 };
  }

  const existing = cache.sessions[index];
  const merged = mergePairSession(existing, session);
  if (merged === existing) return cache;

  const sessions = [...cache.sessions];
  sessions[index] = merged;
  return { ...cache, sessions, revision: cache.revision + 1 };
}

export function mergePairSessionLoad(
  cache: PairSessionCache,
  owner: PairSessionIdentity,
  projectId: string,
  response: ReturnType<typeof mapProjectPairSessions>,
  requestRevision: number
): PairSessionCache {
  if (cache.owner !== owner || !owner.userId) return cache;

  const otherProjects: PairSession[] = [];
  const current = new Map<string, PairSession>();
  for (const session of cache.sessions) {
    if (session.projectId === projectId) current.set(session.id, session);
    else otherProjects.push(session);
  }

  const loaded = response.sessions.map((session) => {
    const existing = current.get(session.id);
    current.delete(session.id);
    return existing ? mergePairSession(existing, session) : session;
  });

  return {
    ...cache,
    sessions: [
      ...otherProjects,
      ...loaded,
      ...(!response.valid || cache.revision !== requestRevision ? current.values() : []),
    ],
  };
}

export type PairOperationKey = 'rotation' | 'effective' | `completion:${string}` | `extension:${string}`;

export function createPairOperations() {
  const pending = new Map<PairOperationKey, symbol>();
  let active = false;

  return {
    activate() { active = true; },
    clear() {
      active = false;
      pending.clear();
    },
    has: (key: PairOperationKey) => pending.has(key),
    async run(
      key: PairOperationKey,
      execute: () => Promise<void>,
      onChange: (busy: boolean, error: unknown) => void
    ) {
      if (!active || pending.has(key)) return;
      const token = Symbol();
      pending.set(key, token);
      onChange(true, null);
      let error: unknown = null;
      try {
        await execute();
      } catch (caught) {
        error = caught;
      } finally {
        if (pending.get(key) === token) {
          pending.delete(key);
          onChange(false, error);
        }
      }
    },
  };
}

type CompletionResult = { session?: PairSession; error?: string };

export async function confirmPairSessionCompletion(
  projectId: string,
  id: string,
  response: ApiResponse<{ session: PairSessionRecord }> | null | undefined,
  load: (projectId: string) => Promise<ApiResponse<{ sessions: PairSessionRecord[] }>>,
  isCurrent: () => boolean,
  before: CompletionReference | null,
  getLatest: () => PairSession | undefined = () => undefined
): Promise<CompletionResult> {
  if (!isCurrent()) return {};

  const confirmsCompletion = (session: PairSession) => {
    if (!before || !advancesBothTimers(session, before)) return false;

    const latest = getLatest();
    if (!latest) return true;
    if (latest.status === 'COMPLETED' && latest.completedAt) {
      // A concurrent read may already have applied the same immutable completion.
      return keepsBothTimerVersions(session, latest);
    }
    return advancesBothTimers(session, latest);
  };

  const completed = response?.success ? mapPairSession(response.data?.session, 'mutation') : null;
  if (
    completed?.id === id && completed.projectId === projectId &&
    completed.status === 'COMPLETED' && confirmsCompletion(completed)
  ) {
    return { session: completed };
  }

  const error = response?.message || (before
    ? 'O servidor não confirmou a conclusão da sessão.'
    : 'As versões anteriores da sessão não estavam disponíveis. Consulte a sessão antes de tentar concluir.');
  const status = response?.status;
  const ambiguous = status === undefined || status === 408 || status === 409 || status >= 500;
  if (!response?.success && !ambiguous) return { error };

  const refreshed = await load(projectId).catch(() => null);
  if (!isCurrent()) return {};

  if (refreshed?.success && Array.isArray(refreshed.data?.sessions)) {
    const session = refreshed.data.sessions
      .map((record) => mapPairSession(record, 'mutation'))
      .find((record) => record?.id === id && record.projectId === projectId);
    if (session) {
      if (session.status !== 'COMPLETED') return { session, error };
      if (confirmsCompletion(session)) return { session };
    }
  }

  return { error: `${error} Não foi possível confirmar a conclusão consultando o servidor.` };
}
