import { sendSmtpMail } from './smtp-client.js';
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
      const expiresMin = Math.max(1, Math.round(message.expiresInSec / 60));
      const subject = `Fugue 验证码 / Verification Code: ${message.code}`;
      const text = `Your Fugue verification code is ${message.code} (expires in ${expiresMin} minutes).\n您的 Fugue 登录验证码为 ${message.code}，${expiresMin} 分钟内有效。`;
      const html = `<p>Your Fugue verification code is <strong>${message.code}</strong> (expires in ${expiresMin} minutes).</p><p>您的 Fugue 登录验证码为 <strong>${message.code}</strong>，${expiresMin} 分钟内有效。</p>`;

      if (config.email.smtpHost) {
        try {
          await sendSmtpMail(
            {
              host: config.email.smtpHost,
              ...(config.email.smtpPort !== undefined ? { port: config.email.smtpPort } : {}),
              ...(config.email.smtpSecure !== undefined
                ? { secure: config.email.smtpSecure }
                : {}),
              ...(config.email.smtpUser ? { user: config.email.smtpUser } : {}),
              ...(config.email.smtpPass ? { pass: config.email.smtpPass } : {}),
              ...(config.email.smtpEhloDomain
                ? { ehloDomain: config.email.smtpEhloDomain }
                : {})
            },
            {
              from: config.email.fromAddress,
              to: message.email,
              subject,
              text,
              html
            }
          );
          return;
        } catch (err) {
          if (err instanceof CloudHttpError) {
            throw err;
          }
          throw new CloudHttpError(
            502,
            'email_delivery_failed',
            `SMTP delivery failed: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }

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
