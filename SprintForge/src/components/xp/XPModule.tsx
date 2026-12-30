import React, { useState, useEffect, useMemo, useLayoutEffect } from 'react';
import { useProject } from '../../context/ProjectContext';
import { createPairOperations, getPairParticipantName, type PairOperationKey } from '../../context/pair-session-state';
import type { PairSession } from '../../types';
import { ProjectMethodologyBar } from '../shared/ProjectMethodologyBar';
import { MethodologyGuideModal } from '../shared/MethodologyGuideModal';
import { ProjectProgressTab } from '../shared/ProjectProgressTab';
import { getTddCycleGuidance } from './tdd-cycle-assistant';
import { TabExplainer } from '../shared/TabExplainer';
import {
  Code2, Users, CheckCircle2, XCircle, Play, RotateCw, GitBranch, ShieldCheck,
  Zap, Plus, Clock, Sparkles, Terminal, Activity, Layers, FileCode, ListChecks,
  HelpCircle, BarChart2,
} from 'lucide-react';

type PairOperationChannel = 'rotation' | 'effective' | 'completion' | 'extension';

const emptyPairOperationView = {
  pending: new Set<PairOperationKey>(),
  errors: { rotation: null, effective: null, completion: null, extension: null } as Record<PairOperationChannel, string | null>,
};

interface XPModuleProps {
  onOpenTaskModal?: () => void;
  onToggleChat?: () => void;
}

export const XPModule: React.FC<XPModuleProps> = ({ onOpenTaskModal, onToggleChat }) => {
  const {
    activeProjectId, teamMembers, pairSessions, addPairSession, completePairSession, updatePairTimer,
    updateSessionTimer, extendPairSession, pairScope,
    tddTests, tddLoadError, addTddTest, toggleTddStatus, runTddTest, ciBuilds,
  } = useProject();

  const [tddBusy, setTddBusy] = useState(false);
  const [tddError, setTddError] = useState<string | null>(null);
  const [runningTddId, setRunningTddId] = useState<string | null>(null);
  const [historyFilter, setHistoryFilter] = useState<'ALL' | 'COMPLETED' | 'CANCELLED'>('ALL');

  const handleAdvanceTdd = async (id: string) => {
    if (tddBusy || runningTddId !== null) return;

    setTddBusy(true);
    setTddError(null);

    try {
      await toggleTddStatus(id);
    } catch (error: any) {
      setTddError(error?.message || 'Falha ao atualizar o ciclo TDD.');
    } finally {
      setTddBusy(false);
    }
  };

  const handleRunTdd = async (id: string) => {
    if (tddBusy || runningTddId !== null) return;

    setRunningTddId(id);
    setTddError(null);

    try {
      await runTddTest(id);
    } catch (error: any) {
      setTddError(error?.message || 'Falha ao executar o teste TDD.');
    } finally {
      setRunningTddId(null);
    }
  };

  const [activeTab, setActiveTab] = useState<'PAIR' | 'TDD' | 'CI' | 'PRACTICES' | 'PROGRESS'>('PAIR');
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [driverId, setDriverId] = useState(teamMembers[0]?.id || '');
  const [navigatorId, setNavigatorId] = useState(teamMembers[1]?.id || '');
  const [pairFeature, setPairFeature] = useState('');
  const [pairDurationMinutes, setPairDurationMinutes] = useState(30);
  const [pairCreating, setPairCreating] = useState(false);
  const [pairCreationError, setPairCreationError] = useState<string | null>(null);
  const [showPairForm, setShowPairForm] = useState(false);
  const [rotationTick, setRotationTick] = useState<{
    scope: typeof pairScope; sessionId: string; endsAt: string; seconds: number;
  } | null>(null);
  const [selectedPairSessionId, setSelectedPairSessionId] = useState<string | null>(null);
  const pairOperations = useMemo(createPairOperations, [pairScope]);
  const [pairOperationView, setPairOperationView] = useState({
    owner: pairOperations, ...emptyPairOperationView,
  });
  const { pending, errors } = pairOperationView.owner === pairOperations
    ? pairOperationView : emptyPairOperationView;
  const timerBusy = pending.has('rotation');
  const sessionTimerBusy = pending.has('effective');
  const timerError = errors.rotation;
  const sessionTimerError = errors.effective;
  const pairCompletionError = errors.completion;
  const pairExtensionError = errors.extension;

  useLayoutEffect(() => {
    pairOperations.activate();
    return () => pairOperations.clear();
  }, [pairOperations]);

  const executePairOperation = (
    key: PairOperationKey,
    channel: PairOperationChannel,
    execute: () => Promise<void>,
    fallback: string
  ) => pairOperations.run(key, execute, (busy, error) => {
    setPairOperationView((previous) => {
      const view = previous.owner === pairOperations ? previous : emptyPairOperationView;
      const nextPending = new Set(view.pending);
      if (busy) nextPending.add(key);
      else nextPending.delete(key);

      const message = error instanceof Error ? error.message : fallback;
      return {
        owner: pairOperations,
        pending: nextPending,
        errors: busy || error !== null
          ? { ...view.errors, [channel]: busy ? null : message } : view.errors,
      };
    });
  });

  const selectedPairSession = pairSessions.find(
    (session) =>
      session.id === selectedPairSessionId &&
      session.projectId === activeProjectId &&
      session.status === 'ACTIVE'
  ) ?? null;
  const selectedPairCompleting = Boolean(
    selectedPairSession && pending.has(`completion:${selectedPairSession.id}`)
  );

  useEffect(() => {
    setSelectedPairSessionId(null);
  }, [pairScope]);

  useEffect(() => {
    const activeSessions = pairSessions.filter(
      (session) =>
        session.projectId === activeProjectId &&
        session.status === 'ACTIVE'
    );

    if (
      selectedPairSessionId &&
      activeSessions.some((session) => session.id === selectedPairSessionId)
    ) {
      return;
    }

    setSelectedPairSessionId(
      activeSessions.length === 1 ? activeSessions[0].id : null
    );
  }, [activeProjectId, pairSessions, selectedPairSessionId]);


  const rotationSessionId = selectedPairSession?.id;
  const rotationEndsAt = selectedPairSession?.timerStatus === 'RUNNING' ? selectedPairSession.timerEndsAt : null;
  const timerSeconds = rotationTick?.scope === pairScope &&
    rotationTick.sessionId === rotationSessionId && rotationTick.endsAt === rotationEndsAt
    ? rotationTick.seconds : selectedPairSession?.timerRemainingSeconds ?? 25 * 60;

  useEffect(() => {
    if (!rotationSessionId || !rotationEndsAt) return;

    const endsAt = new Date(rotationEndsAt).getTime();
    const updateRemainingTime = () => {
      setRotationTick({
        scope: pairScope,
        sessionId: rotationSessionId,
        endsAt: rotationEndsAt,
        seconds: Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)),
      });
    };

    updateRemainingTime();
    const interval = setInterval(updateRemainingTime, 1000);
    return () => clearInterval(interval);
  }, [pairScope, rotationSessionId, rotationEndsAt]);

  useEffect(() => {
    const interval = setInterval(() => {
      setSessionClockNow(Date.now());
    }, 1000);

    return () => clearInterval(interval);
  }, []);

  const getSessionElapsedSeconds = (session: PairSession) => {
    const accumulated = Math.max(0, session.sessionElapsedSeconds ?? 0);

    if (
      session.status !== 'ACTIVE' ||
      session.sessionTimerStatus !== 'RUNNING' ||
      !session.sessionTimerStartedAt
    ) {
      return accumulated;
    }

    const startedAt = new Date(session.sessionTimerStartedAt).getTime();

    if (!Number.isFinite(startedAt)) {
      return accumulated;
    }

    return accumulated + Math.max(
      0,
      Math.floor((sessionClockNow - startedAt) / 1000)
    );
  };

  const formatTimer = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const formatSessionDate = (value: string | null | undefined) => {
    if (!value) return 'Não informada';

    const date = new Date(value);

    if (!Number.isFinite(date.getTime())) {
      return 'Data indisponível';
    }

    return date.toLocaleString('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  };

  const [newTestFeature, setNewTestFeature] = useState('');
  const [newTestName, setNewTestName] = useState('');
  const [newTestCode, setNewTestCode] = useState('');
  const [newTestPairSessionId, setNewTestPairSessionId] = useState('');
  const [showTddForm, setShowTddForm] = useState(false);

  useEffect(() => {
    setNewTestPairSessionId('');
  }, [activeProjectId]);

  const handleTimerAction = async (
    action: 'start' | 'pause' | 'resume' | 'reset' | 'rotate'
  ) => {
    if (!selectedPairSession) return;
    const { id } = selectedPairSession;
    if (pairOperations.has('rotation') || pairOperations.has(`completion:${id}`)) return;

    if (action === 'rotate') {
      const confirmed = window.confirm(
        'O ciclo terminou. Confirmar a troca entre Piloto e Copiloto?'
      );
      if (!confirmed) return;
    }

    await executePairOperation(
      'rotation', 'rotation', () => updatePairTimer(id, action), 'Não foi possível atualizar o temporizador.'
    );
  };

  const [sessionClockNow, setSessionClockNow] = useState(() => Date.now());

  const handleSessionTimerAction = async (
    action: 'pause' | 'resume'
  ) => {
    if (!selectedPairSession) return;
    const { id } = selectedPairSession;
    if (pairOperations.has(`completion:${id}`)) return;

    await executePairOperation(
      'effective', 'effective', () => updateSessionTimer(id, action),
      'Não foi possível atualizar o cronômetro da sessão.'
    );
  };

  const handleCompletePairSession = async (sessionId: string) => {
    if (pairOperations.has(`extension:${sessionId}`)) return;

    await executePairOperation(
      `completion:${sessionId}`, 'completion', () => completePairSession(sessionId),
      'Não foi possível concluir a sessão.'
    );
  };

  const handleExtendPairSession = async (sessionId: string) => {
    if (pairOperations.has(`completion:${sessionId}`)) return;

    await executePairOperation(
      `extension:${sessionId}`, 'extension', () => extendPairSession(sessionId),
      'Não foi possível prorrogar a sessão.'
    );
  };

  const handleStartPair = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pairCreating || !pairFeature.trim()) return;

    setPairCreating(true);
    setPairCreationError(null);

    try {
      await addPairSession(driverId, navigatorId, pairFeature, pairDurationMinutes);
      setPairFeature('');
      setShowPairForm(false);
    } catch (error) {
      setPairCreationError(
        error instanceof Error
          ? error.message
          : 'Não foi possível criar a sessão de pareamento.'
      );
    } finally {
      setPairCreating(false);
    }
  };

  const handleCreateTddTest = async (e: React.FormEvent) => {
    e.preventDefault();

    if (tddBusy || runningTddId !== null || !newTestName.trim() || !newTestFeature.trim()) return;

    setTddBusy(true);
    setTddError(null);

    try {
      const activePairSession = pairSessions.find(
        session =>
          session.id === newTestPairSessionId &&
          session.projectId === activeProjectId &&
          session.status === 'ACTIVE'
      );

      if (newTestPairSessionId && !activePairSession) {
        throw new Error('A sessão Pair selecionada não está mais ativa.');
      }

      await addTddTest(
        newTestFeature,
        newTestName,
        newTestCode,
        activePairSession?.id
      );

      setNewTestFeature('');
      setNewTestName('');
      setNewTestCode('');
      setNewTestPairSessionId('');
      setShowTddForm(false);
    } catch (error: any) {
      setTddError(error?.message || 'Falha ao criar teste TDD.');
    } finally {
      setTddBusy(false);
    }
  };

  const xpPractices = [
    { name: 'Pair Programming', desc: 'Duas pessoas desenvolvedoras compartilhando uma única estação de trabalho.', icon: Users, status: 'Ativo' },
    { name: 'Test-Driven Development (TDD)', desc: 'Escrever o teste com falha antes da implementação do código funcional.', icon: ListChecks, status: 'Ativo' },
    { name: 'Continuous Integration (CI)', desc: 'Integração e compilação do código várias vezes ao dia no repositório principal.', icon: GitBranch, status: 'Ativo' },
    { name: 'Refactoring Contínuo', desc: 'Melhoria constante do design do código sem alterar seu comportamento externo.', icon: RotateCw, status: 'Ativo' },
    { name: 'Design Simples', desc: 'Escrever apenas o código estritamente necessário para atender aos testes atuais.', icon: Layers, status: 'Ativo' },
    { name: 'Pequenas Releases', desc: 'Colocar o sistema em produção rapidamente em ciclos frequentes.', icon: Zap, status: 'Ativo' },
    { name: 'Cliente Presente (On-site Customer)', desc: 'Disponibilidade contínua do cliente para tirar dúvidas de negócio.', icon: ShieldCheck, status: 'Ativo' },
    { name: 'Propriedade Coletiva de Código', desc: 'Qualquer pessoa do time pode alterar qualquer linha do sistema a qualquer momento.', icon: FileCode, status: 'Ativo' },
    { name: 'Ritmo Sustentável', desc: 'Trabalho contínuo sem horas extras excessivas para manter alta energia e foco.', icon: Activity, status: 'Ativo' },
    { name: 'Padrões de Código', desc: 'Estilo de codificação padronizado para leitura fluida por todo o time.', icon: Terminal, status: 'Ativo' },
    { name: 'Metáfora do Sistema', desc: 'História simples que descreve o funcionamento arquitetural do produto.', icon: Sparkles, status: 'Ativo' },
    { name: 'Jogo do Planejamento', desc: 'Definição rápida de prioridades entre o time técnico e o cliente.', icon: Code2, status: 'Ativo' },
  ];

  const totalTests = tddTests.length;
  const greenTests = tddTests.filter((t) => t.status === 'GREEN' || t.status === 'REFACTORED').length;
  const executedTests = tddTests.filter((t) =>
    ['PASS', 'FAIL', 'ERROR', 'TIMEOUT'].includes(t.executionStatus)
  );
  const passedTests = executedTests.filter((t) => t.executionStatus === 'PASS').length;
  const tddPassPercentage = executedTests.length > 0
    ? Math.round((passedTests / executedTests.length) * 100)
    : 0;
  const activePairs = pairSessions.filter((p) => p.status === 'ACTIVE').length;
  const projectPairSessions = useMemo(
    () => pairSessions.filter((session) => session.projectId === activeProjectId),
    [pairSessions, activeProjectId]
  );
  const activePairSessions = projectPairSessions.filter(
    (session) => session.status === 'ACTIVE'
  );
  const historicalPairSessions = projectPairSessions.filter(
    (session) => session.status !== 'ACTIVE'
  );
  const visibleHistoricalSessions = historicalPairSessions.filter(
    (session) => historyFilter === 'ALL' || session.status === historyFilter
  );

  const tabs = [
    { id: 'PAIR', label: 'Pair Programming', icon: Users, detail: 'Tracker' },
    { id: 'TDD', label: `TDD (${greenTests}/${totalTests})`, icon: ListChecks, detail: 'Checklist' },
    { id: 'CI', label: 'Integração Contínua', icon: GitBranch, detail: 'CI' },
    { id: 'PRACTICES', label: '12 Práticas XP', icon: Sparkles, detail: 'Guia' },
    { id: 'PROGRESS', label: 'Progresso & Métricas', icon: BarChart2, detail: 'Análise' },
  ] as const;

  const card = 'rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm';
  const field = 'w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 outline-none transition-colors focus:border-blue-500 focus:ring-2 focus:ring-blue-500/10';
  const primaryButton = 'inline-flex items-center justify-center gap-2 rounded-xl bg-[#2563EB] px-4 py-2.5 text-xs font-bold text-white shadow-sm transition-colors hover:bg-blue-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
  const secondaryButton = 'inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50';

  return (
    <div className="space-y-6 text-slate-800">
      <ProjectMethodologyBar currentModule="XP" onOpenTaskModal={onOpenTaskModal} onToggleChat={onToggleChat} />

      {/* XP overview */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
        <div className="flex flex-col gap-6 xl:flex-row xl:items-center xl:justify-between">
          <div className="max-w-2xl space-y-3">
            <span className="inline-flex items-center gap-2 rounded-full border border-blue-100 bg-blue-50 px-3 py-1 text-xs font-semibold text-[#2563EB]">
              <Code2 className="h-3.5 w-3.5" /> Extreme Programming · XP Engine
            </span>
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">Engenharia Ágil & Feedbacks Ultra-Rápidos</h2>
              <button onClick={() => setIsGuideOpen(true)} className={secondaryButton} title="Saber mais sobre Extreme Programming">
                <HelpCircle className="h-4 w-4 text-[#2563EB]" /> Guia XP
              </button>
            </div>
            <p className="text-sm leading-relaxed text-slate-500">Práticas extremas de desenvolvimento focado em qualidade do código, testes automatizados TDD e pareamento em tempo real.</p>
          </div>
          <div className="grid grid-cols-3 gap-2 sm:gap-3 xl:min-w-[360px]">
            <div className="rounded-xl border border-blue-100 bg-blue-50/70 p-3 text-center sm:p-4">
              <div className="text-2xl font-extrabold tabular-nums text-[#2563EB]">{activePairs}</div>
              <div className="mt-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">Pares ativos</div>
            </div>
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/70 p-3 text-center sm:p-4">
              <div className="text-2xl font-extrabold tabular-nums text-emerald-700">{tddPassPercentage}%</div>
              <div className="mt-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">TDD aprovado (executados)</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-center sm:p-4">
              <div className="text-2xl font-extrabold text-slate-800">12/12</div>
              <div className="mt-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">Práticas XP</div>
            </div>
          </div>
        </div>
      </section>

      {/* Module navigation */}
      <nav className="flex gap-2 overflow-x-auto border-b border-slate-200 pb-3" aria-label="Seções XP">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              aria-current={selected ? 'page' : undefined}
              className={`flex shrink-0 items-center gap-2 rounded-xl border px-4 py-3 text-xs font-bold transition-colors ${selected ? 'border-blue-200 bg-blue-50 text-[#2563EB]' : 'border-transparent bg-white text-slate-500 hover:border-slate-200 hover:bg-slate-50 hover:text-slate-800'}`}
            >
              <Icon className="h-4 w-4" /> {tab.label}
            </button>
          );
        })}
      </nav>

      {activeTab === 'PAIR' && (
        <div className="space-y-6">
          <TabExplainer
            title="Pair Programming Tracker (Piloto / Copiloto)"
            badge="Engenharia de Pares"
            methodology="XP"
            summary="Dois desenvolvedores trabalham simultaneamente no mesmo código. O Piloto (Driver) foca na digitação tática e sintaxe, enquanto o Copiloto (Navigator) avalia a estratégia arquitetural, cobertura de testes e possíveis casos de borda."
            howItWorks={[
              'Inicie uma nova dupla selecionando o Piloto e o Copiloto nos membros do time.',
              'O cronômetro Pomodoro de 25 minutos inicia a contagem da sessão.',
              'Ao término do ciclo, os desenvolvedores invertem os papéis (quem digitava agora orienta).',
              'Finalize a sessão de pareamento para registrar a atividade no histórico do projeto.',
            ]}
            tips={[
              'Troque os pares com frequência para que todo o time conheça todas as partes do sistema (Propriedade Coletiva).',
              'O Copiloto não deve ser passivo: faça perguntas, aponte melhorias e elabore casos de teste futuros.',
            ]}
          />
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <section className={`${card} flex flex-col justify-between gap-5`}>
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-700"><Clock className="h-4 w-4 text-[#2563EB]" /> Temporizador</h3>
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-semibold text-slate-500">25 min · Pomodoro XP</span>
                </div>
                <div className="rounded-xl border border-blue-100 bg-blue-50/70 py-6 text-center font-mono text-4xl font-extrabold tabular-nums tracking-wider text-[#2563EB] sm:text-5xl" role="timer">
                  {formatTimer(timerSeconds)}
                </div>
                <p className="text-center text-xs text-slate-500">Rotação entre Piloto e Copiloto</p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!selectedPairSession || timerBusy || selectedPairCompleting}
                  onClick={() => {
                    if (!selectedPairSession) return;
                    const action =
                      selectedPairSession.timerStatus === 'RUNNING'
                        ? timerSeconds === 0 ? 'rotate' : 'pause'
                        : selectedPairSession.timerStatus === 'PAUSED'
                          ? 'resume'
                          : 'start';
                    void handleTimerAction(action);
                  }}
                  className={`flex-1 ${
                    selectedPairSession?.timerStatus === 'RUNNING' && timerSeconds > 0
                      ? 'inline-flex items-center justify-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs font-bold text-amber-800 hover:bg-amber-100'
                      : primaryButton
                  } disabled:cursor-not-allowed disabled:opacity-50`}
                >
                  <Play className="h-3.5 w-3.5" />
                  {timerBusy
                    ? 'Processando...'
                    : !selectedPairSession
                      ? 'Selecione uma dupla'
                      : selectedPairSession.timerStatus === 'RUNNING'
                        ? timerSeconds === 0
                          ? 'Confirmar Rotação'
                          : 'Pausar'
                        : selectedPairSession.timerStatus === 'PAUSED'
                          ? 'Retomar'
                          : 'Iniciar'}
                </button>
                <button
                  type="button"
                  disabled={!selectedPairSession || timerBusy || selectedPairCompleting}
                  onClick={() => void handleTimerAction('reset')}
                  className={`${secondaryButton} disabled:cursor-not-allowed disabled:opacity-50`}
                >
                  Reiniciar
                </button>
              </div>
            </section>

            <section className={`${card} space-y-5 lg:col-span-2`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">Nova Sessão de Pareamento</h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-500">Selecione o Piloto (escrevendo código) e o Copiloto (revisando e arquitetando).</p>
                </div>
                <button onClick={() => setShowPairForm(!showPairForm)} className={secondaryButton}>
                  <Plus className="h-4 w-4 text-[#2563EB]" /> {showPairForm ? 'Cancelar' : 'Nova Dupla'}
                </button>
              </div>
              {showPairForm ? (
                <form onSubmit={handleStartPair} className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1.5 block text-xs font-semibold text-slate-700">Piloto (Driver - No Teclado)</label>
                      <select value={driverId} onChange={(e) => setDriverId(e.target.value)} className={field}>
                        {teamMembers.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.role})</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs font-semibold text-slate-700">Copiloto (Navigator - Visão Macro)</label>
                      <select value={navigatorId} onChange={(e) => setNavigatorId(e.target.value)} className={field}>
                        {teamMembers.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.role})</option>)}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-slate-700">Funcionalidade / Módulo em Pareamento</label>
                    <input type="text" placeholder="Ex: Handler de Pagamento Pix / Refatoração de Repositório" value={pairFeature} onChange={(e) => setPairFeature(e.target.value)} className={field} />
                  </div>
                  <div>
                    <label htmlFor="xp-pair-duration" className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Duração planejada da sessão
                    </label>
                    <select
                      id="xp-pair-duration"
                      value={pairDurationMinutes}
                      onChange={(e) => setPairDurationMinutes(Number(e.target.value))}
                      className={field}
                    >
                      {Array.from({ length: 17 }, (_, index) => 10 + index * 5).map((minutes) => (
                        <option key={minutes} value={minutes}>{minutes} minutos</option>
                      ))}
                    </select>
                    <p className="mt-1.5 text-xs text-slate-500">
                      O ciclo de rotação entre Driver e Navigator continua independente, com 25 minutos.
                    </p>
                  </div>
                  {pairCreationError && (
                    <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                      {pairCreationError}
                    </div>
                  )}
                  <div className="flex justify-end">
                    <button type="submit" disabled={pairCreating} className={primaryButton}>
                      {pairCreating ? 'Criando sessão...' : 'Iniciar Sessão de Pareamento'}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="flex flex-col items-start justify-between gap-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-5 sm:flex-row sm:items-center">
                  <p className="max-w-lg text-xs leading-relaxed text-slate-500">Prática de Pair Programming ativa no time. Clique acima para registrar uma nova dupla em tempo real.</p>
                  <button onClick={() => setShowPairForm(true)} className={secondaryButton}>Registrar Agora</button>
                </div>
              )}
            </section>
          </div>

          <section className={`${card} space-y-5`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="flex items-center gap-2 text-base font-bold text-slate-900"><Users className="h-5 w-5 text-[#2563EB]" /> Sessões Ativas de Pareamento</h3>
              <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">{activePairSessions.length} ativas</span>
            </div>
            {activePairSessions.length === 0 ? (
              <div className="space-y-3 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 p-8 text-center">
                <Users className="mx-auto h-8 w-8 text-blue-400" />
                <h4 className="text-sm font-bold text-slate-800">Nenhuma Sessão Ativa</h4>
                <p className="mx-auto max-w-sm text-xs leading-relaxed text-slate-500">Não há sessões de Pair Programming em andamento neste projeto. Você pode iniciar uma nova dupla acima ou consultar o histórico abaixo.</p>
                <button onClick={() => setShowPairForm(true)} className={primaryButton}>Iniciar Primeira Dupla</button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {activePairSessions.map((session) => {
                  const driver = teamMembers.find((m) => m.id === session.driverId);
                  const navigator = teamMembers.find((m) => m.id === session.navigatorId);
                  return (
                    <article key={session.id} className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-blue-200">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <h4 className="text-sm font-bold text-slate-900">{session.featureName}</h4>
                        <span
                          className={`rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${
                            session.status === 'ACTIVE'
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : session.status === 'CANCELLED'
                                ? 'border-rose-200 bg-rose-50 text-rose-700'
                                : 'border-slate-200 bg-slate-100 text-slate-600'
                          }`}
                        >
                          {session.status === 'ACTIVE'
                            ? 'Em Andamento'
                            : session.status === 'CANCELLED'
                              ? 'Cancelada'
                              : 'Concluída'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50 p-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <img src={driver?.avatar} alt="" className="h-9 w-9 rounded-full border border-blue-200 object-cover" />
                          <div className="min-w-0"><div className="truncate text-xs font-semibold text-slate-800">{getPairParticipantName(session.status, session.driverName, driver?.name)}</div><div className="text-[10px] font-bold uppercase text-[#2563EB]">Piloto (Driver)</div></div>
                        </div>
                        <span className="text-lg font-bold text-slate-400">⇄</span>
                        <div className="flex min-w-0 items-center gap-2 text-right">
                          <div className="min-w-0"><div className="truncate text-xs font-semibold text-slate-800">{getPairParticipantName(session.status, session.navigatorName, navigator?.name)}</div><div className="text-[10px] font-bold uppercase text-violet-700">Copiloto (Navigator)</div></div>
                          <img src={navigator?.avatar} alt="" className="h-9 w-9 rounded-full border border-violet-200 object-cover" />
                        </div>
                      </div>
                      <div className="rounded-xl border border-blue-100 bg-blue-50/50 p-3">
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <p className="text-[10px] font-semibold uppercase text-slate-500">
                              Duração planejada
                            </p>
                            <p className="mt-1 text-lg font-bold text-slate-800">
                              {session.durationMinutes} min
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] font-semibold uppercase text-slate-500">
                              Tempo efetivo
                            </p>
                            <p className="mt-1 font-mono text-lg font-bold text-blue-700">
                              {formatTimer(getSessionElapsedSeconds(session))}
                            </p>
                          </div>
                        </div>
                        <p className="mt-2 text-xs font-medium text-slate-600">
                          {session.status === 'COMPLETED'
                            ? 'Sessão concluída'
                            : session.sessionTimerStatus === 'PAUSED'
                              ? 'Cronômetro pausado'
                              : 'Cronômetro em execução'}
                        </p>
                        {session.status === 'ACTIVE' &&
                          selectedPairSession?.id === session.id && (
                            <div className="mt-3">
                              <button
                                type="button"
                                onClick={() => void handleSessionTimerAction(
                                  session.sessionTimerStatus === 'RUNNING'
                                    ? 'pause'
                                    : 'resume'
                                )}
                                disabled={sessionTimerBusy || pending.has(`completion:${session.id}`)}
                                className="rounded-lg border border-blue-200 bg-white px-3 py-2 text-xs font-bold text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {sessionTimerBusy
                                  ? 'Atualizando...'
                                  : session.sessionTimerStatus === 'RUNNING'
                                    ? 'Pausar sessão'
                                    : 'Retomar sessão'}
                              </button>
                            </div>
                          )}
                      </div>
                      {session.status === 'ACTIVE' && (
                        <div className="flex flex-wrap justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedPairSessionId(session.id)}
                            aria-pressed={selectedPairSessionId === session.id}
                            className={`rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${
                              selectedPairSessionId === session.id
                                ? 'border-blue-300 bg-blue-100 text-blue-800'
                                : 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                            }`}
                          >
                            {selectedPairSessionId === session.id
                              ? 'Dupla Selecionada'
                              : 'Selecionar para Timer'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleExtendPairSession(session.id)}
                            disabled={
                              session.durationMinutes >= 90 ||
                              pending.has(`extension:${session.id}`) ||
                              pending.has(`completion:${session.id}`)
                            }
                            className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-bold text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
                            title={session.durationMinutes >= 90
                              ? 'A sessão já atingiu o limite de 90 minutos.'
                              : 'Adicionar 5 minutos à duração planejada.'}
                          >
                            {pending.has(`extension:${session.id}`)
                              ? 'Prorrogando...'
                              : 'Prorrogar +5 min'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCompletePairSession(session.id)}
                            disabled={
                              pending.has(`completion:${session.id}`) ||
                              pending.has(`extension:${session.id}`)
                            }
                            className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-700 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {pending.has(`completion:${session.id}`)
                              ? 'Concluindo...'
                              : 'Concluir Sessão'}
                          </button>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
          <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Histórico de sessões</h3>
                <p className="text-sm text-slate-500">
                  {historicalPairSessions.length} sessões encerradas neste projeto
                </p>
              </div>
              <select
                value={historyFilter}
                onChange={(event) => setHistoryFilter(
                  event.target.value as 'ALL' | 'COMPLETED' | 'CANCELLED'
                )}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                aria-label="Filtrar histórico de sessões"
              >
                <option value="ALL">Todas</option>
                <option value="COMPLETED">Concluídas</option>
                <option value="CANCELLED">Canceladas</option>
              </select>
            </div>

            {historicalPairSessions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center">
                <p className="font-semibold text-slate-700">Nenhuma sessão no histórico</p>
                <p className="mt-1 text-sm text-slate-500">
                  Sessões concluídas ou canceladas aparecerão aqui.
                </p>
              </div>
            ) : visibleHistoricalSessions.length === 0 ? (
              <p className="rounded-xl bg-slate-50 p-5 text-center text-sm text-slate-500">
                Nenhuma sessão corresponde ao filtro selecionado.
              </p>
            ) : (
              <div className="space-y-4">
                {visibleHistoricalSessions.map((session) => {
                  const driver = teamMembers.find((member) => member.id === session.driverId);
                  const navigator = teamMembers.find((member) => member.id === session.navigatorId);
                  const sessionTests = tddTests.filter(
                    (test) =>
                      test.projectId === activeProjectId &&
                      test.pairSessionId === session.id
                  );
                  const countStatus = (status: string) =>
                    sessionTests.filter((test) => test.executionStatus === status).length;

                  return (
                    <article
                      key={session.id}
                      className="space-y-4 rounded-xl border border-slate-200 p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h4 className="font-bold text-slate-900">{session.featureName}</h4>
                          <p className="mt-1 text-xs text-slate-500">
                            {session.status === 'COMPLETED' ? 'Concluída' : 'Cancelada'}
                          </p>
                        </div>
                        <span className={`rounded-full px-3 py-1 text-xs font-bold ${
                          session.status === 'COMPLETED'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-slate-100 text-slate-600'
                        }`}>
                          {session.status === 'COMPLETED' ? 'Concluída' : 'Cancelada'}
                        </span>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="rounded-lg bg-blue-50/70 p-3">
                          <p className="text-xs font-semibold uppercase text-blue-700">Driver</p>
                          <p className="mt-1 text-sm font-medium text-slate-800">
                            {getPairParticipantName(session.status, session.driverName, driver?.name)}
                          </p>
                        </div>
                        <div className="rounded-lg bg-violet-50/70 p-3">
                          <p className="text-xs font-semibold uppercase text-violet-700">Navigator</p>
                          <p className="mt-1 text-sm font-medium text-slate-800">
                            {getPairParticipantName(session.status, session.navigatorName, navigator?.name)}
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                        <div>
                          <p className="text-xs text-slate-500">Início</p>
                          <p className="mt-1 text-sm font-medium text-slate-800">
                            {formatSessionDate(session.startedAt)}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-slate-500">Encerramento</p>
                          <p className="mt-1 text-sm font-medium text-slate-800">
                            {formatSessionDate(session.completedAt)}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-slate-500">Duração planejada</p>
                          <p className="mt-1 text-sm font-medium text-slate-800">
                            {session.durationMinutes} min
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-slate-500">Tempo efetivo</p>
                          <p className="mt-1 text-sm font-medium text-slate-800">
                            {formatTimer(getSessionElapsedSeconds(session))}
                          </p>
                        </div>
                      </div>

                      <div className="space-y-3 rounded-lg bg-slate-50 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-sm font-bold text-slate-800">Resumo TDD</p>
                          <span className="text-xs text-slate-500">
                            {sessionTests.length} testes vinculados
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                          {([
                            ['PASS', 'Aprovados', 'text-emerald-700'],
                            ['FAIL', 'Falhas', 'text-red-700'],
                            ['ERROR', 'Erros', 'text-orange-700'],
                            ['TIMEOUT', 'Timeout', 'text-amber-700'],
                            ['NOT_RUN', 'Não executados', 'text-slate-600'],
                            ['RUNNING', 'Em execução', 'text-blue-700'],
                          ] as const).map(([status, label, color]) => (
                            <div key={status} className="rounded-lg bg-white p-2">
                              <p className={`text-lg font-bold ${color}`}>
                                {countStatus(status)}
                              </p>
                              <p className="text-xs text-slate-500">{label}</p>
                            </div>
                          ))}
                        </div>
                      </div>

                      <details className="rounded-lg border border-slate-200">
                        <summary className="cursor-pointer px-3 py-3 text-sm font-semibold text-slate-700">
                          Consultar resultados individuais ({sessionTests.length})
                        </summary>
                        <div className="space-y-3 border-t border-slate-200 p-3">
                          {sessionTests.length === 0 ? (
                            <p className="text-sm text-slate-500">
                              Nenhum teste TDD vinculado a esta sessão.
                            </p>
                          ) : sessionTests.map((test) => (
                            <div key={test.id} className="rounded-lg bg-slate-50 p-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-sm font-semibold text-slate-800">
                                  {test.testName}
                                </p>
                                <span className="text-xs font-bold text-slate-600">
                                  {test.executionStatus}
                                </span>
                              </div>
                              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                                <span>
                                  Duração: {test.executionTimeMs === null
                                    ? 'Não informada'
                                    : `${test.executionTimeMs} ms`}
                                </span>
                                <span>Última execução: {formatSessionDate(test.lastRunAt)}</span>
                              </div>
                              {test.executionError && (
                                <p className="mt-2 whitespace-pre-wrap break-words rounded-md bg-red-50 p-2 text-xs text-red-700">
                                  {test.executionError}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      </details>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

        </div>
      )}

      {timerError && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700"
        >
          {timerError}
        </div>
      )}

      {pairCompletionError && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700"
        >
          {pairCompletionError}
        </div>
      )}

      {pairExtensionError && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700"
        >
          {pairExtensionError}
        </div>
      )}

      {sessionTimerError && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700"
        >
          {sessionTimerError}
        </div>
      )}

      {activeTab === 'TDD' && (
        <div className="space-y-6">
          <TabExplainer
            title="Suíte TDD (Test-Driven Development)"
            badge="Ciclo Red-Green-Refactor"
            methodology="XP"
            summary="O TDD inverte o fluxo tradicional: você escreve o teste unitário antes de qualquer linha de código funcional. O teste falha inicialmente (Red), depois você escreve o código estritamente necessário para passar (Green), e finalmente refatora para manter o design limpo (Refactor)."
            howItWorks={[
              'Clique em "+ Novo Teste" para cadastrar os critérios de aceitação automatizados de uma funcionalidade.',
              'Alterne os status clicando no botão de status (RED -> GREEN -> REFACTORED).',
              'Os estados RED, GREEN e REFACTORED representam o ciclo metodológico e são atualizados manualmente.',
              'Use "Executar teste" para executar o código no ambiente Docker isolado e consultar os resultados PASS, FAIL, ERROR ou TIMEOUT.',
              'Acompanhe os resultados automatizados e o tempo de execução em cada teste.',
            ]}
            tips={[
              'Nunca escreva código funcional sem um teste prévio que falhe.',
              'Mantenha os testes pequenos, rápidos e totalmente independentes uns dos outros.',
            ]}
          />
          <section className={`${card} space-y-5`}>
            <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-slate-900"><ListChecks className="h-5 w-5 text-[#2563EB]" /> Matriz TDD (Red-Green-Refactor)</h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">Ciclo de Desenvolvimento Guiado por Testes: Escreva o Teste (Red), faça Passar (Green) e Refatore (Refactor).</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button onClick={() => setShowTddForm(!showTddForm)} className={secondaryButton}><Plus className="h-4 w-4" /> Novo Teste</button>
              </div>
            </div>
            {tddLoadError && (
              <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
                {tddLoadError}
              </p>
            )}
            {tddError && (
              <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
                {tddError}
              </p>
            )}
            {showTddForm && (
              <form onSubmit={handleCreateTddTest} className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:p-5">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div><label className="mb-1.5 block text-xs font-semibold text-slate-700">Módulo / Funcionalidade</label><input type="text" placeholder="Ex: Anti-Fraud Engine / Validação Pix" value={newTestFeature} onChange={(e) => setNewTestFeature(e.target.value)} className={field} /></div>
                  <div><label className="mb-1.5 block text-xs font-semibold text-slate-700">Nome do Teste Unitário</label><input type="text" placeholder="Ex: deveBloquearTransacaoComScoreAlto" value={newTestName} onChange={(e) => setNewTestName(e.target.value)} className={field} /></div>
                </div>
                <div>
                  <label htmlFor="tdd-pair-session" className="mb-1.5 block text-xs font-semibold text-slate-700">
                    Sessão Pair Programming (opcional)
                  </label>
                  <select
                    id="tdd-pair-session"
                    value={newTestPairSessionId}
                    onChange={(e) => setNewTestPairSessionId(e.target.value)}
                    className={field}
                  >
                    <option value="">Sem associação — teste independente</option>
                    {pairSessions
                      .filter(session =>
                        session.projectId === activeProjectId &&
                        session.status === 'ACTIVE'
                      )
                      .map(session => (
                        <option key={session.id} value={session.id}>
                          {session.featureName || 'Sessão Pair'} — {session.id.slice(0, 8)}
                        </option>
                      ))}
                  </select>
                  <p className="mt-1.5 text-xs text-slate-500">
                    Associe este teste a uma sessão Pair ativa ou mantenha-o independente.
                  </p>
                </div>
                <div><label className="mb-1.5 block text-xs font-semibold text-slate-700">Snippet de Código / Assertions</label><textarea rows={3} placeholder="expect(result.status).toBe('BLOCKED');" value={newTestCode} onChange={(e) => setNewTestCode(e.target.value)} className={`${field} resize-y font-mono`} /></div>
                <div className="flex justify-end gap-2"><button type="button" onClick={() => setShowTddForm(false)} className={secondaryButton}>Cancelar</button><button type="submit" disabled={tddBusy || runningTddId !== null} className={primaryButton}>
                  {tddBusy ? 'Salvando...' : 'Criar Teste (RED)'}
                </button></div>
              </form>
            )}
            <div className="space-y-3">
              {tddTests.length === 0 ? (
                <div className="space-y-3 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 p-8 text-center">
                  <ListChecks className="mx-auto h-8 w-8 text-blue-400" />
                  <h4 className="text-sm font-bold text-slate-800">Nenhum Teste TDD Cadastrado</h4>
                  <p className="mx-auto max-w-sm text-xs leading-relaxed text-slate-500">Nenhum teste unitário criado neste projeto. Clique em Novo Teste acima para adicionar o primeiro caso de teste no ciclo Red-Green.</p>
                  <button onClick={() => setShowTddForm(true)} className={primaryButton}>Criar Primeiro Teste TDD</button>
                </div>
              ) : (
                tddTests.map((test) => (
                  <article key={test.id} className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center">
                    <div className="min-w-0 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-lg bg-blue-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-[#2563EB]">{test.featureName}</span>
                        <span className="break-all font-mono text-xs font-bold text-slate-800">{test.testName}</span>
                      </div>
                      {test.pairSessionId && (() => {
                        const linkedSession = pairSessions.find(
                          session =>
                            session.id === test.pairSessionId &&
                            session.projectId === activeProjectId
                        );

                        return (
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-semibold text-indigo-700">
                              Pair: {linkedSession?.featureName || `Sessão ${test.pairSessionId.slice(0, 8)}`}
                            </span>
                            {linkedSession && (
                              <span className="text-slate-500">
                                Status: {linkedSession.status}
                              </span>
                            )}
                          </div>
                        );
                      })()}
                      {test.codeSnippet && <pre className="max-w-full overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-600">{test.codeSnippet}</pre>}
                      {(() => {
                        const guidance = getTddCycleGuidance(test.status, test.executionStatus);

                        return (
                          <aside
                            aria-label={`Assistente TDD: ${guidance.title}`}
                            className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 text-xs"
                          >
                            <div className="flex items-center gap-2 font-bold text-indigo-800">
                              <Sparkles className="h-4 w-4" />
                              <span>Assistente TDD — {guidance.title}</span>
                            </div>
                            <div>
                              <p className="font-semibold text-slate-800">Objetivo da etapa</p>
                              <p className="mt-1 text-slate-600">{guidance.objective}</p>
                            </div>
                            <div>
                              <p className="font-semibold text-slate-800">Próxima ação recomendada</p>
                              <p className="mt-1 text-slate-600">{guidance.nextAction}</p>
                            </div>
                            <div>
                              <p className="font-semibold text-slate-800">Análise da execução registrada</p>
                              <p className="mt-1 text-slate-600">{guidance.executionFeedback}</p>
                            </div>
                            <p className="border-t border-indigo-200 pt-2 text-[11px] text-indigo-700">
                              Orientação informativa. A mudança de etapa permanece manual.
                            </p>
                          </aside>
                        );
                      })()}
                      <div className="space-y-1 text-xs">
                        <p className="font-semibold text-slate-700">
                          Execução automatizada: {test.executionStatus}
                        </p>
                        {test.executionTimeMs !== null && (
                          <p className="text-slate-500">
                            Duração: {test.executionTimeMs} ms
                          </p>
                        )}
                        {test.lastRunAt && (
                          <p className="text-slate-500">
                            Última execução: {new Date(test.lastRunAt).toLocaleString('pt-BR')}
                          </p>
                        )}
                        {test.executionError && (
                          <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-lg border border-rose-200 bg-rose-50 p-2 text-xs text-rose-700">
                            {test.executionError}
                          </pre>
                        )}
                        <button
                          type="button"
                          disabled={tddBusy || runningTddId !== null || !test.codeSnippet?.trim()}
                          onClick={() => void handleRunTdd(test.id)}
                          className="mt-2 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <Play className="h-4 w-4" />
                          {runningTddId === test.id ? 'Executando...' : 'Executar teste'}
                        </button>
                      </div>
                    </div>
                    <button disabled={tddBusy || runningTddId !== null} onClick={() => void handleAdvanceTdd(test.id)} className={`inline-flex shrink-0 items-center justify-center gap-2 self-start rounded-xl border px-3 py-2 text-xs font-bold transition-colors sm:self-auto ${test.status === 'RED' ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100' : test.status === 'GREEN' ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100' : 'border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100'}`}>
                      {test.status === 'RED' && <XCircle className="h-4 w-4" />}
                      {test.status === 'GREEN' && <CheckCircle2 className="h-4 w-4" />}
                      {test.status === 'REFACTORED' && <RotateCw className="h-4 w-4" />}
                      {test.status === 'RED' ? 'RED (Etapa manual)' : test.status === 'GREEN' ? 'GREEN (Etapa manual)' : 'REFACTORED'}
                    </button>
                  </article>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {activeTab === 'CI' && (
        <div className="space-y-6">
          <TabExplainer
            title="Integração Contínua (Continuous Integration - CI)"
            badge="Automação & Qualidade"
            methodology="XP"
            summary="A prática de CI no Extreme Programming exige que o código seja integrado à branch principal múltiplas vezes por dia. Cada commit dispara builds automáticos, validação de lint e execução de todos os testes para detectar regressões imediatamente."
            howItWorks={[
              'Visualize o histórico dos commits e builds mais recentes com hashes e mensagens descritivas.',
              'Observe o status de cada build: Sucesso (Verde) com deploy automático liberado ou Falha (Vermelho) com build interrompido.',
              'Analise a quantidade de testes unitários que foram executados e validados na esteira.',
              'Trate qualquer falha na esteira como emergência prioritária de todo o time.',
            ]}
            tips={[
              'Mantenha a suíte de testes de CI rápida (tempo ideal abaixo de 10 minutos).',
              'Nunca deixe a branch principal quebrada no fim do dia de trabalho.',
            ]}
          />
          <section className={`${card} space-y-5`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><h3 className="flex items-center gap-2 text-base font-bold text-slate-900"><GitBranch className="h-5 w-5 text-[#2563EB]" /> Pipeline de Integração Contínua (CI)</h3><p className="mt-1 text-xs text-slate-500">Histórico de compilação automatizada e integridade do código do XP.</p></div>
              <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700"><Activity className="h-4 w-4" /> Pipeline Saudável</span>
            </div>
            <div className="space-y-3">
              {ciBuilds.map((build) => (
                <article key={build.id} className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 items-start gap-3">
                    <div className={`mt-0.5 shrink-0 rounded-xl border p-2.5 ${build.status === 'SUCCESS' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-rose-200 bg-rose-50 text-rose-700'}`}>
                      {build.status === 'SUCCESS' ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5" />}
                    </div>
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2"><span className="rounded-lg border border-blue-100 bg-blue-50 px-2 py-1 font-mono text-xs font-bold text-[#2563EB]">#{build.commitHash}</span><span className="text-xs font-bold text-slate-900">{build.commitMessage}</span></div>
                      <p className="text-[11px] text-slate-500">Autor: <span className="font-medium text-slate-700">{build.author}</span> · {build.timestamp} ({build.durationSeconds}s)</p>
                    </div>
                  </div>
                  <div className="shrink-0 text-left sm:text-right"><p className="text-xs font-bold text-slate-800">{build.testsPassed}/{build.testsTotal} Testes Passando</p><p className={`mt-1 text-[10px] font-bold uppercase tracking-wide ${build.status === 'SUCCESS' ? 'text-emerald-700' : 'text-rose-700'}`}>{build.status === 'SUCCESS' ? 'Deploy Automático Liberado' : 'Build Interrompido'}</p></div>
                </article>
              ))}
            </div>
          </section>
        </div>
      )}

      {activeTab === 'PRACTICES' && (
        <div className="space-y-6">
          <TabExplainer
            title="As 12 Práticas Fundamentais do Extreme Programming"
            badge="Pilares da Disciplina Ágil"
            methodology="XP"
            summary="Conjunto de doze disciplinas técnicas e gerenciais formuladas por Kent Beck. O poder do XP reside no efeito cumulativo: cada prática apoia e compensa as outras, gerando código robusto e alta adaptabilidade a mudanças."
            howItWorks={[
              'Explore cada cartão com o resumo e o objetivo da prática no ciclo de vida do software.',
              'Verifique as práticas de feedback fino: Pair Programming, TDD, On-site Customer e Jogo do Planejamento.',
              'Consulte as práticas de processo contínuo: Integração Contínua, Refatoração e Pequenas Releases.',
              'Mantenha as práticas de bem-estar e cultura: Ritmo Sustentável, Propriedade Coletiva e Padrões de Código.',
            ]}
            tips={[
              'Adotar apenas uma ou duas práticas isoladas reduz o impacto; combine TDD + Pareamento + CI para resultados exponenciais.',
              'Revise este guia em momentos de onboarding de novos membros da equipe.',
            ]}
          />
          <section className="space-y-5">
            <div className="mx-auto max-w-xl space-y-2 text-center"><h3 className="text-lg font-bold text-slate-900">As 12 Práticas Fundamentais do XP</h3><p className="text-sm leading-relaxed text-slate-500">O Extreme Programming leva as boas práticas de engenharia de software ao nível máximo para entregar valor com qualidade total.</p></div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {xpPractices.map((p, idx) => {
                const IconComp = p.icon;
                return (
                  <article key={idx} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition-colors hover:border-blue-200">
                    <div className="flex items-center justify-between gap-2"><span className="rounded-xl border border-blue-100 bg-blue-50 p-2.5 text-[#2563EB]"><IconComp className="h-5 w-5" /></span><span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-700">✓ {p.status}</span></div>
                    <h4 className="text-sm font-bold text-slate-900">{p.name}</h4><p className="text-xs leading-relaxed text-slate-500">{p.desc}</p>
                  </article>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {activeTab === 'PROGRESS' && (
        <div className="space-y-6">
          <TabExplainer
            title="Progresso & Métricas do Projeto XP"
            badge="Visão Geral Analítica"
            methodology="XP"
            summary="Acompanhamento analítico da evolução do projeto XP com métricas de entrega, distribuição de esforço, status de tarefas e integridade da engenharia."
            howItWorks={[
              'Analise os gráficos em tempo real com distribuição de tarefas por status e prioridades.',
              'Monitore a relação entre horas planejadas e executadas para calibrar a velocidade do time.',
              'Visualize tendências de entregas acumuladas ao longo dos ciclos de desenvolvimento.',
            ]}
            tips={['Comemore o fechamento de tarefas em ritmo sustentável (40h semanais) sem necessidade de horas extras exaustivas.']}
          />
          <ProjectProgressTab onOpenTaskModal={onOpenTaskModal} />
        </div>
      )}

      <MethodologyGuideModal isOpen={isGuideOpen} onClose={() => setIsGuideOpen(false)} initialMethodology="XP" />
    </div>
  );
};
