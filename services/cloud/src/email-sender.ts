import {
  CloudHttpError,
  type CloudFetchLike,
  type CloudServerConfig,
  type EmailOtpMessage,
  type EmailOtpSender
} from './types.js';

export function createDefaultEmailSender(
  config: Pick<CloudServerConfig, 'email' | 'nodeEnv'>,
  options: {
    fetchImpl?: CloudFetchLike;
    onDevEmail?: (message: EmailOtpMessage) => void;
  } = {}
): EmailOtpSender {
  const fetchImpl: CloudFetchLike =
    options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));

  return {
    async sendOtp(message: EmailOtpMessage): Promise<void> {
      const subject = `Your Fugue verification code: ${message.code}`;
      const text = `Your Fugue verification code is ${message.code}. It expires in ${Math.max(1, Math.round(message.expiresInSec / 60))} minutes.`;
      const html = `<p>Your Fugue verification code is <strong>${message.code}</strong>.</p><p>This code expires in ${Math.max(1, Math.round(message.expiresInSec / 60))} minutes.</p>`;

      if (config.email.resendApiKey) {
        const res = await fetchImpl('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${config.email.resendApiKey}`
          },
          body: JSON.stringify({
            from: config.email.fromAddress,
            to: [message.email],
            subject,
            text,
            html
          })
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => '');
          throw new CloudHttpError(
            502,
            'email_delivery_failed',
            `Resend API returned HTTP ${res.status}`,
            { detail: detail.slice(0, 200) }
          );
        }
        return;
      }

      if (config.email.webhookUrl) {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json'
        };
        if (config.email.webhookBearerToken) {
          headers.Authorization = `Bearer ${config.email.webhookBearerToken}`;
        }
        const res = await fetchImpl(config.email.webhookUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            from: config.email.fromAddress,
            to: message.email,
            subject,
            code: message.code,
            expiresInSec: message.expiresInSec,
            text,
            html
          })
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => '');
          throw new CloudHttpError(
            502,
            'email_delivery_failed',
            `Email webhook returned HTTP ${res.status}`,
            { detail: detail.slice(0, 200) }
          );
        }
        return;
      }

      if (config.nodeEnv === 'production') {
        throw new CloudHttpError(
          503,
          'email_delivery_not_configured',
          'Email OTP delivery gateway is not configured on this production server'
        );
      }

      if (options.onDevEmail) {
        options.onDevEmail(message);
      }
    }
  };
}
