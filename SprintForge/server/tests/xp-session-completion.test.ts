import test, { beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { PairSession, Prisma } from '@prisma/client';

const startedAt = new Date('2026-01-01T12:00:00.000Z');
const completionTime = new Date('2026-01-01T12:05:30.250Z');
const initialSession: PairSession = {
  id: 'session-1',
  projectId: 'project-1',
  status: 'ACTIVE',
  driverId: 'driver',
  navigatorId: 'navigator',
  driverName: 'Piloto inicial',
  navigatorName: 'Copiloto inicial',
  taskTitle: 'Pagamento',
  branchName: 'feature/pagamento',
  startedAt,
  durationMinutes: 30,
  completedAt: null,
  sessionTimerStatus: 'RUNNING',
  sessionElapsedSeconds: 120,
  sessionTimerStartedAt: startedAt,
  sessionTimerVersion: 3,
  timerStatus: 'RUNNING',
  timerRemainingSeconds: 1500,
  timerEndsAt: new Date('2026-01-01T12:25:00.000Z'),
  timerVersion: 7,
  rotationCount: 2,
};
const linkedTests = [
  { id: 'test-1', projectId: 'project-1', pairSessionId: 'session-1', cycleStatus: 'GREEN', status: 'PASS' },
];

let session: PairSession | null;
let authorized: boolean;
let writes: number;
let reads: number;
let beforeWrite: (() => void) | undefined;

mock.module('../db/prisma', {
  defaultExport: {
    pairSession: {
      findUnique: async ({ where: { id, projectId } }: Prisma.PairSessionFindUniqueArgs) => {
        reads++;
        return session?.id === id && (!projectId || session?.projectId === projectId)
          ? structuredClone(session) : null;
      },
      updateManyAndReturn: async ({ where, data }: Prisma.PairSessionUpdateManyAndReturnArgs) => {
        beforeWrite?.();
        if (!session || Object.entries(where ?? {}).some(
          ([key, value]) => session?.[key as keyof PairSession] !== value
        )) return [];

        const { sessionTimerVersion, timerVersion, ...fields } = data;
        assert.deepEqual(sessionTimerVersion, { increment: 1 });
        assert.deepEqual(timerVersion, { increment: 1 });
        session = {
          ...session,
          ...fields as Partial<PairSession>,
          sessionTimerVersion: session.sessionTimerVersion + 1,
          timerVersion: session.timerVersion + 1,
        };
        writes++;
        return [structuredClone(session)];
      },
    },
    project: {
      findFirst: async ({ where }: { where: { id: string } }) => (
        authorized && where.id === initialSession.projectId ? { id: where.id } : null
      ),
    },
    tddTest: {
      findMany: async ({ where }: { where: { projectId: string } }) =>
        structuredClone(linkedTests.filter((test) => test.projectId === where.projectId)),
    },
  },
});

const { XpController } = await import('../controllers/xp.controller');

beforeEach(() => {
  session = structuredClone(initialSession);
  authorized = true;
  writes = 0;
  reads = 0;
  beforeWrite = undefined;
});

function createResponse() {
  const result = { status: 200, body: undefined as any };
  const res = {
    status(code: number) {
      result.status = code;
      return this;
    },
    json(body: unknown) {
      result.body = body;
      return this;
    },
  };
  return { res, result };
}

const user = { id: 'user-1', email: 'user@example.com' };

async function complete(options: { authenticated?: boolean; id?: string } = {}) {
  const { res, result } = createResponse();
  await XpController.completePairSession({
    params: { id: options.id ?? initialSession.id },
    user: options.authenticated === false ? undefined : user,
    body: { completedAt: startedAt, sessionElapsedSeconds: 9999, timerVersion: 200 },
  } as any, res as any);
  return result;
}

test('persiste e retorna ambos os cronômetros usando o mesmo instante do servidor', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: completionTime });
  const result = await complete();
  assert.equal(result.status, 200);
  assert.equal(writes, 1);
  assert.equal(reads, 1);
  const expected = {
    ...initialSession,
    status: 'COMPLETED',
    completedAt: completionTime,
    sessionTimerStatus: 'PAUSED',
    sessionTimerStartedAt: null,
    sessionElapsedSeconds: 450,
    sessionTimerVersion: 4,
    timerStatus: 'PAUSED',
    timerRemainingSeconds: 1170,
    timerEndsAt: null,
    timerVersion: 8,
  };
  assert.deepEqual(session, expected);
  assert.deepEqual(result.body, { success: true, data: { session: expected } });
});

for (const timerStatus of ['PAUSED', 'IDLE'] as const) {
  test(`preserva o acumulado e a rotação ${timerStatus}, limpando as referências`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: completionTime });
    Object.assign(session!, {
      sessionTimerStatus: 'PAUSED',
      sessionElapsedSeconds: 420,
      timerStatus,
      timerRemainingSeconds: 350,
    });
    const result = await complete();
    assert.equal(result.status, 200);
    assert.equal(session!.sessionElapsedSeconds, 420);
    assert.equal(session!.sessionTimerStartedAt, null);
    assert.equal(session!.timerStatus, timerStatus);
    assert.equal(session!.timerRemainingSeconds, 350);
    assert.equal(session!.timerEndsAt, null);
    assert.equal(session!.timerVersion, 8);
  });
}

test('congela rotação expirada em zero sem trocar participantes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: completionTime });
  session!.timerEndsAt = startedAt;
  assert.equal((await complete()).status, 200);
  assert.equal(session!.timerRemainingSeconds, 0);
  assert.equal(session!.timerStatus, 'PAUSED');
  assert.equal(session!.driverId, initialSession.driverId);
  assert.equal(session!.navigatorId, initialSession.navigatorId);
  assert.equal(session!.rotationCount, initialSession.rotationCount);
});

for (const field of ['sessionTimerVersion', 'timerVersion'] as const) {
  test(`rejeita gravação baseada em versão obsoleta de ${field}`, async () => {
    beforeWrite = () => { session![field]++; };
    const result = await complete();
    assert.equal(result.status, 409);
    assert.equal(result.body.code, 'PAIR_SESSION_VERSION_CONFLICT');
    assert.equal(writes, 0);
    assert.deepEqual(session, { ...initialSession, [field]: initialSession[field] + 1 });
  });
}

test('conclusões concorrentes gravam uma vez e repetição preserva a data original', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: completionTime });
  const results = await Promise.all([complete(), complete()]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
  assert.equal(results.find(({ status }) => status === 409)?.body.code, 'PAIR_SESSION_ALREADY_COMPLETED');
  assert.equal(writes, 1);
  const saved = structuredClone(session);

  t.mock.timers.tick(10_000);
  const duplicate = await complete();
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, 'PAIR_SESSION_ALREADY_COMPLETED');
  assert.equal(writes, 1);
  assert.deepEqual(session, saved);
  assert.deepEqual(session!.completedAt, completionTime);
});

test('preserva registros antigos concluídos com data nula', async () => {
  session!.status = 'COMPLETED';
  const result = await complete();
  assert.equal(result.status, 409);
  assert.equal(result.body.code, 'PAIR_SESSION_ALREADY_COMPLETED');
  assert.equal(session!.completedAt, null);
  assert.equal(writes, 0);
});

test('diferencia estado incompatível de conclusão duplicada', async () => {
  session!.status = 'CANCELLED';
  const result = await complete();
  assert.equal(result.status, 409);
  assert.equal(result.body.code, 'PAIR_SESSION_NOT_ACTIVE');
  assert.equal(writes, 0);
});

test('retorna 401 sem autenticação e sem ler a sessão', async () => {
  assert.equal((await complete({ authenticated: false })).status, 401);
  assert.equal(reads, 0);
  assert.equal(writes, 0);
});

test('retorna 403 sem acesso ao projeto, inclusive para sessão concluída', async () => {
  authorized = false;
  session!.status = 'COMPLETED';
  assert.equal((await complete()).status, 403);
  assert.equal(writes, 0);
});

test('retorna 404 para sessão inexistente', async () => {
  assert.equal((await complete({ id: 'missing' })).status, 404);
  assert.equal(writes, 0);
});

test('os testes TDD do projeto continuam com vínculo, ciclo e resultado originais', async () => {
  assert.equal((await complete()).status, 200);
  const { res, result } = createResponse();
  await XpController.getTddTests({
    params: { projectId: initialSession.projectId }, user,
  } as any, res as any);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data.tests, linkedTests);
  assert.equal(result.body.data.tests[0].pairSessionId, session!.id);
});
