import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPairSessionToCache,
  confirmPairSessionCompletion,
  createPairOperations,
  getPairParticipantName,
  mapPairSession,
  mapProjectPairSessions,
  mergePairSession,
  mergePairSessionLoad,
  readPairSessionCache,
} from '../../src/context/pair-session-state';
import type { PairSessionRecord } from '../../src/types';

const active: PairSessionRecord = {
  id: 'session-1',
  projectId: 'project-1',
  driverId: 'driver',
  navigatorId: 'navigator',
  driverName: 'Piloto registrado',
  navigatorName: 'Copiloto registrado',
  taskTitle: 'Pagamento',
  branchName: 'feature/pagamento',
  startedAt: '2026-01-01T12:00:00.000Z',
  durationMinutes: 30,
  status: 'ACTIVE',
  completedAt: null,
  sessionTimerStatus: 'RUNNING',
  sessionElapsedSeconds: 0,
  sessionTimerStartedAt: '2026-01-01T12:00:00.000Z',
  sessionTimerVersion: 2,
  timerStatus: 'RUNNING',
  timerRemainingSeconds: 1500,
  timerEndsAt: '2026-01-01T12:25:00.000Z',
  timerVersion: 4,
  rotationCount: 0,
};
const completed: PairSessionRecord = {
  ...active,
  status: 'COMPLETED',
  completedAt: '2026-01-01T12:05:00.000Z',
  sessionTimerStatus: 'PAUSED',
  sessionTimerStartedAt: null,
  sessionElapsedSeconds: 300,
  sessionTimerVersion: 3,
  timerStatus: 'PAUSED',
  timerEndsAt: null,
  timerRemainingSeconds: 1200,
  timerVersion: 5,
};

function parse(record: unknown) {
  const session = mapPairSession(record, 'history');
  assert.ok(session);
  return session;
}

test('aplica a resposta final confirmada e preserva o contexto sem consultar novamente', async () => {
  const result = await confirmPairSessionCompletion(
    active.projectId, active.id, { success: true, data: { session: completed } },
    async () => assert.fail('Não deve consultar novamente'), () => true, active
  );
  assert.ok(result.session);
  const merged = mergePairSession(parse(active), result.session);
  assert.equal(merged.status, 'COMPLETED');
  assert.equal(merged.completedAt, completed.completedAt);
  assert.equal(merged.sessionElapsedSeconds, 300);
  assert.equal(merged.timerRemainingSeconds, 1200);
  assert.deepEqual([merged.sessionTimerVersion, merged.timerVersion], [3, 5]);
  assert.equal(merged.sessionTimerStatus, 'PAUSED');
  assert.equal(merged.timerStatus, 'PAUSED');
  assert.equal(merged.sessionTimerStartedAt, null);
  assert.equal(merged.timerEndsAt, null);
  assert.equal(merged.driverName, active.driverName);
  assert.equal(merged.navigatorName, active.navigatorName);
  assert.equal(merged.branchName, active.branchName);
  assert.equal(merged.featureName, active.taskTitle);
});

test('mescla versões de relógios independentes sem regredir a rotação ou o tempo efetivo', () => {
  const rotated = parse({
    ...active, timerVersion: 5, rotationCount: 1, driverId: 'navigator', driverName: 'Copiloto registrado',
    navigatorId: 'driver', navigatorName: 'Piloto registrado', timerStatus: 'IDLE', timerEndsAt: null,
  });
  const paused = parse({
    ...active, sessionTimerVersion: 3, sessionTimerStatus: 'PAUSED',
    sessionTimerStartedAt: null, sessionElapsedSeconds: 90,
  });
  for (const merged of [mergePairSession(rotated, paused), mergePairSession(paused, rotated)]) {
    assert.equal(merged.driverId, 'navigator');
    assert.equal(merged.driverName, 'Copiloto registrado');
    assert.equal(merged.rotationCount, 1);
    assert.equal(merged.timerVersion, 5);
    assert.equal(merged.timerStatus, 'IDLE');
    assert.equal(merged.sessionElapsedSeconds, 90);
    assert.equal(merged.sessionTimerStatus, 'PAUSED');
    assert.equal(merged.sessionTimerVersion, 3);
  }
});

test('uma resposta de cronômetro atrasada não modifica o estado terminal', () => {
  const current = parse(completed);
  assert.equal(mergePairSession(current, parse(active)), current);
});

for (const failure of [
  { success: false, message: 'Conexão perdida' },
  { success: false, status: 409, code: 'PAIR_SESSION_VERSION_CONFLICT', message: 'Conflito' },
  { success: false, status: 409, code: 'PAIR_SESSION_ALREADY_COMPLETED', message: 'Já concluída' },
]) {
  test(`reconcilia ${failure.message} com somente uma consulta ao projeto original`, async () => {
    const queries: string[] = [];
    const result = await confirmPairSessionCompletion(
      active.projectId, active.id, failure,
      async (projectId) => {
        queries.push(projectId);
        return { success: true, data: { sessions: [{ ...completed, projectId: 'outro' }, completed] } };
      }, () => true, active
    );
    assert.deepEqual(queries, [active.projectId]);
    assert.deepEqual(result.session, parse(completed));
    assert.equal(result.error, undefined);
  });
}

test('mantém o erro original e sincroniza a sessão ainda ativa após um conflito', async () => {
  const latest = { ...active, sessionTimerVersion: 3 };
  const result = await confirmPairSessionCompletion(
    active.projectId, active.id, { success: false, status: 409, message: 'Conflito original' },
    async () => ({ success: true, data: { sessions: [latest] } }), () => true, active
  );
  assert.equal(result.error, 'Conflito original');
  assert.deepEqual(result.session, parse(latest));
});

test('confirma no servidor quando a resposta da conclusão vem vazia', async () => {
  const result = await confirmPairSessionCompletion(
    active.projectId, active.id, null,
    async () => ({ success: true, data: { sessions: [completed] } }), () => true, active
  );
  assert.deepEqual(result.session, parse(completed));
  assert.equal(result.error, undefined);
});

test('falha de reconciliação preserva o último estado confirmado e informa a incerteza', async () => {
  const result = await confirmPairSessionCompletion(
    active.projectId, active.id, { success: false, message: 'Conexão perdida' },
    async () => ({ success: false, message: 'Consulta falhou' }), () => true, active
  );
  assert.equal(result.session, undefined);
  assert.match(result.error ?? '', /Conexão perdida.*Não foi possível confirmar/);
});

test('uma consulta de reconciliação interrompida não é interpretada como conclusão', async () => {
  const result = await confirmPairSessionCompletion(
    active.projectId, active.id, { success: false, message: 'Resposta perdida' },
    async () => { throw new Error('Consulta interrompida'); }, () => true, active
  );
  assert.equal(result.session, undefined);
  assert.match(result.error ?? '', /Resposta perdida.*Não foi possível confirmar/);
});

test('erro de autorização preserva a mensagem e não dispara reconciliação', async () => {
  const result = await confirmPairSessionCompletion(
    active.projectId, active.id, { success: false, status: 403, message: 'Sem acesso' },
    async () => assert.fail('Não deve consultar novamente'), () => true, active
  );
  assert.deepEqual(result, { error: 'Sem acesso' });
});

test('ignora uma recarga em andamento e respostas recebidas depois da troca de projeto', async () => {
  let current = true;
  const result = await confirmPairSessionCompletion(
    active.projectId, active.id, { success: false, status: 409 },
    async () => {
      current = false;
      return { success: true, data: { sessions: [completed] } };
    }, () => current, active
  );
  assert.deepEqual(result, {});
  assert.deepEqual(await confirmPairSessionCompletion(
    active.projectId, active.id, { success: true, data: { session: completed } },
    async () => assert.fail('Não deve consultar o projeto anterior'), () => current, active
  ), {});
  const original = parse(active);
  assert.equal(mergePairSession(original, parse({ ...completed, projectId: 'outro' })), original);
});

test('nova consulta restaura sessão antiga com data nula e prioriza nomes registrados', () => {
  const { completedAt: _, ...legacy } = completed;
  const restored = parse(legacy);
  assert.equal(restored.completedAt, null);
  assert.equal(restored.status, 'COMPLETED');
  assert.equal(restored.sessionElapsedSeconds, 300);
  assert.equal(getPairParticipantName(restored.status, restored.driverName, 'Nome atual'), active.driverName);
  assert.equal(getPairParticipantName(restored.status, null, 'Nome atual'), 'Nome atual');
  assert.equal(getPairParticipantName(restored.status, restored.driverName), active.driverName);
  assert.equal(getPairParticipantName('ACTIVE', restored.driverName, 'Nome atual'), 'Nome atual');
});

test('rejeita a falta de qualquer campo escalar obrigatório, inclusive referências nulas omitidas', () => {
  for (const key of Object.keys(completed)) {
    const { [key]: _, ...incomplete } = completed as unknown as Record<string, unknown>;
    assert.equal(mapPairSession(incomplete, 'mutation'), null, key);
    if (key !== 'completedAt') assert.equal(mapPairSession(incomplete, 'history'), null, key);
  }
  assert.equal(mapPairSession({ ...completed, driverName: null }, 'history'), null);
  assert.equal(mapPairSession({ ...completed, completedAt: undefined }, 'history'), null);
});

test('rejeita valores fora do domínio Prisma e preserva duração antiga igual a zero', () => {
  for (const [key, value] of Object.entries({
    sessionElapsedSeconds: -1,
    timerRemainingSeconds: 1.25,
    sessionTimerVersion: 2_147_483_648,
    timerVersion: '5',
    rotationCount: Number.NaN,
    durationMinutes: 91,
  })) {
    assert.equal(mapPairSession({ ...completed, [key]: value }, 'mutation'), null, key);
  }
  assert.equal(parse({ ...completed, durationMinutes: 0 }).durationMinutes, 0);
});

test('rejeita datas inválidas e cronômetros incompatíveis com um encerramento datado', () => {
  for (const change of [
    { completedAt: '2026-02-30T12:05:00.000Z' },
    { completedAt: null },
    { sessionTimerStatus: 'RUNNING' },
    { sessionTimerVersion: 0 },
    { sessionTimerStartedAt: active.startedAt },
    { timerStatus: 'RUNNING' },
    { timerEndsAt: active.timerEndsAt },
    { timerVersion: 0 },
    { timerStatus: 'COMPLETED' },
  ]) {
    assert.equal(mapPairSession({ ...completed, ...change }, 'mutation'), null, JSON.stringify(change));
  }
});

test('recupera o encerramento somente da consulta válida após PATCH incompleto', async () => {
  const { sessionElapsedSeconds: _, ...incomplete } = completed;
  const queries: string[] = [];
  const result = await confirmPairSessionCompletion(
    active.projectId, active.id, { success: true, data: { session: incomplete as PairSessionRecord } },
    async (projectId) => {
      queries.push(projectId);
      return { success: true, data: { sessions: [completed] } };
    }, () => true, active
  );
  assert.deepEqual(queries, [active.projectId]);
  assert.deepEqual(result, { session: parse(completed) });
});

test('preserva o último confirmado após PATCH e GET inválidos ou falha na reconciliação', async () => {
  const current = parse(active);
  const invalid = { ...completed, sessionElapsedSeconds: -10 };
  for (const refreshed of [
    { success: true, data: { sessions: [invalid] } },
    { success: true, data: { sessions: [{ ...completed, completedAt: null }] } },
    { success: false },
  ]) {
    let lookups = 0;
    const result = await confirmPairSessionCompletion(
      active.projectId, active.id, { success: true, data: { session: invalid } },
      async () => { lookups++; return refreshed; }, () => true, active
    );
    assert.equal(lookups, 1);
    assert.equal(result.session, undefined);
    assert.match(result.error ?? '', /Não foi possível confirmar/);
    assert.deepEqual(current, parse(active));
  }
});

test('aceita relógios legados da leitura histórica e permite substituição por encerramento válido', () => {
  const { completedAt: _, ...old } = { ...active, status: 'COMPLETED' };
  const legacy = parse(old);
  assert.equal(legacy.completedAt, null);
  assert.equal(legacy.timerStatus, 'RUNNING');
  assert.deepEqual(parse({ ...old, completedAt: null }), legacy);
  assert.equal(mapPairSession(old, 'mutation'), null);

  const final = parse(completed);
  assert.equal(mergePairSession(legacy, final), final);
  assert.equal(mergePairSession(final, legacy), final);
  assert.equal(mergePairSession(final, parse(active)), final);
});

test('carga inicial rejeita terminal incompleto sem perder estado e aceita próxima resposta válida', () => {
  const owner = { userId: 'alice' };
  const current = parse(active);
  const cache = { owner, sessions: [current], revision: 0 };
  const { timerVersion: _, ...incomplete } = completed;
  const invalid = mapProjectPairSessions([incomplete, null], active.projectId);
  assert.deepEqual(invalid, { valid: false, sessions: [] });
  const afterInvalid = mergePairSessionLoad(cache, owner, active.projectId, invalid, 0);
  assert.deepEqual(afterInvalid.sessions, [current]);
  const valid = mapProjectPairSessions([completed], active.projectId);
  const afterValid = mergePairSessionLoad(afterInvalid, owner, active.projectId, valid, 0);
  assert.deepEqual(afterValid.sessions, [parse(completed)]);
});

test('mudança de identidade, logout e retorno ao mesmo usuário começam com cache vazio', () => {
  const alice = { userId: 'alice' };
  const aliceCache = { owner: alice, sessions: [parse(active)], revision: 1 };
  assert.equal(readPairSessionCache(aliceCache, alice), aliceCache);

  for (const owner of [{ userId: 'bob' }, { userId: null }, { userId: 'alice' }]) {
    const next = readPairSessionCache(aliceCache, owner);
    assert.deepEqual(next, { owner, sessions: [], revision: 0 });
    assert.equal(applyPairSessionToCache(next, alice, parse(completed)), next);
    const response = mapProjectPairSessions([completed], active.projectId);
    assert.equal(mergePairSessionLoad(next, alice, active.projectId, response, 0), next);
  }
});

test('usuários distintos no mesmo projeto não mesclam a versão anterior da sessão', () => {
  const alice = { userId: 'alice' };
  const bob = { userId: 'bob' };
  const aliceCache = { owner: alice, sessions: [parse(completed)], revision: 1 };
  const bobCache = readPairSessionCache(aliceCache, bob);
  const response = mapProjectPairSessions([active], active.projectId);
  const loaded = mergePairSessionLoad(bobCache, bob, active.projectId, response, 0);
  assert.deepEqual(loaded.sessions, [parse(active)]);
  assert.equal(applyPairSessionToCache(loaded, alice, parse(completed)), loaded);
});

test('carga inicial compara a revisão atual e conserva mutações concorrentes e outros projetos', () => {
  const owner = { userId: 'alice' };
  const current = parse(active);
  const otherProject = parse({ ...active, projectId: 'project-2' });
  const created = parse({ ...active, id: 'new' });
  const initial = { owner, sessions: [current, otherProject], revision: 0 };
  const requestRevision = initial.revision;
  const response = mapProjectPairSessions([active], active.projectId);
  const completedCache = applyPairSessionToCache(initial, owner, parse(completed));
  const latest = applyPairSessionToCache(completedCache, owner, created);
  const loaded = mergePairSessionLoad(latest, owner, active.projectId, response, requestRevision);
  assert.deepEqual(loaded.sessions, [otherProject, parse(completed), created]);
  const staleProjectData = mapProjectPairSessions([{ ...active, projectId: 'project-2' }], active.projectId);
  assert.equal(staleProjectData.valid, false);
  assert.deepEqual(staleProjectData.sessions, []);
});

test('logout durante GET impede aplicar a conclusão ou iniciar nova consulta', async () => {
  const alice = { projectId: active.projectId, userId: 'alice' };
  let current: typeof alice | null = alice;
  const result = await confirmPairSessionCompletion(
    alice.projectId, active.id, { success: false, status: 409 },
    async () => {
      current = null;
      return { success: true, data: { sessions: [completed] } };
    }, () => current === alice, active
  );
  assert.deepEqual(result, {});
  assert.deepEqual(await confirmPairSessionCompletion(
    alice.projectId, active.id, { success: true, data: { session: completed } },
    async () => assert.fail('Escopo encerrado'), () => current === alice, active
  ), {});
});

test('um PATCH atrasado de outro usuário não confirma nem reconcilia no mesmo projeto', async () => {
  const alice = { identity: { userId: 'alice' }, projectId: active.projectId };
  let current = alice;
  let respond!: (value: { success: true; data: { session: PairSessionRecord } }) => void;
  const response = new Promise<{ success: true; data: { session: PairSessionRecord } }>((resolve) => {
    respond = resolve;
  });
  const pending = response.then((result) => confirmPairSessionCompletion(
    alice.projectId, active.id, result,
    async () => assert.fail('Resposta de outra identidade'), () => current === alice, active
  ));
  current = { identity: { userId: 'bob' }, projectId: alice.projectId };
  respond({ success: true, data: { session: completed } });
  assert.deepEqual(await pending, {});
});

test('operação anterior não publica erro nem libera o bloqueio da operação nova', async () => {
  const operations = createPairOperations();
  const changes: Array<[boolean, unknown]> = [];
  const onChange = (busy: boolean, error: unknown) => changes.push([busy, error]);
  let failOld!: (error: Error) => void;
  let completeNew!: () => void;
  operations.activate();
  const old = operations.run('rotation', () => new Promise((_, reject) => { failOld = reject; }), onChange);

  operations.clear();
  operations.activate();
  const next = operations.run('rotation', () => new Promise((resolve) => { completeNew = resolve; }), onChange);
  failOld(new Error('Projeto anterior'));
  await old;
  assert.equal(operations.has('rotation'), true);
  assert.deepEqual(changes, [[true, null], [true, null]]);

  completeNew();
  await next;
  assert.equal(operations.has('rotation'), false);
  assert.deepEqual(changes, [[true, null], [true, null], [false, null]]);
});

test('conclusão pendente bloqueia duplicata, e sua desmontagem silencia a finalização', async () => {
  const operations = createPairOperations();
  operations.activate();
  const changes: Array<[boolean, unknown]> = [];
  const onChange = (busy: boolean, error: unknown) => changes.push([busy, error]);
  let settle!: () => void;
  const first = operations.run('completion:session-1', () => new Promise((resolve) => { settle = resolve; }), onChange);
  await operations.run('completion:session-1', () => assert.fail('Conclusão duplicada'), onChange);
  assert.equal(operations.has('completion:session-1'), true);
  assert.equal(operations.has('rotation'), false);
  operations.clear();
  settle();
  await first;
  assert.deepEqual(changes, [[true, null]]);
  assert.equal(operations.has('completion:session-1'), false);
});

test('falha no escopo atual publica erro, libera sua ação e mantém outro relógio pendente', async () => {
  const operations = createPairOperations();
  operations.activate();
  let settle!: () => void;
  const rotation = operations.run('rotation', () => new Promise((resolve) => { settle = resolve; }), () => {});
  const error = new Error('Falha no cronômetro efetivo');
  const changes: Array<[boolean, unknown]> = [];
  await operations.run('effective', async () => { throw error; },
    (busy, reason) => changes.push([busy, reason]));
  assert.deepEqual(changes, [[true, null], [false, error]]);
  assert.equal(operations.has('effective'), false);
  assert.equal(operations.has('rotation'), true);
  settle();
  await rotation;
});

for (const [effective, rotation, accepted] of [
  [3, 5, true],
  [4, 7, true],
  [2, 4, false],
  [1, 3, false],
  [3, 4, false],
  [2, 5, false],
  [1, 5, false],
  [3, 2, false],
] as const) {
  test(`com referência (2, 4), versões (${effective}, ${rotation}) ${accepted ? 'confirmam' : 'exigem reconciliação'}`, async () => {
    const candidate = { ...completed, sessionTimerVersion: effective, timerVersion: rotation };
    const lookups: string[] = [];
    const result = await confirmPairSessionCompletion(
      active.projectId, active.id, { success: true, data: { session: candidate } },
      async (projectId) => {
        lookups.push(projectId);
        return { success: true, data: { sessions: [candidate] } };
      }, () => true, active
    );
    assert.deepEqual(lookups, accepted ? [] : [active.projectId]);
    if (accepted) {
      assert.deepEqual(result, { session: parse(candidate) });
    } else {
      assert.equal(result.session, undefined);
      assert.match(result.error ?? '', /Não foi possível confirmar/);
    }
  });
}

test('busca o projeto original uma vez e aceita o GET que corrige as versões do PATCH', async () => {
  const stale = { ...completed, timerVersion: active.timerVersion };
  const authoritative = { ...completed, sessionTimerVersion: 5, timerVersion: 8 };
  const lookups: string[] = [];
  const result = await confirmPairSessionCompletion(
    active.projectId, active.id, { success: true, data: { session: stale } },
    async (projectId) => {
      lookups.push(projectId);
      return { success: true, data: { sessions: [
        { ...authoritative, projectId: 'outro' }, { ...authoritative, id: 'outra-sessão' }, authoritative,
      ] } };
    }, () => true, active
  );
  assert.deepEqual(lookups, [active.projectId]);
  assert.deepEqual(result, { session: parse(authoritative) });
});

test('rejeita versões obsoletas diante de atualizações incorporadas antes e durante o GET', async () => {
  let latest = parse({ ...active, timerVersion: 5 });
  let lookups = 0;
  const result = await confirmPairSessionCompletion(
    active.projectId, active.id, { success: true, data: { session: completed } },
    async () => {
      lookups++;
      latest = parse({ ...active, sessionTimerVersion: 5, timerVersion: 5 });
      return { success: true, data: { sessions: [{ ...completed, sessionTimerVersion: 5, timerVersion: 6 }] } };
    }, () => true, active, () => latest
  );
  assert.equal(lookups, 1);
  assert.equal(result.session, undefined);
  assert.match(result.error ?? '', /Não foi possível confirmar/);
});

test('atualizador funcional conserva relógios mais novos aplicados depois da validação', async () => {
  const owner = { userId: 'alice' };
  const initial = { owner, sessions: [parse(active)], revision: 0 };
  const result = await confirmPairSessionCompletion(
    active.projectId, active.id, { success: true, data: { session: completed } },
    async () => assert.fail('Não deve consultar novamente'), () => true, active, () => initial.sessions[0]
  );
  assert.ok(result.session);

  for (const versions of [{ sessionTimerVersion: 4 }, { timerVersion: 5 }]) {
    const newerClock = parse({ ...active, ...versions });
    const latest = applyPairSessionToCache(initial, owner, newerClock);
    assert.equal(applyPairSessionToCache(latest, owner, result.session), latest);
    assert.equal(latest.sessions[0].status, 'ACTIVE');
  }
});

test('sincroniza GET ativo sem regredir a versão do outro cronômetro', async () => {
  const owner = { userId: 'alice' };
  const latest = parse({ ...active, sessionTimerVersion: 6, sessionElapsedSeconds: 75 });
  const cache = { owner, sessions: [latest], revision: 1 };
  const currentOnServer = { ...active, sessionTimerVersion: 3, timerVersion: 7, timerRemainingSeconds: 720 };
  let lookups = 0;
  const result = await confirmPairSessionCompletion(
    active.projectId, active.id, { success: true, data: { session: completed } },
    async () => {
      lookups++;
      return { success: true, data: { sessions: [currentOnServer] } };
    }, () => true, active, () => latest
  );

  assert.equal(lookups, 1);
  assert.ok(result.error);
  assert.ok(result.session);
  const [updated] = applyPairSessionToCache(cache, owner, result.session).sessions;
  assert.equal(updated.status, 'ACTIVE');
  assert.deepEqual([updated.sessionTimerVersion, updated.timerVersion], [6, 7]);
  assert.deepEqual([updated.sessionElapsedSeconds, updated.timerRemainingSeconds], [75, 720]);
});

test('sem referência anterior, a consulta sincroniza ACTIVE e não confirma COMPLETED', async () => {
  const lookups: string[] = [];
  for (const record of [active, completed]) {
    const result = await confirmPairSessionCompletion(
      active.projectId, active.id, null,
      async (projectId) => {
        lookups.push(projectId);
        return { success: true, data: { sessions: [record] } };
      }, () => true, null
    );
    assert.match(result.error ?? '', /versões anteriores/);
    assert.deepEqual(result.session, record.status === 'ACTIVE' ? parse(active) : undefined);
  }
  assert.deepEqual(lookups, [active.projectId, active.projectId]);
});

test('carga inicial sem referência preserva sessões datadas e legadas e permite o enriquecimento posterior', () => {
  const owner = { userId: 'alice' };
  const { completedAt: _, ...legacy } = { ...completed, durationMinutes: 0, id: 'legacy' };
  const empty = { owner, sessions: [], revision: 0 };
  const first = mapProjectPairSessions([legacy, completed], active.projectId);
  const loaded = mergePairSessionLoad(empty, owner, active.projectId, first, 0);
  assert.deepEqual(loaded.sessions, [parse(legacy), parse(completed)]);
  assert.equal(loaded.sessions[0].durationMinutes, 0);
  assert.equal(loaded.sessions[0].completedAt, null);

  const dated = { ...legacy, completedAt: completed.completedAt };
  const next = mapProjectPairSessions([dated, completed], active.projectId);
  const enriched = mergePairSessionLoad(loaded, owner, active.projectId, next, 0);
  assert.deepEqual(enriched.sessions, [parse(dated), parse(completed)]);
});

test('descarta a reconciliação de versão se a identidade ou o projeto mudar durante a consulta', async () => {
  const original = { projectId: active.projectId, owner: 'alice' };
  for (const next of [{ ...original, owner: 'bob' }, { ...original, projectId: 'outro' }]) {
    let current = original;
    let lookups = 0;
    const result = await confirmPairSessionCompletion(
      active.projectId, active.id, { success: true, data: { session: { ...completed, timerVersion: 4 } } },
      async () => {
        lookups++;
        current = next;
        return { success: true, data: { sessions: [completed] } };
      }, () => current === original, active
    );
    assert.equal(lookups, 1);
    assert.deepEqual(result, {});
  }
});
