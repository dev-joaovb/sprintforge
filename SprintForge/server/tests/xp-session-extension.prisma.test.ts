import assert from 'node:assert/strict';
import { test, mock } from 'node:test';

const session = {
  id: 'session-1',
  projectId: 'project-1',
  status: 'ACTIVE',
  durationMinutes: 30,
  sessionTimerVersion: 3,
  timerVersion: 7,
};

let updateArgs: any;
let updateCount = 1;
let findCalls = 0;

const prismaMock = {
  pairSession: {
    findUnique: async () => {
      findCalls += 1;
      return session;
    },
    updateMany: async (args: any) => {
      updateArgs = args;
      return { count: updateCount };
    },
  },
};

mock.module('../db/prisma', {
  defaultExport: prismaMock,
});

let accessAllowed = true;

mock.module('../services/xp-access.prisma', {
  namedExports: {
    hasXpProjectAccess: async () => accessAllowed,
  },
});

const { extendPairSession } = await import(
  '../services/xp-session-extension.prisma'
);

const user = { id: 'user-1', email: 'user@example.com' } as any;

test('prorroga sessão ativa em cinco minutos sem alterar cronômetros', async () => {
  updateArgs = null;
  findCalls = 0;

  const result = await extendPairSession('session-1', user);

  assert.ok(result);
  assert.equal(updateArgs.where.status, 'ACTIVE');
  assert.equal(updateArgs.where.durationMinutes, 30);
  assert.equal(updateArgs.where.sessionTimerVersion, 3);
  assert.equal(updateArgs.where.timerVersion, 7);
  assert.equal(updateArgs.data.durationMinutes, 35);
  assert.equal('sessionTimerVersion' in updateArgs.data, false);
  assert.equal('timerVersion' in updateArgs.data, false);
  assert.equal(findCalls, 2);
});

test('rejeita sessão legada com duração zero sem atualizar o banco', async () => {
  const originalDuration = session.durationMinutes;

  try {
    session.durationMinutes = 0;
    updateArgs = null;

    await assert.rejects(
      () => extendPairSession('session-1', user),
      (error: any) => {
        assert.equal(error.statusCode, 409);
        assert.match(error.message, /duração atual.*inválida/);
        return true;
      }
    );

    assert.equal(updateArgs, null);
  } finally {
    session.durationMinutes = originalDuration;
  }
});

test('rejeita prorrogação acima do limite de 90 minutos', async () => {
  const originalDuration = session.durationMinutes;

  try {
    session.durationMinutes = 90;
    updateArgs = null;

    await assert.rejects(
      () => extendPairSession('session-1', user),
      (error: any) => {
        assert.equal(error.statusCode, 409);
        assert.match(error.message, /máxima.*90 minutos/);
        return true;
      }
    );

    assert.equal(updateArgs, null);
  } finally {
    session.durationMinutes = originalDuration;
  }
});

test('rejeita sessão concluída ou cancelada sem atualizar o banco', async () => {
  const originalStatus = session.status;

  try {
    for (const status of ['COMPLETED', 'CANCELLED']) {
      session.status = status;
      updateArgs = null;

      await assert.rejects(
        () => extendPairSession('session-1', user),
        (error: any) => {
          assert.equal(error.statusCode, 409);
          return true;
        }
      );

      assert.equal(updateArgs, null);
    }
  } finally {
    session.status = originalStatus;
  }
});

test('rejeita prorrogação sem autorização', async () => {
  accessAllowed = false;
  updateArgs = null;

  try {
    await assert.rejects(
      () => extendPairSession('session-1', user),
      (error: any) => {
        assert.equal(error.statusCode, 403);
        return true;
      }
    );

    assert.equal(updateArgs, null);
  } finally {
    accessAllowed = true;
  }
});

test('rejeita conflito de concorrência sem sobrescrever a duração', async () => {
  updateCount = 0;
  updateArgs = null;

  try {
    await assert.rejects(
      () => extendPairSession('session-1', user),
      (error: any) => {
        assert.equal(error.statusCode, 409);
        assert.match(error.message, /modificada por outra operação/);
        return true;
      }
    );

    assert.equal(updateArgs.where.durationMinutes, 30);
    assert.equal(updateArgs.where.sessionTimerVersion, 3);
    assert.equal(updateArgs.where.timerVersion, 7);
    assert.equal(updateArgs.data.durationMinutes, 35);
  } finally {
    updateCount = 1;
  }
});
