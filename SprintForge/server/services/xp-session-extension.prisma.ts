import prisma from '../db/prisma';
import type { AuthPayload } from '../middleware/auth';
import { hasXpProjectAccess } from './xp-access.prisma';
import {
  XP_SESSION_MAX_MINUTES,
  XP_SESSION_STEP_MINUTES,
  validateXpSessionDuration,
} from './xp-session-duration.service';

export class SessionExtensionError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'SessionExtensionError';
  }
}

export async function extendPairSession(
  sessionId: string,
  user: AuthPayload
) {
  if (!sessionId?.trim()) {
    throw new SessionExtensionError(
      400,
      'Identificador da sessão obrigatório.'
    );
  }

  const session = await prisma.pairSession.findUnique({
    where: { id: sessionId },
  });

  if (!session) {
    throw new SessionExtensionError(
      404,
      'Sessão de Pair Programming não encontrada.'
    );
  }

  const authorized = await hasXpProjectAccess(session.projectId, user);

  if (!authorized) {
    throw new SessionExtensionError(
      403,
      'Você não possui acesso a esta sessão.'
    );
  }

  if (session.status !== 'ACTIVE') {
    throw new SessionExtensionError(
      409,
      'A sessão não está ativa e não pode ser prorrogada.'
    );
  }

  let nextDuration: number;

  try {
    validateXpSessionDuration(session.durationMinutes);
    nextDuration = validateXpSessionDuration(
      session.durationMinutes + XP_SESSION_STEP_MINUTES
    );
  } catch {
    throw new SessionExtensionError(
      409,
      session.durationMinutes >= XP_SESSION_MAX_MINUTES
        ? `A duração máxima da sessão é de ${XP_SESSION_MAX_MINUTES} minutos.`
        : 'A duração atual da sessão é inválida e não permite prorrogação.'
    );
  }

  const result = await prisma.pairSession.updateMany({
    where: {
      id: session.id,
      projectId: session.projectId,
      status: 'ACTIVE',
      durationMinutes: session.durationMinutes,
      sessionTimerVersion: session.sessionTimerVersion,
      timerVersion: session.timerVersion,
    },
    data: {
      durationMinutes: nextDuration,
    },
  });

  if (result.count !== 1) {
    throw new SessionExtensionError(
      409,
      'A sessão foi modificada por outra operação. Atualize e tente novamente.'
    );
  }

  return prisma.pairSession.findUnique({
    where: { id: session.id },
  });
}
