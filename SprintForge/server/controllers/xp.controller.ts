import { finishSessionTimer } from '../services/xp-session-time.service';
import { finishPairTimer } from '../services/xp-pair-timer.service';
import { Response } from 'express';
import {
  validateXpSessionDuration,
  XP_SESSION_DEFAULT_MINUTES,
} from '../services/xp-session-duration.service';
import prisma from '../db/prisma';
import { AuthenticatedRequest } from '../middleware/auth';
import { hasXpProjectAccess } from '../services/xp-access.prisma';
import {
  updatePairTimer,
  PairTimerError,
  type PairTimerAction,
} from '../services/xp-pair-timer.prisma';
import {
  updateSessionTimer,
  SessionTimerError,
  type SessionTimerAction,
} from '../services/xp-session-timer.prisma';

import {
  extendPairSession,
  SessionExtensionError,
} from '../services/xp-session-extension.prisma';

import {
  createTddTest,
  advanceTddCycle,
  TddError,
} from '../services/xp-tdd.prisma';

import { runTddExecution } from '../services/xp-tdd-runner.prisma';
import { DockerTddExecutor } from '../services/xp-tdd-docker-executor';
import { isTddExecutorEnabled } from '../services/xp-tdd-config';
import type { PairSessionStatus } from '@prisma/client';

function pairCompletionConflict(res: Response, status?: PairSessionStatus) {
  if (status === 'COMPLETED') {
    return res.status(409).json({
      success: false,
      code: 'PAIR_SESSION_ALREADY_COMPLETED',
      message: 'Esta sessão já foi concluída.',
    });
  }

  if (status === 'CANCELLED') {
    return res.status(409).json({
      success: false,
      code: 'PAIR_SESSION_NOT_ACTIVE',
      message: 'Esta sessão não está ativa.',
    });
  }

  return res.status(409).json({
    success: false,
    code: 'PAIR_SESSION_VERSION_CONFLICT',
    message: 'A sessão foi modificada por outra operação. Atualize e tente novamente.',
  });
}

export class XpController {
  // Pair Programming
  static async getPairSessions(req: AuthenticatedRequest, res: Response) {
    try {
      const { projectId } = req.params;

      if (!req.user?.id) {
        return res.status(401).json({
          success: false,
          message: 'Usuário não autenticado.',
        });
      }

      if (!projectId?.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Identificador do projeto obrigatório.',
        });
      }

      const authorized = await hasXpProjectAccess(projectId, req.user);

      if (!authorized) {
        return res.status(403).json({
          success: false,
          message: 'Você não possui acesso às sessões deste projeto.',
        });
      }

      const sessions = await prisma.pairSession.findMany({
        where: { projectId },
        orderBy: { startedAt: 'desc' },
      });
      return res.status(200).json({ success: true, data: { sessions } });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }

  static async createPairSession(req: AuthenticatedRequest, res: Response) {
    try {
      const { projectId, driverId, driverName, navigatorId, navigatorName, taskTitle, branchName, durationMinutes } = req.body;

      if (!req.user?.id) {
        return res.status(401).json({
          success: false,
          message: 'Usuário não autenticado.',
        });
      }

      if (
        [projectId, driverId, navigatorId, taskTitle, branchName].some(
          (value) => typeof value !== 'string' || !value.trim()
        )
      ) {
        return res.status(400).json({
          success: false,
          message: 'Dados obrigatórios da sessão não informados.',
        });
      }

      if (driverId === navigatorId) {
        return res.status(400).json({
          success: false,
          message: 'Driver e Navigator devem ser usuários diferentes.',
        });
      }

      const authorized = await hasXpProjectAccess(projectId, req.user);

      if (!authorized) {
        return res.status(403).json({
          success: false,
          message: 'Você não possui acesso a este projeto.',
        });
      }

      const participants = await prisma.projectMember.findMany({
        where: {
          projectId,
          userId: { in: [driverId, navigatorId] },
        },
        select: { userId: true },
      });

      if (new Set(participants.map((member) => member.userId)).size !== 2) {
        return res.status(400).json({
          success: false,
          message: 'Driver e Navigator devem pertencer ao projeto.',
        });
      }

      let validatedDurationMinutes: number;

      try {
        validatedDurationMinutes = validateXpSessionDuration(
          durationMinutes === undefined
            ? XP_SESSION_DEFAULT_MINUTES
            : durationMinutes
        );
      } catch (error) {
        return res.status(400).json({
          success: false,
          message: error instanceof Error
            ? error.message
            : 'Duração inválida.',
        });
      }

      const session = await prisma.pairSession.create({
        data: {
          durationMinutes: validatedDurationMinutes,
          sessionTimerStatus: 'RUNNING',
          sessionElapsedSeconds: 0,
          sessionTimerStartedAt: new Date(),
          projectId,
          driverId,
          driverName,
          navigatorId,
          navigatorName,
          taskTitle,
          branchName,
          status: 'ACTIVE',
        },
      });
      return res.status(201).json({ success: true, data: { session } });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }

  static async completePairSession(
    req: AuthenticatedRequest,
    res: Response
  ) {
    try {
      const user = req.user;

      if (!user?.id) {
        return res.status(401).json({
          success: false,
          message: 'Usuário não autenticado.',
        });
      }

      const { id } = req.params;

      const session = await prisma.pairSession.findUnique({
        where: { id },
      });

      if (!session) {
        return res.status(404).json({
          success: false,
          message: 'Sessão de Pair Programming não encontrada.',
        });
      }

      if (!(await hasXpProjectAccess(session.projectId, user))) {
        return res.status(403).json({
          success: false,
          message: 'Você não possui permissão para concluir esta sessão.',
        });
      }

      if (session.status !== 'ACTIVE') {
        return pairCompletionConflict(res, session.status);
      }

      const completedAt = new Date();
      const [updatedSession] = await prisma.pairSession.updateManyAndReturn({
        where: {
          id,
          projectId: session.projectId,
          status: 'ACTIVE',
          sessionTimerVersion: session.sessionTimerVersion,
          timerVersion: session.timerVersion,
        },
        data: {
          status: 'COMPLETED',
          completedAt,
          ...finishSessionTimer(session, completedAt),
          ...finishPairTimer(session, completedAt),
          sessionTimerVersion: { increment: 1 },
          timerVersion: { increment: 1 },
        },
      });

      if (!updatedSession) {
        const current = await prisma.pairSession.findUnique({
          where: { id, projectId: session.projectId },
          select: { status: true },
        });
        return pairCompletionConflict(res, current?.status);
      }

      return res.status(200).json({
        success: true,
        data: { session: updatedSession },
      });
    } catch (err) {
      console.error('Erro ao concluir sessão XP:', err);

      return res.status(500).json({
        success: false,
        message: 'Erro interno ao concluir a sessão.',
      });
    }
  }


  static async handlePairTimer(
    req: AuthenticatedRequest,
    res: Response
  ) {
    try {
      if (!req.user?.id) {
        return res.status(401).json({
          success: false,
          message: 'Usuário não autenticado.',
        });
      }

      const { id, action } = req.params;

      const validActions: PairTimerAction[] = [
        'start',
        'pause',
        'resume',
        'reset',
        'rotate',
      ];

      if (!validActions.includes(action as PairTimerAction)) {
        return res.status(400).json({
          success: false,
          message: 'Operação de temporizador inválida.',
        });
      }

      const session = await updatePairTimer(
        id,
        req.user,
        action as PairTimerAction
      );

      return res.status(200).json({
        success: true,
        data: { session },
      });
    } catch (error) {
      if (error instanceof PairTimerError) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
        });
      }

      console.error('Erro ao atualizar temporizador XP:', error);

      return res.status(500).json({
        success: false,
        message: 'Erro interno ao atualizar o temporizador.',
      });
    }
  }


  static async extendPairSession(
    req: AuthenticatedRequest,
    res: Response
  ) {
    try {
      if (!req.user?.id) {
        return res.status(401).json({
          success: false,
          message: 'Usuário não autenticado.',
        });
      }

      const session = await extendPairSession(req.params.id, req.user);

      return res.status(200).json({
        success: true,
        data: { session },
      });
    } catch (error) {
      if (error instanceof SessionExtensionError) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
        });
      }

      console.error('Erro ao prorrogar sessão XP:', error);

      return res.status(500).json({
        success: false,
        message: 'Erro interno ao prorrogar a sessão.',
      });
    }
  }

  static async handleSessionTimer(
    req: AuthenticatedRequest,
    res: Response
  ) {
    try {
      if (!req.user?.id) {
        return res.status(401).json({
          success: false,
          message: 'Usuário não autenticado.',
        });
      }

      const { id, action } = req.params;

      if (action !== 'pause' && action !== 'resume') {
        return res.status(400).json({
          success: false,
          message: 'Operação de cronômetro inválida.',
        });
      }

      const session = await updateSessionTimer(
        id,
        req.user,
        action as SessionTimerAction
      );

      return res.status(200).json({
        success: true,
        data: { session },
      });
    } catch (error) {
      if (error instanceof SessionTimerError) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
        });
      }

      console.error('Erro ao atualizar cronômetro da sessão XP:', error);

      return res.status(500).json({
        success: false,
        message: 'Erro interno ao atualizar o cronômetro da sessão.',
      });
    }
  }

  static async createTddTest(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user?.id) {
        return res.status(401).json({
          success: false,
          message: 'Usuário não autenticado.',
        });
      }

      const test = await createTddTest(req.body ?? {}, req.user);

      return res.status(201).json({
        success: true,
        data: { test },
      });
    } catch (error) {
      if (error instanceof TddError) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
        });
      }

      console.error('Erro ao criar teste TDD:', error);
      return res.status(500).json({
        success: false,
        message: 'Erro interno ao criar teste TDD.',
      });
    }
  }

  static async advanceTddCycle(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user?.id) {
        return res.status(401).json({
          success: false,
          message: 'Usuário não autenticado.',
        });
      }

      const test = await advanceTddCycle(req.params.id, req.user);

      return res.status(200).json({
        success: true,
        data: { test },
      });
    } catch (error) {
      if (error instanceof TddError) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
        });
      }

      console.error('Erro ao atualizar ciclo TDD:', error);
      return res.status(500).json({
        success: false,
        message: 'Erro interno ao atualizar ciclo TDD.',
      });
    }
  }

  // TDD Test Suite
  static async getTddTests(req: AuthenticatedRequest, res: Response) {
    try {
      const { projectId } = req.params;

      if (!req.user?.id) {
        return res.status(401).json({
          success: false,
          message: 'Usuário não autenticado.',
        });
      }

      if (!projectId?.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Identificador do projeto obrigatório.',
        });
      }

      const authorized = await hasXpProjectAccess(projectId, req.user);

      if (!authorized) {
        return res.status(403).json({
          success: false,
          message: 'Você não possui acesso aos testes deste projeto.',
        });
      }

      const tests = await prisma.tddTest.findMany({
        where: { projectId },
        orderBy: { lastRun: 'desc' },
      });
      return res.status(200).json({ success: true, data: { tests } });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }

  static async runTddTest(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user?.id) {
        return res.status(401).json({
          success: false,
          message: 'Usuário não autenticado.',
        });
      }

      const { id } = req.params;

      if (!id?.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Identificador do teste obrigatório.',
        });
      }

      const executor = isTddExecutorEnabled()
        ? new DockerTddExecutor()
        : undefined;

      const test = await runTddExecution(id, req.user, executor);

      return res.status(200).json({
        success: true,
        data: { test },
      });
    } catch (error) {
      if (error instanceof TddError) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
        });
      }

      console.error('Erro ao executar teste TDD:', error);

      return res.status(500).json({
        success: false,
        message: 'Erro interno ao executar teste TDD.',
      });
    }
  }

  // CI/CD Builds
  static async getCiBuilds(req: AuthenticatedRequest, res: Response) {
    try {
      const { projectId } = req.params;

      if (!req.user?.id) {
        return res.status(401).json({
          success: false,
          message: 'Usuário não autenticado.',
        });
      }

      if (!projectId?.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Identificador do projeto obrigatório.',
        });
      }

      const authorized = await hasXpProjectAccess(projectId, req.user);

      if (!authorized) {
        return res.status(403).json({
          success: false,
          message: 'Você não possui acesso aos builds deste projeto.',
        });
      }

      const builds = await prisma.ciBuild.findMany({
        where: { projectId },
        orderBy: { timestamp: 'desc' },
      });
      return res.status(200).json({ success: true, data: { builds } });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }

  static async triggerCiBuild(req: AuthenticatedRequest, res: Response) {
    try {
      const { projectId, branch } = req.body;
      const user = req.user;

      if (!user?.id) {
        return res.status(401).json({
          success: false,
          message: 'Usuário não autenticado.',
        });
      }

      if (typeof projectId !== 'string' || !projectId.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Identificador do projeto obrigatório.',
        });
      }

      if (branch !== undefined && (typeof branch !== 'string' || !branch.trim())) {
        return res.status(400).json({
          success: false,
          message: 'Nome da branch inválido.',
        });
      }

      const authorized = await hasXpProjectAccess(projectId, user);

      if (!authorized) {
        return res.status(403).json({
          success: false,
          message: 'Você não possui permissão para disparar builds neste projeto.',
        });
      }

      const status = Math.random() > 0.2 ? 'SUCCESS' : 'FAILED';
      const buildCount = await prisma.ciBuild.count({ where: { projectId } });

      const build = await prisma.ciBuild.create({
        data: {
          projectId,
          buildNumber: buildCount + 1,
          commitHash: Math.random().toString(36).substring(2, 9),
          branch: branch?.trim() || 'main',
          triggeredBy: user?.name || 'Sistema',
          status,
          duration: '1m 12s',
        },
      });
      return res.status(201).json({ success: true, data: { build } });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }
}
