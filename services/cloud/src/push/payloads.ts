import type { EventEnvelope } from '@fugue/protocol';
import { signEs256Jwt } from '../jwt-tokens.js';
import type { CloudPushNotification } from '../types.js';

export function buildPushNotificationForAgentEvent(params: {
  hostDeviceId: string;
  hostDeviceName: string;
  envelope: EventEnvelope;
}): CloudPushNotification | null {
  const { hostDeviceId, hostDeviceName, envelope } = params;
  const payload = envelope.payload;

  if (payload.type === 'run.finished') {
    const body =
      payload.status === 'completed'
        ? 'Agent run completed'
        : payload.status === 'aborted'
          ? 'Agent run was aborted'
          : payload.error
            ? `Agent run failed: ${payload.error.slice(0, 140)}`
            : 'Agent run failed';
    return {
      eventType: payload.type,
      title: `Fugue · ${hostDeviceName}`,
      body,
      hostDeviceId,
      hostDeviceName,
      projectId: envelope.projectId,
      agentId: envelope.agentId,
      runId: envelope.runId,
      data: {
        type: payload.type,
        status: payload.status,
        hostDeviceId,
        projectId: envelope.projectId,
        agentId: envelope.agentId,
        runId: envelope.runId
      }
    };
  }

  if (payload.type === 'tool.approval_required') {
    return {
      eventType: payload.type,
      title: `Approval Needed · ${hostDeviceName}`,
      body: `Tool "${payload.toolName}" is waiting for your approval`,
      hostDeviceId,
      hostDeviceName,
      projectId: envelope.projectId,
      agentId: envelope.agentId,
      runId: envelope.runId,
      data: {
        type: payload.type,
        callId: payload.callId,
        toolName: payload.toolName,
        hostDeviceId,
        projectId: envelope.projectId,
        agentId: envelope.agentId,
        runId: envelope.runId
      }
    };
  }

  if (payload.type === 'interaction.choice_requested') {
    return {
      eventType: payload.type,
      title: `Input Needed · ${hostDeviceName}`,
      body: payload.question.slice(0, 140),
      hostDeviceId,
      hostDeviceName,
      projectId: envelope.projectId,
      agentId: envelope.agentId,
      runId: envelope.runId,
      data: {
        type: payload.type,
        callId: payload.callId,
        hostDeviceId,
        projectId: envelope.projectId,
        agentId: envelope.agentId,
        runId: envelope.runId
      }
    };
  }

  return null;
}

export function buildApnsProviderToken(params: {
  teamId: string;
  keyId: string;
  privateKeyPem: string;
  nowMs?: number;
}): string {
  const iat = Math.floor((params.nowMs ?? Date.now()) / 1000);
  return signEs256Jwt({
    header: { kid: params.keyId },
    payload: {
      iss: params.teamId,
      iat
    },
    privateKeyPem: params.privateKeyPem
  });
}

export function buildApnsPayload(
  notification: CloudPushNotification
): Record<string, unknown> {
  return {
    aps: {
      alert: {
        title: notification.title,
        body: notification.body
      },
      sound: 'default',
      'interruption-level': 'time-sensitive'
    },
    fugue: notification.data
  };
}

export function buildFcmPayload(
  token: string,
  notification: CloudPushNotification
): Record<string, unknown> {
  return {
    message: {
      token,
      notification: {
        title: notification.title,
        body: notification.body
      },
      data: notification.data,
      android: {
        priority: 'HIGH'
      }
    }
  };
}

export function buildExpoPayload(
  token: string,
  notification: CloudPushNotification
): Record<string, unknown> {
  return {
    to: token,
    title: notification.title,
    body: notification.body,
    sound: 'default',
    priority: 'high',
    data: notification.data
  };
}
